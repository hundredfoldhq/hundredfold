import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pressDatedReset } from "../../engines/claude-limit-reset-press.js";
import {
  answeredWith, confirmation, fakeCli, IDLE, MENU, NO_MATCH, ONE_OFF_MENU, TEST_TIMINGS, USED,
} from "../../engines/__tests__/fake-limit-reset-cli.js";
import { newReset } from "../../shared/claude-dated-reset-rules.js";
import { readWeeklyResetLedger, setWeeklyResetOptIn, writeWeeklyResetLedger } from "../../shared/claude-weekly-reset-store.js";
import { changeDatedResets, readDatedResets, type DatedReset, type DatedResetKind } from "../../shared/claude-dated-reset-store.js";
import { claudeProfileFromDir } from "../../shared/claude-profile.js";
import { CLAUDE_DATED_RESET_FILE, CLAUDE_WEEKLY_RESET_FILE, CLAUDE_WEEKLY_RESET_LEDGER_FILE } from "../../shared/paths.js";
import { recordClaudeRateLimit } from "../../shared/usageAwareness.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { ClaudeDatedResets, type DatedResetDeps } from "../claude-dated-reset.js";
import { oneResetRun } from "../claude-limit-reset-lock.js";

/** Never the real CLI: the reading is a stand-in, and the press runs against a fake terminal. */

const HOUR = 3_600_000;
const dirs = ["work", "twin"].map((name) => fs.mkdtempSync(path.join(os.tmpdir(), `hf-dated-${name}-`)));
const [workKey, twinKey] = dirs.map((dir) => `claude:${claudeProfileFromDir(dir).key}`);
const config = { engines: { claude: { bin: "/nonexistent/claude", accounts: { work: { configDir: dirs[0] }, twin: { configDir: dirs[1] } } } } } as unknown as HundredfoldConfig;

/** A minute on the clock, so that the screen can state it exactly. */
const soon = (hours: number) => new Date(Date.now() + hours * HOUR).setSeconds(0, 0);
const iso = (ms: number) => new Date(ms).toISOString();

interface Levels { five?: number; week?: number; fable?: number }

const reading = ({ five = 40, week = 40, fable = 40 }: Levels = {}) => ({
  five_hour: { utilization: five, resets_at: iso(soon(3)) },
  seven_day: { utilization: week, resets_at: iso(soon(70)) },
  limits: [{ kind: "weekly_scoped", percent: fable, resets_at: iso(soon(70)), scope: { model: { display_name: "Fable" } } }],
});

type Screens = NonNullable<Parameters<typeof fakeCli>[0]>;

/** A login whose command asks about a Fable reset, and takes it on Yes. */
const offering = (useBy: number, over: Screens = {}): Screens =>
  ({ typed: () => ONE_OFF_MENU, entered: confirmation("Fable", useBy), confirmed: USED, ...over });

interface World {
  screens: Screens;
  before?: Levels;
  after?: Levels;
  over?: Partial<DatedResetDeps>;
}

/** Readings: `before` until Yes has been said, then `after`. */
function world({ screens, before = { fable: 80 }, after = { fable: 0, five: 0 }, over = {} }: World) {
  const terminals: Array<ReturnType<typeof fakeCli>> = [];
  const notices: string[] = [];
  const said = () => terminals.some((cli) => cli.log.filter((key) => key === "\r").length > 1);
  const deps: Partial<DatedResetDeps> = {
    identity: (profile) => profile?.dir ?? "default",
    fetchedAt: () => Date.now() + 60_000,
    usageCopyMs: 5,
    readUsage: vi.fn(async () => reading(said() ? after : before)),
    press: vi.fn(async (_config, _profile, input) => {
      const cli = fakeCli(screens);
      terminals.push(cli);
      return pressDatedReset({ bin: "claude", cwd: ".", env: {}, timings: TEST_TIMINGS, spawn: cli.spawn, ...input });
    }),
    cleared: vi.fn(async () => {}),
    notify: (message, done) => { notices.push(message); done(true); },
    sample: () => undefined,
    proofDelaysMs: [0],
    ...over,
  };
  const service = new ClaudeDatedResets(deps);
  const yes = () => terminals.reduce((total, cli) => total + Math.max(0, cli.log.filter((key) => key === "\r").length - 1), 0);
  return { service, deps: deps as Required<Pick<DatedResetDeps, "readUsage" | "press" | "cleared">>, notices, terminals, yes };
}

