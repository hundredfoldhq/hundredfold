import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-limits-"));

/**
 * T101 (call C78) beside the settings and the instance's limits on runs. Two owner accounts, the first confirmed as the
 * operator: the other owner, and a session acting for them, can neither read nor write the operator's calendar settings,
 * and keep the company's own limits on runs, which are not personal to anyone.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
  // The limits are written into config.yaml, which a bare home has not got.
  fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "config.yaml"), "engines:\n  default: claude\n  claude:\n    bin: claude\n    model: opus\ncalendar:\n  enabled: true\n");
}, 90_000);
afterAll(async () => { await h?.close(); });

const as = (who: "op" | "other", method: string, url: string, body?: unknown) => w.asOwner(h, who === "op" ? s.op : s.other, method, url, body);

describe("the operator's calendar settings", () => {
  it("are refused to the other owner to read and to write, and the operator reads and writes them", async () => {
    expect((await as("op", "GET", "/api/calendar/config")).status).toBe(200);
    for (const [method, url, body] of [
      ["GET", "/api/calendar/config?owner=%40operator", undefined],
      ["PATCH", "/api/calendar/config", { owner: "@operator", set: { field: "runsEnabled", value: false } }],
      ["PUT", "/api/calendar/config", { owner: "@operator", text: "x" }],
    ] as const) {
      const reply = await as("other", method, url, body);
      expect([method, url, reply.status]).toEqual([method, url, 403]);
    }
    // Their own are theirs, and are not the operator's.
    const own = await as("other", "GET", "/api/calendar/config");
    expect(own.status).toBe(200);
    expect(own.body.owner).toBe(s.other.slot);
    expect(own.body.may.changeSettings).toBe(true);
  });
});

describe("the instance's limits on runs", () => {
  it("stay another owner's to read and to change: the company's, not the operator's own", async () => {
    const mine = await as("other", "GET", "/api/calendar/config");
    expect(mine.body.may).toMatchObject({ changeLimits: true });
    expect(mine.body.instance.limits).toBeTruthy();
    expect(mine.body.allowed).toBeDefined();
    // What it is measured against leaves out the operator's own calendar, and the operator's view is the same as before.
    expect(mine.body.spend.map((row: { owner: string }) => row.owner)).not.toContain("@operator");
    expect((await as("op", "GET", "/api/calendar/config")).body.spend.map((row: { owner: string }) => row.owner)).toContain("@operator");
    const changed = await as("other", "PATCH", "/api/calendar/limits", { set: { concurrency: 3 } });
    expect(changed.status, changed.text).toBe(200);
    // It went where the settings screen's own write puts it: the instance's config file.
    expect(fs.readFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "config.yaml"), "utf8")).toMatch(/concurrency: 3/);
  });

  it("are not a board member's, a paired browser's or a browser with no account's", async () => {
    const paired = await w.pairBrowser(h, "Kitchen tablet");
    const reply = await h.request("PATCH", "/api/calendar/limits", { cookie: paired, body: { set: { concurrency: 5 } } });
    expect(reply.status).toBe(403);
  });
});

describe("a session acting for a person", () => {
  const sessionFor = async (person: string | undefined, sourceRef = `web:${Math.random()}`) => {
    const registry = await import("../../sessions/registry.js");
    const requesters = await import("../../calendar/privacy/requesters.js");
    const { sessionCalendars } = await import("../../calendar/privacy/session-calendars.js");
    const id = registry.createSession({ engine: "claude", source: "web", sourceRef, employee: "alice" } as never).id;
    if (person) requesters.recordRequester(h.db, id, requesters.startedRequester(person));
    return sessionCalendars(h.db, { kind: "session", sessionId: id, employee: "alice" });
  };

  it("acts for the operator and may use their calendar and change their settings and the limits", async () => {
    const calendars = await sessionFor(s.op.id);
    expect(calendars).toMatchObject({ own: "@operator" });
    expect(calendars.opens("@operator")).toBe(true);
    expect(calendars.actsFor("@operator")).toBe(true);
    expect(calendars.actsForOwner()).toBe(true);
  });

  it("acting for the other owner may not open the operator's calendar nor write their settings, and keeps the limits", async () => {
    const calendars = await sessionFor(s.other.id);
    expect(calendars.own).toBe(s.other.slot);
    expect(calendars.opens("@operator")).toBe(false);
    expect(calendars.actsFor("@operator")).toBe(false);
    expect(calendars.actsFor(s.other.slot)).toBe(true);
    expect(calendars.actsForOwner()).toBe(true);
    const { resolveCalendarOwner, mayChangeLimits, mayChangeSettings } = await import("../../calendar/caller.js");
    const caller = { kind: "session" as const, calendars, actor: "x", sessionId: "x" };
    expect(resolveCalendarOwner(caller, "@operator")).toMatchObject({ ok: false, status: 403 });
    expect(mayChangeSettings(caller, "@operator")).toBe(false);
    expect(mayChangeLimits(caller)).toBe(true);
  });

  it("acting for nobody, or a scheduler run, still has no say over the limits, and the gateway's own work still opens the operator's", async () => {
    const nobody = await sessionFor(undefined);
    expect(nobody.opens("@operator")).toBe(true);
    expect(nobody.actsForOwner()).toBe(false);
    const run = await sessionFor(s.other.id, "calendar-run:one-operator-limits");
    expect(run.actsForOwner()).toBe(false);
    expect(run.actsFor(s.other.slot)).toBe(false);
  });
});
