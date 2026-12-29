import { describe, expect, it } from "vitest";
import {
  attemptedBefore, datedResetsView, datedUsage, dueUse, expireResets, fiveHourUnder, holdOn, limitReminder, mergeFound, newReset, provesUse, timeReminder,
  type Baseline,
} from "../claude-dated-reset-rules.js";
import type { DatedAttempt, DatedReset, DatedResetKind, DatedResetRecord } from "../claude-dated-reset-store.js";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const NOW = new Date(2026, 9, 6, 12, 0).getTime();
const iso = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

const reset = (kind: DatedResetKind, hours: number, over: Partial<DatedReset> = {}): DatedReset =>
  ({ ...newReset({ account: "claude", kind, useBy: iso(hours), source: "entered" }, NOW), ...over });

interface Levels { five?: number; week?: number; fable?: number; fiveResets?: number; weekResets?: number }

function reading({ five = 40, week = 40, fable = 40, fiveResets = 3, weekResets = 70 }: Levels = {}) {
  return {
    five_hour: { utilization: five, resets_at: iso(fiveResets) },
    seven_day: { utilization: week, resets_at: iso(weekResets) },
    limits: [{ kind: "weekly_scoped", percent: fable, resets_at: iso(weekResets), scope: { model: { display_name: "Fable" } } }],
  };
}

const usage = (levels: Levels = {}) => datedUsage(reading(levels))!;
const due = (given: DatedReset, levels: Levels = {}) => dueUse(given, usage(levels), NOW).map((baseline) => baseline.limit);

describe("dueUse: waiting gains nothing", () => {
  it("uses a reset whose limit is spent and stays so past its use-by date", () => {
    expect(due(reset("weekly", 20), { week: 100 })).toEqual(["weekly"]);
    expect(due(reset("fable", 20), { fable: 100 })).toEqual(["fable"]);
    expect(due(reset("full", 20), { week: 100 })).toEqual(["weekly"]);
  });

  it("waits when the limit reopens by itself before the use-by date", () => {
    expect(due(reset("weekly", 100), { week: 100 })).toEqual([]);
  });

  it("never uses one while the 5-hour window is at its limit, whatever else is spent", () => {
    expect(due(reset("full", 20), { five: 100, week: 100 })).toEqual([]);
    expect(due(reset("weekly", 20), { five: 100, week: 100 })).toEqual([]);
    expect(due(reset("five_hour", 1), { five: 100 })).toEqual([]);
  });
});

describe("dueUse: the last stretch", () => {
  it("uses the fullest limit it gives back", () => {
    expect(due(reset("full", 1), { five: 30, week: 60 })).toEqual(["weekly"]);
    expect(due(reset("fable", 1), { five: 80, fable: 60 })).toEqual(["five_hour"]);
    expect(due(reset("five_hour", 1), { five: 1 })).toEqual(["five_hour"]);
  });

  it.each<[string, number, boolean]>([
    ["2 hours away", 2 * HOUR, false],
    ["just under 2 hours away", 2 * HOUR - MINUTE, true],
    ["just over 10 minutes away", 10 * MINUTE + 1_000, true],
    ["10 minutes away", 10 * MINUTE, false],
    ["already past", -MINUTE, false],
  ])("with the use-by date %s", (_name, ahead, used) => {
    const given = reset("weekly", 0, { useBy: new Date(NOW + ahead).toISOString() });
    expect(due(given).length > 0).toBe(used);
  });

  it("leaves a reset whose limits are untouched", () => {
    expect(due(reset("full", 1), { five: 0, week: 0.5 })).toEqual([]);
  });

  it("leaves one that needs a limit reached first", () => {
    expect(due(reset("full", 1, { needsLimit: true }))).toEqual([]);
  });
});

describe("dueUse: a limit about to reopen by itself", () => {
  const soon = 5 / 60;

  it("is not what a reset is used for, so the next fullest is", () => {
    expect(due(reset("full", 1), { five: 80, week: 60, fiveResets: soon })).toEqual(["weekly"]);
    expect(due(reset("five_hour", 1), { five: 80, fiveResets: soon })).toEqual([]);
    expect(due(reset("weekly", 1), { week: 80, weekResets: soon })).toEqual([]);
  });

  it("does not block a use another limit it gives back justifies, which then proves it", () => {
    const before = dueUse(reset("full", 20), usage({ five: 80, week: 100, fiveResets: soon }), NOW);
    expect(before.map((baseline) => baseline.limit)).toEqual(["weekly"]);
    expect(provesUse(usage({ five: 80, week: 0, fiveResets: soon }), before, NOW)).toBe(true);
  });

  it("gains something by waiting even when it outlasts the use-by date", () => {
    expect(due(reset("weekly", 2 / 60), { week: 100, weekResets: soon })).toEqual([]);
  });

  it("counts again from 10 minutes away", () => {
    expect(due(reset("five_hour", 1), { five: 80, fiveResets: 11 / 60 })).toEqual(["five_hour"]);
  });
});

