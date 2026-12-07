import type { RecipientType, TemplateConfig } from "../domain/types.js";

export interface SendJob {
  messageId: string;
  clientId: string;
  leadId: string;
  recipientType: RecipientType;
  to: string;
  template: TemplateConfig;
  params: string[];
  /** For logs only, e.g. "agent Lena Varga". */
  recipientLabel?: string;
}

export interface EscalationJob {
  clientId: string;
  leadId: string;
}

/**
 * Background work. Production: BullMQ on Redis (survives restarts, retries with backoff).
 * Tests: RecordingJobQueue, which just remembers what was queued.
 */
export interface JobQueue {
  enqueueSend(job: SendJob): Promise<void>;
  /** Run the escalation check for this lead after `delayMs`. Scheduling twice for one lead is a no-op. */
  scheduleEscalation(job: EscalationJob, delayMs: number): Promise<void>;
}

export class RecordingJobQueue implements JobQueue {
  readonly sends: SendJob[] = [];
  readonly escalations: { job: EscalationJob; delayMs: number }[] = [];

  async enqueueSend(job: SendJob): Promise<void> {
    this.sends.push(job);
  }

  async scheduleEscalation(job: EscalationJob, delayMs: number): Promise<void> {
    if (this.escalations.some((e) => e.job.leadId === job.leadId)) return;
    this.escalations.push({ job, delayMs });
  }
}
