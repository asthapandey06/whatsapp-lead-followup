/**
 * Scripted walkthrough for the screen recording.
 *   npm run demo                 3 leads + a repeat enquiry (~40s, silent)
 *   npm run demo:narrated        same, with a spoken voiceover paced to the screen (~100s)
 *   npm run demo:failure         ...plus a lead whose WhatsApp send keeps failing
 *
 * Needs Postgres + Redis running (npm run db:up). All people, numbers and portals are invented.
 */
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { loadEnv } from "../config/env.js";
import { buildContainer } from "../container.js";
import { demoBus } from "../log/events.js";
import { color, log } from "../log/logger.js";
import { SummaryService } from "../services/summaryService.js";
import { pathToFileURL } from "node:url";
import { Narrator } from "./narrator.js";

const CLIENT_ID = "demo-palm-crescent";
const PORT = 3099;
let withFailure = process.argv.includes("--with-failure");
let narrate = process.argv.includes("--narrate");
// Silent demo: 30s. Narrated: calculated from the voiceover length (see escalationSecondsFor).
let ESCALATE_AFTER_S = Number(process.env.DEMO_ESCALATE_SECONDS) || 30;

// Invented demo numbers.
const DANIEL = "+971500000102"; // first WhatsApp attempt fails → shows a retry
const BROKEN = "+971500000199"; // every attempt fails → shows the failure alert

/**
 * The voiceover, one entry per moment on screen. Edit freely; timing adapts to the length.
 * Record your own voice as voiceover/<key>.m4a (or .mp3/.wav), e.g. voiceover/intro.m4a;
 * any sentence without a recording is read by Windows' built-in voice.
 */
const VOICEOVER = {
  intro: "Most property enquiries go cold because nobody replies fast enough. Here is a simple fix for brokerages.",
  sara: "A buyer fills in the website form. Within a second she gets a WhatsApp reply, and Lena, who covers Downtown, is alerted.",
  saraContacted: "Lena calls her and taps, contacted. Done.",
  daniel: "Portal leads work too. The enquiry email is read automatically, and if WhatsApp has a hiccup, it retries by itself.",
  yusuf: "This buyer did not agree to WhatsApp, so he gets no message. Karan is simply told to call him.",
  duplicate: "If someone enquires twice, it is merged. No double messages.",
  waiting: "But nobody called Daniel. In real use the timer is fifteen minutes, during office hours.",
  escalation: "So the manager is alerted on WhatsApp. No lead falls through the cracks.",
  summary: "Every evening the manager gets a summary: new leads, response times, and escalations. Everything is logged to a spreadsheet too.",
  outro: "Setup takes about a week, with a fourteen day pilot. Reply to this email to try it on your own leads.",
};
type VoiceKey = keyof typeof VOICEOVER;

