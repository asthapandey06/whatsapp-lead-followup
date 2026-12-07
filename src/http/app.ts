import { timingSafeEqual } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { EmailParseError, parsePortalEmail } from "../capture/emailParser.js";
import { formLeadSchema } from "../capture/formSchema.js";
import type { ClientConfig } from "../domain/types.js";
import { log } from "../log/logger.js";
import type { Deps } from "../services/deps.js";
import type { LeadService } from "../services/leadService.js";
import type { SummaryService } from "../services/summaryService.js";

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

function page(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem;text-align:center;color:#1f2933}
h1{font-size:1.4rem}p{color:#52606d}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></body></html>`;
}

export function createApp(deps: Deps, services: { leads: LeadService; summary: SummaryService }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));
  app.use(express.urlencoded({ extended: false, limit: "100kb" }));
  app.use(express.text({ type: ["text/plain", "message/rfc822"], limit: "2mb" }));

  /** Each client's webhooks must send its secret in X-Webhook-Secret. */
  function authenticateClient(req: Request, res: Response): ClientConfig | null {
    const clientId = String(req.query.clientId ?? req.body?.client_id ?? "");
    const client = deps.clients.get(clientId);
    const expected = client ? deps.clients.webhookSecret(client) : undefined;
    const given = req.header("x-webhook-secret") ?? "";
    // Same response for "unknown client" and "wrong secret": don't reveal which clients exist.
    if (!client || !expected || !safeEqual(given, expected)) {
      res.status(401).json({ error: "unauthorized" });
      return null;
    }
    return client;
  }

  app.get("/health", (_req, res) => {
    res.json({ ok: true, whatsapp: deps.whatsapp.kind });
  });

  // 1a. Website form webhook
  app.post("/leads/form", async (req, res) => {
    const client = authenticateClient(req, res);
    if (!client) return;
    const parsed = formLeadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(422).json({ error: "invalid_lead", issues: parsed.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })) });
      return;
    }
    const f = parsed.data;
    const result = await services.leads.intake({
      clientId: client.id,
      source: f.source ?? "website",
      name: f.name,
      phoneE164: f.phone,
      email: f.email,
      propertyRef: f.property_ref,
      area: f.area,
      message: f.message,
      whatsappConsent: f.whatsapp_consent,
    });
    res.status(result.duplicate ? 200 : 201).json({ leadId: result.lead.id, duplicate: result.duplicate, assignedTo: result.agent?.name ?? null });
  });

  // 1b. Portal enquiry email (raw .eml), e.g. from an inbound-email service or mailbox poller
  app.post("/leads/email", async (req, res) => {
    const client = authenticateClient(req, res);
    if (!client) return;
    if (typeof req.body !== "string" || !req.body.trim()) {
      res.status(400).json({ error: "send the raw email as text/plain or message/rfc822" });
      return;
    }
    try {
      const p = await parsePortalEmail(req.body, client.portalSenders);
      const result = await services.leads.intake({
        clientId: client.id,
        source: p.source,
        name: p.name,
        phoneE164: p.phoneE164,
        email: p.email,
        propertyRef: p.propertyRef,
        area: p.area,
        message: p.message,
        whatsappConsent: p.whatsappConsent,
      });
      res.status(result.duplicate ? 200 : 201).json({ leadId: result.lead.id, duplicate: result.duplicate, source: p.source, assignedTo: result.agent?.name ?? null });
    } catch (err) {
      if (err instanceof EmailParseError) {
        res.status(422).json({ error: "unparseable_email", message: err.message });
        return;
      }
      throw err;
    }
  });

  // 3. Agent taps "Mark as contacted"
  app.get("/leads/:id/contacted", async (req, res) => {
    const id = req.params.id;
    const token = String(req.query.token ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      res.status(404).type("html").send(page("Link not valid", "This link is not valid."));
      return;
    }
    const r = await services.leads.markContacted(id, token);
    if (r.result === "invalid") {
      res.status(403).type("html").send(page("Link not valid", "This link is not valid. Please use the link from your latest WhatsApp alert."));
    } else if (r.result === "expired") {
      res.status(410).type("html").send(page("Link expired", "This link has expired. Please update the lead in your CRM."));
    } else if (r.result === "not_found" || !r.lead) {
      res.status(404).type("html").send(page("Lead not found", "This lead no longer exists."));
    } else {
      res
        .type("html")
        .send(page(r.alreadyContacted ? "Already marked as contacted" : "Marked as contacted ✔", `${r.lead.name}: thanks! Your manager won't be alerted for this lead.`));
    }
  });

  // 5. Daily summary
  app.get("/summary", async (req, res) => {
    const client = authenticateClient(req, res);
    if (!client) return;
    const date = typeof req.query.date === "string" ? req.query.date : undefined;
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: "date must be YYYY-MM-DD" });
      return;
    }
    res.json(await services.summary.daily(client.id, date));
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "not_found" });
  });

  // Last-resort error handler: log details, return a generic message (no stack traces to callers).
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    log("ERROR", `Unhandled request error: ${err.message}`);
    if ((err as { type?: string }).type === "entity.parse.failed") {
      res.status(400).json({ error: "invalid_body" });
      return;
    }
    res.status(500).json({ error: "internal_error" });
  });

  return app;
}
