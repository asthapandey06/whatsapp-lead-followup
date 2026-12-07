import { maskPhone } from "../domain/phone.js";
import { color, log } from "../log/logger.js";
import type { Deps } from "./deps.js";
import { formatDelay } from "./leadService.js";
import { MessageService } from "./messageService.js";

export type EscalationOutcome = "escalated" | "already_contacted" | "already_escalated" | "lead_not_found";

/** Runs when the escalation timer fires: if nobody marked the lead contacted, alert the manager. */
export class EscalationService {
  private readonly messages: MessageService;

  constructor(private readonly deps: Deps) {
    this.messages = new MessageService(deps);
  }

  async check(leadId: string): Promise<EscalationOutcome> {
    const lead = await this.deps.repo.getById(leadId);
    if (!lead) return "lead_not_found";
    if (lead.status === "contacted") {
      log("INFO", `Escalation check for ${lead.name}: already contacted, nothing to do`);
      return "already_contacted";
    }

    const now = this.deps.now();
    // Atomic "only once" guard: a retried or duplicated job can't alert the manager twice.
    const won = await this.deps.repo.markEscalated(lead.id, now);
    if (!won) return "already_escalated";

    const client = this.deps.clients.get(lead.clientId);
    if (!client) return "lead_not_found";
    const agent = client.agents.find((a) => a.id === lead.assignedAgentId);
    const waited = formatDelay(now.getTime() - lead.createdAt.getTime());

    log("ESCALATE", `${color.bold(lead.name)} (${maskPhone(lead.phoneE164)}) not contacted after ${waited}, assigned to ${agent?.name ?? "nobody"} → alerting manager ${client.manager.name}`);

    await this.messages.queueTemplate({
      client,
      lead,
      recipientType: "manager",
      to: client.manager.phone,
      template: client.templates.managerEscalation,
      params: [waited, lead.name, lead.phoneE164, agent?.name ?? "unassigned"],
      recipientName: client.manager.name,
    });
    await this.deps.leadLog.record({
      at: now,
      clientId: client.id,
      leadId: lead.id,
      event: "escalated",
      leadName: lead.name,
      agent: agent?.name ?? null,
      status: lead.status,
      detail: `not contacted after ${waited}`,
    });
    return "escalated";
  }
}
