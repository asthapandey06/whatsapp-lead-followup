import { z } from "zod";
import { normalizePhone } from "../domain/phone.js";

/** Accepts true / "true" / "on" / "yes" / "1" (HTML checkboxes send "on"). Anything else is false. */
const consent = z
  .union([z.boolean(), z.string(), z.number()])
  .optional()
  .transform((v) => v === true || v === 1 || (typeof v === "string" && /^(true|on|yes|1)$/i.test(v.trim())));

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : null));

/** Website form webhook body. Field names are snake_case because that's what most form tools send. */
export const formLeadSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z
    .string()
    .trim()
    .min(5)
    .transform((v, ctx) => {
      const e164 = normalizePhone(v);
      if (!e164) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "phone is not a valid number" });
        return z.NEVER;
      }
      return e164;
    }),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .email()
    .max(200)
    .optional()
    .or(z.literal("").transform(() => undefined))
    .transform((v) => v ?? null),
  property_ref: optionalText(60),
  area: optionalText(80),
  message: optionalText(2000),
  source: optionalText(40),
  whatsapp_consent: consent,
});

export type FormLead = z.infer<typeof formLeadSchema>;
