/**
 * Post a raw .eml file to a running server, as an inbound-email service would.
 *   npm run ingest:email -- fixtures/emails/nestportal-enquiry.eml
 */
import { readFileSync } from "node:fs";
import { loadEnv } from "../config/env.js";

const file = process.argv[2];
const clientId = process.argv[3] ?? "demo-palm-crescent";
if (!file) {
  console.error("Usage: npm run ingest:email -- <path/to/email.eml> [clientId]");
  process.exit(1);
}

const env = loadEnv();
const secret = process.env.DEMO_WEBHOOK_SECRET ?? "";
const res = await fetch(`http://localhost:${env.PORT}/leads/email?clientId=${encodeURIComponent(clientId)}`, {
  method: "POST",
  headers: { "Content-Type": "message/rfc822", "X-Webhook-Secret": secret },
  body: readFileSync(file, "utf8"),
});
console.log(res.status, await res.text());
