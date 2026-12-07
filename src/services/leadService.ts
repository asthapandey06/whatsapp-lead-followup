import { pickAgent } from "../domain/assignment.js";
import { escalationDueAt } from "../domain/officeHours.js";
import { maskPhone } from "../domain/phone.js";
import { createContactedToken, verifyContactedToken, type TokenCheck } from "../domain/token.js";
import type { Agent, ClientConfig, Lead, LeadInput } from "../domain/types.js";
import { color, log } from "../log/logger.js";
import type { Deps } from "./deps.js";
import { MessageService } from "./messageService.js";

export class UnknownClientError extends Error {
  constructor(clientId: string) {
    super(`Unknown client "${clientId}"`);
    this.name = "UnknownClientError";
  }
}

export interface IntakeResult {
  lead: Lead;
  duplicate: boolean;
  agent: Agent | null;
  escalationDelayMs: number | null;
}

/**
 * The lead pipeline: dedupe → assign → acknowledge (if consented) → alert agent → schedule escalation.
 */
export class LeadService {
  private readonly messages: MessageService;

  constructor(private readonly deps: Deps) {
    this.messages = new MessageService(deps);
  }

  async intake(input: LeadInput): Promise<IntakeResult> {
    const { repo, clients, now: clock, leadLog } = this.deps;
    const client = clients.get(input.clientId);
    if (!client) throw new UnknownClientError(input.clientId);

    const now = clock();
    const dedupeSince = new Date(now.getTime() - client.dedupeWindowMinutes * 60_000);
    const { lead, duplicate } = await repo.createOrDedupe(input, dedupeSince, now);

    if (duplicate) {
      log("DUPLICATE", `${lead.name} (${maskPhone(lead.phoneE164)}) enquired again via ${input.source}; merged into the existing lead, no new messages sent`);
      await leadLog.record({ at: now, clientId: client.id, leadId: lead.id, event: "duplicate", leadName: lead.name, phone: lead.phoneE164, source: input.source, status: lead.status, detail: `seen ${lead.duplicateCount + 1} times` });
      return { lead, duplicate: true, agent: null, escalationDelayMs: null };
    }

    log(
      "LEAD",
      `${color.bold(lead.name)} (${maskPhone(lead.phoneE164)}) via ${lead.source}` +
        `${lead.propertyRef ? `, property ${lead.propertyRef}` : ""}${lead.area ? `, ${lead.area}` : ""}` +
        `  WhatsApp consent: ${lead.whatsappConsent ? color.green("yes") : color.yellow("no")}`,
    );
    await leadLog.record({ at: now, clientId: client.id, leadId: lead.id, event: "lead_created", leadName: lead.name, phone: lead.phoneE164, source: lead.source, propertyRef: lead.propertyRef, area: lead.area, status: "new" });

    // 1. Assign
    const agent = await pickAgent(client, lead.area, (key) => repo.nextCursor(key));
    await repo.setAssignedAgent(lead.id, agent.id);
    lead.assignedAgentId = agent.id;
    log("ASSIGN", `→ ${agent.name}${client.assignment.strategy === "area" && lead.area ? ` (area: ${lead.area})` : " (round robin)"}`);
    await leadLog.record({ at: now, clientId: client.id, leadId: lead.id, event: "assigned", leadName: lead.name, agent: agent.name, status: "new" });

    // 2. Acknowledge the lead on WhatsApp, only with consent
    if (lead.whatsappConsent) {
      await this.messages.queueTemplate({
        client,
        lead,
        recipientType: "lead",
        to: lead.phoneE164,
        template: client.templates.leadAck,
        params: [firstName(lead.name), stripDemoSuffix(client.name), agent.name],
        recipientName: lead.name,
      });
      await leadLog.record({ at: now, clientId: client.id, leadId: lead.id, event: "ack_queued", leadName: lead.name, status: "new" });
    } else {
      await repo.createMessage({ clientId: client.id, leadId: lead.id, recipientType: "lead", toPhone: lead.phoneE164, templateName: client.templates.leadAck.name, status: "skipped", error: "no WhatsApp consent" });
      log("INFO", `No WhatsApp consent: acknowledgement NOT sent; ${agent.name} will call instead`);
      await leadLog.record({ at: now, clientId: client.id, leadId: lead.id, event: "ack_skipped_no_consent", leadName: lead.name, status: "new" });
    }

    // 3. Alert the agent with a one-tap "mark as contacted" link
    await this.messages.queueTemplate({
      client,
      lead,
      recipientType: "agent",
      to: agent.phone,
      template: client.templates.agentAlert,
      params: [lead.name, lead.phoneE164, lead.source, lead.propertyRef ?? "-", this.contactedLink(lead.id)],
      recipientName: agent.name,
    });

    // 4. Schedule the escalation check
    const delayMs = this.escalationDelayMs(client, lead.createdAt);
    await this.deps.queue.scheduleEscalation({ clientId: client.id, leadId: lead.id }, delayMs);
    log("INFO", `Escalation check scheduled in ${formatDelay(delayMs)}`);

    return { lead, duplicate: false, agent, escalationDelayMs: delayMs };
  }

  contactedLink(leadId: string): string {
    const token = createContactedToken(this.deps.settings.linkSigningSecret, leadId, this.deps.now());
    return `${this.deps.settings.publicBaseUrl}/leads/${leadId}/contacted?token=${encodeURIComponent(token)}`;
  }

  escalationDelayMs(client: ClientConfig, createdAt: Date): number {
    const override = this.deps.settings.escalationDelaySecondsOverride;
    if (override) return override * 1000;
    return Math.max(0, escalationDueAt(createdAt, client).getTime() - this.deps.now().getTime());
  }

  /** Agent tapped the link. Idempotent: tapping twice is fine. */
  async markContacted(leadId: string, token: string): Promise<{ result: TokenCheck | "not_found"; lead?: Lead; alreadyContacted?: boolean }> {
    const check = verifyContactedToken(this.deps.settings.linkSigningSecret, leadId, token, this.deps.now());
    if (check !== "ok") return { result: check };

    const at = this.deps.now();
    const { lead, changed } = await this.deps.repo.markContacted(leadId, at);
    if (!lead) return { result: "not_found" };
    if (changed) {
      const client = this.deps.clients.get(lead.clientId);
      const agent = client?.agents.find((a) => a.id === lead.assignedAgentId);
      const took = formatDelay(at.getTime() - lead.createdAt.getTime());
      log("CONTACTED", `${agent?.name ?? "Agent"} marked ${color.bold(lead.name)} as contacted after ${took}`);
      await this.deps.leadLog.record({ at, clientId: lead.clientId, leadId: lead.id, event: "contacted", leadName: lead.name, agent: agent?.name ?? null, status: "contacted", detail: `${took} to contact` });
    }
    return { result: "ok", lead, alreadyContacted: !changed };
  }
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

function stripDemoSuffix(name: string): string {
  return name.replace(/\s*\(demo\)\s*$/i, "");
}

export function formatDelay(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}
