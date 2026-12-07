/**
 * Records the narrated demo as a video, using Playwright with the Microsoft Edge already on the PC.
 *
 *   npm run demo:video
 *
 * 1. Opens the browser view (WhatsApp-style phones) in Edge and records it (silent .webm).
 * 2. Runs the narrated demo in "timing only" mode: each voice clip is waited for but not played,
 *    and the exact second it belongs at is noted.
 * 3. Builds one voiceover track with every clip at its moment (Windows' own audio tools).
 * 4. Joins video + voiceover into an MP4 with Windows' built-in video engine. If that isn't
 *    possible on this PC, it leaves the .webm video and the matching voiceover .wav instead.
 *
 * Output: video/  (demo.mp4, or demo.webm + voiceover.wav), plus cues.json with the clip timings.
 * Needs Postgres + Redis running (npm run db:up).
 */
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { log } from "../log/logger.js";
import { runDemo } from "./runDemo.js";
import { startViewer } from "./viewerServer.js";
import { buildVoiceoverTrack, muxToMp4 } from "./windowsMedia.js";

const VIEWER_PORT = 3098;
const OUT_DIR = resolve("video");
// The browser window is the full video size. The page lays out on a 1280x720 stage and scales itself
// to fill the window (see fit() in viewer/index.html), so the 1080p video is filled edge to edge and sharp.
// (A bigger recordVideo size than the window would NOT enlarge the page; it leaves grey bars instead.)
const VIDEO = { width: 1920, height: 1080 };

interface Cue {
  key: string;
  file: string | null;
  text: string;
  startSeconds: number;
  seconds: number;
}

/**
 * Seconds the title card is on screen before the first spoken word. The start-up time before that
 * is cut off, so the voice always starts 2.5s into the video (people decide to keep watching in 2–4s).
 */
const LEAD_IN_SECONDS = 2.5;

async function record(): Promise<{ cues: Cue[]; totalSeconds: number }> {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  const rawDir = resolve(OUT_DIR, "raw");

  const viewer = await startViewer(VIEWER_PORT);
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const context = await browser.newContext({ viewport: VIDEO, deviceScaleFactor: 1, recordVideo: { dir: rawDir, size: VIDEO } });
  const page = await context.newPage();
  const videoStart = Date.now(); // Playwright starts recording when the page is created
  await page.goto(`http://localhost:${VIEWER_PORT}/`);
  await page.waitForFunction(() => (window as unknown as { viewerReady?: boolean }).viewerReady === true, null, { timeout: 15_000 });
  log("INFO", "Recording the browser view…");

  const cues: Cue[] = [];
  await runDemo({
    narrate: true,
    silentAudio: true,
    onCue: (c) => cues.push({ key: c.key, file: c.file, text: c.text, startSeconds: (c.at - videoStart) / 1000, seconds: c.seconds }),
  });
  await page.waitForTimeout(4000); // keep the closing screen (email, portfolio) up after the last word

  const totalSeconds = (Date.now() - videoStart) / 1000; // measured before closing, which takes a few seconds
  const videoPath = await page.video()!.path();
  await context.close(); // finishes writing the video file
  await browser.close();
  viewer.close();

  await copyFile(videoPath, resolve(OUT_DIR, "demo.webm"));
  await rm(rawDir, { recursive: true, force: true });
  await writeFile(resolve(OUT_DIR, "cues.json"), JSON.stringify(cues, null, 2));
  await writeFile(resolve(OUT_DIR, "meta.json"), JSON.stringify({ totalSeconds }, null, 2));
  log("INFO", `Video recorded (${Math.round(totalSeconds)}s raw)`);
  return { cues, totalSeconds };
}

/** Voice track + trimmed MP4 from a recording (fresh, or an existing one with --remux). */
async function finish(cues: Cue[], totalSeconds: number) {
  const webm = resolve(OUT_DIR, "demo.webm");
  const missing = cues.filter((c) => !c.file).map((c) => c.key);
  if (missing.length) log("INFO", `No recording for: ${missing.join(", ")}; those moments will be silent in the video.`);

  // Start the video just before the first word: the start-up seconds (database, queues) are cut off.
  const trim = Math.max(0, (cues[0]?.startSeconds ?? 0) - LEAD_IN_SECONDS);
  const voiced = cues.filter((c): c is Cue & { file: string } => !!c.file);

  const voiceover = resolve(OUT_DIR, "voiceover.wav");
  const gains = await buildVoiceoverTrack(
    voiced.map((c) => ({ file: c.file, startSeconds: c.startSeconds - trim })),
    totalSeconds - trim,
    voiceover,
  );
  log("INFO", `Voiceover track built: ${voiceover}`);
  log("INFO", `Volume evened out per clip (dB): ${voiced.map((c, i) => `${c.key} ${gains[i]! >= 0 ? "+" : ""}${gains[i]}`).join(", ")}`);
  log("INFO", `Cut ${trim.toFixed(1)}s of start-up silence; the voice starts ${LEAD_IN_SECONDS}s into the video.`);

  const mp4 = resolve(OUT_DIR, "demo.mp4");
  const muxed = await muxToMp4(webm, voiceover, mp4, { ...VIDEO, trimStartSeconds: trim });
  if (muxed.ok) {
    log("INFO", `Finished video with your voice: ${mp4} (${Math.round(totalSeconds - trim)}s)`);
  } else {
    log("INFO", `Couldn't join video and voice on this PC (${muxed.reason}).`);
    log("INFO", `Open Clipchamp, add ${webm} (cut the first ${trim.toFixed(1)}s) and ${voiceover} at 0:00, export as MP4.`);
  }
}

async function main() {
  if (process.argv.includes("--remux")) {
    // Rebuild the MP4 from the last recording, e.g. after replacing voice clips with ones of the same length.
    const cues = JSON.parse(await readFile(resolve(OUT_DIR, "cues.json"), "utf8")) as Cue[];
    const meta = await readFile(resolve(OUT_DIR, "meta.json"), "utf8").then((t) => JSON.parse(t) as { totalSeconds: number }, () => null);
    const last = cues[cues.length - 1];
    const totalSeconds = meta?.totalSeconds ?? (last ? last.startSeconds + last.seconds + 2 : 0);
    return finish(cues, totalSeconds);
  }
  const { cues, totalSeconds } = await record();
  await finish(cues, totalSeconds);
}

main().catch((err) => {
  console.error(`\nVideo recording failed: ${(err as Error).stack ?? err}`);
  process.exit(1);
});
