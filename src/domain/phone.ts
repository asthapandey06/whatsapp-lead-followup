import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";

/**
 * Normalise any reasonable phone format to E.164 (+971501234567).
 * "050 123 4567", "00971 50 123 4567", "+971-50-123-4567" all give the same result,
 * which is what makes de-duplication work across forms and portals.
 * Returns null when the number is not valid.
 */
export function normalizePhone(raw: string, defaultCountry: CountryCode = "AE"): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  // "00" international prefix -> "+"
  if (/^00\d/.test(cleaned.replace(/[\s\-().]/g, ""))) {
    cleaned = "+" + cleaned.replace(/[\s\-().]/g, "").slice(2);
  }
  const parsed = parsePhoneNumberFromString(cleaned, defaultCountry);
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number; // E.164
}

/** For logs: +971500000101 -> +97150*****01 */
export function maskPhone(e164: string): string {
  if (e164.length < 8) return e164;
  return e164.slice(0, 6) + "*".repeat(e164.length - 8) + e164.slice(-2);
}
