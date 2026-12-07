import { Queue, UnrecoverableError, Worker, type ConnectionOptions, type Job } from "bullmq";
import { Redis } from "ioredis";
import { maskPhone } from "../domain/phone.js";
import { log } from "../log/logger.js";
import { SendError } from "../messaging/WhatsAppClient.js";
import type { EscalationService } from "../services/escalationService.js";
import type { MessageService } from "../services/messageService.js";
import type { EscalationJob, JobQueue, SendJob } from "./JobQueue.js";

const QUEUE_SEND = "outbound-whatsapp";
const QUEUE_ESCALATION = "lead-escalation";
const QUEUE_SUMMARY = "daily-summary";

export interface RetryPolicy {
  attempts: number;
  backoffMs: number;
}

export interface SummaryJob {
  clientId: string;
}

/**
 * BullMQ implementation:
 * - outbound-whatsapp: every WhatsApp send. Retries with exponential backoff
 *   (backoffMs, 2x, 4x, ...). When retries run out, the manager gets an email.
 * - lead-escalation: one delayed job per lead (jobId = lead id, so never scheduled twice).
 * - daily-summary: repeatable job per client at its dailySummaryAt time.
 */
export class BullMqJobQueue implements JobQueue {
  private readonly connection: Redis;
  readonly sendQueue: Queue<SendJob>;
  readonly escalationQueue: Queue<EscalationJob>;
  readonly summaryQueue: Queue<SummaryJob>;
  private workers: Worker[] = [];

  constructor(redisUrl: string, private readonly retry: RetryPolicy) {
    // maxRetriesPerRequest: null is required by BullMQ workers.
    this.connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
    const connection = this.connection as unknown as ConnectionOptions;
    this.sendQueue = new Queue<SendJob>(QUEUE_SEND, { connection });
    this.escalationQueue = new Queue<EscalationJob>(QUEUE_ESCALATION, { connection });
    this.summaryQueue = new Queue<SummaryJob>(QUEUE_SUMMARY, { connection });
  }

  async enqueueSend(job: SendJob): Promise<void> {
    await this.sendQueue.add("send", job, {
      jobId: job.messageId,
      attempts: this.retry.attempts,
      backoff: { type: "exponential", delay: this.retry.backoffMs },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }

  async scheduleEscalation(job: EscalationJob, delayMs: number): Promise<void> {
    await this.escalationQueue.add("check", job, {
      jobId: `escalate-${job.leadId}`,
      delay: delayMs,
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    });
  }

  /** Daily summary at HH:MM in the client's timezone. Safe to call on every start. */
  async scheduleDailySummary(clientId: string, hhmm: string, timezone: string): Promise<void> {
    const [h, m] = hhmm.split(":").map(Number);
    await this.summaryQueue.upsertJobScheduler(
      `daily-summary-${clientId}`,
      { pattern: `${m} ${h} * * *`, tz: timezone },
      { name: "summary", data: { clientId } },
    );
  }

  startWorkers(handlers: {
    messages: MessageService;
    escalations: EscalationService;
    sendSummary: (clientId: string) => Promise<void>;
  }): void {
    const connection = this.connection as unknown as ConnectionOptions;

    const sendWorker = new Worker<SendJob>(
      QUEUE_SEND,
      async (job) => {
        const attempt = job.attemptsMade + 1;
        try {
          await handlers.messages.processSend(job.data, attempt);
        } catch (err) {
          if (err instanceof SendError && !err.retryable) throw new UnrecoverableError(err.message);
          throw err;
        }
      },
      { connection, concurrency: 5 },
    );

    sendWorker.on("failed", (job: Job<SendJob> | undefined, err: Error) => {
      if (!job) return;
      const maxAttempts = job.opts.attempts ?? 1;
      const isFinal = err instanceof UnrecoverableError || err.name === "UnrecoverableError" || job.attemptsMade >= maxAttempts;
      if (isFinal) {
        handlers.messages
          .handleFinalFailure(job.data, job.attemptsMade, err.message)
          .catch((e) => log("ERROR", `Final-failure handler crashed: ${(e as Error).message}`));
      } else {
        const nextDelay = this.retry.backoffMs * 2 ** (job.attemptsMade - 1);
        log("RETRY", `WhatsApp to ${job.data.recipientLabel ?? maskPhone(job.data.to)} failed (attempt ${job.attemptsMade}/${maxAttempts}: ${err.message}); retrying in ${Math.round(nextDelay / 1000)}s`);
      }
    });

    const escalationWorker = new Worker<EscalationJob>(
      QUEUE_ESCALATION,
      async (job) => {
        await handlers.escalations.check(job.data.leadId);
      },
      { connection, concurrency: 5 },
    );
    escalationWorker.on("failed", (job, err) => log("ERROR", `Escalation check for lead ${job?.data.leadId} failed: ${err.message}`));

    const summaryWorker = new Worker<SummaryJob>(
      QUEUE_SUMMARY,
      async (job) => {
        await handlers.sendSummary(job.data.clientId);
      },
      { connection },
    );
    summaryWorker.on("failed", (job, err) => log("ERROR", `Daily summary for ${job?.data.clientId} failed: ${err.message}`));

    this.workers = [sendWorker, escalationWorker, summaryWorker];
  }

  /** Demo helper: drop all pending jobs so an earlier run can't fire into this one. */
  async clearAll(): Promise<void> {
    for (const q of [this.sendQueue, this.escalationQueue] as Queue[]) {
      await q.obliterate({ force: true });
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.close()));
    await Promise.all([this.sendQueue.close(), this.escalationQueue.close(), this.summaryQueue.close()]);
    await this.connection.quit();
  }
}
