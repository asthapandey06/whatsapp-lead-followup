import { DateTime } from "luxon";
import type { MessageStatus } from "../domain/types.js";
import type { Deps } from "./deps.js";
import { UnknownClientError } from "./leadService.js";

export interface DailySummary {
  clientId: string;
  date: string; // YYYY-MM-DD in the client's timezone
  timezone: string;
  newLeads: number;
  repeatEnquiries: number;
  contacted: number;
  stillOpen: number;
  averageMinutesToContact: number | null;
  escalations: number;
  noWhatsappConsent: number;
  bySource: Record<string, number>;
  byAgent: { agent: string; leads: number; contacted: number; averageMinutesToContact: number | null }[];
  whatsappMessages: Record<MessageStatus, number>;
}

// Minutes, 2 decimals (0.01 min ≈ 1 second), so short demo times still read correctly.
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

export class SummaryService {
  constructor(private readonly deps: Deps) {}

  /** `date` is YYYY-MM-DD in the client's timezone; defaults to today there. */
  async daily(clientId: string, date?: string): Promise<DailySummary> {
    const client = this.deps.clients.get(clientId);
    if (!client) throw new UnknownClientError(clientId);

    const day = date
      ? DateTime.fromISO(date, { zone: client.timezone })
      : DateTime.fromJSDate(this.deps.now(), { zone: client.timezone });
    if (!day.isValid) throw new Error(`Invalid date "${date}", use YYYY-MM-DD`);
    const from = day.startOf("day").toJSDate();
    const to = day.plus({ days: 1 }).startOf("day").toJSDate();

    const leads = await this.deps.repo.listLeadsCreatedBetween(client.id, from, to);
    const minutesToContact = (l: (typeof leads)[number]) =>
      l.contactedAt ? (l.contactedAt.getTime() - l.createdAt.getTime()) / 60_000 : null;

    const bySource: Record<string, number> = {};
    for (const l of leads) bySource[l.source] = (bySource[l.source] ?? 0) + 1;

    const byAgent = client.agents
      .map((a) => {
        const mine = leads.filter((l) => l.assignedAgentId === a.id);
        const times = mine.map(minutesToContact).filter((x): x is number => x !== null);
        return { agent: a.name, leads: mine.length, contacted: times.length, averageMinutesToContact: avg(times) };
      })
      .filter((a) => a.leads > 0);

    const contactTimes = leads.map(minutesToContact).filter((x): x is number => x !== null);

    return {
      clientId: client.id,
      date: day.toISODate()!,
      timezone: client.timezone,
      newLeads: leads.length,
      repeatEnquiries: leads.reduce((n, l) => n + l.duplicateCount, 0),
      contacted: contactTimes.length,
      stillOpen: leads.filter((l) => l.status === "new").length,
      averageMinutesToContact: avg(contactTimes),
      escalations: leads.filter((l) => l.escalatedAt).length,
      noWhatsappConsent: leads.filter((l) => !l.whatsappConsent).length,
      bySource,
      byAgent,
      whatsappMessages: await this.deps.repo.countMessagesByStatus(client.id, from, to),
    };
  }

  /** Plain-text version for the manager's email. */
  static toText(s: DailySummary, clientName: string): string {
    const fmt = (m: number | null) => (m === null ? "-" : m < 1 ? `${Math.round(m * 60)}s` : `${m} min`);
    return [
      `Daily lead summary: ${clientName}, ${s.date}`,
      `New leads: ${s.newLeads} (repeat enquiries merged: ${s.repeatEnquiries})`,
      `Contacted: ${s.contacted}, still open: ${s.stillOpen}`,
      `Average time to contact: ${fmt(s.averageMinutesToContact)}`,
      `Escalated to manager: ${s.escalations}`,
      `No WhatsApp consent (call only): ${s.noWhatsappConsent}`,
      `By source: ${Object.entries(s.bySource).map(([k, v]) => `${k} ${v}`).join(", ") || "-"}`,
      ...s.byAgent.map((a) => `  ${a.agent}: ${a.leads} leads, ${a.contacted} contacted, avg ${fmt(a.averageMinutesToContact)}`),
      `WhatsApp messages: ${s.whatsappMessages.sent} sent, ${s.whatsappMessages.failed} failed, ${s.whatsappMessages.queued} queued, ${s.whatsappMessages.skipped} skipped`,
    ].join("\n");
  }
}