describe("dueUse: anything missing or unreadable", () => {
  const whole = reading({ week: 100 });
  it.each<[string, Record<string, unknown> | undefined]>([
    ["no reading", undefined],
    ["a 5-hour window that is missing", { ...whole, five_hour: undefined }],
    ["a 5-hour window that is malformed", { ...whole, five_hour: { utilization: "0" } }],
    ["a 5-hour window stated as null with no readable week", { five_hour: null, limits: [] }],
    ["no weekly window", { ...whole, seven_day: null }],
    ["a percentage that is text", { ...whole, seven_day: { utilization: "100", resets_at: iso(70) } }],
    ["a reset time that is not a date", { ...whole, seven_day: { utilization: 100, resets_at: "soon" } }],
    ["a spent window with no reset time", { ...whole, seven_day: { utilization: 100 } }],
    ["two reset times that disagree", { ...whole, limits: [{ kind: "weekly_all", percent: 100, resets_at: iso(60) }] }],
  ])("%s means nothing is used", (_name, raw) => {
    expect(dueUse(reset("weekly", 20), datedUsage(raw), NOW)).toEqual([]);
  });

  it("needs Fable's own window for a Fable reset", () => {
    const { limits: _fable, ...without } = reading({ five: 80 });
    expect(dueUse(reset("fable", 1), datedUsage(without), NOW)).toEqual([]);
    expect(fiveHourUnder(datedUsage(without))).toBe(true);
  });

  it.each<[DatedReset["state"]]>([["used"], ["expired"], ["uncertain"], ["needs-person"]])("a %s reset is never due", (state) => {
    expect(due(reset("weekly", 20, { state }), { week: 100 })).toEqual([]);
  });
});

describe("dueUse: a 5-hour window stated as null", () => {
  const idle = datedUsage({ ...reading({ week: 100 }), five_hour: null })!;

  it("is one that is open with nothing used", () => {
    expect(dueUse(reset("weekly", 20), idle, NOW).map((baseline) => baseline.limit)).toEqual(["weekly"]);
    expect(dueUse(reset("full", 1), idle, NOW).map((baseline) => baseline.limit)).toEqual(["weekly"]);
    expect([fiveHourUnder(idle, 1), dueUse(reset("five_hour", 1), idle, NOW)]).toEqual([true, []]);
  });

  it("proves a weekly use by the week's reading", () => {
    const before = dueUse(reset("weekly", 20), idle, NOW);
    expect(provesUse(datedUsage({ ...reading({ week: 0 }), five_hour: null }), before, NOW)).toBe(true);
    expect(provesUse(datedUsage({ ...reading({ week: 100 }), five_hour: null }), before, NOW)).toBe(false);
  });
});

describe("holdOn: why a reset in its last stretch is not taken", () => {
  const hold = (given: DatedReset, levels: Levels) => holdOn(given, usage(levels), NOW);

  it("names a 5-hour window from 90%", () => {
    expect(hold(reset("weekly", 1), { five: 89 })).toBeUndefined();
    expect(hold(reset("weekly", 1), { five: 90 })).toBe("five-hour-full");
    expect(hold(reset("five_hour", 1), { five: 100 })).toBe("five-hour-full");
  });

  it("names a reset that needs a limit first, until that limit is reached", () => {
    expect(hold(reset("weekly", 1, { needsLimit: true }), {})).toBe("needs-limit");
    expect(hold(reset("weekly", 1, { needsLimit: true }), { week: 100 })).toBeUndefined();
  });

  it("names usage it cannot read", () => {
    expect(holdOn(reset("weekly", 1), datedUsage({ ...reading(), seven_day: null })!, NOW)).toBe("usage-unknown");
  });

  it("is nothing where there is nothing to give back", () => {
    expect(hold(reset("weekly", 1), { week: 0, five: 95 })).toBeUndefined();
    expect(hold(reset("five_hour", 1), { five: 100, fiveResets: 5 / 60 })).toBeUndefined();
  });
});

describe("a 5-hour window stated as null with no readable week", () => {
  const blank = datedUsage({ five_hour: null, limits: [] })!;

  it("is not known to be open, so nothing is opened on it", () => {
    expect([fiveHourUnder(blank), holdOn(reset("five_hour", 1), blank, NOW)]).toEqual([false, "usage-unknown"]);
  });
});

