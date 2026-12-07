import { DateTime } from "luxon";
import type { ClientConfig } from "./types.js";

type OfficeHours = ClientConfig["officeHours"];

function hm(s: string): { hour: number; minute: number } {
  const [h, m] = s.split(":").map(Number);
  return { hour: h ?? 0, minute: m ?? 0 };
}

/** Luxon weekday is 1=Mon..7=Sun; config uses 0=Sun..6=Sat (like JS Date). */
function configDay(dt: DateTime): number {
  return dt.weekday % 7;
}

export function isWithinOfficeHours(at: Date, hours: OfficeHours, timezone: string): boolean {
  const local = DateTime.fromJSDate(at, { zone: timezone });
  if (!hours.days.includes(configDay(local))) return false;
  const open = local.set({ ...hm(hours.open), second: 0, millisecond: 0 });
  const close = local.set({ ...hm(hours.close), second: 0, millisecond: 0 });
  return local >= open && local < close;
}

/** Next moment the office is open (or `at` itself if it is open now). */
export function nextOfficeOpening(at: Date, hours: OfficeHours, timezone: string): Date {
  if (isWithinOfficeHours(at, hours, timezone)) return at;
  const local = DateTime.fromJSDate(at, { zone: timezone });
  for (let i = 0; i <= 7; i++) {
    const day = local.plus({ days: i });
    const open = day.set({ ...hm(hours.open), second: 0, millisecond: 0 });
    if (hours.days.includes(configDay(open)) && open > local) return open.toJSDate();
  }
  // No office days configured: never delay.
  return at;
}

/**
 * When should we escalate a lead that arrived at `createdAt`?
 * - During office hours: createdAt + escalationMinutes.
 * - Outside office hours: next opening + escalationMinutes
 *   (so the manager isn't pinged at 2am for a lead nobody could have called yet).
 */
export function escalationDueAt(createdAt: Date, client: Pick<ClientConfig, "officeHours" | "timezone" | "escalationMinutes">): Date {
  const start = nextOfficeOpening(createdAt, client.officeHours, client.timezone);
  return new Date(start.getTime() + client.escalationMinutes * 60_000);
}
