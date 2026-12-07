# WhatsApp lead follow-up: demo

A working demo of a small service for real-estate brokerages (3–15 agents):

1. **Capture**: every new enquiry, from the website form (webhook) or a portal's enquiry email, is saved once. Repeat enquiries from the same phone are merged.
2. **Acknowledge**: if the person ticked "contact me on WhatsApp", they get an approved-template WhatsApp reply within seconds.
3. **Assign**: the lead goes to an agent (by area, or taking turns), who gets a WhatsApp alert with a one-tap **"Mark as contacted"** link.
4. **Escalate**: if nobody taps that link within 15 minutes (office hours aware), the manager is alerted.
5. **Log**: every step is appended to a CSV (Google Sheets adapter stubbed), and `GET /summary` gives the daily numbers.
6. **Failures**: WhatsApp sends retry with exponential backoff; if a send finally fails, the manager gets an email.

Everything in this repo uses **invented data only**: fictional brokerage, agents, leads, portals (`*.example` domains), and `+97150000xxxx` numbers. WhatsApp is **mocked** by default, so nothing is ever sent.

---

## Setup (Windows, once)

You need **Node.js 20+** and **Docker Desktop**.

```powershell
cd D:\Astha\projects\freelance\whatsapp-lead-followup-demo
npm install
Copy-Item .env.example .env
```

Start Docker Desktop and wait until it says **Engine running**. Then:

```powershell
npm run db:up
```

That starts Postgres (port 5433) and Redis (port 6380) in Docker.

Check that the code works (no Docker needed for this):

```powershell
npm test
```

## Run the demo (for the 90-second screen recording)

```powershell
npm run demo
```

It boots the app, fires the leads below, and exits after about 45 seconds:

| Time | What happens | What it shows |
|---|---|---|
| 0s | **Sara** fills in the website form (Downtown, WhatsApp box ticked) | Lead saved → assigned to **Lena** (Downtown agent) → WhatsApp ack to Sara → WhatsApp alert to Lena with the link |
| 3s | **Daniel**'s enquiry arrives as a **NestPortal email** | The email is parsed automatically. His first WhatsApp attempt fails and is **retried** 2s later |
| 8s | **Yusuf** fills in the form but **did not tick** the WhatsApp box | **No** WhatsApp to Yusuf (consent rule); Karan is still alerted to call him |
| 10s | Sara submits again with a different phone format | **De-duplicated**: no second lead, no extra messages |
| 13s | Lena taps "Mark as contacted" for Sara | Sara is closed; no escalation for her |
| 15s | Karan taps "Mark as contacted" for Yusuf | Same |
| ~33s | Nobody contacted Daniel | **Escalation**: manager Rania gets a WhatsApp alert |
| ~35s | `GET /summary` | New leads, average time to contact, escalations, per-agent numbers |

The escalation timer is shortened to **30 seconds** for the demo (15 minutes in real use).

With a voiceover paced to the screen: your own recorded clips from `voiceover/`, or Windows' built-in voice for any missing ones (see [voiceover/SCRIPT.md](voiceover/SCRIPT.md) and [RECORDING.md](RECORDING.md)):

```powershell
npm run -s demo:narrated
```