describe("provesUse", () => {
  const before: Baseline[] = [{ limit: "weekly", percent: 100, resetsAt: NOW + 70 * HOUR }];

  it("is a limit that has dropped before it was due to reopen", () => {
    expect(provesUse(usage({ week: 0 }), before, NOW)).toBe(true);
    expect(provesUse(usage({ week: 100 }), before, NOW)).toBe(false);
    expect(provesUse(undefined, before, NOW)).toBe(false);
  });

  it("is not a window that reopened by itself", () => {
    expect(provesUse(usage({ week: 0 }), [{ ...before[0], resetsAt: NOW + 30_000 }], NOW)).toBe(false);
    expect(provesUse(usage({ week: 0 }), before, NOW + 71 * HOUR)).toBe(false);
  });

  it("takes a 5-hour window stated as gone, and no other missing one", () => {
    const five: Baseline[] = [{ limit: "five_hour", percent: 60, resetsAt: NOW + 3 * HOUR }];
    expect(provesUse(datedUsage({ ...reading(), five_hour: null }), five, NOW)).toBe(true);
    expect(provesUse(datedUsage({ ...reading(), seven_day: null }), before, NOW)).toBe(false);
  });
});

describe("attemptedBefore", () => {
  const held = reset("fable", 1);
  const attempt = (over: Partial<DatedAttempt>): DatedAttempt =>
    ({ account: "claude", identity: "me", resetId: "other", kind: "fable", useBy: held.useBy, at: iso(0), outcome: "uncertain", ...over });

  it("rules out the reset itself, and one like it that could not be confirmed", () => {
    expect(attemptedBefore([attempt({ resetId: held.id, outcome: "used" })], "me", held)).toBe(true);
    expect(attemptedBefore([attempt({})], "me", held)).toBe(true);
    expect(attemptedBefore([attempt({ outcome: "submitting" })], "me", held)).toBe(true);
  });

  it("holds across two keys signed in to one Claude account", () => {
    expect(attemptedBefore([attempt({ account: "claude:twin" })], "me", held)).toBe(true);
    expect(attemptedBefore([attempt({ account: "claude:twin", identity: "someone-else" })], "me", held)).toBe(false);
  });

  it("leaves a second reset of one kind after a proven use, and one of another kind", () => {
    expect(attemptedBefore([attempt({ outcome: "used" })], "me", held)).toBe(false);
    expect(attemptedBefore([attempt({ kind: "weekly" })], "me", held)).toBe(false);
  });
});

const record = (...resets: DatedReset[]): DatedResetRecord => ({ resets, attempts: [], accounts: {} });

describe("mergeFound", () => {
  const sameDayLater = { kind: "fable" as const, useBy: NOW + 8 * HOUR };

  it("takes Claude Code's time for an entered reset of the same kind and day", () => {
    const kept = record(reset("fable", 6, { needsLimit: true }));
    mergeFound(kept, "claude", sameDayLater, NOW);
    expect(kept.resets).toEqual([expect.objectContaining({ useBy: iso(8), source: "claude", state: "held" })]);
    expect(kept.resets[0]).not.toHaveProperty("needsLimit");
  });

  it("adds one for another day, kind or account, and after one was used", () => {
    for (const given of [reset("fable", 40), reset("weekly", 6), reset("fable", 6, { account: "claude:other" }), reset("fable", 6, { state: "used" })]) {
      const kept = record(given);
      mergeFound(kept, "claude", sameDayLater, NOW);
      expect(kept.resets).toHaveLength(2);
    }
  });

  it("adds none while one like it is unconfirmed", () => {
    const kept = record(reset("fable", 6, { state: "uncertain" }));
    mergeFound(kept, "claude", sameDayLater, NOW);
    expect(kept.resets).toHaveLength(1);
  });
});

describe("mergeFound: what was already told of a reset that turns out to last longer", () => {
  const TOLD = ["3d", "24h", "3h", "held-back", "blocked", "full:weekly:1"];
  it.each<[string, number, string[]]>([
    ["past its last 3 hours", 8, ["3d", "24h", "blocked", "full:weekly:1"]],
    ["past its last 2 hours", 2.5, ["3d", "24h", "3h", "blocked", "full:weekly:1"]],
    ["within its last 2 hours", 1.5, TOLD],
    ["no longer at all", 1, TOLD],
  ])("%s", (_name, hours, kept) => {
    const held = record(reset("fable", 1, { reminded: [...TOLD] }));
    mergeFound(held, "claude", { kind: "fable", useBy: NOW + hours * HOUR }, NOW);
    expect(held.resets.map((each) => each.reminded)).toEqual([kept]);
  });
});

