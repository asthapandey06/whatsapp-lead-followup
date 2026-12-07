import { maskPhone } from "../domain/phone.js";
import type { ClientConfig, Lead, RecipientType, TemplateConfig } from "../domain/types.js";
import { log } from "../log/logger.js";
import { SendError } from "../messaging/WhatsAppClient.js";
import type { SendJob } from "../queue/JobQueue.js";
import type { Deps } from "./deps.js";

export class MessageService {
  constructor(private readonly deps: Deps) {}

  /** Record the message as "queued", then hand it to the background queue. */
  async queueTemplate(args: {
    client: ClientConfig;
    lead: Lead;
    recipientType: RecipientType;
    to: string;
    template: TemplateConfig;
    params: string[];
    recipientName: string;
  }): Promise<string> {
    const msg = await this.deps.repo.createMessage({
      clientId: args.client.id,
      leadId: args.lead.id,
      recipientType: args.recipientType,
      toPhone: args.to,
      templateName: args.template.name,
      status: "queued",
    });
    await this.deps.queue.enqueueSend({
      messageId: msg.id,
      clientId: args.client.id,
      leadId: args.lead.id,
      recipientType: args.recipientType,
      to: args.to,
      template: args.template,
      params: args.params,
      recipientLabel: `${args.recipientType} ${args.recipientName}`,
    });
    return msg.id;
  }

  /**
   * Called by the queue worker for each attempt. Throws on failure so the queue retries.
   * Throws a non-retryable SendError for permanent failures (the worker stops retrying).
   */
  async processSend(job: SendJob, attempt: number): Promise<void> {
    const existing = await this.deps.repo.getMessage(job.messageId);
    if (existing?.status === "sent") return; // already delivered (e.g. worker crashed after sending)

    try {
      const result = await this.deps.whatsapp.sendTemplate({
        messageId: job.messageId,
        to: job.to,
        template: job.template,
        params: job.params,
        recipientLabel: job.recipientLabel,
      });
      await this.deps.repo.updateMessage(job.messageId, { status: "sent", attempts: attempt, providerMessageId: result.providerMessageId, error: null });
      await this.deps.leadLog.record({
        at: this.deps.now(),
        clientId: job.clientId,
        leadId: job.leadId,
        event: "message_sent",
        phone: job.to,
        detail: `${job.recipientType}: ${job.template.name}`,
      });
    } catch (err) {
      const e = err instanceof SendError ? err : new SendError((err as Error).message, true);
      await this.deps.repo.updateMessage(job.messageId, { attempts: attempt, error: e.message });
      throw e;
    }
  }

  /** Called once when a send has used up its retries (or failed permanently). Alerts the manager by email. */
  async handleFinalFailure(job: SendJob, attempts: number, error: string): Promise<void> {
    await this.deps.repo.updateMessage(job.messageId, { status: "failed", attempts, error });
    log("FAILED", `WhatsApp to ${job.recipientLabel ?? job.recipientType} (${maskPhone(job.to)}) failed after ${attempts} attempt(s): ${error}`);

    await this.deps.leadLog.record({
      at: this.deps.now(),
      clientId: job.clientId,
      leadId: job.leadId,
      event: "message_failed",
      phone: job.to,
      detail: `${job.recipientType}: ${job.template.name} after ${attempts} attempts: ${error}`,
    });

    const client = this.deps.clients.get(job.clientId);
    if (!client) return;
    const lead = await this.deps.repo.getById(job.leadId);
    await this.deps.email.send({
      to: client.manager.email,
      subject: `WhatsApp message failed: ${lead?.name ?? job.leadId}`,
      body: [
        `A WhatsApp ${job.recipientType} message could not be delivered after ${attempts} attempts.`,
        `Lead: ${lead?.name ?? "?"} (${lead?.phoneE164 ?? "?"})`,
        `Template: ${job.template.name}`,
        `Error: ${error}`,
        `Please follow up with this lead by phone.`,
      ].join("\n"),
    });
  }
}