function hold(kind: DatedResetKind, useBy: number, account = "claude", over: Partial<DatedReset> = {}): string {
  const reset = { ...newReset({ account, kind, useBy: iso(useBy), source: "entered" }, Date.now()), ...over };
  changeDatedResets((record) => { record.resets.push(reset); });
  return reset.id;
}
const autoUse = (account = "claude", enabled = true) => changeDatedResets((record) => { record.accounts[account] = { ...record.accounts[account], autoUse: enabled }; });
/** Lets the next look open a terminal again, as a day later would. */
const aDayOn = () => changeDatedResets((record) => { for (const account of Object.values(record.accounts)) delete account.ranAt; });
const stored = () => readDatedResets()!;
const states = () => stored().resets.map((reset) => reset.state);
const outcomes = () => stored().attempts.map((attempt) => attempt.outcome);
const told = (notices: string[], part: string) => notices.filter((notice) => notice.includes(part)).length;
/** Lets the next look come after the short wait between runs, but within the hour. */
const minutesOn = () => changeDatedResets((record) => {
  for (const account of Object.values(record.accounts)) account.ranAt = iso(Date.now() - 20 * 60_000);
});

beforeEach(() => fs.rmSync(CLAUDE_DATED_RESET_FILE, { recursive: true, force: true }));

describe("off or empty", () => {
  it("does nothing at all with nothing held and nothing switched on", async () => {
    const { service, deps, notices } = world({ screens: {} });
    await service.evaluate(config);
    expect([vi.mocked(deps.readUsage).mock.calls.length, vi.mocked(deps.press).mock.calls.length, notices]).toEqual([0, 0, []]);
    expect(fs.existsSync(CLAUDE_DATED_RESET_FILE)).toBe(false);
  });

  it("only reminds of a due reset when automatic use is off", async () => {
    hold("fable", soon(1));
    const { service, deps, notices } = world({ screens: offering(soon(1)) });
    await service.evaluate(config);
    expect([vi.mocked(deps.readUsage).mock.calls.length, vi.mocked(deps.press).mock.calls.length]).toEqual([0, 0]);
    expect(told(notices, "must be used by")).toBe(1);
  });
});

