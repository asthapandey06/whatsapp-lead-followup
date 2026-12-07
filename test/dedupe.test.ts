import { describe, expect, it } from "vitest";
import { LeadService } from "../src/services/leadService.js";
import { CLIENT_ID, leadInput, makeDeps } from "./helpers.js";

describe("de-duplication", () => {
  it("merges a repeat enquiry with the same phone inside the window", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);

    const first = await svc.intake(leadInput());
    t.advance(10 * 60_000);
    const second = await svc.intake(leadInput({ source: "NestPortal" }));

    expect(second.duplicate).toBe(true);
    expect(second.lead.id).toBe(first.lead.id);
    expect(t.repo.leads.size).toBe(1);
    expect((await t.repo.getById(first.lead.id))?.duplicateCount).toBe(1);
  });

  it("sends no new WhatsApp messages and schedules no new escalation for a duplicate", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);
    await svc.intake(leadInput());
    const sendsBefore = t.queue.sends.length;
    await svc.intake(leadInput());
    expect(t.queue.sends.length).toBe(sendsBefore);
    expect(t.queue.escalations.length).toBe(1);
  });

  it("creates a new lead once the window has passed", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);
    await svc.intake(leadInput());
    t.advance(25 * 60 * 60_000); // window is 24h in config
    const again = await svc.intake(leadInput());
    expect(again.duplicate).toBe(false);
    expect(t.repo.leads.size).toBe(2);
  });

  it("treats different phones as different leads", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);
    await svc.intake(leadInput());
    const other = await svc.intake(leadInput({ phoneE164: "+971500000102" }));
    expect(other.duplicate).toBe(false);
  });

  it("dedupes per client, not across clients", async () => {
    const t = makeDeps();
    const r1 = await t.repo.createOrDedupe(leadInput(), new Date(0), new Date());
    const r2 = await t.repo.createOrDedupe(leadInput({ clientId: "another-client" }), new Date(0), new Date());
    expect(r1.duplicate).toBe(false);
    expect(r2.duplicate).toBe(false);
    expect(CLIENT_ID).not.toBe("another-client");
  });
});
