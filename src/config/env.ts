import "dotenv/config";
import { z } from "zod";

const csv = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []));

const optionalNumber = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== "" ? Number(v) : undefined))
  .pipe(z.number().positive().optional());

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().default("postgres://leads:leads_local_only@localhost:5433/leads"),
  REDIS_URL: z.string().default("redis://localhost:6380"),
  LINK_SIGNING_SECRET: z.string().min(16, "LINK_SIGNING_SECRET must be at least 16 characters"),
  CLIENTS_CONFIG_PATH: z.string().default("config/clients.json"),
  CSV_LOG_PATH: z.string().default("data/leads-log.csv"),
  ESCALATION_DELAY_SECONDS: optionalNumber,
  SEND_MAX_ATTEMPTS: z.coerce.number().int().min(1).default(5),
  SEND_BACKOFF_MS: z.coerce.number().int().min(100).default(2000),
  MOCK_FLAKY_NUMBERS: csv,
  MOCK_FAILING_NUMBERS: csv,
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_API_VERSION: z.string().default("v21.0"),
  GOOGLE_SHEETS_SPREADSHEET_ID: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

export function loadEnv(overrides: Record<string, string | undefined> = {}): Env {
  const parsed = schema.safeParse({ ...process.env, ...overrides });
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid environment (see .env.example):\n${lines}`);
  }
  return parsed.data;
}