describe("a use", () => {
  const useBy = soon(1);
  beforeEach(() => { autoUse(); hold("fable", useBy); });

  it("says Yes once, is proven by a later reading, told once and clears the limit", async () => {
    const screens = offering(useBy);
    const { service, deps, notices, yes } = world({ screens });
    await service.evaluate(config);
    screens.entered = answeredWith("No reset to use");
    aDayOn();
    await service.evaluate(config);
    expect([states(), outcomes(), yes()]).toEqual([["used"], ["used"], 1]);
    expect([told(notices, "Used the Fable limit reset"), vi.mocked(deps.cleared).mock.calls.length]).toEqual([1, 1]);
    expect(stored().accounts.claude).toMatchObject({ offered: "yes", checkedAt: expect.any(String) });
  });

  it("records the attempt before Yes is said", async () => {
    const seen: string[][] = [];
    let enters = 0;
    const { service } = world({ screens: offering(useBy, { onEnter: () => { if (++enters === 2) seen.push(outcomes()); } }) });
    await service.evaluate(config);
    expect(seen).toEqual([["submitting"]]);
  });

  it.each<[string, Levels]>([
    ["nothing refilled", { fable: 80 }],
    ["only the 5-hour window moved", { fable: 80, five: 0 }],
  ])("is uncertain with %s afterwards, told once, and never tried again", async (_name, after) => {
    const { service, deps, notices, yes } = world({ screens: offering(useBy), after });
    await service.evaluate(config);
    aDayOn();
    await service.evaluate(config);
    expect([states(), outcomes(), yes()]).toEqual([["uncertain"], ["uncertain"], 1]);
    expect([told(notices, "could not confirm it"), vi.mocked(deps.cleared).mock.calls.length]).toEqual([1, 0]);
  });

  it.each<[string, Screens]>([
    ["a reset of another kind", { typed: () => ONE_OFF_MENU, entered: confirmation("weekly", useBy) }],
    ["a reset for another day", { typed: () => ONE_OFF_MENU, entered: confirmation("Fable", useBy + 3 * 24 * HOUR) }],
    ["a question it does not know", { typed: () => ONE_OFF_MENU, entered: confirmation("monthly", useBy) }],
  ])("leaves %s to a person, with no Yes", async (_name, screens) => {
    const { service, notices, yes, terminals } = world({ screens });
    await service.evaluate(config);
    expect([states()[0], outcomes(), yes()]).toEqual(["needs-person", [], 0]);
    expect(terminals[0].log).toContain("\x1b");
    expect(told(notices, "did not offer it as expected")).toBe(1);
  });

  it("corrects the date instead when Claude Code states a later time the same day than the last stretch", async () => {
    const later = new Date(useBy).setHours(23, 59, 0, 0);
    const { service, yes } = world({ screens: offering(later) });
    await service.evaluate(config);
    const due = later - Date.now() < 2 * HOUR;
    expect([states(), stored().resets[0].useBy, yes()]).toEqual(due ? [["used"], iso(later), 1] : [["held"], iso(later), 0]);
  });

  it("does not say Yes when the record cannot be written", async () => {
    const blocker = `${CLAUDE_DATED_RESET_FILE}.${process.pid}.tmp`;
    let enters = 0;
    const { service, yes } = world({ screens: offering(useBy, { onEnter: () => { if (++enters === 1) fs.mkdirSync(blocker); } }) });
    await service.evaluate(config);
    fs.rmdirSync(blocker);
    expect([states(), outcomes(), yes()]).toEqual([["held"], [], 0]);
  });

  it.each<[string, () => void]>([
    ["automatic use is switched off", () => { autoUse("claude", false); }],
    ["a turn finds the account limited", () => recordClaudeRateLimit(Math.floor((Date.now() + 3 * HOUR) / 1000), "claude")],
  ])("sends no Enter when %s while the CLI starts", async (_name, happen) => {
    const { service, terminals } = world({ screens: offering(useBy, { typed: () => { happen(); return ONE_OFF_MENU; } }) });
    await service.evaluate(config);
    expect([terminals[0].log.filter((key) => key === "\r"), states(), outcomes()]).toEqual([[], ["held"], []]);
  });

  it("sends no Enter once the gateway is stopping", async () => {
    let stop = () => {};
    const { service, terminals } = world({ screens: offering(useBy, { typed: () => { stop(); return ONE_OFF_MENU; } }) });
    stop = () => service.stop();
    await service.evaluate(config);
    expect([terminals[0].log.filter((key) => key === "\r"), states(), outcomes()]).toEqual([[], ["held"], []]);
  });

  it("sends no Enter on a reading more than two minutes old", async () => {
    let late = 0;
    const screens = offering(useBy, { typed: () => { late = 3 * 60_000; return ONE_OFF_MENU; } });
    const { service, terminals } = world({ screens, over: { now: () => Date.now() + late } });
    await service.evaluate(config);
    expect([terminals[0].log.filter((key) => key === "\r"), states(), outcomes()]).toEqual([[], ["held"], []]);
  });

  it.each<[string, (service: ClaudeDatedResets, signOut: () => void) => void]>([
    ["the login changes", (_service, signOut) => signOut()],
    ["the gateway stops", (service) => service.stop()],
    ["the reset is marked used", () => { changeDatedResets((record) => { record.resets[0].state = "used"; }); }],
    ["the reset is deleted", () => { changeDatedResets((record) => { record.resets = []; }); }],
  ])("says no Yes when %s while the confirmation is up", async (_name, happen) => {
    let identity = "first";
    let enters = 0;
    let during = () => {};
    const screens = offering(useBy, { onEnter: () => { if (++enters === 1) during(); } });
    const { service, yes } = world({ screens, over: { identity: () => identity } });
    during = () => happen(service, () => { identity = "second"; });
    await service.evaluate(config);
    expect([yes(), outcomes()]).toEqual([0, []]);
  });

  it("takes nothing read from another login as proof", async () => {
    let identity = "first";
    let enters = 0;
    const screens = offering(useBy, { onEnter: () => { if (++enters === 2) identity = "second"; } });
    const { service, yes } = world({ screens, over: { identity: () => identity } });
    await service.evaluate(config);
    expect([yes(), states(), outcomes()]).toEqual([1, ["uncertain"], ["uncertain"]]);
  });

  it("drops the recorded attempt when the screen changes before Yes is said", async () => {
    const terminals: Array<ReturnType<typeof fakeCli>> = [];
    const press: DatedResetDeps["press"] = (_config, _profile, input) => {
      const cli = fakeCli(offering(useBy));
      terminals.push(cli);
      const commit: NonNullable<typeof input.confirm>["commit"] = (offer) => {
        const written = input.confirm!.commit(offer);
        if (written) cli.show(IDLE);
        return written;
      };
      return pressDatedReset({ bin: "claude", cwd: ".", env: {}, timings: TEST_TIMINGS, spawn: cli.spawn, mayOpen: input.mayOpen, confirm: { ...input.confirm!, commit } });
    };
    const { service } = world({ screens: {}, over: { press } });
    await service.evaluate(config);
    expect([terminals[0].log.filter((key) => key === "\r").length, outcomes()]).toEqual([1, []]);
  });

  it("waits for a run of the weekly reset to finish", async () => {
    let release = () => {};
    const weekly = oneResetRun(() => new Promise<void>((resolve) => { release = resolve; }));
    const { service, deps, yes } = world({ screens: offering(useBy) });
    const looking = service.evaluate(config);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(vi.mocked(deps.readUsage).mock.calls.length).toBe(0);
    release();
    await Promise.all([weekly, looking]);
    expect(yes()).toBe(1);
  });

  it("is tried again in its last stretch when the command was missing once", async () => {
    let missing = true;
    const { service, notices, yes } = world({ screens: offering(useBy, { typed: () => (missing ? NO_MATCH : ONE_OFF_MENU) }) });
    await service.evaluate(config);
    expect(stored().accounts.claude.offered).toBe("no");
    missing = false;
    minutesOn();
    await service.evaluate(config);
    expect([yes(), states(), told(notices, "Used the Fable limit reset")]).toEqual([1, ["used"], 1]);
  });

  it("opens no terminal with the 5-hour window at its limit", async () => {
    const { service, deps } = world({ screens: offering(useBy), before: { five: 100, fable: 100 } });
    await service.evaluate(config);
    expect(vi.mocked(deps.press).mock.calls.length).toBe(0);
  });

  it("waits out a copy and opens on the reading fetched after it", async () => {
    let asked = 0;
    const { service, deps, yes } = world({ screens: offering(useBy), over: { fetchedAt: () => (++asked > 1 ? Date.now() + 60_000 : 0) } });
    await service.evaluate(config);
    expect([vi.mocked(deps.press).mock.calls.length, yes()]).toEqual([1, 1]);
  });

  it("opens no terminal on a reading that was never newly fetched", async () => {
    const { service, deps } = world({ screens: offering(useBy), over: { fetchedAt: () => 0 } });
    await service.evaluate(config);
    expect([vi.mocked(deps.readUsage).mock.calls.length, vi.mocked(deps.press).mock.calls.length]).toEqual([2, 0]);
  });
});

