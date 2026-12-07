-- Schema for the WhatsApp lead follow-up demo.
-- Idempotent: safe to run on every start. For a real client, move to numbered migrations.

CREATE TABLE IF NOT EXISTS leads (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id         text        NOT NULL,
  source            text        NOT NULL,
  name              text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  phone_e164        text        NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  email             text,
  property_ref      text,
  area              text,
  message           text,
  whatsapp_consent  boolean     NOT NULL DEFAULT false,
  status            text        NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted')),
  assigned_agent_id text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  contacted_at      timestamptz,
  escalated_at      timestamptz,
  duplicate_count   integer     NOT NULL DEFAULT 0 CHECK (duplicate_count >= 0),
  last_seen_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'contacted' OR contacted_at IS NOT NULL)
);

-- Dedupe lookup: "same client + same phone, newest first".
CREATE INDEX IF NOT EXISTS leads_client_phone_created_idx ON leads (client_id, phone_e164, created_at DESC);
-- Daily summary: "this client's leads created between X and Y".
CREATE INDEX IF NOT EXISTS leads_client_created_idx ON leads (client_id, created_at);

CREATE TABLE IF NOT EXISTS outbound_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id           text        NOT NULL,
  lead_id             uuid        NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  recipient_type      text        NOT NULL CHECK (recipient_type IN ('lead', 'agent', 'manager')),
  to_phone            text        NOT NULL,
  template_name       text        NOT NULL,
  status              text        NOT NULL CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  attempts            integer     NOT NULL DEFAULT 0,
  provider_message_id text,
  error               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS outbound_messages_lead_idx ON outbound_messages (lead_id);
CREATE INDEX IF NOT EXISTS outbound_messages_client_created_idx ON outbound_messages (client_id, created_at);

-- Round-robin counters, one row per (client, pool) key.
CREATE TABLE IF NOT EXISTS assignment_cursors (
  key        text PRIMARY KEY,
  next_value bigint NOT NULL DEFAULT 0
);
