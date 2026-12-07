import { ClientRegistry } from "../src/config/clients.js";
import { MemoryLeadLogSink } from "../src/log/LeadLogSink.js";
import { setQuiet } from "../src/log/logger.js";
import { ConsoleEmailNotifier } from "../src/messaging/emailNotifier.js";
import { MockWhatsAppClient } from "../src/messaging/mockWhatsAppClient.js";
import { RecordingJobQueue } from "../src/queue/JobQueue.js";
import { MemoryLeadRepository } from "../src/repo/memoryLeadRepository.js";
import type { Deps } from "../src/services/deps.js";

setQuiet(true);
process.env.DEMO_WEBHOOK_SECRET = "test-secret";

export const CLIENT_ID = "demo-palm-crescent";

/** Test wiring: in-memory repo, recording queue, mock WhatsApp, controllable clock. */
export function makeDeps(opts: { now?: Date; overrideSeconds?: number; failingNumbers?: string[] } = {}) {
  let now = opts.now ?? new Date("2026-12-02T08:00:00Z"); // 12:00 Dubai, a Wednesday
  const repo = new MemoryLeadRepository();
  const queue = new RecordingJobQueue();
  const whatsapp = new MockWhatsAppClient({ failingNumbers: opts.failingNumbers });
  const email = new ConsoleEmailNotifier();
  const leadLog = new MemoryLeadLogSink();
  const deps: Deps = {
    repo,
    clients: ClientRegistry.fromFile("config/clients.json"),
    queue,
    whatsapp,
    email,
    leadLog,
    now: () => now,
    settings: {
      publicBaseUrl: "http://localhost:3000",
      linkSigningSecret: "test-signing-secret-1234567890",
      escalationDelaySecondsOverride: opts.overrideSeconds,
    },
  };
  return {
    deps,
    repo,
    queue,
    whatsapp,
    email,
    leadLog,
    advance(ms: number) {
      now = new Date(now.getTime() + ms);
    },
    setNow(d: Date) {
      now = d;
    },
  };
}

export const leadInput = (over: Partial<Parameters<MemoryLeadRepository["createOrDedupe"]>[0]> = {}) => ({
  clientId: CLIENT_ID,
  source: "website",
  name: "Sara Al Mansoori",
  phoneE164: "+971500000101",
  email: "sara.m@buyer.example",
  propertyRef: "PCR-1042",
  area: "Downtown",
  message: null,
  whatsappConsent: true,
  ...over,
});
