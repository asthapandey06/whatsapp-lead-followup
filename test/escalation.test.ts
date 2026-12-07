import { describe, expect, it } from "vitest";
import { escalationDueAt } from "../src/domain/officeHours.js";
import { EscalationService } from "../src/services/escalationService.js";
import { LeadService } from "../src/services/leadService.js";
import { leadInput, makeDeps } from "./helpers.js";

const tokenFrom = (link: string) => new URL(link).searchParams.get("token")!;

describe("escalation", () => {
  it("schedules the check 15 minutes after a lead arrives during office hours", async () => {
    const t = makeDeps(); // Wed 12:00 Dubai
    const r = await new LeadService(t.deps).intake(leadInput());
    expect(t.queue.escalations).toEqual([{ job: { clientId: "demo-palm-crescent", leadId: r.lead.id }, delayMs: 15 * 60_000 }]);
  });

  it("uses the demo override when set", async () => {
    const t = makeDeps({ overrideSeconds: 30 });
    await new LeadService(t.deps).intake(leadInput());
    expect(t.queue.escalations[0]!.delayMs).toBe(30_000);
  });

  it("alerts the manager when nobody marked the lead contacted", async () => {
    const t = makeDeps();
    const r = await new LeadService(t.deps).intake(leadInput());
    t.advance(15 * 60_000);

    const outcome = await new EscalationService(t.deps).check(r.lead.id);

    expect(outcome).toBe("escalated");
    const managerMsg = t.queue.sends.find((s) => s.recipientType === "manager");
    expect(managerMsg).toMatchObject({ to: "+971500000901", template: { name: "lead_escalation" } });
    expect(managerMsg!.params).toEqual(["15 min", "Sara Al Mansoori", "+971500000101", "Lena Varga"]);
    expect((await t.repo.getById(r.lead.id))?.escalatedAt).toBeInstanceOf(Date);
    expect(t.leadLog.events.some((e) => e.event === "escalated")).toBe(true);
  });

  it("does nothing when the agent marked the lead contacted in time", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);
    const r = await svc.intake(leadInput());
    t.advance(5 * 60_000);
    const marked = await svc.markContacted(r.lead.id, tokenFrom(svc.contactedLink(r.lead.id)));
    expect(marked.result).toBe("ok");

    t.advance(10 * 60_000);
    expect(await new EscalationService(t.deps).check(r.lead.id)).toBe("already_contacted");
    expect(t.queue.sends.some((s) => s.recipientType === "manager")).toBe(false);
  });

  it("never alerts the manager twice for one lead (job retried or duplicated)", async () => {
    const t = makeDeps();
    const r = await new LeadService(t.deps).intake(leadInput());
    const esc = new EscalationService(t.deps);
    expect(await esc.check(r.lead.id)).toBe("escalated");
    expect(await esc.check(r.lead.id)).toBe("already_escalated");
    expect(t.queue.sends.filter((s) => s.recipientType === "manager")).toHaveLength(1);
  });

  it("rejects a tampered contacted link", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);
    const a = await svc.intake(leadInput());
    const b = await svc.intake(leadInput({ phoneE164: "+971500000102", name: "Daniel Okafor" }));
    // A's token used for B's lead
    const r = await svc.markContacted(b.lead.id, tokenFrom(svc.contactedLink(a.lead.id)));
    expect(r.result).toBe("invalid");
    expect((await t.repo.getById(b.lead.id))?.status).toBe("new");
  });

  it("rejects an expired contacted link", async () => {
    const t = makeDeps();
    const svc = new LeadService(t.deps);
    const r = await svc.intake(leadInput());
    const token = tokenFrom(svc.contactedLink(r.lead.id));
    t.advance(8 * 24 * 60 * 60_000);
    expect((await svc.markContacted(r.lead.id, token)).result).toBe("expired");
  });
});

describe("office hours", () => {
  const client = {
    timezone: "Asia/Dubai",
    escalationMinutes: 15,
    officeHours: { days: [1, 2, 3, 4, 5, 6], open: "09:00", close: "19:00" },
  };

  it("in hours: now + 15 min", () => {
    // Wed 12:00 Dubai = 08:00Z
    expect(escalationDueAt(new Date("2026-12-02T08:00:00Z"), client).toISOString()).toBe("2026-12-02T08:15:00.000Z");
  });

  it("late evening: next morning 09:15", () => {
    // Wed 22:00 Dubai → Thu 09:15 Dubai = 05:15Z
    expect(escalationDueAt(new Date("2026-12-02T18:00:00Z"), client).toISOString()).toBe("2026-12-03T05:15:00.000Z");
  });

  it("Sunday (office closed): Monday 09:15", () => {
    // Sun 6 Dec 2026 11:00 Dubai → Mon 7 Dec 09:15 Dubai = 05:15Z
    expect(escalationDueAt(new Date("2026-12-06T07:00:00Z"), client).toISOString()).toBe("2026-12-07T05:15:00.000Z");
  });
});
