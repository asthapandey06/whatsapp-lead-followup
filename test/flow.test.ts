import { describe, expect, it } from "vitest";
import { csvCell } from "../src/log/LeadLogSink.js";
import { SendError } from "../src/messaging/WhatsAppClient.js";
import { LeadService } from "../src/services/leadService.js";
import { MessageService } from "../src/services/messageService.js";
import { SummaryService } from "../src/services/summaryService.js";
import { leadInput, makeDeps } from "./helpers.js";

describe("consent and assignment", () => {
  it("with consent: acknowledges the lead and alerts the agent", async () => {
    const t = makeDeps();
    const r = await new LeadService(t.deps).intake(leadInput());
    expect(r.agent?.name).toBe("Lena Varga"); // Downtown → Lena
    expect(t.queue.sends.map((s) => s.recipientType)).toEqual(["lead", "agent"]);
    expect(t.queue.sends[0]!.params).toEqual(["Sara", "Palm Crescent Realty", "Lena Varga"]);
    expect(t.queue.sends[1]!.params[4]).toMatch(/^http:\/\/localhost:3000\/leads\/[0-9a-f-]+\/contacted\?token=/);
  });

  it("without consent: no WhatsApp to the lead, agent still alerted", async () => {
    const t = makeDeps();
    const r = await new LeadService(t.deps).intake(leadInput({ whatsappConsent: false }));
    expect(t.queue.sends.map((s) => s.recipientType)).toEqual(["agent"]);
    const skipped = [...t.repo.messages.values()].find((m) => m.recipientType === "lead");
    expect(skipped?.status).toBe("skipped");
    expect(t.leadLog.events.map((e) => e.event)).toContain("ack_skipped_no_consent");
    expect(r.duplicate).toBe(false);
  });

  it("round-robins within an area, falls back to everyone for unknown areas", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);
    const names: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await svc.intake(leadInput({ phoneE164: `+97150000030${i}`, area: "Atlantis" }));
      names.push(r.agent!.name);
    }
    expect(names).toEqual(["Omar Siddiq", "Lena Varga", "Karan Mehta", "Omar Siddiq"]);
  });
});

describe("failed messages", () => {
  it("marks retryable errors as retryable and records the attempt", async () => {
    const t = makeDeps({ failingNumbers: ["+971500000101"] });
    await new LeadService(t.deps).intake(leadInput());
    const job = t.queue.sends[0]!;
    const svc = new MessageService(t.deps);
    await expect(svc.processSend(job, 1)).rejects.toMatchObject({ retryable: true });
    expect((await t.repo.getMessage(job.messageId))?.attempts).toBe(1);
  });

  it("does not resend a message that was already sent", async () => {
    const t = makeDeps();
    await new LeadService(t.deps).intake(leadInput());
    const job = t.queue.sends[0]!;
    const svc = new MessageService(t.deps);
    await svc.processSend(job, 1);
    await svc.processSend(job, 2);
    expect(t.whatsapp.sent).toHaveLength(1);
  });

  it("after the final attempt: marks failed and emails the manager", async () => {
    const t = makeDeps();
    await new LeadService(t.deps).intake(leadInput());
    const job = t.queue.sends[0]!;
    await new MessageService(t.deps).handleFinalFailure(job, 5, new SendError("WhatsApp API 503", true).message);

    expect((await t.repo.getMessage(job.messageId))?.status).toBe("failed");
    expect(t.email.sent).toHaveLength(1);
    expect(t.email.sent[0]).toMatchObject({ to: "rania.manager@palmcrescent.example" });
    expect(t.email.sent[0]!.body).toContain("after 5 attempts");
  });
});

describe("summary and CSV", () => {
  it("computes the daily summary", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);
    const a = await svc.intake(leadInput());
    await svc.intake(leadInput({ phoneE164: "+971500000102", whatsappConsent: false }));
    t.advance(6 * 60_000);
    await svc.markContacted(a.lead.id, new URL(svc.contactedLink(a.lead.id)).searchParams.get("token")!);

    const s = await new SummaryService(t.deps).daily("demo-palm-crescent");
    expect(s).toMatchObject({ date: "2026-12-02", newLeads: 2, contacted: 1, stillOpen: 1, averageMinutesToContact: 6, noWhatsappConsent: 1, escalations: 0 });
  });

  it("neutralises spreadsheet formulas but keeps phone numbers readable", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell("+971500000101")).toBe("+971500000101");
    expect(csvCell("a,b")).toBe('"a,b"');
  });
});
