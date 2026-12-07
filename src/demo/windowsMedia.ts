/**
 * Audio/video helpers that use only what ships with Windows 10/11 (Media Foundation via WinRT),
 * so making the demo video needs no extra software.
 *
 * - toWav:               any audio file (mp3/m4a/wav...) -> 48 kHz 16-bit stereo WAV
 * - buildVoiceoverTrack: places each clip at its start time on one silent track -> .m4a
 * - muxToMp4:            video + voiceover -> .mp4 (H.264 + AAC), if Windows can read the video
 */
import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;

// PowerShell prelude: load WinRT types and a helper to await WinRT async operations.
const PRELUDE = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$ext = [System.WindowsRuntimeSystemExtensions].GetMethods()
$asTaskOp   = $ext | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + "`" + String.raw`1' } | select -First 1
$asTaskOpP  = $ext | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperationWithProgress` + "`" + String.raw`2' } | select -First 1
$asTaskActP = $ext | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncActionWithProgress` + "`" + String.raw`1' } | select -First 1
$asTaskAct  = $ext | ? { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' } | select -First 1
function Await-Op($op, [Type]$t) { $task = $asTaskOp.MakeGenericMethod($t).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }
function Await-OpP($op, [Type]$t, [Type]$p) { $task = $asTaskOpP.MakeGenericMethod($t, $p).Invoke($null, @($op)); $task.Wait(-1) | Out-Null; $task.Result }
function Await-ActP($op, [Type]$p) { $task = $asTaskActP.MakeGenericMethod($p).Invoke($null, @($op)); $task.Wait(-1) | Out-Null }
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.StorageFolder, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Transcoding.MediaTranscoder, Windows.Media.Transcoding, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.MediaProperties.MediaEncodingProfile, Windows.Media.MediaProperties, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Editing.MediaComposition, Windows.Media.Editing, ContentType = WindowsRuntime] | Out-Null
function Get-File($path) { Await-Op ([Windows.Storage.StorageFile]::GetFileFromPathAsync($path)) ([Windows.Storage.StorageFile]) }
function New-File($path) {
  $folder = Await-Op ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync((Split-Path $path))) ([Windows.Storage.StorageFolder])
  Await-Op ($folder.CreateFileAsync((Split-Path $path -Leaf), [Windows.Storage.CreationCollisionOption]::ReplaceExisting)) ([Windows.Storage.StorageFile])
}
function Convert-Audio($inPath, $outPath, $profile) {
  $tr = New-Object Windows.Media.Transcoding.MediaTranscoder
  $prep = Await-Op ($tr.PrepareFileTranscodeAsync((Get-File $inPath), (New-File $outPath), $profile)) ([Windows.Media.Transcoding.PrepareTranscodeResult])
  if (-not $prep.CanTranscode) { throw "Cannot convert $inPath ($($prep.FailureReason))" }
  Await-ActP ($prep.TranscodeAsync()) ([double])
}
`;

function runPowerShell(script: string, timeoutMs = 600_000): Promise<string> {
  return new Promise((resolvePs, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", PRELUDE + script],
      { timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024, windowsHide: true },
      // Report PowerShell's own error text (stderr), not the command line, which contains the whole script.
      (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || `PowerShell exited with ${err.code ?? err.message.split("\n")[0]}`)) : resolvePs(stdout)),
    );
  });
}

const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Convert audio files to 48 kHz / 16-bit / stereo WAV. */
async function toWav(pairs: { input: string; output: string }[]): Promise<void> {
  const lines = pairs.map((p) => `Convert-Audio ${psQuote(p.input)} ${psQuote(p.output)} $wav`).join("\n");
  await runPowerShell(String.raw`
$wav = [Windows.Media.MediaProperties.MediaEncodingProfile]::CreateWav([Windows.Media.MediaProperties.AudioEncodingQuality]::High)
$wav.Audio = [Windows.Media.MediaProperties.AudioEncodingProperties]::CreatePcm(${SAMPLE_RATE}, ${CHANNELS}, 16)
${lines}
`);
}

/** Minimal WAV reader: returns the 16-bit PCM samples of the "data" chunk. */
function readPcm16(buf: Buffer): Int16Array {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") throw new Error("Not a WAV file");
  let pos = 12;
  let fmt: { channels: number; rate: number; bits: number } | null = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString("ascii", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === "fmt ") fmt = { channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    if (id === "data") {
      if (!fmt || fmt.channels !== CHANNELS || fmt.rate !== SAMPLE_RATE || fmt.bits !== 16) {
        throw new Error(`Unexpected WAV format ${JSON.stringify(fmt)}`);
      }
      const end = Math.min(body + size, buf.length);
      return new Int16Array(buf.buffer.slice(buf.byteOffset + body, buf.byteOffset + end - ((end - body) % 2)));
    }
    pos = body + size + (size % 2);
  }
  throw new Error("WAV has no data chunk");
}

