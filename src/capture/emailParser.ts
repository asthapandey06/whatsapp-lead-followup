import { simpleParser } from "mailparser";
import { normalizePhone } from "../domain/phone.js";

/**
 * Turns a raw portal enquiry email (RFC 822 / .eml) into lead fields.
 *
 * Portals send "Label: value" lines, either as plain text or as an HTML table.
 * Instead of one parser per portal, we look for known labels (several spellings each),
 * which survives small layout changes. A new portal usually only needs new label aliases.
 */
export interface ParsedEmailLead {
  name: string;
  phoneE164: string;
  email: string | null;
  propertyRef: string | null;
  area: string | null;
  message: string | null;
  source: string;
  whatsappConsent: boolean;
  senderAddress: string | null;
}

export class EmailParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailParseError";
  }
}

const LABELS: Record<keyof Omit<ParsedEmailLead, "phoneE164" | "source" | "whatsappConsent" | "senderAddress"> | "phone" | "consent", string[]> = {
  name: ["name", "full name", "customer name", "client name", "enquirer"],
  phone: ["phone", "mobile", "phone number", "mobile number", "contact number", "tel"],
  email: ["email", "e-mail", "email address"],
  propertyRef: ["property reference", "property ref", "reference", "ref", "listing ref", "listing reference", "listing id"],
  area: ["area", "location", "community"],
  message: ["message", "comments", "enquiry", "inquiry"],
  consent: ["whatsapp consent", "contact via whatsapp", "whatsapp opt-in", "whatsapp"],
};

/** Very small HTML -> "Label: value" lines converter, good enough for enquiry tables. */
export function htmlToLines(html: string): string {
  return html
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, "")
    .replace(/<\/t[dh]>\s*<t[dh][^>]*>/gi, ": ")
    .replace(/<br\s*\/?>|<\/(tr|p|div|li|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, " ")
    .replace(/:\s*:/g, ":");
}

function extractFields(text: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = /^([A-Za-z][A-Za-z .\-/]{0,40}?)\s*[:\-–]\s+(.+)$/.exec(line) ?? /^([A-Za-z][A-Za-z .\-/]{0,40}?):(.+)$/.exec(line);
    if (!m) continue;
    const label = m[1]!.trim().toLowerCase();
    const value = m[2]!.trim();
    if (value && !fields.has(label)) fields.set(label, value);
  }
  return fields;
}

function pick(fields: Map<string, string>, aliases: string[]): string | null {
  for (const a of aliases) {
    const v = fields.get(a);
    if (v) return v;
  }
  return null;
}

function isYes(v: string | null): boolean {
  return !!v && /^(yes|y|true|opted in|agreed|1)\b/i.test(v.trim());
}

/** Parse the already-extracted body text. Exported for unit tests. */
export function extractLeadFromText(text: string, source: string, senderAddress: string | null = null): ParsedEmailLead {
  const fields = extractFields(text);

  const name = pick(fields, LABELS.name);
  const rawPhone = pick(fields, LABELS.phone);
  if (!name) throw new EmailParseError("Could not find the lead's name in the email");
  if (!rawPhone) throw new EmailParseError("Could not find a phone number in the email");
  const phoneE164 = normalizePhone(rawPhone);
  if (!phoneE164) throw new EmailParseError(`Phone number "${rawPhone}" is not valid`);

  const email = pick(fields, LABELS.email);
  return {
    name,
    phoneE164,
    email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : null,
    propertyRef: pick(fields, LABELS.propertyRef),
    area: pick(fields, LABELS.area),
    message: pick(fields, LABELS.message),
    source,
    whatsappConsent: isYes(pick(fields, LABELS.consent)),
    senderAddress,
  };
}

/**
 * Parse a raw .eml. `portalSenders` maps sender address -> portal name (from client config).
 * Unknown senders get their domain as the source, e.g. "portal.example".
 */
export async function parsePortalEmail(raw: string | Buffer, portalSenders: Record<string, string> = {}): Promise<ParsedEmailLead> {
  const mail = await simpleParser(raw);
  const sender = mail.from?.value[0]?.address?.toLowerCase() ?? null;
  const senders = Object.fromEntries(Object.entries(portalSenders).map(([k, v]) => [k.toLowerCase(), v]));
  const source = (sender && senders[sender]) || (sender ? sender.split("@")[1] ?? "email" : "email");

  // Prefer our own HTML conversion when there is HTML: it keeps table cells as "Label: value".
  // (mailparser's generated text flattens tables and loses the label/value split.)
  const text = typeof mail.html === "string" && mail.html.trim() ? htmlToLines(mail.html) : (mail.text ?? "");
  if (!text.trim()) throw new EmailParseError("Email has no readable body");
  return extractLeadFromText(text, source, sender);
}
