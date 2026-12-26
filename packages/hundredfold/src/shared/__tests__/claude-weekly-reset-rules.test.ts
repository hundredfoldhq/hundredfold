import { describe, expect, it } from "vitest";
import {
  ledgerRefusal, provesReset, readingDecision, usageForReset, weeklyResetView, FIVE_HOUR_WINDOW_MS,
} from "../claude-weekly-reset-rules.js";
import type { LimitResetAttempt } from "../claude-weekly-reset-store.js";

const NOW = Date.parse("2026-03-10T12:00:00.000Z");
const HOUR = 3_600_000;
const iso = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

/** A reading at the limit, three hours from its own reset, with the week 40% spent: the one that calls for a press. */
function reading(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { five_hour: { utilization: 100, resets_at: iso(3) }, seven_day: { utilization: 40, resets_at: iso(70) }, ...over };
}

const decide = (raw: Record<string, unknown> | undefined) => readingDecision(usageForReset(raw), NOW);

describe("readingDecision", () => {
  it("calls for a press when every condition holds, in either shape of the reading", () => {
    expect(decide(reading())).toEqual({ press: true, windowResetsAt: NOW + 3 * HOUR });
    expect(decide({ limits: [{ kind: "session", percent: 100, resets_at: iso(3) }, { kind: "weekly_all", percent: 40 }] })).toMatchObject({ press: true });
  });

  it.each<[string, Record<string, unknown> | undefined]>([
    ["no reading", undefined],
    ["the 5-hour window below 100%", reading({ five_hour: { utilization: 99, resets_at: iso(3) } })],
    ["a percentage that only rounds up to 100", reading({ five_hour: { utilization: 99.6, resets_at: iso(3) } })],
    ["the two statements of the window disagreeing", reading({ limits: [{ kind: "session", percent: 99, resets_at: iso(3) }] })],
    ["no 5-hour window", reading({ five_hour: null })],
    ["a 5-hour window with no percentage", reading({ five_hour: { resets_at: iso(3) } })],
    ["a percentage that is not a number", reading({ five_hour: { utilization: "100", resets_at: iso(3) } })],
    ["no reset time", reading({ five_hour: { utilization: 100, resets_at: null } })],
    ["an unreadable reset time", reading({ five_hour: { utilization: 100, resets_at: "soon" } })],
    ["two different reset times", reading({ limits: [{ kind: "session", percent: 100, resets_at: iso(2) }] })],
    ["a natural reset under an hour away", reading({ five_hour: { utilization: 100, resets_at: iso(59 / 60) } })],
    ["a reset time further off than a window", reading({ five_hour: { utilization: 100, resets_at: iso(9) } })],
    ["no weekly window", reading({ seven_day: null })],
    ["a weekly window with no percentage", reading({ seven_day: {} })],
    ["a week 90% spent", reading({ seven_day: { utilization: 90 } })],
    ["the two statements of the week disagreeing", reading({ limits: [{ kind: "weekly_all", percent: 95 }] })],
    ["a limits list that is not a list", reading({ limits: {} })],
    ["one model's week spent", reading({ limits: [{ kind: "session", percent: 100, resets_at: iso(3) }, { kind: "weekly_all", percent: 40 }, { kind: "weekly_scoped", percent: 100, scope: { model: { display_name: "Fable" } } }] })],
    ["one model's week spent, in a named bucket", reading({ seven_day_opus: { utilization: 100, resets_at: iso(70) } })],
    ["a bucket that engine health would round up to spent", reading({ limits: [{ kind: "weekly_scoped", percent: 99.6 }] })],
    ["a spent limit of a kind not seen before", reading({ limits: [{ kind: "monthly_all", percent: 100 }] })],
  ])("does nothing with %s", (_name, raw) => {
    expect(decide(raw)).toMatchObject({ press: false });
  });

  const listed = [{ kind: "session", percent: 100, resets_at: iso(3) }, { kind: "weekly_all", percent: 40 }, { kind: "weekly_scoped", percent: 80 }];
  const spent = { utilization: 100, resets_at: null };

  it.each<[string, Record<string, unknown>]>([
    ["other windows with room", { limits: listed, seven_day_opus: { utilization: 80 } }],
    ["spent credits beside the list", { limits: listed, extra_usage: spent, spend: spent, usage_credits: spent }],
    ["spent extra usage, with no list", { extra_usage: spent }],
  ])("is not held back by %s", (_name, over) => {
    expect(decide(reading(over))).toMatchObject({ press: true });
  });
});

