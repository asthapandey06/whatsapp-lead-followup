import type { TemplateConfig } from "../domain/types.js";

export interface SendTemplateRequest {
  /** Our outbound_messages id. Lets a client make sends idempotent. */
  messageId: string;
  /** E.164, e.g. +971501234567 */
  to: string;
  template: TemplateConfig;
  /** Body parameters in order: {{1}}, {{2}}, ... */
  params: string[];
  /** Human label for logs, e.g. "agent Lena Varga". Never sent to WhatsApp. */
  recipientLabel?: string;
}

export interface SendResult {
  providerMessageId: string;
}

/** Thrown by clients. `retryable` decides whether the queue tries again. */
export class SendError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "SendError";
  }
}

/**
 * The one thing the rest of the app knows about WhatsApp.
 * - MockWhatsAppClient: prints to the console (default; no Meta account needed)
 * - CloudApiWhatsAppClient: real Meta WhatsApp Cloud API (only when env vars are set)
 */
export interface WhatsAppClient {
  readonly kind: "mock" | "cloud-api";
  sendTemplate(req: SendTemplateRequest): Promise<SendResult>;
}