describe("after a stop mid-attempt", () => {
  it("is uncertain, told once, and not tried again", async () => {
    const useBy = soon(1);
    autoUse();
    const id = hold("fable", useBy);
    changeDatedResets((record) => { record.attempts.push({ account: "claude", identity: "default", resetId: id, kind: "fable", useBy: iso(useBy), at: iso(Date.now()), outcome: "submitting" }); });
    const { service, notices, yes } = world({ screens: offering(useBy) });
    await service.evaluate(config);
    await service.evaluate(config);
    expect([states(), outcomes(), yes(), told(notices, "could not confirm it")]).toEqual([["uncertain"], ["uncertain"], 0, 1]);
  });
});

describe("two profiles on one Claude account", () => {
  it("both show the reset as used after a proven use through one", async () => {
    const useBy = soon(1);
    for (const key of [workKey, twinKey]) { autoUse(key); hold("fable", useBy, key); }
    let enters = 0;
    // Once it is used, the command has none left to offer.
    const screens: Screens = offering(useBy, { onEnter: () => { if (++enters === 2) screens.entered = answeredWith("No reset to use"); } });
    const { service, notices, yes } = world({ screens, over: { identity: () => "one-account" } });
    await service.evaluate(config);
    const before = notices.length;
    await service.evaluate(config);
    expect([yes(), states(), notices.length]).toEqual([1, ["used", "used"], before]);
  });

  it("marks the other's copy used too when that one had been left to a person", async () => {
    const useBy = soon(1);
    autoUse(workKey);
    hold("fable", useBy, workKey);
    hold("fable", useBy, twinKey, { state: "needs-person" });
    const { service } = world({ screens: offering(useBy), over: { identity: () => "one-account" } });
    await service.evaluate(config);
    expect(states()).toEqual(["used", "used"]);
  });

  it("share attempts: one that could not be confirmed is not tried from the other", async () => {
    const useBy = soon(1);
    for (const key of [workKey, twinKey]) { autoUse(key); hold("fable", useBy, key); }
    const { service, yes } = world({ screens: offering(useBy), after: { fable: 80 }, over: { identity: () => "one-account" } });
    await service.evaluate(config);
    expect([yes(), states()]).toEqual([1, ["uncertain", "held"]]);
  });
});

describe("looking for resets", () => {
  const useBy = soon(30);
  beforeEach(() => autoUse());

  it("records what Claude Code offers, leaves it with Esc, and looks at most once a day", async () => {
    const { service, deps, terminals, yes } = world({ screens: offering(useBy) });
    await service.evaluate(config);
    await service.evaluate(config);
    expect(stored().resets).toEqual([expect.objectContaining({ kind: "fable", useBy: iso(useBy), source: "claude", state: "held" })]);
    expect([vi.mocked(deps.press).mock.calls.length, yes(), terminals[0].log.includes("\x1b")]).toEqual([1, 0, true]);
    aDayOn();
    await service.evaluate(config);
    expect([stored().resets.length, vi.mocked(deps.press).mock.calls.length]).toEqual([1, 2]);
  });

  it.each<[string, Screens, "yes" | "no" | undefined]>([
    ["only the weekly wording", { typed: () => MENU }, "no"],
    ["no command", { typed: () => NO_MATCH }, "no"],
    ["nothing to use", { typed: () => ONE_OFF_MENU, entered: answeredWith("No reset to use · you're not at a usage limit right now") }, "yes"],
  ])("with %s records no reset", async (_name, screens, offered) => {
    const { service } = world({ screens });
    await service.evaluate(config);
    expect([stored().resets, stored().accounts.claude.offered]).toEqual([[], offered]);
  });

  it("marks the one reset held for the stated day as needing a limit, and then leaves it alone", async () => {
    const near = soon(1);
    hold("fable", near);
    const day = new Date(near);
    const answer = `You have a reset saved for when you reach a usage limit · 1 reset left · use by ${day.toLocaleString("en-US", { month: "short" })} ${day.getDate()}`;
    const { service, deps } = world({ screens: { typed: () => ONE_OFF_MENU, entered: answeredWith(answer) } });
    await service.evaluate(config);
    expect(stored().resets[0]).toMatchObject({ needsLimit: true, state: "held" });
    aDayOn();
    await service.evaluate(config);
    // Only the daily look: nothing is due.
    expect(vi.mocked(deps.press).mock.calls[1][2].confirm).toBeUndefined();
  });
});

