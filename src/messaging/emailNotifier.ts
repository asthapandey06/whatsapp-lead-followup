import { log } from "../log/logger.js";

export interface EmailMessage {
  to: string;
  subject: string;
  body: string;
}

/** Email channel for internal alerts (send failures, daily summary). */
export interface EmailNotifier {
  send(msg: EmailMessage): Promise<void>;
}

/** Prints the email instead of sending it. Swap for SMTP / SES / Postmark when going live. */
export class ConsoleEmailNotifier implements EmailNotifier {
  readonly sent: EmailMessage[] = [];

  async send(msg: EmailMessage): Promise<void> {
    this.sent.push(msg);
    log("EMAIL", `→ ${msg.to}  "${msg.subject}"`, msg.body.split("\n").join("\n" + " ".repeat(21)));
  }
}