Variant with a permanently failing number (shows retries running out, then the manager's failure email):

```powershell
npm run demo:failure
```

**Recording tips:** use Windows Terminal at a large font, and run `npm run demo` once beforehand so Docker images are downloaded. Narration idea: *"A lead comes in → they hear back on WhatsApp in seconds → the right agent is pinged → if nobody calls in 15 minutes, the manager knows → and every evening there's a summary."*

## Run it as a server

```powershell
npm run dev
```

Send a test form lead (PowerShell):

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:3000/leads/form?clientId=demo-palm-crescent" -Headers @{ "X-Webhook-Secret" = "demo-webhook-secret" } -ContentType "application/json" -Body '{"name":"Test Lead","phone":"050 000 0150","area":"JLT","whatsapp_consent":true}'
```

Send a portal email:

```powershell
npm run ingest:email -- fixtures/emails/desertkeys-enquiry.eml
```

Today's summary:

```powershell
Invoke-RestMethod -Uri "http://localhost:3000/summary?clientId=demo-palm-crescent" -Headers @{ "X-Webhook-Secret" = "demo-webhook-secret" }
```

### Endpoints

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/leads/form?clientId=…` | Website form webhook (JSON or form-encoded). Header `X-Webhook-Secret`. Fields: `name`, `phone`, `email`, `property_ref`, `area`, `message`, `whatsapp_consent` |
| `POST` | `/leads/email?clientId=…` | Raw portal email (`message/rfc822` or `text/plain`). Header `X-Webhook-Secret` |
| `GET` | `/leads/:id/contacted?token=…` | The agent's one-tap link (HMAC-signed, expires after 7 days, safe to tap twice) |
| `GET` | `/summary?clientId=…&date=YYYY-MM-DD` | Daily summary (defaults to today in the client's timezone). Header `X-Webhook-Secret` |
| `GET` | `/health` | Health check; shows whether WhatsApp is mock or live |

## Per-client configuration

Everything about a brokerage lives in [config/clients.json](config/clients.json) (one entry per client, so it's multi-client ready):

- `agents`: name, WhatsApp number, email, areas, active flag
- `assignment.strategy`: `"area"` (agents covering the lead's area take turns; unknown area → everyone) or `"round_robin"`
- `officeHours`: days (0 = Sunday … 6 = Saturday), open/close times, `timezone`
- `escalationMinutes` (default 15) and `dedupeWindowMinutes` (default 24h)
- `templates`: the WhatsApp template names, languages and parameter order (`preview` is only used for the console)
- `portalSenders`: which sender address belongs to which portal
- `webhookSecretEnv`: the name of the env var holding this client's webhook secret (secrets never go in the JSON)
- `dailySummaryAt`: when the manager's summary email goes out

The config is validated at startup: a typo such as a bad phone number or time stops the app with a clear message.

## How it's built

```
src/
  capture/      formSchema.ts (form validation), emailParser.ts (portal emails)
  domain/       phone normalisation, assignment, office hours, signed links
  services/     leadService (the pipeline), escalationService, messageService, summaryService
  messaging/    WhatsAppClient interface + mock + Meta Cloud API client; email notifier (console)
  queue/        BullMQ: outbound sends with retry/backoff, delayed escalation, daily summary
  repo/         LeadRepository interface + Postgres + in-memory (tests)
  log/          console logger, CSV log, Google Sheets stub
  http/app.ts   Express routes
  demo/         the scripted demo
test/           parsing, dedupe, escalation, consent/assignment, failures, summary
fixtures/       sample portal emails (invented)
```

Design notes:

- **Swappable parts**: WhatsApp, storage, queue, email and the lead log are all interfaces. Tests run against in-memory versions, so `npm test` needs no Docker.
- **Duplicates under load**: the Postgres repository takes a per-phone advisory lock, so two identical webhooks arriving at the same moment still create one lead.
- **Exactly-once escalation**: each lead gets one delayed job (`jobId = escalate-<lead>`), and the database update `WHERE status='new' AND escalated_at IS NULL` decides who wins, so a retried job never alerts the manager twice.
- **No double sends**: each WhatsApp message is a database row. The worker skips rows already marked `sent`, which covers a crash between "sent" and "job completed".
- **Retry policy**: network errors, HTTP 429 and 5xx are retried (5 attempts, 2s → 4s → 8s → 16s). Other 4xx errors (bad template, invalid number) fail immediately and alert the manager.
- **CSV safety**: cells starting with `=`, `+`, `-` or `@` are escaped, so a lead named `=HYPERLINK(...)` can't run as a formula when the manager opens the file.

## What's mocked vs real

| Part | In this demo | Real version |
|---|---|---|
| WhatsApp sends | Console (`MockWhatsAppClient`) | `CloudApiWhatsAppClient` is written and used automatically when `WHATSAPP_ACCESS_TOKEN` + `WHATSAPP_PHONE_NUMBER_ID` are set. Not yet tested against Meta |
| Agent / manager alerts | WhatsApp template via the mock | Same code path, real templates |
| Failure alert + daily summary email | Console (`ConsoleEmailNotifier`) | Plug in SMTP / Postmark / SES (one small class) |
| Portal emails | Posted to `/leads/email` by the demo or `npm run ingest:email` | Inbound-email service (e.g. Mailgun/SendGrid inbound parse) or a mailbox poller forwarding to `/leads/email` |
| Lead log | CSV in `data/` | Google Sheets adapter is an interface stub (see `GoogleSheetsLeadLogSink`) |
| Postgres / Redis | Docker on your PC | Managed Postgres + Redis (or one small VPS with Docker) |

## Going live with a real brokerage's WhatsApp

1. **Their Meta setup** (the client owns it; you get access):
   - A Meta Business Portfolio, verified (business documents; this can take days).
   - A WhatsApp Business Account with a **phone number not already in use on the WhatsApp app** (or migrate it), with a display name approved by Meta.
   - A **System User access token** with `whatsapp_business_messaging` permission (not a 24-hour test token). Note the **Phone number ID**.
2. **Templates**: submit `lead_acknowledgement` (category *Utility*), `new_lead_alert` and `lead_escalation` in WhatsApp Manager, matching the parameter order in `clients.json`. Use a **URL button with a dynamic suffix** for the "Mark as contacted" link in `new_lead_alert` (more reliable than a link in the body text). Approval usually takes minutes to a day.
3. **Consent**: only leads who opted in get WhatsApp. Make sure the website form has an unticked "Contact me on WhatsApp" checkbox that sends `whatsapp_consent`. Portal leads default to **no consent** unless the portal email states it, so check each portal's terms. Honour STOP replies (add a webhook for incoming messages: next version).
4. **Agents and managers** receive business-initiated messages too, so they also need templates. Each agent should save the business number and opt in once.
5. **Pricing**: Meta charges per template message (utility/marketing rates vary by country). Check current UAE rates and include them in the monthly fee or pass them through.
6. **Deploy**: a small VPS or container host with HTTPS (the "Mark as contacted" link must be public), managed Postgres and Redis, `.env` with real secrets (long random `LINK_SIGNING_SECRET` and webhook secrets), daily DB backups.
7. **Delivery status**: add the WhatsApp webhook for `statuses` (delivered/read/failed) to update `outbound_messages`. Not in v1.

Out of scope for v1 (on purpose): chatbots, phone calls, listing sync, bulk/marketing messages.