function wavFile(samples: Int16Array): Buffer {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(CHANNELS, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * CHANNELS * 2, 28);
  h.writeUInt16LE(CHANNELS * 2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/**
 * Loudness of the speech in a clip: RMS over the louder half of 50 ms blocks, so pauses
 * between words don't make a clip look quieter than it sounds.
 */
function speechRms(pcm: Int16Array): number {
  const block = Math.round(SAMPLE_RATE * 0.05) * CHANNELS;
  const energies: number[] = [];
  for (let off = 0; off + block <= pcm.length; off += block) {
    let e = 0;
    for (let i = off; i < off + block; i++) e += pcm[i]! * pcm[i]!;
    energies.push(e / block);
  }
  if (energies.length === 0) return 0;
  energies.sort((a, b) => b - a);
  const loud = energies.slice(0, Math.max(1, Math.floor(energies.length / 2)));
  return Math.sqrt(loud.reduce((a, b) => a + b, 0) / loud.length);
}

const dbToGain = (db: number) => 10 ** (db / 20);

/**
 * One lossless audio track (.wav), `totalSeconds` long, with each clip starting at its `startSeconds`.
 * Each clip gets ONE plain volume change so all sentences are equally loud (target speech level
 * about -20 dBFS, never letting a peak go above -1 dBFS). No filters or effects: the voice itself is untouched.
 * Returns the gain applied per clip, in dB.
 */
export async function buildVoiceoverTrack(
  clips: { file: string; startSeconds: number }[],
  totalSeconds: number,
  outWav: string,
  opts: { targetDb?: number; peakCeilingDb?: number } = {},
): Promise<number[]> {
  const { targetDb = -20, peakCeilingDb = -1 } = opts;
  const tmp = join(tmpdir(), `voiceover-${process.pid}`);
  const { mkdir } = await import("node:fs/promises");
  await mkdir(tmp, { recursive: true });
  try {
    const pairs = clips.map((c, i) => ({ input: c.file, output: join(tmp, `clip${i}.wav`) }));
    await toWav(pairs);

    const gainsDb: number[] = [];
    const mix = new Int16Array(Math.ceil(totalSeconds * SAMPLE_RATE) * CHANNELS);
    for (const [i, clip] of clips.entries()) {
      const pcm = readPcm16(await readFile(pairs[i]!.output));
      const rms = speechRms(pcm) || 1;
      let peak = 1;
      for (const v of pcm) peak = Math.max(peak, Math.abs(v));
      const wantDb = targetDb - 20 * Math.log10(rms / 32768);
      const roomDb = peakCeilingDb - 20 * Math.log10(peak / 32768); // don't let the loudest moment clip
      const gainDb = Math.min(wantDb, roomDb);
      gainsDb.push(Math.round(gainDb * 10) / 10);
      const g = dbToGain(gainDb);
      const offset = Math.max(0, Math.round(clip.startSeconds * SAMPLE_RATE)) * CHANNELS;
      for (let s = 0; s < pcm.length && offset + s < mix.length; s++) {
        mix[offset + s] = Math.max(-32768, Math.min(32767, Math.round(mix[offset + s]! + pcm[s]! * g)));
      }
    }
    await writeFile(outWav, wavFile(mix));
    return gainsDb;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/**
 * Video + audio -> MP4 (H.264 + AAC) with Windows' MediaComposition.
 * `videoBitrate` in bits/s: ~1.4 Mbit/s keeps a 2-minute 1080p screen recording under 30 MB (shareable)
 * (mostly still UI compresses well). Returns ok:false if Windows can't read the video.
 */
export async function muxToMp4(
  video: string,
  audio: string,
  outMp4: string,
  opts: { width?: number; height?: number; videoBitrate?: number; trimStartSeconds?: number } = {},
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { width = 1920, height = 1080, videoBitrate = 1_400_000, trimStartSeconds = 0 } = opts;
  // The audio track passed in must already start at the trimmed point (see recordVideo), so only the video is cut here.
  const trimTicks = Math.max(0, Math.round(trimStartSeconds * 10_000_000));
  try {
    const out = await runPowerShell(String.raw`
# PowerShell 5.1 can't call .Add() on WinRT lists directly; go through the projected ICollection<T>.
function Add-WinRT($list, $item, [Type]$t) { [System.Collections.Generic.ICollection` + "``" + String.raw`1].MakeGenericType($t).GetMethod('Add').Invoke($list, @($item)) | Out-Null }
$comp = New-Object Windows.Media.Editing.MediaComposition
$clip = Await-Op ([Windows.Media.Editing.MediaClip]::CreateFromFileAsync((Get-File ${psQuote(video)}))) ([Windows.Media.Editing.MediaClip])
$clip.TrimTimeFromStart = [TimeSpan]::FromTicks(${trimTicks})
Add-WinRT $comp.Clips $clip ([Windows.Media.Editing.MediaClip])
$bg = Await-Op ([Windows.Media.Editing.BackgroundAudioTrack]::CreateFromFileAsync((Get-File ${psQuote(audio)}))) ([Windows.Media.Editing.BackgroundAudioTrack])
Add-WinRT $comp.BackgroundAudioTracks $bg ([Windows.Media.Editing.BackgroundAudioTrack])
$profile = [Windows.Media.MediaProperties.MediaEncodingProfile]::CreateMp4([Windows.Media.MediaProperties.VideoEncodingQuality]::HD1080p)
$profile.Video.Width = ${width}; $profile.Video.Height = ${height}; $profile.Video.Bitrate = ${videoBitrate}
# Highest AAC bitrate Windows' encoder supports; the voice is compressed only this once (the track is lossless WAV).
$profile.Audio = [Windows.Media.MediaProperties.AudioEncodingProperties]::CreateAac(48000, 2, 192000)
$result = Await-OpP ($comp.RenderToFileAsync((New-File ${psQuote(outMp4)}), [Windows.Media.Editing.MediaTrimmingPreference]::Precise, $profile)) ([Windows.Media.Transcoding.TranscodeFailureReason]) ([double])
[Console]::Out.WriteLine("RESULT=$result")
`);
    const result = /RESULT=(\w+)/.exec(out)?.[1];
    return result === "None" ? { ok: true } : { ok: false, reason: `render result: ${result ?? out.trim()}` };
  } catch (err) {
    const msg = (err as Error).message.split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "unknown error";
    return { ok: false, reason: msg.slice(0, 300) };
  }
}