describe("expiry and the view", () => {
  it("expires what has passed its date, and keeps an unconfirmed one to be checked", () => {
    const kept = record(reset("weekly", -1), reset("full", -1, { state: "needs-person" }), reset("fable", -1, { state: "uncertain" }), reset("fable", 5));
    expect(expireResets(kept, NOW)).toBe(true);
    expect(kept.resets.map((each) => each.state)).toEqual(["expired", "expired", "uncertain", "held"]);
    expect(expireResets(kept, NOW)).toBe(false);
  });

  it("says which held reset was tried already, and so is only reminded of", () => {
    const tried = reset("fable", 30);
    const alike = reset("weekly", 30);
    const kept = record(tried, alike, reset("weekly", 60), reset("full", 30, { state: "used" }));
    const attempt = { account: "claude", identity: "me", at: iso(-1), useBy: iso(30) };
    kept.attempts.push({ ...attempt, resetId: tried.id, kind: "fable", outcome: "used" }, { ...attempt, resetId: "gone", kind: "weekly", outcome: "uncertain" });
    const view = datedResetsView(kept, "claude", NOW);
    expect(view.resets.filter((each) => each.remindOnly).map((each) => each.id)).toEqual([tried.id, alike.id]);
    expect(view.resets.filter((each) => "remindOnly" in each)).toHaveLength(2);
  });

  it("does not say so while the first try is still being confirmed, through either key", () => {
    const kept = record(reset("fable", 30), reset("fable", 30, { account: "claude:twin" }));
    kept.attempts.push({ account: "claude", identity: "me", resetId: kept.resets[0].id, kind: "fable", useBy: iso(30), at: iso(0), outcome: "submitting" });
    for (const account of ["claude", "claude:twin"]) expect(datedResetsView(kept, account, NOW, "me").resets[0]).not.toHaveProperty("remindOnly");
    kept.attempts[0].outcome = "uncertain";
    expect(datedResetsView(kept, "claude:twin", NOW, "me").resets[0].remindOnly).toBe(true);
  });

  it("says so too of one tried through another key signed in to the same Claude account", () => {
    const kept = record(reset("fable", 30));
    kept.attempts.push({ account: "claude:twin", identity: "me", resetId: "gone", kind: "fable", useBy: iso(30), at: iso(-1), outcome: "uncertain" });
    expect(datedResetsView(kept, "claude", NOW, "me").resets[0].remindOnly).toBe(true);
    expect(datedResetsView(kept, "claude", NOW, "someone-else").resets[0]).not.toHaveProperty("remindOnly");
  });

  it("says an account's resets soonest first, and nothing of another's", () => {
    const kept = record(reset("full", 30), reset("fable", -1), reset("weekly", 5, { account: "claude:other" }));
    kept.accounts.claude = { autoUse: true, offered: "yes", checkedAt: iso(-1) };
    const view = datedResetsView(kept, "claude", NOW);
    expect(view).toMatchObject({ autoUse: true, offered: "yes", checkedAt: iso(-1) });
    expect(view.resets.map((each) => [each.kind, each.state])).toEqual([["fable", "expired"], ["full", "held"]]);
    expect(datedResetsView(undefined, "claude", NOW)).toEqual({ autoUse: false, offered: "unknown", resets: [] });
  });
});

describe("reminders", () => {
  it("come at 3 days, 24 hours and 3 hours, each once", () => {
    const given = reset("fable", 100);
    const told: string[][] = [];
    for (const hours of [0, 27, 28, 76, 77, 97, 99]) {
      const reminder = timeReminder(given, NOW + hours * HOUR);
      if (reminder) given.reminded.push(...reminder.keys);
      told.push(reminder?.keys ?? []);
    }
    expect(told).toEqual([[], [], ["3d"], ["3d", "24h"], [], ["3d", "24h", "3h"], []]);
  });

  it("send only the latest one due after time away, and none once past", () => {
    expect(timeReminder(reset("fable", 2), NOW)).toEqual({ keys: ["3d", "24h", "3h"] });
    expect(timeReminder(reset("fable", -2), NOW)).toBeUndefined();
  });

  const sample = (name: string, usedPercent: number, resetsHours = 3) =>
    ({ at: NOW, windows: [{ name, usedPercent, resetsAt: Math.floor((NOW + resetsHours * HOUR) / 1000) }] });

  it("come once per window when a limit the reset gives back is reached", () => {
    const given = reset("fable", 100);
    const first = limitReminder(given, sample("7d Fable", 100), NOW)!;
    given.reminded.push(...first.keys);
    expect(limitReminder(given, sample("7d Fable", 100), NOW)).toBeUndefined();
    expect(limitReminder(given, sample("7d Fable", 100, 200), NOW)).toBeDefined();
    expect(limitReminder(given, sample("5h", 100), NOW)).toBeDefined();
  });

  it.each<[string, DatedResetKind, ReturnType<typeof sample> | undefined]>([
    ["a limit not reached", "weekly", sample("7d", 99)],
    ["a limit it does not give back", "weekly", sample("5h", 100)],
    ["a window that has reopened", "weekly", sample("7d", 100, -1)],
    ["no reading", "weekly", undefined],
  ])("do not come for %s", (_name, kind, given) => {
    expect(limitReminder(reset(kind, 100), given, NOW)).toBeUndefined();
  });
});
