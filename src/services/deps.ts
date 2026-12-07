import type { ClientRegistry } from "../config/clients.js";
import type { LeadLogSink } from "../log/LeadLogSink.js";
import type { EmailNotifier } from "../messaging/emailNotifier.js";
import type { WhatsAppClient } from "../messaging/WhatsAppClient.js";
import type { JobQueue } from "../queue/JobQueue.js";
import type { LeadRepository } from "../repo/LeadRepository.js";

/** Everything the services need, passed in (so tests can swap in fakes). */
export interface Deps {
  repo: LeadRepository;
  clients: ClientRegistry;
  queue: JobQueue;
  whatsapp: WhatsAppClient;
  email: EmailNotifier;
  leadLog: LeadLogSink;
  now: () => Date;
  settings: {
    publicBaseUrl: string;
    linkSigningSecret: string;
    /** Demo override: escalate after N seconds regardless of config/office hours. */
    escalationDelaySecondsOverride?: number;
  };
}
