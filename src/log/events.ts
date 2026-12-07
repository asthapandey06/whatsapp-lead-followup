import { EventEmitter } from "node:events";

/**
 * In-process event feed. The demo's browser view listens to it; nothing else depends on it,
 * and with no listeners attached emitting costs nothing.
 */
export interface LogEvent {
  at: number;
  tag: string;
  message: string;
  detail?: string;
}

export interface WhatsAppEvent {
  at: number;
  recipientType: string; // "lead" | "agent" | "manager"
  recipientName: string;
  to: string;
  template: string;
  text: string;
}

export const demoBus = new EventEmitter();
demoBus.setMaxListeners(50);

// eslint-disable-next-line no-control-regex
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
