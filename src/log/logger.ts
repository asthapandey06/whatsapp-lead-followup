/**
 * Tiny console logger tuned for a readable screen recording:
 *   15:02:11  WHATSAPP  → lead +97150*****01  lead_acknowledgement
 * Colours are plain ANSI codes (work in Windows Terminal, VS Code and PowerShell 7).
 */
import { demoBus, stripAnsi } from "./events.js";

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
export const color = {
  dim: c(2),
  bold: c(1),
  red: c(31),
  green: c(32),
  yellow: c(33),
  blue: c(34),
  magenta: c(35),
  cyan: c(36),
  gray: c(90),
};

type Tag = "LEAD" | "DUPLICATE" | "ASSIGN" | "WHATSAPP" | "EMAIL" | "RETRY" | "FAILED" | "CONTACTED" | "ESCALATE" | "SUMMARY" | "INFO" | "ERROR" | "DEMO";

const tagColor: Record<Tag, (s: string) => string> = {
  LEAD: color.cyan,
  DUPLICATE: color.gray,
  ASSIGN: color.blue,
  WHATSAPP: color.green,
  EMAIL: color.magenta,
  RETRY: color.yellow,
  FAILED: color.red,
  CONTACTED: color.green,
  ESCALATE: color.red,
  SUMMARY: color.cyan,
  INFO: color.gray,
  ERROR: color.red,
  DEMO: color.yellow,
};

let quiet = false;
/** Tests call this to keep output clean. */
export function setQuiet(q: boolean): void {
  quiet = q;
}

function time(): string {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

export function log(tag: Tag, message: string, detail?: string): void {
  demoBus.emit("log", { at: Date.now(), tag, message: stripAnsi(message), detail: detail === undefined ? undefined : stripAnsi(detail) });
  if (quiet) return;
  const line = `${color.dim(time())}  ${tagColor[tag](color.bold(tag.padEnd(9)))}  ${message}`;
  console.log(detail ? `${line}\n${" ".repeat(21)}${color.dim(detail)}` : line);
}