describe("a due reset Claude Code will not take", () => {
  const nothing: Screens = { typed: () => ONE_OFF_MENU, entered: answeredWith("No reset to use · you're not at a usage limit right now") };

  it.each<[string, number, number]>([["days from its use-by date", 100, 1], ["in its last stretch", 1, 2]])(
    "is tried again %s only as often as that allows", async (_name, hours, opened) => {
      autoUse();
      hold("weekly", soon(hours));
      const { service, deps } = world({ screens: nothing, before: { week: 100 } });
      // The first look also records that the command is offered.
      await service.evaluate(config);
      minutesOn();
      await service.evaluate(config);
      expect(vi.mocked(deps.press).mock.calls.length).toBe(opened);
    });

  it.each<[string, Screens]>([
    ["is worded in a way not known", { typed: () => ONE_OFF_MENU.map((line) => line.replace("an available limit reset", "a limit reset")) }],
    ["never comes up", { exitAtStart: true }],
  ])("is told of once, and waited on, when days from its use-by date the command %s", async (_name, screens) => {
    autoUse();
    hold("weekly", soon(20));
    const { service, deps, notices } = world({ screens, before: { week: 100 } });
    await service.evaluate(config);
    minutesOn();
    await service.evaluate(config);
    expect([vi.mocked(deps.press).mock.calls.length, states(), told(notices, "it could not be used")]).toEqual([1, ["held"], 1]);
  });

  it("is left to the daily look, days from its use-by date, where the login does not offer one-off resets", async () => {
    autoUse();
    hold("weekly", soon(100));
    const { service, deps } = world({ screens: { typed: () => MENU }, before: { week: 100 } });
    await service.evaluate(config);
    minutesOn();
    await service.evaluate(config);
    expect([vi.mocked(deps.press).mock.calls.length, stored().accounts.claude.offered, states()]).toEqual([1, "no", ["held"]]);
  });
});

describe("a Claude Code that is slow to come up for a due reset", () => {
  const slow = (hours: number) => {
    let late = 0;
    const useBy = soon(hours);
    autoUse();
    hold("weekly", useBy);
    const screens: Screens = { typed: () => { late += 62_000; return ONE_OFF_MENU; }, entered: confirmation("weekly", useBy) };
    return world({ screens, before: { week: 100 }, over: { now: () => Date.now() + late, fetchedAt: () => Date.now() + HOUR } });
  };

  it("is told of once, and waited on, days from its use-by date", async () => {
    const { service, deps, notices, yes } = slow(20);
    await service.evaluate(config);
    minutesOn();
    await service.evaluate(config);
    expect([vi.mocked(deps.press).mock.calls.length, yes(), states(), told(notices, "could not be used: Claude Code took too long")]).toEqual([1, 0, ["held"], 1]);
    expect(stored().resets[0].reminded).toContain("blocked");
  });

  it("is tried again in its last stretch, and told of once with why", async () => {
    const { service, deps, notices } = slow(1);
    await service.evaluate(config);
    minutesOn();
    await service.evaluate(config);
    expect([vi.mocked(deps.press).mock.calls.length, told(notices, "not been used automatically: Claude Code took too long")]).toEqual([2, 1]);
  });

  it("still has its use proven when Yes may have gone in after all", async () => {
    const useBy = soon(20);
    autoUse();
    hold("weekly", useBy);
    let late = 0;
    let said = false;
    const press: DatedResetDeps["press"] = async (_config, _profile, input) => {
      const offer = { kind: "weekly" as const, useBy };
      expect([input.confirm!.accepts(offer), input.confirm!.commit(offer)]).toEqual([true, true]);
      late = 3 * 60_000;
      expect(input.mayOpen(true)).toBe(false);
      said = true;
      return { kind: "entered", entered: true, offer };
    };
    const { service, notices } = world({ screens: {}, over: {
      press, now: () => Date.now() + late, fetchedAt: () => Date.now() + HOUR, readUsage: async () => reading({ week: said ? 0 : 100 }),
    } });
    await service.evaluate(config);
    expect([states(), outcomes(), told(notices, "could not be used")]).toEqual([["used"], ["used"], 0]);
  });

  it("is not what a use called off for another reason is told as, or waited on for", async () => {
    const useBy = soon(20);
    autoUse();
    hold("weekly", useBy);
    const screens = offering(useBy, { typed: () => { autoUse("claude", false); return ONE_OFF_MENU; } });
    const { service, notices } = world({ screens, before: { week: 100 } });
    await service.evaluate(config);
    expect([told(notices, "could not be used"), stored().accounts.claude.refusedAt]).toEqual([0, undefined]);
  });
});