process.env.DEMO_WEBHOOK_SECRET ||= "demo-webhook-secret";
const makeEnv = () => loadEnv({
  PORT: String(PORT),
  PUBLIC_BASE_URL: `http://localhost:${PORT}`,
  LINK_SIGNING_SECRET: process.env.LINK_SIGNING_SECRET || "demo-only-signing-secret-not-for-production",
  CSV_LOG_PATH: "data/demo-leads-log.csv",
  ESCALATION_DELAY_SECONDS: String(ESCALATE_AFTER_S),
  SEND_MAX_ATTEMPTS: withFailure ? "3" : "5",
  SEND_BACKOFF_MS: withFailure ? "1000" : "2000",
  MOCK_FLAKY_NUMBERS: DANIEL,
  MOCK_FAILING_NUMBERS: BROKEN,
  // The demo never talks to Meta, even if real credentials are in .env.
  WHATSAPP_ACCESS_TOKEN: "",
  WHATSAPP_PHONE_NUMBER_ID: "",
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const base = `http://localhost:${PORT}`;
const secret = process.env.DEMO_WEBHOOK_SECRET!;
let narrator = new Narrator();

function step(text: string) {
  console.log("");
  log("DEMO", color.bold(color.yellow(text)));
}

/**
 * Pause between steps. Narrated: let the new lines land on screen, then speak.
 * Silent: just wait `silentMs`.
 */
const PAUSE_BEFORE_MS = 350; // let the new lines appear before you start talking
const PAUSE_AFTER_MS = 150;

async function beat(key: VoiceKey, silentMs: number) {
  if (!narrate) return sleep(silentMs);
  await sleep(PAUSE_BEFORE_MS);
  await narrator.say(key, VOICEOVER[key]);
  await sleep(PAUSE_AFTER_MS);
}

/**
 * Daniel's timer starts when his lead arrives and must fire just after the "waiting" sentence.
 * Between those two moments the demo plays these sentences plus a few fixed pauses.
 */
async function escalationSecondsFor(): Promise<number> {
  const between: VoiceKey[] = ["daniel", "yusuf", "duplicate", "waiting"];
  let total = 0;
  for (const k of between) {
    // Playing a recorded clip takes ~1s longer than its length (player start-up); 0 when recording video.
    const startup = narrator.recordingFor(k) ? narrator.startupSeconds : 0;
    total += (await narrator.durationOf(k, VOICEOVER[k])) + startup + (PAUSE_BEFORE_MS + PAUSE_AFTER_MS) / 1000;
  }
  const fixedPauses = 2.5 /* retry shows */ + 0.8 /* Karan taps */ + 1.5; /* requests */
  return Math.ceil(total + fixedPauses); // ceil adds up to 1s; the alert lands ~2-3s after you finish
}

async function postForm(body: Record<string, unknown>) {
  const res = await fetch(`${base}/leads/form?clientId=${CLIENT_ID}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Webhook-Secret": secret },
    body: JSON.stringify(body),
  });
  return (await res.json()) as { leadId: string; duplicate: boolean };
}

async function postEmail(path: string) {
  const res = await fetch(`${base}/leads/email?clientId=${CLIENT_ID}`, {
    method: "POST",
    headers: { "Content-Type": "message/rfc822", "X-Webhook-Secret": secret },
    body: readFileSync(path, "utf8"),
  });
  return (await res.json()) as { leadId: string; duplicate: boolean };
}

export interface DemoOptions {
  narrate?: boolean;
  withFailure?: boolean;
  /** Video recording: time the voiceover clips without playing them, and report each clip's start. */
  silentAudio?: boolean;
  onCue?: ConstructorParameters<typeof Narrator>[0] extends infer O ? (O extends { onCue?: infer C } ? C : never) : never;
}

/** Runs the scripted demo. Used by the CLI below and by the video recorder. */
export async function runDemo(opts: DemoOptions = {}): Promise<void> {
  if (opts.narrate !== undefined) narrate = opts.narrate;
  if (opts.withFailure !== undefined) withFailure = opts.withFailure;
  if (opts.silentAudio || opts.onCue) narrator = new Narrator({ silent: opts.silentAudio, onCue: opts.onCue });
  const started = Date.now();
  if (narrate) {
    await narrator.start();
    if (!process.env.DEMO_ESCALATE_SECONDS) ESCALATE_AFTER_S = await escalationSecondsFor();
    const keys = Object.keys(VOICEOVER) as VoiceKey[];
    const missing = keys.filter((k) => !narrator.recordingFor(k));
    if (missing.length === 0) console.log(color.dim("  Voiceover: all sentences use your recordings."));
    else if (missing.length === keys.length) console.log(color.dim("  Voiceover: built-in voice (no recordings in voiceover/ yet)."));
    else console.log(color.yellow(`  Voiceover: no recording yet for ${missing.join(", ")}; the built-in voice reads those.`));
  }
  const env = makeEnv();

  console.log(color.bold("\n  WhatsApp lead follow-up: demo for Palm Crescent Realty (fictional brokerage)"));
  console.log(color.dim(`  Escalation timer shortened to ${ESCALATE_AFTER_S}s for the demo (15 min in real use). WhatsApp is mocked.\n`));

  // Start from a clean slate: no leads or pending jobs from an earlier run.
  const c = await buildContainer(env, {
    beforeWorkers: async ({ queue, repo }) => {
      await queue.clearAll();
      await repo.deleteClientData(CLIENT_ID);
      await rm(env.CSV_LOG_PATH, { force: true });
    },
  });
  const server = c.app.listen(PORT);

  try {
    demoBus.emit("phase", { name: "intro" });
    if (narrate) await beat("intro", 0);
    demoBus.emit("phase", { name: "live" });

    step("1) Website form: Sara asks about a Downtown apartment (ticked the WhatsApp box)");
    const sara = await postForm({
      name: "Sara Al Mansoori",
      phone: "050 000 0101",
      email: "sara.m@buyer.example",
      property_ref: "PCR-1042",
      area: "Downtown",
      message: "Is the 1BR with Burj view still available?",
      whatsapp_consent: "on",
    });
    await beat("sara", 2500);

    if (narrate) {
      // Narrated: close Sara straight away, so the longer pauses can't let her timer run out.
      step("Lena (agent) calls Sara and taps \"Mark as contacted\" in her WhatsApp alert");
      await fetch(c.services.leads.contactedLink(sara.leadId));
      await beat("saraContacted", 0);
    }

    step("2) Portal email: NestPortal forwards Daniel's enquiry (parsed automatically)");
    const daniel = await postEmail("fixtures/emails/nestportal-enquiry.eml");
    const danielAt = Date.now();
    if (narrate) await sleep(2500); // let the retry show before talking about it
    await beat("daniel", 5000);

    step("3) Website form: Yusuf enquires but did NOT tick the WhatsApp box");
    const yusuf = await postForm({
      name: "Yusuf Rahman",
      phone: "+971 50 000 0103",
      property_ref: "PCR-3310",
      area: "JVC",
      whatsapp_consent: false,
    });
    await beat("yusuf", 2500);
    if (narrate) {
      step("Karan (agent) calls Yusuf and taps \"Mark as contacted\"");
      await fetch(c.services.leads.contactedLink(yusuf.leadId));
      await sleep(800);
    }

    step("Sara submits the form again (different phone format): de-duplicated");
    await postForm({ name: "Sara Al Mansoori", phone: "+971-50-000-0101", area: "Downtown", whatsapp_consent: true });
    await beat("duplicate", 2500);

    let broken: { leadId: string } | null = null;
    if (withFailure) {
      step("Extra: a lead whose WhatsApp number keeps failing");
      broken = await postForm({ name: "Test Failure", phone: BROKEN, area: "Business Bay", whatsapp_consent: true });
      await sleep(6000);
    }

    if (!narrate) {
      step("Lena (agent) taps \"Mark as contacted\" for Sara in her WhatsApp alert");
      await fetch(c.services.leads.contactedLink(sara.leadId));
      await sleep(2000);

      step("Karan (agent) calls Yusuf and taps \"Mark as contacted\"");
      await fetch(c.services.leads.contactedLink(yusuf.leadId));
    }

    step(`Nobody follows up with Daniel... waiting for the ${ESCALATE_AFTER_S}s escalation timer`);
    demoBus.emit("timer", { seconds: ESCALATE_AFTER_S, endsAt: danielAt + ESCALATE_AFTER_S * 1000 });
    if (narrate) await beat("waiting", 0);
    const deadline = Date.now() + (ESCALATE_AFTER_S + 20) * 1000;
    while (Date.now() < deadline) {
      const d = await c.repo.getById(daniel.leadId);
      if (d?.escalatedAt) break;
      await sleep(500);
    }
    await sleep(1500); // let the manager's WhatsApp alert print
    if (narrate) await beat("escalation", 0);

    step("End of day: summary for the manager (GET /summary)");
    const res = await fetch(`${base}/summary?clientId=${CLIENT_ID}`, { headers: { "X-Webhook-Secret": secret } });
    const summary = await res.json();
    demoBus.emit("summary", summary);
    console.log("\n" + SummaryService.toText(summary, "Palm Crescent Realty").split("\n").map((l) => "    " + l).join("\n"));
    console.log(color.dim(`\n    Every event was also appended to ${env.CSV_LOG_PATH}`));
    if (broken) console.log(color.dim(`    Failed lead id: ${broken.leadId}`));
    console.log("");
    if (narrate) {
      await beat("summary", 0);
      demoBus.emit("phase", { name: "outro" });
      await beat("outro", 0);
    }
    if (process.env.DEMO_SHOW_DURATION) console.log(color.dim(`    (demo took ${Math.round((Date.now() - started) / 1000)}s)`));
  } finally {
    narrator.stop();
    server.close();
    await c.close();
  }
}

// Run from the command line (npm run demo...), but not when imported by the video recorder.
const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) runDemo().catch((err) => {
  narrator.stop();
  // Connection failures arrive as an AggregateError with an empty message, so show the inner errors too.
  const inner = err instanceof AggregateError ? err.errors.map((e) => (e as Error).message).join("; ") : "";
  console.error(color.red(`\nDemo failed: ${(err as Error).message || inner || String(err)}`));
  if (/ECONNREFUSED|connect/i.test(`${String(err)} ${inner} ${(err as { code?: string }).code ?? ""}`)) {
    console.error("Is Docker running? Start Docker Desktop, then: npm run db:up");
  }
  process.exit(1);
});
