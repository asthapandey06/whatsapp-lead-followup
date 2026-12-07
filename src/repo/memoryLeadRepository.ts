import { randomUUID } from "node:crypto";
import type { Lead, LeadInput, MessageStatus, OutboundMessage } from "../domain/types.js";
import type { LeadRepository } from "./LeadRepository.js";

/** In-memory repository for tests. Same behaviour as the Postgres one. */
export class MemoryLeadRepository implements LeadRepository {
  leads = new Map<string, Lead>();
  messages = new Map<string, OutboundMessage>();
  private cursors = new Map<string, number>();

  async createOrDedupe(input: LeadInput, dedupeSince: Date, now: Date) {
    const existing = [...this.leads.values()]
      .filter((l) => l.clientId === input.clientId && l.phoneE164 === input.phoneE164 && l.createdAt >= dedupeSince)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
    if (existing) {
      existing.duplicateCount += 1;
      existing.lastSeenAt = now;
      return { lead: { ...existing }, duplicate: true };
    }
    const lead: Lead = {
      id: randomUUID(),
      clientId: input.clientId,
      source: input.source,
      name: input.name,
      phoneE164: input.phoneE164,
      email: input.email ?? null,
      propertyRef: input.propertyRef ?? null,
      area: input.area ?? null,
      message: input.message ?? null,
      whatsappConsent: input.whatsappConsent,
      status: "new",
      assignedAgentId: null,
      createdAt: now,
      contactedAt: null,
      escalatedAt: null,
      duplicateCount: 0,
      lastSeenAt: now,
    };
    this.leads.set(lead.id, lead);
    return { lead: { ...lead }, duplicate: false };
  }

  async getById(id: string) {
    const l = this.leads.get(id);
    return l ? { ...l } : null;
  }

  async setAssignedAgent(leadId: string, agentId: string) {
    const l = this.leads.get(leadId);
    if (l) l.assignedAgentId = agentId;
  }

  async markContacted(leadId: string, at: Date) {
    const l = this.leads.get(leadId);
    if (!l) return { lead: null, changed: false };
    if (l.status === "contacted") return { lead: { ...l }, changed: false };
    l.status = "contacted";
    l.contactedAt = at;
    return { lead: { ...l }, changed: true };
  }

  async markEscalated(leadId: string, at: Date) {
    const l = this.leads.get(leadId);
    if (!l || l.status !== "new" || l.escalatedAt) return false;
    l.escalatedAt = at;
    return true;
  }

  async nextCursor(key: string) {
    const n = this.cursors.get(key) ?? 0;
    this.cursors.set(key, n + 1);
    return n;
  }

  async listLeadsCreatedBetween(clientId: string, from: Date, to: Date) {
    return [...this.leads.values()].filter((l) => l.clientId === clientId && l.createdAt >= from && l.createdAt < to).map((l) => ({ ...l }));
  }

  async createMessage(m: Parameters<LeadRepository["createMessage"]>[0]) {
    const now = new Date();
    const msg: OutboundMessage = {
      id: randomUUID(),
      clientId: m.clientId,
      leadId: m.leadId,
      recipientType: m.recipientType,
      toPhone: m.toPhone,
      templateName: m.templateName,
      status: m.status,
      attempts: 0,
      providerMessageId: null,
      error: m.error ?? null,
      createdAt: now,
      updatedAt: now,
    };
    this.messages.set(msg.id, msg);
    return { ...msg };
  }

  async updateMessage(id: string, patch: Parameters<LeadRepository["updateMessage"]>[1]) {
    const m = this.messages.get(id);
    if (m) Object.assign(m, patch, { updatedAt: new Date() });
  }

  async getMessage(id: string) {
    const m = this.messages.get(id);
    return m ? { ...m } : null;
  }

  async countMessagesByStatus(clientId: string, from: Date, to: Date) {
    const counts: Record<MessageStatus, number> = { queued: 0, sent: 0, failed: 0, skipped: 0 };
    for (const m of this.messages.values()) {
      if (m.clientId === clientId && m.createdAt >= from && m.createdAt < to) counts[m.status] += 1;
    }
    return counts;
  }

  async deleteClientData(clientId: string) {
    for (const [id, l] of this.leads) if (l.clientId === clientId) this.leads.delete(id);
    for (const [id, m] of this.messages) if (m.clientId === clientId) this.messages.delete(id);
    for (const key of this.cursors.keys()) if (key.startsWith(`${clientId}:`)) this.cursors.delete(key);
  }
}