describe("reminders", () => {
  it("are sent once across a restart, and only the latest one after time away", async () => {
    hold("fable", soon(2));
    const first = world({ screens: {} });
    await first.service.evaluate(config);
    await first.service.evaluate(config);
    const second = world({ screens: {} });
    await second.service.evaluate(config);
    expect([first.notices.length, second.notices.length, stored().resets[0].reminded]).toEqual([1, 0, ["3d", "24h", "3h"]]);
  });

  it("are not marked until delivered", async () => {
    hold("fable", soon(2));
    let delivered = false;
    const sent: string[] = [];
    const { service } = world({ screens: {}, over: { notify: (message, done) => { sent.push(message); done(delivered); } } });
    await service.evaluate(config);
    expect(stored().resets[0].reminded).toEqual([]);
    delivered = true;
    await service.evaluate(config);
    await service.evaluate(config);
    expect([sent.length, stored().resets[0].reminded.length]).toEqual([2, 3]);
  });

  it("say which account, kind and use-by, and link to the usage settings", async () => {
    hold("fable", soon(2), workKey);
    const { service, notices } = world({ screens: {} });
    await service.evaluate(config);
    expect(notices[0]).toMatch(/^The Fable limit reset on the Claude account "work" must be used by .+\. Use it at https:\/\/claude\.ai\/settings\/usage\.$/);
  });

  it("come once per window when a limit the reset gives back is reached", async () => {
    hold("weekly", soon(100));
    const resetsAt = Math.floor(soon(50) / 1000);
    const { service, notices } = world({ screens: {}, over: { sample: () => ({ at: Date.now(), windows: [{ name: "7d", usedPercent: 100, resetsAt }] }) } });
    await service.evaluate(config);
    await service.evaluate(config);
    expect(told(notices, "has reached a limit")).toBe(1);
  });

  it("mark a passed reset expired, and send nothing for it", async () => {
    hold("fable", soon(-1));
    const { service, notices } = world({ screens: {} });
    await service.evaluate(config);
    expect([states(), notices]).toEqual([["expired"], []]);
  });
});

describe("a record that cannot be read", () => {
  it("is left as it is, means nothing is done, and is told once", async () => {
    fs.mkdirSync(path.dirname(CLAUDE_DATED_RESET_FILE), { recursive: true });
    fs.writeFileSync(CLAUDE_DATED_RESET_FILE, "{ not json");
    const { service, deps, notices } = world({ screens: offering(soon(1)) });
    await service.evaluate(config);
    await service.evaluate(config);
    expect([vi.mocked(deps.readUsage).mock.calls.length, vi.mocked(deps.press).mock.calls.length, notices.length]).toEqual([0, 0, 1]);
    expect(changeDatedResets(() => {})).toBe(false);
    expect(fs.readFileSync(CLAUDE_DATED_RESET_FILE, "utf-8")).toBe("{ not json");
  });
});

describe("the margin under the 5-hour limit", () => {
  it.each<[string, number, number]>([["74%", 74, 1], ["75%", 75, 0]])("looks for resets with the window at %s: %i time(s)", async (_name, five, opened) => {
    autoUse();
    const { service, deps } = world({ screens: offering(soon(30)), before: { five } });
    await service.evaluate(config);
    expect(vi.mocked(deps.press).mock.calls.length).toBe(opened);
  });

  it.each<[string, number, number]>([["89%", 89, 1], ["90%", 90, 0]])("uses a due reset with the window at %s: %i time(s)", async (_name, five, used) => {
    const useBy = soon(1);
    autoUse();
    hold("fable", useBy);
    const { service, yes } = world({ screens: offering(useBy), before: { five, fable: 80 } });
    await service.evaluate(config);
    expect(yes()).toBe(used);
  });

  it("opens nothing on a reading more than a minute old", async () => {
    let late = 0;
    const useBy = soon(1);
    autoUse();
    hold("fable", useBy);
    const screens = offering(useBy, { typed: () => { late = 90_000; return ONE_OFF_MENU; } });
    const { service, terminals } = world({ screens, over: { now: () => Date.now() + late } });
    await service.evaluate(config);
    expect(terminals[0].log.filter((key) => key === "\r")).toEqual([]);
  });
});