describe("provesReset", () => {
  const window = NOW + 3 * HOUR;
  const after = (raw: Record<string, unknown> | undefined) => provesReset(usageForReset(raw), window);

  it("takes a 5-hour window that is gone, or below its limit with its reset moved", () => {
    expect(after(reading({ five_hour: null }))).toBe(true);
    expect(after(reading({ five_hour: { utilization: 0, resets_at: null } }))).toBe(true);
    expect(after(reading({ five_hour: { utilization: 2, resets_at: iso(5) } }))).toBe(true);
  });

  it.each<[string, Record<string, unknown> | undefined]>([
    ["no reading", undefined],
    ["a window still at its limit", reading()],
    ["a window below its limit with the same reset", reading({ five_hour: { utilization: 2, resets_at: iso(3) } })],
    ["no weekly window", { five_hour: null }],
    ["a window key that is missing, not null", { seven_day: { utilization: 40 } }],
    ["a gone window the list still says is full", reading({ five_hour: null, limits: [{ kind: "session", percent: 100, resets_at: iso(3) }] })],
  ])("does not take %s", (_name, raw) => {
    expect(after(raw)).toBe(false);
  });
});

function attempt(over: Partial<LimitResetAttempt> = {}): LimitResetAttempt {
  return { account: "claude", identity: "someone", at: iso(-1), windowResetsAt: iso(2), outcome: "uncertain", ...over };
}

describe("ledgerRefusal", () => {
  it("refuses a second attempt in one 5-hour window, whatever the first came to", () => {
    for (const outcome of ["submitting", "uncertain", "needs-person", "not-offered", "used"] as const) {
      expect(ledgerRefusal([attempt({ outcome })], NOW, NOW + 2 * HOUR)).toBeDefined();
    }
    // The first window's reset has passed by the clock, but the press would be in that same window.
    expect(ledgerRefusal([attempt({ at: iso(-2), windowResetsAt: iso(-0.5) })], NOW, NOW - HOUR + FIVE_HOUR_WINDOW_MS - 2 * HOUR)).toBeDefined();
  });

  it("refuses while a next-available date is ahead", () => {
    expect(ledgerRefusal([attempt({ at: iso(-30), windowResetsAt: iso(-28), nextAvailableAt: iso(100) })], NOW)).toBeDefined();
  });

  it("allows a later window", () => {
    expect(ledgerRefusal([attempt({ at: iso(-9), windowResetsAt: iso(-7), nextAvailableAt: iso(-1) })], NOW, NOW + 3 * HOUR)).toBeUndefined();
  });
});

describe("weeklyResetView", () => {
  const view = (attempts: LimitResetAttempt[], pressing = false) =>
    weeklyResetView({ account: "claude", identity: "someone", enabled: true, ledger: { attempts, notOfferedToldAt: {} }, pressing, now: NOW });

  it("says nothing was tried, and never that a reset is available", () => {
    expect(view([])).toEqual({ enabled: true, state: "unknown" });
    expect(view([attempt({ outcome: "used", nextAvailableAt: iso(-1) })])).toEqual({ enabled: true, state: "unknown", lastUsedAt: iso(-1) });
  });

  it("reports a use with when it was and when another may come", () => {
    expect(view([attempt({ outcome: "used", nextAvailableAt: iso(100) })])).toEqual({ enabled: true, state: "used", lastUsedAt: iso(-1), nextAvailableAt: iso(100) });
  });

  it("reads a lost submitting record as uncertain, and one in flight as nothing yet", () => {
    expect(view([attempt({ outcome: "submitting" })]).state).toBe("uncertain");
    expect(view([attempt({ outcome: "submitting" })], true).state).toBe("unknown");
  });

  it("is uncertain over a ledger that cannot be read", () => {
    expect(weeklyResetView({ account: "claude", identity: "someone", enabled: true, ledger: undefined, pressing: false, now: NOW }).state).toBe("uncertain");
  });
});
