import { randomUUID } from "node:crypto";
import { maskPhone } from "../domain/phone.js";
import { renderTemplate } from "../domain/template.js";
import { demoBus, type WhatsAppEvent } from "../log/events.js";
import { color, log } from "../log/logger.js";
import { SendError, type SendTemplateRequest, type WhatsAppClient } from "./WhatsAppClient.js";

/**
 * Pretends to be WhatsApp: prints the message that would be sent.
 * - Numbers in `flakyNumbers` fail on their first attempt (to show retries).
 * - Numbers in `failingNumbers` always fail (to show the final-failure alert).
 */
export class MockWhatsAppClient implements WhatsAppClient {
  readonly kind = "mock" as const;
  readonly sent: SendTemplateRequest[] = [];
  private attemptsByMessage = new Map<string, number>();

  constructor(
    private readonly opts: { flakyNumbers?: string[]; failingNumbers?: string[]; latencyMs?: number } = {},
  ) {}

  async sendTemplate(req: SendTemplateRequest) {
    const attempt = (this.attemptsByMessage.get(req.messageId) ?? 0) + 1;
    this.attemptsByMessage.set(req.messageId, attempt);
    if (this.opts.latencyMs) await new Promise((r) => setTimeout(r, this.opts.latencyMs));

    if (this.opts.failingNumbers?.includes(req.to)) {
      throw new SendError("Simulated: WhatsApp API unavailable (503)", true, 503);
    }
    if (this.opts.flakyNumbers?.includes(req.to) && attempt === 1) {
      throw new SendError("Simulated: temporary network error", true);
    }

    this.sent.push(req);
    const [recipientType = "", ...nameParts] = (req.recipientLabel ?? "").split(" ");
    demoBus.emit("whatsapp", {
      at: Date.now(),
      recipientType,
      recipientName: nameParts.join(" "),
      to: req.to,
      template: req.template.name,
      text: renderTemplate(req.template.preview, req.params),
    } satisfies WhatsAppEvent);
    log(
      "WHATSAPP",
      `→ ${req.recipientLabel ? `${color.bold(req.recipientLabel)} ` : ""}(${maskPhone(req.to)})  ${color.dim(`[template: ${req.template.name}]`)}`,
      `"${renderTemplate(req.template.preview, req.params)}"`,
    );
    return { providerMessageId: `mock.${randomUUID()}` };
  }
}
