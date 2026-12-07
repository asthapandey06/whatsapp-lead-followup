import { readFileSync } from "node:fs";
import { z } from "zod";
import { normalizePhone } from "../domain/phone.js";
import type { ClientConfig } from "../domain/types.js";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM (24h)");
const e164 = z.string().refine((v) => normalizePhone(v) === v, "must be a valid E.164 number, e.g. +971501234567");

const templateSchema = z.object({
  name: z.string().min(1),
  language: z.string().min(2),
  preview: z.string().min(1),
});

const clientSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  timezone: z.string().min(1),
  webhookSecretEnv: z.string().min(1),
  officeHours: z.object({
    days: z.array(z.number().int().min(0).max(6)),
    open: hhmm,
    close: hhmm,
  }),
  escalationMinutes: z.number().positive(),
  dedupeWindowMinutes: z.number().int().nonnegative(),
  dailySummaryAt: hhmm,
  assignment: z.object({ strategy: z.enum(["round_robin", "area"]) }),
  portalSenders: z.record(z.string()).default({}),
  manager: z.object({ name: z.string(), phone: e164, email: z.string().email() }),
  agents: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        phone: e164,
        email: z.string().email(),
        areas: z.array(z.string()).default([]),
        active: z.boolean().default(true),
      }),
    )
    .min(1),
  templates: z.object({
    leadAck: templateSchema,
    agentAlert: templateSchema,
    managerEscalation: templateSchema,
  }),
});

const fileSchema = z.object({ clients: z.array(clientSchema).min(1) });

export class ClientRegistry {
  private readonly byId: Map<string, ClientConfig>;

  constructor(clients: ClientConfig[]) {
    this.byId = new Map(clients.map((c) => [c.id, c]));
    if (this.byId.size !== clients.length) throw new Error("Duplicate client id in config");
  }

  static fromFile(path: string): ClientRegistry {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    const parsed = fileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`Invalid client config in ${path}:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
    }
    return new ClientRegistry(parsed.data.clients);
  }

  get(id: string): ClientConfig | undefined {
    return this.byId.get(id);
  }

  all(): ClientConfig[] {
    return [...this.byId.values()];
  }

  /** Webhook secret for a client, read from the env var the config names. */
  webhookSecret(client: ClientConfig): string | undefined {
    return process.env[client.webhookSecretEnv] || undefined;
  }
}
