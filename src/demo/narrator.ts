/**
 * Plays the demo's voiceover in sync with the screen.
 *
 * For each sentence it looks for YOUR recording in voiceover/<key>.(m4a|mp3|wav|wma|aac).
 * If there is one, it plays it; if not, Windows' built-in voice reads the text instead.
 * Either way `say()` resolves only when the audio has finished, so the next demo step
 * waits for you to finish talking.
 *
 * One long-lived PowerShell process does the audio (Windows Media Player for files,
 * System.Speech for text). Offline; nothing is sent anywhere. On non-Windows it only prints.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

export const VOICEOVER_DIR = "voiceover";
const EXTENSIONS = ["m4a", "mp3", "wav", "wma", "aac"];
// Transfers often add or change extensions ("intro.m4a.mpeg" from WhatsApp/Drive), so also accept these.
const LOOSE_EXTENSIONS = new Set([...EXTENSIONS, "mpeg", "mpga", "mp4"]);

// Protocol, one command per line on stdin:
//   SAY <text>        speak with the built-in voice
//   PLAY <path>       play an audio file
//   DURATION <path>   print the file's length in seconds
// Each command answers with one line: DONE, or the duration.
const PS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$tts = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($env:NARRATOR_VOICE) { try { $tts.SelectVoice($env:NARRATOR_VOICE) } catch { [Console]::Error.WriteLine("Voice '$($env:NARRATOR_VOICE)' not found, using default") } }
if ($env:NARRATOR_RATE) { $tts.Rate = [int]$env:NARRATOR_RATE }
$wmp = $null
$shell = New-Object -ComObject Shell.Application
[Console]::Out.WriteLine("READY")
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    if ($line.StartsWith("SAY ")) {
      $tts.Speak($line.Substring(4))
      [Console]::Out.WriteLine("DONE")
    } elseif ($line.StartsWith("PLAY ")) {
      if ($null -eq $wmp) { $wmp = New-Object -ComObject WMPlayer.OCX; $wmp.settings.volume = 100 }
      $wmp.URL = $line.Substring(5)
      $wmp.controls.play()
      # playState: 3 = playing, 1 = stopped, 8 = ended, 9 = transitioning. Wait to start, then to finish.
      # Hard limit of 2 minutes per clip so a broken file can never freeze the demo.
      $sw = [Diagnostics.Stopwatch]::StartNew()
      while ($wmp.playState -ne 3 -and $sw.Elapsed.TotalSeconds -lt 5) { Start-Sleep -Milliseconds 50 }
      while (($wmp.playState -eq 3 -or $wmp.playState -eq 6 -or $wmp.playState -eq 9) -and $sw.Elapsed.TotalSeconds -lt 120) { Start-Sleep -Milliseconds 50 }
      if ($wmp.playState -eq 3) { $wmp.controls.stop() }
      [Console]::Out.WriteLine("DONE")
    } elseif ($line.StartsWith("DURATION ")) {
      $p = $line.Substring(9)
      $item = $shell.Namespace((Split-Path $p)).ParseName((Split-Path $p -Leaf))
      $d = $item.ExtendedProperty("System.Media.Duration")   # 100-nanosecond units
      [Console]::Out.WriteLine([string]([double]$d / 10000000))
    } else {
      [Console]::Out.WriteLine("DONE")
    }
  } catch {
    [Console]::Error.WriteLine("Audio error: $($_.Exception.Message)")
    [Console]::Out.WriteLine("DONE")
  }
}
`;

export class Narrator {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private waiters: ((line: string) => void)[] = [];
  private ready: Promise<void> = Promise.resolve();

  constructor(
    private readonly opts: {
      voice?: string;
      rate?: number;
      dir?: string;
      /**
       * Video-recording mode: don't play anything, just wait as long as the clip lasts and report
       * when it would have started, so the clip can be placed at exactly that moment in the video.
       */
      silent?: boolean;
      onCue?: (cue: { key: string; file: string | null; text: string; at: number; seconds: number }) => void;
    } = {},
  ) {}

  /** Extra seconds the player needs to start a recorded clip (0 when nothing is played). */
  get startupSeconds(): number {
    return this.opts.silent ? 0 : 1;
  }

  /** Your recording for this sentence, if there is one. */
  recordingFor(key: string): string | null {
    const dir = resolve(this.opts.dir ?? process.env.VOICEOVER_DIR ?? VOICEOVER_DIR);
    for (const ext of EXTENSIONS) {
      const p = resolve(dir, `${key}.${ext}`);
      if (existsSync(p)) return p;
    }
    // Looser match: "<key>.<anything>.<audio ext>", e.g. "intro.m4a.mpeg". "sara." never matches "saraContacted...".
    if (!existsSync(dir)) return null;
    const prefix = `${key.toLowerCase()}.`;
    const match = readdirSync(dir).find((f) => {
      const lower = f.toLowerCase();
      return lower.startsWith(prefix) && LOOSE_EXTENSIONS.has(lower.split(".").pop() ?? "");
    });
    return match ? resolve(dir, match) : null;
  }

  start(): Promise<void> {
    if (process.platform !== "win32") return Promise.resolve();
    this.proc = spawn("powershell.exe", // Not -STA: in a single-threaded apartment without a message loop, Windows Media Player
    // never updates its playState, so we could never tell when a clip has finished.
    ["-NoProfile", "-NonInteractive", "-MTA", "-Command", PS_SCRIPT], {
      env: {
        ...process.env,
        NARRATOR_VOICE: this.opts.voice ?? process.env.NARRATOR_VOICE ?? "Microsoft Zira Desktop",
        // -10 (slow) .. 10 (fast). 1 is a natural, slightly brisk pace.
        NARRATOR_RATE: String(this.opts.rate ?? process.env.NARRATOR_RATE ?? 1),
      },
      windowsHide: true,
    });
    this.proc.stderr.on("data", (d) => process.stderr.write(String(d)));
    const lines = createInterface({ input: this.proc.stdout });
    this.ready = new Promise((resolveReady) => {
      lines.on("line", (l) => {
        const v = l.trim();
        if (v === "READY") resolveReady();
        else this.waiters.shift()?.(v);
      });
    });
    return this.ready;
  }

  private async send(cmd: string): Promise<string> {
    if (!this.proc) return "";
    await this.ready;
    const answer = new Promise<string>((r) => this.waiters.push(r));
    this.proc.stdin.write(cmd.replace(/[\r\n]+/g, " ") + "\n");
    return answer;
  }

  /** Play your recording for `key`, or speak `text` if you haven't recorded it. */
  async say(key: string, text: string): Promise<void> {
    const file = this.recordingFor(key);
    if (this.opts.silent) {
      const seconds = await this.durationOf(key, text);
      this.opts.onCue?.({ key, file, text, at: Date.now(), seconds });
      await new Promise((r) => setTimeout(r, seconds * 1000));
      return;
    }
    await this.send(file ? `PLAY ${file}` : `SAY ${text.replace(/\s+/g, " ")}`);
  }

  /** Length in seconds of the audio for `key` (recording, or an estimate for the built-in voice). */
  async durationOf(key: string, text: string): Promise<number> {
    const file = this.recordingFor(key);
    if (file && this.proc) {
      const secs = Number(await this.send(`DURATION ${file}`));
      if (Number.isFinite(secs) && secs > 0) return secs;
    }
    return text.split(/\s+/).length / 2.7; // built-in voice at rate 1 ≈ 2.7 words/second
  }

  stop(): void {
    this.proc?.stdin.end();
    this.proc = null;
  }
}
