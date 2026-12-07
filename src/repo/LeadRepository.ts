import type { Lead, LeadInput, MessageStatus, OutboundMessage, RecipientType } from "../domain/types.js";

/**
 * Everything the app needs from storage. Two implementations:
 * - PgLeadRepository (Postgres, used by the server and demo)
 * - MemoryLeadRepository (tests; no Docker needed)
 * Swapping to SQLite or a client's own DB means writing one more class, nothing else changes.
 */
export interface LeadRepository {
  /**
   * Insert a lead, unless the same client already has a lead with this phone created after `dedupeSince`.
   * In that case bump its duplicate counter and return it with duplicate=true.
   * Must be safe when two identical webhooks arrive at the same moment.
   */
  createOrDedupe(input: LeadInput, dedupeSince: Date, now: Date): Promise<{ lead: Lead; duplicate: boolean }>;

  getById(id: string): Promise<Lead | null>;

  setAssignedAgent(leadId: string, agentId: string): Promise<void>;

  /** Sets status=contacted if not already. `changed` is false when it was already contacted. */
  markContacted(leadId: string, at: Date): Promise<{ lead: Lead | null; changed: boolean }>;

  /** Sets escalated_at only if the lead is still "new" and not escalated yet. Returns true if this call did it. */
  markEscalated(leadId: string, at: Date): Promise<boolean>;

  /** Atomic counter for round-robin. Returns 0,1,2,... per key (caller takes it modulo pool size). */
  nextCursor(key: string): Promise<number>;

  listLeadsCreatedBetween(clientId: string, from: Date, to: Date): Promise<Lead[]>;

  createMessage(m: {
    clientId: string;
    leadId: string;
    recipientType: RecipientType;
    toPhone: string;
    templateName: string;
    status: MessageStatus;
    error?: string | null;
  }): Promise<OutboundMessage>;

  updateMessage(
    id: string,
    patch: Partial<Pick<OutboundMessage, "status" | "attempts" | "providerMessageId" | "error">>,
  ): Promise<void>;

  getMessage(id: string): Promise<OutboundMessage | null>;

  countMessagesByStatus(clientId: string, from: Date, to: Date): Promise<Record<MessageStatus, number>>;

  /** Demo helper: wipe one client's data. */
  deleteClientData(clientId: string): Promise<void>;
}
