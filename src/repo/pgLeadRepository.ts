import type pg from "pg";
import type { Lead, LeadInput, MessageStatus, OutboundMessage } from "../domain/types.js";
import type { LeadRepository } from "./LeadRepository.js";

const LEAD_COLUMNS = `id, client_id, source, name, phone_e164, email, property_ref, area, message,
  whatsapp_consent, status, assigned_agent_id, created_at, contacted_at, escalated_at,
  duplicate_count, last_seen_at`;

function toLead(r: Record<string, unknown>): Lead {
  return {
    id: r.id as string,
    clientId: r.client_id as string,
    source: r.source as string,
    name: r.name as string,
    phoneE164: r.phone_e164 as string,
    email: (r.email as string | null) ?? null,
    propertyRef: (r.property_ref as string | null) ?? null,
    area: (r.area as string | null) ?? null,
    message: (r.message as string | null) ?? null,
    whatsappConsent: r.whatsapp_consent as boolean,
    status: r.status as Lead["status"],
    assignedAgentId: (r.assigned_agent_id as string | null) ?? null,
    createdAt: r.created_at as Date,
    contactedAt: (r.contacted_at as Date | null) ?? null,
    escalatedAt: (r.escalated_at as Date | null) ?? null,
    duplicateCount: r.duplicate_count as number,
    lastSeenAt: r.last_seen_at as Date,
  };
}

function toMessage(r: Record<string, unknown>): OutboundMessage {
  return {
    id: r.id as string,
    clientId: r.client_id as string,
    leadId: r.lead_id as string,
    recipientType: r.recipient_type as OutboundMessage["recipientType"],
    toPhone: r.to_phone as string,
    templateName: r.template_name as string,
    status: r.status as MessageStatus,
    attempts: r.attempts as number,
    providerMessageId: (r.provider_message_id as string | null) ?? null,
    error: (r.error as string | null) ?? null,
    createdAt: r.created_at as Date,
    updatedAt: r.updated_at as Date,
  };
}

export class PgLeadRepository implements LeadRepository {
  constructor(private readonly pool: pg.Pool) {}

  async createOrDedupe(input: LeadInput, dedupeSince: Date, now: Date) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Serialise concurrent submissions for the same client+phone (e.g. a form double-submit),
      // so we never create two leads for one person. Lock is released at COMMIT.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`${input.clientId}|${input.phoneE164}`]);

      const existing = await client.query(
        `UPDATE leads SET duplicate_count = duplicate_count + 1, last_seen_at = $4
          WHERE id = (
            SELECT id FROM leads
             WHERE client_id = $1 AND phone_e164 = $2 AND created_at >= $3
             ORDER BY created_at DESC LIMIT 1)
          RETURNING ${LEAD_COLUMNS}`,
        [input.clientId, input.phoneE164, dedupeSince, now],
      );
      if (existing.rows[0]) {
        await client.query("COMMIT");
        return { lead: toLead(existing.rows[0]), duplicate: true };
      }

      const inserted = await client.query(
        `INSERT INTO leads (client_id, source, name, phone_e164, email, property_ref, area, message,
                            whatsapp_consent, created_at, last_seen_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
         RETURNING ${LEAD_COLUMNS}`,
        [
          input.clientId,
          input.source,
          input.name,
          input.phoneE164,
          input.email ?? null,
          input.propertyRef ?? null,
          input.area ?? null,
          input.message ?? null,
          input.whatsappConsent,
          now,
        ],
      );
      await client.query("COMMIT");
      return { lead: toLead(inserted.rows[0]), duplicate: false };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async getById(id: string) {
    const r = await this.pool.query(`SELECT ${LEAD_COLUMNS} FROM leads WHERE id = $1`, [id]);
    return r.rows[0] ? toLead(r.rows[0]) : null;
  }

  async setAssignedAgent(leadId: string, agentId: string) {
    await this.pool.query("UPDATE leads SET assigned_agent_id = $2 WHERE id = $1", [leadId, agentId]);
  }

  async markContacted(leadId: string, at: Date) {
    const updated = await this.pool.query(
      `UPDATE leads SET status = 'contacted', contacted_at = $2
        WHERE id = $1 AND status <> 'contacted'
        RETURNING ${LEAD_COLUMNS}`,
      [leadId, at],
    );
    if (updated.rows[0]) return { lead: toLead(updated.rows[0]), changed: true };
    return { lead: await this.getById(leadId), changed: false };
  }

  async markEscalated(leadId: string, at: Date) {
    const r = await this.pool.query(
      "UPDATE leads SET escalated_at = $2 WHERE id = $1 AND status = 'new' AND escalated_at IS NULL",
      [leadId, at],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async nextCursor(key: string) {
    const r = await this.pool.query(
      `INSERT INTO assignment_cursors (key, next_value) VALUES ($1, 1)
       ON CONFLICT (key) DO UPDATE SET next_value = assignment_cursors.next_value + 1
       RETURNING next_value - 1 AS value`,
      [key],
    );
    return Number(r.rows[0].value);
  }

  async listLeadsCreatedBetween(clientId: string, from: Date, to: Date) {
    const r = await this.pool.query(
      `SELECT ${LEAD_COLUMNS} FROM leads WHERE client_id = $1 AND created_at >= $2 AND created_at < $3 ORDER BY created_at`,
      [clientId, from, to],
    );
    return r.rows.map(toLead);
  }

  async createMessage(m: Parameters<LeadRepository["createMessage"]>[0]) {
    const r = await this.pool.query(
      `INSERT INTO outbound_messages (client_id, lead_id, recipient_type, to_phone, template_name, status, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [m.clientId, m.leadId, m.recipientType, m.toPhone, m.templateName, m.status, m.error ?? null],
    );
    return toMessage(r.rows[0]);
  }

  async updateMessage(id: string, patch: Parameters<LeadRepository["updateMessage"]>[1]) {
    // Only known columns, never user input, go into the SQL text.
    const columns: Record<string, string> = {
      status: "status",
      attempts: "attempts",
      providerMessageId: "provider_message_id",
      error: "error",
    };
    const sets: string[] = [];
    const values: unknown[] = [id];
    for (const [k, v] of Object.entries(patch)) {
      const col = columns[k];
      if (!col || v === undefined) continue;
      values.push(v);
      sets.push(`${col} = $${values.length}`);
    }
    if (sets.length === 0) return;
    await this.pool.query(`UPDATE outbound_messages SET ${sets.join(", ")}, updated_at = now() WHERE id = $1`, values);
  }

  async getMessage(id: string) {
    const r = await this.pool.query("SELECT * FROM outbound_messages WHERE id = $1", [id]);
    return r.rows[0] ? toMessage(r.rows[0]) : null;
  }

  async countMessagesByStatus(clientId: string, from: Date, to: Date) {
    const r = await this.pool.query(
      `SELECT status, count(*)::int AS n FROM outbound_messages
        WHERE client_id = $1 AND created_at >= $2 AND created_at < $3 GROUP BY status`,
      [clientId, from, to],
    );
    const counts: Record<MessageStatus, number> = { queued: 0, sent: 0, failed: 0, skipped: 0 };
    for (const row of r.rows) counts[row.status as MessageStatus] = row.n;
    return counts;
  }

  async deleteClientData(clientId: string) {
    await this.pool.query("DELETE FROM leads WHERE client_id = $1", [clientId]);
    await this.pool.query("DELETE FROM assignment_cursors WHERE key LIKE $1", [`${clientId}:%`]);
  }
}
