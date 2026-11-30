import { describe, expect, it } from "vitest";
import {
  DEFAULT_ESCALATE_MINS, DEFAULT_REMIND_MINS, clampCheckTime, nextDueAt, normaliseInterval, resolveWelfareConfig, welfareStage, welfareStatus,
} from "@/lib/field-ops/welfare";
import { PANIC_MERGE_MS, decidePanic, mapLink, nextPanicStatus } from "@/lib/field-ops/panic";
import { escapeHtml, pendingOrders, renderMarkdown, requiredVersion } from "@/lib/field-ops/post-orders";
import { answerText, csvCell, dataUrlInfo, fieldsSchema, searchTextOf, validateAnswers, type FormField } from "@/lib/field-ops/forms";
import { clampEntryTime, handoverFor, loanDueAt, loanOverdue, loanState, onSite, rollCall, signOutTime } from "@/lib/field-ops/registers";

const T0 = new Date("2026-12-01T10:00:00.000Z");
const min = (n: number) => new Date(T0.getTime() + n * 60_000);

describe("welfare schedule and escalation timing", () => {
  const cfg = resolveWelfareConfig({ welfare_default_mins: "60" }, null);

  it("uses the location's interval over the company default, and 0 switches it off", () => {
    expect(resolveWelfareConfig({ welfare_default_mins: "60" }, 30).intervalMins).toBe(30);
    expect(resolveWelfareConfig({ welfare_default_mins: "60" }, 0).intervalMins).toBe(0);
    expect(resolveWelfareConfig({}, null).intervalMins).toBe(0);
    expect(cfg).toEqual({ intervalMins: 60, remindAfterMins: DEFAULT_REMIND_MINS, escalateAfterMins: DEFAULT_ESCALATE_MINS });
  });

  it("clamps intervals and keeps escalation after the reminder", () => {
    expect(normaliseInterval(3)).toBe(10);
    expect(normaliseInterval(10_000)).toBe(480);
    expect(normaliseInterval(-5)).toBe(0);
    const c = resolveWelfareConfig({ welfare_default_mins: "45", welfare_remind_mins: "20", welfare_escalate_mins: "10" }, null);
    expect(c.escalateAfterMins).toBe(21);
    expect(resolveWelfareConfig({ welfare_default_mins: "junk" }, null).intervalMins).toBe(0);
  });

  it("is due an interval after clock-in, then an interval after each check-in", () => {
    expect(nextDueAt(T0, null, 60)).toEqual(min(60));
    expect(nextDueAt(T0, min(50), 60)).toEqual(min(110));
    // A check-in from before the clock-in (bad phone clock) is ignored.
    expect(nextDueAt(T0, min(-10), 60)).toEqual(min(60));
  });

  it("moves through upcoming, due, reminded and escalated", () => {
    const due = min(60);
    expect(welfareStage(due, min(59), cfg)).toBe("UPCOMING");
    expect(welfareStage(due, min(60), cfg)).toBe("DUE");
    expect(welfareStage(due, min(64), cfg)).toBe("DUE");
    expect(welfareStage(due, min(65), cfg)).toBe("REMIND");
    expect(welfareStage(due, min(69), cfg)).toBe("REMIND");
    expect(welfareStage(due, min(70), cfg)).toBe("ESCALATE");
  });

  it("only applies while clocked in and before the rostered end", () => {
    const shift = { clockInAt: T0, clockOutAt: null, endAt: min(8 * 60) };
    const s = welfareStatus(shift, null, cfg, min(75));
    expect(s).toMatchObject({ stage: "ESCALATE", minutesLate: 15, intervalMins: 60 });
    expect(welfareStatus({ ...shift, clockOutAt: min(30) }, null, cfg, min(75))).toBeNull();
    expect(welfareStatus({ ...shift, clockInAt: null }, null, cfg, min(75))).toBeNull();
    expect(welfareStatus(shift, null, { ...cfg, intervalMins: 0 }, min(75))).toBeNull();
    // The next check would fall after the shift ends: nothing more is asked.
    expect(welfareStatus({ ...shift, endAt: min(50) }, null, cfg, min(55))).toBeNull();
  });

  it("never records a check-in in the future or before the shift", () => {
    expect(clampCheckTime(min(90), min(60), T0)).toEqual(min(60));
    expect(clampCheckTime(min(-30), min(60), T0)).toEqual(T0);
    expect(clampCheckTime(min(20), min(60), T0)).toEqual(min(20));
  });
});

