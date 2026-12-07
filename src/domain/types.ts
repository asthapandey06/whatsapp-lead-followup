// Core types shared across the app.

export type LeadSource = string; // "website", or a portal name such as "NestPortal"

export interface LeadInput {
  clientId: string;
  source: LeadSource;
  name: string;
  phoneE164: string;
  email?: string | null;
  propertyRef?: string | null;
  area?: string | null;
  message?: string | null;
  whatsappConsent: boolean;
}

export type LeadStatus = "new" | "contacted";

export interface Lead {
  id: string;
  clientId: string;
  source: string;
  name: string;
  phoneE164: string;
  email: string | null;
  propertyRef: string | null;
  area: string | null;
  message: string | null;
  whatsappConsent: boolean;
  status: LeadStatus;
  assignedAgentId: string | null;
  createdAt: Date;
  contactedAt: Date | null;
  escalatedAt: Date | null;
  duplicateCount: number;
  lastSeenAt: Date;
}

export type RecipientType = "lead" | "agent" | "manager";
export type MessageStatus = "queued" | "sent" | "failed" | "skipped";

export interface OutboundMessage {
  id: string;
  clientId: string;
  leadId: string;
  recipientType: RecipientType;
  toPhone: string;
  templateName: string;
  status: MessageStatus;
  attempts: number;
  providerMessageId: string | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TemplateConfig {
  name: string;
  language: string;
  /** Text with {{1}}, {{2}}... placeholders. Used by the mock client and logs only. */
  preview: string;
}

export interface Agent {
  id: string;
  name: string;
  phone: string;
  email: string;
  areas: string[];
  active: boolean;
}

export interface ClientConfig {
  id: string;
  name: string;
  timezone: string;
  webhookSecretEnv: string;
  officeHours: { days: number[]; open: string; close: string };
  escalationMinutes: number;
  dedupeWindowMinutes: number;
  dailySummaryAt: string;
  assignment: { strategy: "round_robin" | "area" };
  portalSenders: Record<string, string>;
  manager: { name: string; phone: string; email: string };
  agents: Agent[];
  templates: {
    leadAck: TemplateConfig;
    agentAlert: TemplateConfig;
    managerEscalation: TemplateConfig;
  };
}
