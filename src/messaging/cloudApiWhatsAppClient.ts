import { SendError, type SendTemplateRequest, type SendResult, type WhatsAppClient } from "./WhatsAppClient.js";

/**
 * Real Meta WhatsApp Cloud API client (template messages only).
 * Docs: https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-message-templates
 *
 * Only used when WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID are set.
 * Business-initiated messages must use a template that Meta has approved in the client's
 * WhatsApp Business Account, with the same name, language and number of parameters.
 */
export class CloudApiWhatsAppClient implements WhatsAppClient {
  readonly kind = "cloud-api" as const;

  constructor(
    private readonly cfg: { accessToken: string; phoneNumberId: string; apiVersion: string; timeoutMs?: number },
  ) {}

  async sendTemplate(req: SendTemplateRequest): Promise<SendResult> {
    const url = `https://graph.facebook.com/${this.cfg.apiVersion}/${encodeURIComponent(this.cfg.phoneNumberId)}/messages`;
    const body = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: req.to.replace(/^\+/, ""),
      type: "template",
      template: {
        name: req.template.name,
        language: { code: req.template.language },
        components: req.params.length
          ? [{ type: "body", parameters: req.params.map((text) => ({ type: "text", text })) }]
          : [],
      },
    };

    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.cfg.accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
      });
    } catch (err) {
      // Network error or timeout: worth retrying.
      throw new SendError(`WhatsApp request failed: ${(err as Error).message}`, true);
    }

    const json = (await res.json().catch(() => ({}))) as {
      messages?: { id: string }[];
      error?: { message?: string; code?: number };
    };

    if (res.ok && json.messages?.[0]?.id) return { providerMessageId: json.messages[0].id };

    // 429 (rate limit) and 5xx are temporary. Other 4xx (bad template, invalid number,
    // expired token) won't fix themselves, so retrying would only spam the API.
    const retryable = res.status === 429 || res.status >= 500;
    const detail = json.error ? `${json.error.code ?? ""} ${json.error.message ?? ""}`.trim() : res.statusText;
    throw new SendError(`WhatsApp API ${res.status}: ${detail}`, retryable, res.status);
  }
}