describe("panic alerts: dedupe and acknowledgement", () => {
  const open = (id: string, at: Date, status = "ACTIVE") => ({ id, status, lastSeenAt: at, clientOpId: null });

  it("treats a retried press (same op id) as a duplicate", () => {
    expect(decidePanic("op1", { id: "p1", status: "ACTIVE", lastSeenAt: T0, clientOpId: "op1" }, [], min(1))).toEqual({ kind: "duplicate", id: "p1" });
  });

  it("joins presses while an alert is open and recent, else starts a new one", () => {
    expect(decidePanic("op2", null, [open("p1", T0)], min(5))).toEqual({ kind: "merge", id: "p1" });
    expect(decidePanic("op2", null, [open("p1", T0, "ACKNOWLEDGED")], min(5))).toEqual({ kind: "merge", id: "p1" });
    expect(decidePanic("op2", null, [open("p1", T0)], new Date(T0.getTime() + PANIC_MERGE_MS + 1))).toEqual({ kind: "new" });
    expect(decidePanic("op2", null, [open("p1", T0, "RESOLVED")], min(1))).toEqual({ kind: "new" });
    expect(decidePanic(null, null, [], T0)).toEqual({ kind: "new" });
  });

  it("acknowledges once, resolves once", () => {
    expect(nextPanicStatus("ACTIVE", "acknowledge")).toEqual({ ok: true, status: "ACKNOWLEDGED" });
    expect(nextPanicStatus("ACKNOWLEDGED", "acknowledge").ok).toBe(false);
    expect(nextPanicStatus("ACTIVE", "resolve")).toEqual({ ok: true, status: "RESOLVED" });
    expect(nextPanicStatus("RESOLVED", "resolve").ok).toBe(false);
  });

  it("links a location only when there is one", () => {
    expect(mapLink(-37.8136, 144.9631)).toBe("https://maps.google.com/?q=-37.813600,144.963100");
    expect(mapLink(null, 144)).toBeNull();
  });
});

