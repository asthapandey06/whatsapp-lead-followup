import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signed "Mark as contacted" tokens.
 * Format: <expiryUnixSeconds>.<base64url HMAC-SHA256 of "leadId.expiry">
 * The lead id is in the URL path, so the token only proves "this link was issued by us
 * for this lead and hasn't expired". No login needed for the agent: one tap from WhatsApp.
 */
const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;

function sign(secret: string, leadId: string, expiry: number): string {
  return createHmac("sha256", secret).update(`${leadId}.${expiry}`).digest("base64url");
}

export function createContactedToken(
  secret: string,
  leadId: string,
  now: Date = new Date(),
  ttlSeconds = DEFAULT_TTL_SECONDS,
): string {
  const expiry = Math.floor(now.getTime() / 1000) + ttlSeconds;
  return `${expiry}.${sign(secret, leadId, expiry)}`;
}

export type TokenCheck = "ok" | "invalid" | "expired";

export function verifyContactedToken(
  secret: string,
  leadId: string,
  token: string,
  now: Date = new Date(),
): TokenCheck {
  const [expiryStr, sig] = token.split(".");
  if (!expiryStr || !sig || !/^\d+$/.test(expiryStr)) return "invalid";
  const expiry = Number(expiryStr);
  const expected = Buffer.from(sign(secret, leadId, expiry));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "invalid";
  if (Math.floor(now.getTime() / 1000) > expiry) return "expired";
  return "ok";
}