describe("a due reset held back in its last stretch", () => {
  const useBy = soon(1);
  beforeEach(() => { autoUse(); hold("fable", useBy); });
  const heldBack = (notices: string[]) => notices.filter((notice) => notice.includes("has not been used automatically"));

  it.each<[string, World, string]>([
    ["the 5-hour window is too full", { screens: offering(useBy), before: { five: 95, fable: 80 } }, "too full"],
    ["its usage cannot be read", { screens: offering(useBy), over: { readUsage: async () => undefined } }, "usage could not be read"],
    ["no new reading can be had", { screens: offering(useBy), over: { fetchedAt: () => 0 } }, "no newly taken usage reading"],
    ["the login cannot be read", { screens: offering(useBy), over: { identity: () => undefined } }, "login for it could not be read"],
    ["the command is not offered", { screens: { typed: () => MENU } }, "does not offer"],
    ["the command does not come up", { screens: { exitAtStart: true } }, "did not come up"],
    ["Claude Code prints instead of asking", { screens: { typed: () => ONE_OFF_MENU, entered: answeredWith("No reset to use") } }, "did not offer it"],
  ])("is told once, with why, when %s", async (_name, given, why) => {
    const first = world(given);
    await first.service.evaluate(config);
    minutesOn();
    await first.service.evaluate(config);
    const second = world(given);
    minutesOn();
    await second.service.evaluate(config);
    expect([heldBack(first.notices), heldBack(second.notices)]).toEqual([[expect.stringContaining(why)], []]);
    expect(first.notices.filter((notice) => notice.includes("it could not be used"))).toEqual([]);
  });

  it("is not told of where there is nothing to give back", async () => {
    const { service, notices } = world({ screens: offering(useBy), before: { fable: 0, five: 0 } });
    await service.evaluate(config);
    expect(heldBack(notices)).toEqual([]);
  });

  it("is not told of with automatic use off", async () => {
    autoUse("claude", false);
    const { service, notices } = world({ screens: offering(useBy), before: { five: 95 } });
    await service.evaluate(config);
    expect(heldBack(notices)).toEqual([]);
  });
});

