import { ClientRegistry } from "./config/clients.js";
import type { Env } from "./config/env.js";
import { createPool, migrate } from "./db/pool.js";
import { createApp } from "./http/app.js";
import { CsvLeadLogSink, GoogleSheetsLeadLogSink, type LeadLogSink, MultiLeadLogSink } from "./log/LeadLogSink.js";
import { log } from "./log/logger.js";
import { CloudApiWhatsAppClient } from "./messaging/cloudApiWhatsAppClient.js";
import { ConsoleEmailNotifier } from "./messaging/emailNotifier.js";
import { MockWhatsAppClient } from "./messaging/mockWhatsAppClient.js";
import type { WhatsAppClient } from "./messaging/WhatsAppClient.js";
import { BullMqJobQueue } from "./queue/bullmqJobQueue.js";
import { PgLeadRepository } from "./repo/pgLeadRepository.js";
import type { Deps } from "./services/deps.js";
import { EscalationService } from "./services/escalationService.js";
import { LeadService } from "./services/leadService.js";
import { MessageService } from "./services/messageService.js";
import { SummaryService } from "./services/summaryService.js";

/** Picks the real Cloud API client only when both credentials are present. */
export function createWhatsAppClient(env: Env): WhatsAppClient {
  if (env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID) {
    return new CloudApiWhatsAppClient({
      accessToken: env.WHATSAPP_ACCESS_TOKEN,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
      apiVersion: env.WHATSAPP_API_VERSION,
    });
  }
  return new MockWhatsAppClient({ flakyNumbers: env.MOCK_FLAKY_NUMBERS, failingNumbers: env.MOCK_FAILING_NUMBERS, latencyMs: 150 });
}

/**
 * Wires Postgres, Redis/BullMQ, services and the HTTP app together.
 * `beforeWorkers` runs before any queue worker starts (the demo uses it to wipe leftovers
 * from a previous run, so an old delayed job can't fire mid-reset).
 */
export async function buildContainer(
  env: Env,
  opts: { beforeWorkers?: (c: { queue: BullMqJobQueue; repo: PgLeadRepository }) => Promise<void> } = {},
) {
  const clients = ClientRegistry.fromFile(env.CLIENTS_CONFIG_PATH);
  for (const c of clients.all()) {
    if (!clients.webhookSecret(c)) throw new Error(`Env var ${c.webhookSecretEnv} (webhook secret for client ${c.id}) is not set`);
  }

  const pool = createPool(env.DATABASE_URL);
  await migrate(pool);
  const repo = new PgLeadRepository(pool);
  const queue = new BullMqJobQueue(env.REDIS_URL, { attempts: env.SEND_MAX_ATTEMPTS, backoffMs: env.SEND_BACKOFF_MS });

  const sinks: LeadLogSink[] = [new CsvLeadLogSink(env.CSV_LOG_PATH)];
  if (env.GOOGLE_SHEETS_SPREADSHEET_ID) sinks.push(new GoogleSheetsLeadLogSink(env.GOOGLE_SHEETS_SPREADSHEET_ID));

  const deps: Deps = {
    repo,
    clients,
    queue,
    whatsapp: createWhatsAppClient(env),
    email: new ConsoleEmailNotifier(),
    leadLog: new MultiLeadLogSink(sinks),
    now: () => new Date(),
    settings: {
      publicBaseUrl: env.PUBLIC_BASE_URL.replace(/\/$/, ""),
      linkSigningSecret: env.LINK_SIGNING_SECRET,
      escalationDelaySecondsOverride: env.ESCALATION_DELAY_SECONDS,
    },
  };

  const leads = new LeadService(deps);
  const summary = new SummaryService(deps);
  const messages = new MessageService(deps);
  const escalations = new EscalationService(deps);

  const sendSummary = async (clientId: string) => {
    const client = clients.get(clientId);
    if (!client) return;
    const s = await summary.daily(clientId);
    await deps.email.send({ to: client.manager.email, subject: `Lead summary ${s.date}`, body: SummaryService.toText(s, client.name) });
  };

  if (opts.beforeWorkers) await opts.beforeWorkers({ queue, repo });
  queue.startWorkers({ messages, escalations, sendSummary });
  for (const c of clients.all()) await queue.scheduleDailySummary(c.id, c.dailySummaryAt, c.timezone);

  const app = createApp(deps, { leads, summary });
  log("INFO", `WhatsApp client: ${deps.whatsapp.kind === "mock" ? "MOCK (console only, nothing is really sent)" : "Meta Cloud API (LIVE)"}`);

  return {
    app,
    deps,
    repo,
    queue,
    services: { leads, summary, messages, escalations },
    async close() {
      await queue.close();
      await pool.end();
    },
  };
}