describe("post orders: version acknowledgement gating", () => {
  const order = (versions: [number, boolean][]) => ({ id: "po1", title: "Night duties", versions: versions.map(([version, requireAck]) => ({ version, requireAck })) });

  it("needs the latest version that requires acknowledgement", () => {
    expect(requiredVersion([{ version: 1, requireAck: true }])).toBe(1);
    expect(requiredVersion([{ version: 1, requireAck: true }, { version: 2, requireAck: true }])).toBe(2);
    expect(requiredVersion([{ version: 1, requireAck: true }, { version: 2, requireAck: false }])).toBe(1);
    expect(requiredVersion([])).toBe(0);
  });

  it("gates until acknowledged, and again after a new version", () => {
    expect(pendingOrders([order([[1, true]])], [])).toHaveLength(1);
    expect(pendingOrders([order([[1, true]])], [{ postOrderId: "po1", version: 1 }])).toHaveLength(0);
    const v2 = order([[1, true], [2, true]]);
    expect(pendingOrders([v2], [{ postOrderId: "po1", version: 1 }])).toEqual([expect.objectContaining({ id: "po1", requiredVersion: 2, current: 2 })]);
    expect(pendingOrders([v2], [{ postOrderId: "po1", version: 2 }])).toHaveLength(0);
  });

  it("doesn't re-gate for a minor correction", () => {
    expect(pendingOrders([order([[1, true], [2, false]])], [{ postOrderId: "po1", version: 1 }])).toHaveLength(0);
    // Someone who never acknowledged still has to.
    expect(pendingOrders([order([[1, true], [2, false]])], [])).toHaveLength(1);
    // Acknowledgements of another post order don't count.
    expect(pendingOrders([order([[1, true]])], [{ postOrderId: "other", version: 5 }])).toHaveLength(1);
  });

  it("renders markdown-lite safely", () => {
    const html = renderMarkdown("# Duties\n\n- Check **doors**\n- Lock *gates*\n\n1. First\n2. Second\n\nCall [base](https://example.com) or `000`.\n<script>alert(1)</script>\n[x](javascript:alert(1))");
    expect(html).toContain("<h2>Duties</h2>");
    expect(html).toContain("<ul><li>Check <strong>doors</strong></li><li>Lock <em>gates</em></li></ul>");
    expect(html).toContain("<ol><li>First</li><li>Second</li></ol>");
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer nofollow">base</a>');
    expect(html).toContain("<code>000</code>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain('href="javascript');
    expect(renderMarkdown('[a](https://x.com/" onmouseover="x)')).not.toContain('onmouseover="');
    expect(escapeHtml(`<a href="x">'`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;");
  });
});

// 1x1 PNG and JPEG headers, base64.
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const JPG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==";

describe("form schema and answer validation", () => {
  const fields: FormField[] = [
    { id: "head", type: "heading", label: "Vehicle", required: false },
    { id: "rego", type: "text", label: "Rego", required: true },
    { id: "km", type: "number", label: "Odometer", required: true, min: 0, max: 999999 },
    { id: "ok", type: "yesno", label: "Tyres OK", required: true },
    { id: "fuel", type: "choice", label: "Fuel", required: false, options: ["Full", "Half", "Low"] },
    { id: "extras", type: "choice", label: "Extras", required: false, options: ["Torch", "Radio"], multiple: true },
    { id: "day", type: "date", label: "Date", required: false },
    { id: "at", type: "time", label: "Time", required: false },
    { id: "when", type: "datetime", label: "When", required: false },
    { id: "pic", type: "photo", label: "Damage", required: false },
    { id: "sig", type: "signature", label: "Signature", required: true },
    { id: "where", type: "location", label: "Where", required: false },
  ];

  it("accepts a good form definition and refuses bad ones", () => {
    expect(fieldsSchema.safeParse(fields).success).toBe(true);
    expect(fieldsSchema.safeParse([]).success).toBe(false);
    expect(fieldsSchema.safeParse([{ id: "a", type: "heading", label: "Only a heading", required: false }]).success).toBe(false);
    expect(fieldsSchema.safeParse([{ id: "a", type: "text", label: "A" }, { id: "a", type: "text", label: "B" }]).success).toBe(false);
    expect(fieldsSchema.safeParse([{ id: "c", type: "choice", label: "C", options: ["one"] }]).success).toBe(false);
    expect(fieldsSchema.safeParse([{ id: "bad id!", type: "text", label: "A" }]).success).toBe(false);
    expect(fieldsSchema.safeParse([{ id: "n", type: "number", label: "N", min: 5, max: 1 }]).success).toBe(false);
  });

  it("validates every field type, including signature and photo", () => {
    const good = { rego: " ABC123 ", km: "1500", ok: true, fuel: "Half", extras: ["Torch"], day: "2026-12-01", at: "23:15", when: "2026-12-01T23:15", pic: JPG, sig: PNG, where: { lat: -37.8, lng: 144.9, accuracy: 12 }, stray: "ignored" };
    const r = validateAnswers(fields, good);
    expect(r.problems).toEqual([]);
    expect(r.clean).toMatchObject({ rego: "ABC123", km: 1500, ok: true, fuel: "Half", extras: ["Torch"], sig: PNG, where: { lat: -37.8, lng: 144.9, accuracy: 12 } });
    expect(r.clean).not.toHaveProperty("stray");
    expect(r.clean).not.toHaveProperty("head");

    const bad = (patch: Record<string, unknown>) => validateAnswers(fields, { ...good, ...patch }).problems[0];
    expect(bad({ rego: "" })).toMatch(/Rego.*required/);
    expect(bad({ km: -1 })).toMatch(/at least 0/);
    expect(bad({ km: "abc" })).toMatch(/number/);
    expect(bad({ ok: "yes" })).toMatch(/yes or no/);
    expect(bad({ fuel: "Diesel" })).toMatch(/choices/);
    expect(bad({ fuel: ["Full", "Low"] })).toMatch(/one choice/);
    expect(bad({ day: "2026-13-45" })).toMatch(/valid date/);
    expect(bad({ at: "25:00" })).toMatch(/valid time/);
    expect(bad({ sig: null })).toMatch(/Signature.*required/);
    expect(bad({ sig: JPG })).toMatch(/must be a PNG/);
    expect(bad({ sig: "data:image/png;base64,!!!" })).toMatch(/couldn't be read/);
    expect(bad({ pic: "data:text/html;base64,PGgxPg==" })).toMatch(/couldn't be read/);
    expect(bad({ where: { lat: 200, lng: 0 } })).toMatch(/location/);
  });

  it("limits image size and counts bytes from base64", () => {
    expect(dataUrlInfo(PNG)).toEqual({ mime: "image/png", bytes: expect.any(Number) });
    expect(dataUrlInfo(`data:image/png;base64,${"A".repeat(2_700_000)}`)).toBeNull();
    expect(dataUrlInfo("not a data url")).toBeNull();
  });

  it("makes answers searchable and exportable", () => {
    const { clean } = validateAnswers(fields, { rego: "XYZ987", km: 10, ok: false, sig: PNG });
    const text = searchTextOf(fields, clean, ["Vehicle check", "Sam Guard"]);
    expect(text).toContain("xyz987");
    expect(text).toContain("no");
    expect(text).toContain("sam guard");
    expect(text).not.toContain("base64");
    expect(answerText({ type: "signature" }, PNG)).toBe("Signed");
    expect(answerText({ type: "yesno" }, true)).toBe("Yes");
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
  });
});

describe("visitor register and key register", () => {
  const v = (id: string, siteId: string, inAt: Date, outAt: Date | null) => ({ id, siteId, name: id, company: null, host: null, badgeNo: null, signedInAt: inAt, signedOutAt: outAt });

  it("works out who is on site, oldest sign-in first", () => {
    const rows = [v("b", "s1", min(10), null), v("a", "s1", min(0), null), v("c", "s1", min(5), min(20)), v("future", "s1", min(100), null)];
    expect(onSite(rows, min(30)).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("builds a roll-call grouped by location", () => {
    const rows = [v("a", "s2", min(0), null), v("b", "s1", min(1), null), v("c", "s1", min(2), null), v("d", "s1", min(3), min(4))];
    const rc = rollCall(rows, (id) => (id === "s1" ? "Alpha" : "Bravo"), min(10));
    expect(rc.total).toBe(3);
    expect(rc.sites.map((s) => [s.siteName, s.count])).toEqual([["Alpha", 2], ["Bravo", 1]]);
  });

  it("keeps sign-out times sensible", () => {
    expect(signOutTime(min(10), min(5), min(20))).toEqual(min(10));
    expect(signOutTime(min(10), min(30), min(20))).toEqual(min(20));
    expect(signOutTime(min(10), null, min(20))).toEqual(min(20));
  });

  it("flags keys not returned by their due time (12 hours by default)", () => {
    const out = { issuedAt: T0, dueBackAt: min(60), returnedAt: null };
    expect(loanOverdue(out, min(59))).toBe(false);
    expect(loanOverdue(out, min(61))).toBe(true);
    expect(loanState(out, min(61))).toBe("OVERDUE");
    expect(loanState({ ...out, returnedAt: min(70) }, min(80))).toBe("RETURNED");
    const noDue = { issuedAt: T0, dueBackAt: null, returnedAt: null };
    expect(loanDueAt(noDue)).toEqual(min(12 * 60));
    expect(loanState(noDue, min(11 * 60))).toBe("OUT");
    expect(loanState(noDue, min(12 * 60 + 1))).toBe("OVERDUE");
  });
});

describe("occurrence book", () => {
  const e = (id: string, guardId: string | null, at: Date, category = "HANDOVER") => ({ id, guardId, occurredAt: at, category });

  it("shows the next guard handover notes from others in the last 24 hours", () => {
    const now = min(24 * 60 + 30);
    const list = [e("mine", "g1", min(600)), e("old", "g2", min(0)), e("other", "g2", min(700)), e("obs", "g2", min(800), "OBSERVATION"), e("office", null, min(900))];
    expect(handoverFor(list, "g1", now).map((x) => x.id)).toEqual(["office", "other"]);
  });

  it("clamps entry times to now and at most 7 days back", () => {
    expect(clampEntryTime(min(10), T0)).toEqual(T0);
    expect(clampEntryTime(new Date(T0.getTime() - 30 * 86_400_000), T0)).toEqual(new Date(T0.getTime() - 7 * 86_400_000));
    expect(clampEntryTime(null, T0)).toEqual(T0);
  });
});
