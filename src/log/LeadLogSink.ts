import { appendFile, mkdir, stat } from "node:fs/promises";
import { dirname } from "node:path";
import { log } from "./logger.js";

export type LeadEventType =
  | "lead_created"
  | "duplicate"
  | "assigned"
  | "ack_queued"
  | "ack_skipped_no_consent"
  | "message_sent"
  | "message_failed"
  | "contacted"
  | "escalated";

export interface LeadEvent {
  at: Date;
  clientId: string;
  leadId: string;
  event: LeadEventType;
  leadName?: string;
  phone?: string;
  source?: string;
  propertyRef?: string | null;
  area?: string | null;
  agent?: string | null;
  status?: string;
  detail?: string;
}

/** Where lead events are recorded for the brokerage to see (CSV file, Google Sheet, CRM...). */
export interface LeadLogSink {
  record(event: LeadEvent): Promise<void>;
}

const COLUMNS = ["timestamp", "client_id", "lead_id", "event", "lead_name", "phone", "source", "property_ref", "area", "agent", "status", "detail"] as const;

/**
 * Quote a CSV cell, and neutralise spreadsheet formulas: a lead named "=HYPERLINK(...)"
 * must not become a live formula when the manager opens the file in Excel or Sheets.
 */
export function csvCell(value: unknown): string {
  let s = value == null ? "" : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(s) && !/^\+\d+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsvRow(e: LeadEvent): string {
  return [e.at, e.clientId, e.leadId, e.event, e.leadName, e.phone, e.source, e.propertyRef, e.area, e.agent, e.status, e.detail]
    .map(csvCell)
    .join(",");
}

/** Appends one row per event to a CSV file (creates it with a header row if missing). */
export class CsvLeadLogSink implements LeadLogSink {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  record(event: LeadEvent): Promise<void> {
    // Serialise writes so rows never interleave.
    this.chain = this.chain.then(() => this.write(event)).catch((err) => log("ERROR", `CSV log write failed: ${(err as Error).message}`));
    return this.chain;
  }

  private async write(event: LeadEvent): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const exists = await stat(this.path).then(() => true, () => false);
    const header = exists ? "" : COLUMNS.join(",") + "\n";
    await appendFile(this.path, header + toCsvRow(event) + "\n", "utf8");
  }
}

/**
 * Google Sheets adapter: interface stub.
 * To go live: create a Google Cloud service account, share the sheet with it, then
 * implement `record` with the Sheets API `spreadsheets.values.append` call
 * (valueInputOption: "RAW" so formulas are never evaluated).
 */
export class GoogleSheetsLeadLogSink implements LeadLogSink {
  constructor(private readonly spreadsheetId: string) {}

  async record(event: LeadEvent): Promise<void> {
    log("INFO", `[Google Sheets stub] would append "${event.event}" row to sheet ${this.spreadsheetId}`);
  }
}

/** Sends each event to several sinks. One failing sink never blocks the others or the lead flow. */
export class MultiLeadLogSink implements LeadLogSink {
  constructor(private readonly sinks: LeadLogSink[]) {}

  async record(event: LeadEvent): Promise<void> {
    await Promise.all(
      this.sinks.map((s) => s.record(event).catch((err) => log("ERROR", `Lead log sink failed: ${(err as Error).message}`))),
    );
  }
}

/** For tests. */
export class MemoryLeadLogSink implements LeadLogSink {
  readonly events: LeadEvent[] = [];
  async record(event: LeadEvent): Promise<void> {
    this.events.push(event);
  }
}