describe("the weekly reset spent by opening the command", () => {
  const five = () => readWeeklyResetLedger()?.attempts.map((attempt) => attempt.outcome);
  beforeEach(() => {
    fs.rmSync(CLAUDE_WEEKLY_RESET_FILE, { force: true });
    fs.rmSync(CLAUDE_WEEKLY_RESET_LEDGER_FILE, { force: true });
    autoUse();
  });

  it.each<[string, boolean, string, string, string]>([
    ["says so", false, "Session limit reset · next reset available Jan 5", "used", "used this week's 5-hour limit reset instead"],
    ["says so", true, "Session limit reset · next reset available Jan 5", "used", "used this week's 5-hour limit reset instead"],
    ["says so in Claude Code's own words", false, "5-hour limit reset · next reset available Jan 5 · your weekly limit still applies", "used", "used this week's 5-hour limit reset instead"],
    ["says something unknown", false, "All done", "uncertain", "may have used this week's 5-hour limit reset"],
    ["says something unknown", true, "All done", "uncertain", "may have used this week's 5-hour limit reset"],
  ])("is recorded and told when the answer %s (weekly switch on: %s)", async (_name, on, answer, outcome, told_) => {
    if (on) setWeeklyResetOptIn("claude", true);
    const { service, notices } = world({ screens: { typed: () => ONE_OFF_MENU, entered: answeredWith(answer) } });
    await service.evaluate(config);
    expect(five()).toEqual([outcome]);
    expect(told(notices, told_)).toBe(1);
  });

  describe("when it may have been", () => {
    const unknown: Screens = { typed: () => ONE_OFF_MENU, entered: answeredWith("All done") };
    const opened = (given: ReturnType<typeof world>) => vi.mocked(given.deps.press).mock.calls.length;
    const mayHave = (notices: string[]) => told(notices, "may have used this week's 5-hour limit reset");
    /** The attempt on record as made `hours` ago, in a window that reopened `ago` hours ago. */
    const movedBack = (hours: number, ago: number) => {
      const ledger = readWeeklyResetLedger()!;
      for (const attempt of ledger.attempts) Object.assign(attempt, { at: iso(Date.now() - hours * HOUR), windowResetsAt: iso(Date.now() - ago * HOUR) });
      writeWeeklyResetLedger(ledger);
    };

    it("does not open the command again in that window for a reset in its last stretch, and says why once", async () => {
      hold("weekly", soon(1));
      const given = world({ screens: unknown });
      for (let look = 0; look < 4; look += 1) {
        minutesOn();
        await given.service.evaluate(config);
      }
      expect([opened(given), five(), mayHave(given.notices)]).toEqual([1, ["uncertain"], 1]);
      expect(told(given.notices, "has not been used automatically: opening Claude Code's command may already have used")).toBe(1);
    });

    it.each<[string, Screens]>([
      ["an answer it does not know", unknown],
      ["a terminal that breaks", { ...unknown, onEnter: () => { throw new Error("broken pipe"); } }],
    ])("tells at once, and only once, of a due reset held back by %s days from its use-by date", async (_name, screens) => {
      hold("weekly", soon(20));
      const given = world({ screens, before: { week: 100 } });
      await given.service.evaluate(config);
      expect([mayHave(given.notices), told(given.notices, "has not been used automatically: opening Claude Code's command may already have used")]).toEqual([1, 1]);
      changeDatedResets((record) => {
        delete record.accounts.claude.ranAt;
        delete record.accounts.claude.refusedAt;
        record.resets[0].useBy = iso(soon(1));
      });
      await given.service.evaluate(config);
      expect([opened(given), told(given.notices, "has not been used automatically"), told(given.notices, "it could not be used")]).toEqual([1, 1, 0]);
    });

    it("counts five hours from the attempt when no 5-hour window is open", async () => {
      const readUsage = async () => ({ ...reading({ week: 100 }), five_hour: null });
      const given = world({ screens: unknown, over: { readUsage } });
      const before = Date.now();
      await given.service.evaluate(config);
      const [attempt] = readWeeklyResetLedger()!.attempts;
      expect(Math.round((Date.parse(attempt.windowResetsAt) - before) / HOUR)).toBe(5);
      aDayOn();
      await given.service.evaluate(config);
      expect(opened(given)).toBe(1);
    });

    it("does not open it again to look either, after a restart or through a twin profile", async () => {
      autoUse("claude", false);
      for (const key of [workKey, twinKey]) autoUse(key);
      const over = { identity: () => "one-account" };
      const first = world({ screens: unknown, over });
      await first.service.evaluate(config);
      aDayOn();
      const second = world({ screens: unknown, over });
      await second.service.evaluate(config);
      expect([opened(first), opened(second), five()]).toEqual([1, 0, ["uncertain"]]);
    });

    it.each<[string, number, number, number]>([
      ["opens it in the next window", 4, 1, 2],
      // The reading's window reopens in 3 hours, so it began 2 hours ago.
      ["not when the window turned over just before the attempt", 1, 0.9, 1],
    ])("%s", async (_name, hours, ago, total) => {
      hold("weekly", soon(1));
      const given = world({ screens: unknown });
      await given.service.evaluate(config);
      movedBack(hours, ago);
      minutesOn();
      await given.service.evaluate(config);
      expect(opened(given)).toBe(total);
    });

    it("opens it again after one that was certainly used", async () => {
      hold("weekly", soon(1));
      const given = world({ screens: { ...unknown, entered: answeredWith("5-hour limit reset · your weekly limit still applies") } });
      await given.service.evaluate(config);
      minutesOn();
      await given.service.evaluate(config);
      expect(opened(given)).toBe(2);
    });

    it("does not open it again in that window when the weekly record could not be written", async () => {
      let late = 0;
      const blocker = `${CLAUDE_WEEKLY_RESET_LEDGER_FILE}.${process.pid}.tmp`;
      hold("weekly", soon(20));
      const given = world({
        screens: { ...unknown, onEnter: () => { fs.mkdirSync(blocker, { recursive: true }); } }, before: { week: 100 },
        over: { now: () => Date.now() + late, fetchedAt: () => Date.now() + 10 * HOUR },
      });
      await given.service.evaluate(config);
      fs.rmdirSync(blocker);
      expect([five(), mayHave(given.notices)]).toEqual([[], 1]);
      late = 4.9 * HOUR;
      await given.service.evaluate(config);
      expect(opened(given)).toBe(1);
      late = 5.1 * HOUR;
      await given.service.evaluate(config);
      expect(opened(given)).toBe(2);
    });

    it.each<[string, number]>([["in its last stretch", 1], ["days from its use-by date", 20]])("opens nothing while the weekly record cannot be read, and says so at once, %s", async (_name, hours) => {
      fs.mkdirSync(path.dirname(CLAUDE_WEEKLY_RESET_LEDGER_FILE), { recursive: true });
      fs.writeFileSync(CLAUDE_WEEKLY_RESET_LEDGER_FILE, "{ not json");
      hold("weekly", soon(hours));
      const given = world({ screens: unknown, before: { week: 100 } });
      await given.service.evaluate(config);
      expect([opened(given), told(given.notices, "the record of the weekly 5-hour reset could not be read")]).toEqual([0, 1]);
    });
  });

  it("leaves the weekly record alone when the answer says nothing was used", async () => {
    const { service, notices } = world({ screens: { typed: () => ONE_OFF_MENU, entered: answeredWith("No reset to use") } });
    await service.evaluate(config);
    expect([five(), notices]).toEqual([[], []]);
  });
});

describe("a reset of the 5-hour limit", () => {
  it("is reminded of when that limit is reached, which automatic use cannot act on", async () => {
    autoUse();
    hold("five_hour", soon(100));
    const resetsAt = Math.floor(soon(3) / 1000);
    const { service, notices, yes } = world({
      screens: offering(soon(100)), before: { five: 100 }, over: { sample: () => ({ at: Date.now(), windows: [{ name: "5h", usedPercent: 100, resetsAt }] }) },
    });
    await service.evaluate(config);
    expect([told(notices, "has reached a limit"), yes()]).toEqual([1, 0]);
  });
});
