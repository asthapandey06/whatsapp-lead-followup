import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EmailParseError, extractLeadFromText, parsePortalEmail } from "../src/capture/emailParser.js";
import { formLeadSchema } from "../src/capture/formSchema.js";
import { normalizePhone } from "../src/domain/phone.js";

const senders = { "leads@nestportal.example": "NestPortal", "enquiries@desertkeys.example": "DesertKeys" };
const fixture = (name: string) => readFileSync(`fixtures/emails/${name}`, "utf8");

describe("phone normalisation", () => {
  it.each([
    ["050 000 0101"],
    ["0500000101"],
    ["+971 50 000 0101"],
    ["+971-50-000-0101"],
    ["00971 50 000 0101"],
    ["(050) 000-0101"],
  ])("%s → +971500000101", (raw) => {
    expect(normalizePhone(raw)).toBe("+971500000101");
  });

  it("keeps foreign numbers in international format", () => {
    // US 555-01xx range is reserved for fiction.
    expect(normalizePhone("+1 202 555 0123")).toBe("+12025550123");
  });

  it("rejects junk", () => {
    expect(normalizePhone("12")).toBeNull();
    expect(normalizePhone("call me")).toBeNull();
    expect(normalizePhone("")).toBeNull();
  });
});

describe("portal email parser", () => {
  it("parses a plain-text, quoted-printable portal email", async () => {
    const lead = await parsePortalEmail(fixture("nestportal-enquiry.eml"), senders);
    expect(lead).toMatchObject({
      name: "Daniel Okafor",
      phoneE164: "+971500000102",
      email: "daniel.okafor@buyer.example",
      propertyRef: "PCR-2087",
      area: "Dubai Marina",
      source: "NestPortal",
      whatsappConsent: true,
    });
    expect(lead.message).toContain("view it this weekend");
  });

  it("parses an HTML-table portal email and defaults consent to false", async () => {
    const lead = await parsePortalEmail(fixture("desertkeys-enquiry.eml"), senders);
    expect(lead).toMatchObject({
      name: "Mei Lin Tan",
      phoneE164: "+971500000104",
      email: "meilin.tan@buyer.example",
      propertyRef: "DK-88341",
      area: "JVC",
      source: "DesertKeys",
      whatsappConsent: false,
    });
  });

  it("uses the sender domain as source for unknown portals", async () => {
    const lead = await parsePortalEmail(fixture("nestportal-enquiry.eml"), {});
    expect(lead.source).toBe("nestportal.example");
  });

  it("fails clearly when the phone is missing", async () => {
    await expect(parsePortalEmail(fixture("missing-phone.eml"), senders)).rejects.toThrow(EmailParseError);
    await expect(parsePortalEmail(fixture("missing-phone.eml"), senders)).rejects.toThrow(/phone/i);
  });

  it("handles label variations", () => {
    const lead = extractLeadFromText("Full Name: Ana Lopez\nMobile Number - 052 000 0777\nListing Ref: X-1\nWhatsApp: yes", "TestPortal");
    expect(lead).toMatchObject({ name: "Ana Lopez", phoneE164: "+971520000777", propertyRef: "X-1", whatsappConsent: true });
  });
});

describe("website form validation", () => {
  it("normalises the phone and reads checkbox consent", () => {
    const r = formLeadSchema.parse({ name: " Sara ", phone: "050 000 0101", whatsapp_consent: "on", email: "" });
    expect(r).toMatchObject({ name: "Sara", phone: "+971500000101", whatsapp_consent: true, email: null });
  });

  it("treats a missing consent field as no consent", () => {
    expect(formLeadSchema.parse({ name: "A", phone: "0500000101" }).whatsapp_consent).toBe(false);
  });

  it("rejects an invalid phone", () => {
    expect(formLeadSchema.safeParse({ name: "A", phone: "12345" }).success).toBe(false);
  });
});
