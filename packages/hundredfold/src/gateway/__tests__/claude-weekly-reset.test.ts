import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pressLimitReset, type PressResult } from "../../engines/claude-limit-reset-press.js";
import { fakeCli, TEST_TIMINGS } from "../../engines/__tests__/fake-limit-reset-cli.js";
import { claudeProfileFromDir } from "../../shared/claude-profile.js";
import { readWeeklyResetLedger, setWeeklyResetOptIn, writeWeeklyResetLedger } from "../../shared/claude-weekly-reset-store.js";
import { noteLimitReading, readEngineHealth, recordEngineUnavailable } from "../../shared/engine-health.js";
import { readClaudeUsageState, recordClaudeRateLimit } from "../../shared/usageAwareness.js";
import { CLAUDE_WEEKLY_RESET_FILE, CLAUDE_WEEKLY_RESET_LEDGER_FILE, HUNDREDFOLD_HOME } from "../../shared/paths.js";
import { recordAccountRateLimit } from "../../sessions/rate-limit-account.js";
import { earlyResetWatch } from "../../sessions/rate-limit-early-reset.js";
import { recordUsageSample, usageHistoryPath } from "../../shared/claude-usage-history.js";
import { onClaudeAccountLimited } from "../../shared/claude-weekly-reset-store.js";
import type { HundredfoldConfig } from "../../shared/types.js";
import { claudeIdentity } from "../../shared/claude-weekly-reset-accounts.js";
import { ClaudeWeeklyReset, PROOF_AFTER_MS, usageFetchedAt, type WeeklyResetDeps } from "../claude-weekly-reset.js";
import { oneResetRun } from "../claude-limit-reset-lock.js";

/** Never the real CLI: the reading and the press are stand-ins, or the press runs against a fake terminal. */

const HOUR = 3_600_000;
const iso = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();
const dirs = ["work", "twin"].map((name) => fs.mkdtempSync(path.join(os.tmpdir(), `hf-reset-${name}-`)));
const [workKey, twinKey] = dirs.map((dir) => `claude:${claudeProfileFromDir(dir).key}`);
const config = { engines: { claude: { bin: "/nonexistent/claude", accounts: { work: { configDir: dirs[0] }, twin: { configDir: dirs[1] } } } } } as unknown as HundredfoldConfig;

const atLimit = () => ({ five_hour: { utilization: 100, resets_at: iso(3) }, seven_day: { utilization: 40, resets_at: iso(70) } });
const afterReset = () => ({ five_hour: null, seven_day: { utilization: 40, resets_at: iso(70) } });
const entered: PressResult = { kind: "entered", entered: true };

/** A press that records as the real one does, then comes to `result`. */
function pressing(result: PressResult = entered) {
  const spy = vi.fn(async (_config: HundredfoldConfig, _profile: unknown, commit: () => boolean): Promise<PressResult> => {
    if (result.entered || result.kind === "failed") return commit() ? result : { kind: "declined", entered: false };
    return result;
  });
  return spy;
}

/** Readings: at the limit until something has been pressed, then the reset's. */
function world(over: Partial<WeeklyResetDeps> = {}, after: () => Record<string, unknown> | undefined = afterReset) {
  let pressed = false;
  const press = pressing();
  const notices: string[] = [];
  const deps: Partial<WeeklyResetDeps> = {
    identity: (profile) => profile?.dir ?? "default",
    fetchedAt: () => Date.now() + 60_000,
    usageCopyMs: 5,
    readUsage: vi.fn(async () => (pressed ? after() : atLimit())),
    press: vi.fn(async (...args: Parameters<WeeklyResetDeps["press"]>) => {
      const result = await (over.press ?? press)(...args);
      pressed ||= result.entered;
      return result;
    }),
    cleared: vi.fn(async () => {}),
    notify: (message, done) => { notices.push(message); done(true); },
    proofDelaysMs: [0],
  };
  // What a test overrides wins; its press is still the one wrapped above.
  const all = { ...deps, ...over, press: deps.press };
  const service = new ClaudeWeeklyReset(all);
  return { service, deps: all as Required<Pick<WeeklyResetDeps, "readUsage" | "press" | "cleared">>, notices };
}

const outcomes = () => readWeeklyResetLedger()!.attempts.map((attempt) => attempt.outcome);

beforeEach(() => {
  fs.rmSync(CLAUDE_WEEKLY_RESET_FILE, { force: true });
  fs.rmSync(CLAUDE_WEEKLY_RESET_LEDGER_FILE, { force: true });
});

describe("what Claude Code did in place of the weekly reset", () => {
  beforeEach(() => setWeeklyResetOptIn("claude", true));

  it("offered a one-off reset: says so with its kind and date, leaves it, and does not try again", async () => {
    const useBy = Date.now() + 30 * HOUR;
    const { service, deps, notices } = world({ press: pressing({ kind: "one-off", entered: true, offer: { kind: "fable", useBy } }) });
    await service.evaluate(config);
    await service.evaluate(config);
    expect([outcomes(), vi.mocked(deps.press).mock.calls.length, vi.mocked(deps.cleared).mock.calls.length]).toEqual([["needs-person"], 1, 0]);
    expect(notices).toEqual([expect.stringMatching(/^Claude Code offered a one-off reset \(a Fable reset, use by .+\) .+ It was left unused/)]);
  });

  it("offered one that could not be read: says so without a kind or date", async () => {
    const { service, notices } = world({ press: pressing({ kind: "one-off", entered: true }) });
    await service.evaluate(config);
    expect(notices).toEqual([expect.stringMatching(/^Claude Code offered a one-off reset on the Claude account/)]);
  });

  it("worded the command otherwise: says it was not recognised, not that it is missing", async () => {
    const { service, notices } = world({ press: pressing({ kind: "unrecognised", entered: false }) });
    await service.evaluate(config);
    expect(outcomes()).toEqual(["unrecognised"]);
    expect(notices).toEqual([expect.stringContaining("wording for /limit-reset was not recognised")]);
  });
});

describe("off by default", () => {
  it("reads nothing and starts nothing until an account is switched on", async () => {
    const { service, deps } = world();
    await service.evaluate(config);
    await service.accountLimited(config, "claude");
    expect([vi.mocked(deps.readUsage).mock.calls, vi.mocked(deps.press).mock.calls]).toEqual([[], []]);
    expect(fs.existsSync(CLAUDE_WEEKLY_RESET_LEDGER_FILE)).toBe(false);
  });

  it("ignores a switched-on key that is not the default login or a local declared account", async () => {
    setWeeklyResetOptIn("claude@user@host", true);
    const { service, deps } = world();
    await service.evaluate(config);
    expect(vi.mocked(deps.readUsage).mock.calls).toEqual([]);
  });
});

describe("a press", () => {
  beforeEach(() => setWeeklyResetOptIn("claude", true));

  it("waits for a run for a one-off reset to finish", async () => {
    let release = () => {};
    const other = oneResetRun(() => new Promise<void>((resolve) => { release = resolve; }));
    const { service, deps } = world();
    const looking = service.evaluate(config);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(vi.mocked(deps.readUsage).mock.calls.length).toBe(0);
    release();
    await Promise.all([other, looking]);
    expect(vi.mocked(deps.press).mock.calls.length).toBe(1);
  });

  it("is proven by a new reading, recorded as used for a week, told once, and clears the limit", async () => {
    const { service, deps, notices } = world();
    await service.evaluate(config);
    await service.evaluate(config);
    const [attempt] = readWeeklyResetLedger()!.attempts;
    expect(outcomes()).toEqual(["used"]);
    expect(Date.parse(attempt.nextAvailableAt!) - Date.now()).toBeGreaterThan(6.9 * 24 * HOUR);
    expect([vi.mocked(deps.press).mock.calls.length, notices.length, vi.mocked(deps.cleared).mock.calls.length]).toEqual([1, 1, 1]);
    expect(notices[0]).toContain("Used this week's 5-hour limit reset");
  });

  it("takes the next-available date the CLI states, when it parses", async () => {
    const at = new Date(Date.now() + 100 * HOUR);
    at.setMinutes(0, 0, 0);
    const stated = `next reset available ${at.toLocaleString("en-US", { month: "short" })} ${at.getDate()}, ${at.getFullYear()}, ${at.getHours() % 12 || 12}${at.getHours() < 12 ? "am" : "pm"}`;
    const { service } = world({ press: pressing({ kind: "entered", entered: true, answer: stated }) });
    await service.evaluate(config);
    expect(readWeeklyResetLedger()!.attempts[0].nextAvailableAt).toBe(at.toISOString());
  });

  it.each<[string, () => Record<string, unknown> | undefined]>([
    ["no reading", () => undefined],
    ["a window still full", atLimit],
  ])("is uncertain with %s afterwards, told once, and not tried again", async (_name, after) => {
    const { service, deps, notices } = world({}, after);
    await service.evaluate(config);
    await service.evaluate(config);
    expect([outcomes(), vi.mocked(deps.press).mock.calls.length, notices.length, vi.mocked(deps.cleared).mock.calls.length]).toEqual([["uncertain"], 1, 1, 0]);
  });

  it.each<[PressResult, string[], number]>([
    [{ kind: "needs-person", entered: false }, ["needs-person"], 1],
    [{ kind: "not-offered", entered: false }, ["not-offered"], 1],
    [{ kind: "failed", entered: false }, [], 0],
  ])("that comes to %o leaves %j and tells the operator %i time(s)", async (result, recorded, told) => {
    const { service, notices } = world({ press: pressing(result) });
    await service.evaluate(config);
    expect([outcomes(), notices.length]).toEqual([recorded, told]);
  });

  it("tells of a command that is not offered at most once a week", async () => {
    let now = Date.now();
    const { service, notices } = world({ press: pressing({ kind: "not-offered", entered: false }), now: () => now, fetchedAt: () => now, readUsage: async () => ({ five_hour: { utilization: 100, resets_at: new Date(now + 3 * HOUR).toISOString() }, seven_day: { utilization: 1 } }) });
    for (let window = 0; window < 4; window += 1) {
      await service.evaluate(config);
      now += 6 * HOUR;
    }
    expect([outcomes().length, notices.length]).toEqual([4, 1]);
    now += 7 * 24 * HOUR;
    await service.evaluate(config);
    expect(notices.length).toBe(2);
  });

  it("is made once when two triggers land together", async () => {
    const { service, deps } = world();
    await Promise.all([service.evaluate(config), service.evaluate(config), service.accountLimited(config, "claude")]);
    expect(vi.mocked(deps.press).mock.calls.length).toBe(1);
  });

  it("runs one at a time across accounts, however many triggers land", async () => {
    setWeeklyResetOptIn(workKey, true);
    let out = 0;
    let most = 0;
    const press = async (_c: HundredfoldConfig, _p: unknown, commit: () => boolean): Promise<PressResult> => {
      most = Math.max(most, (out += 1));
      await new Promise((resolve) => setTimeout(resolve, 20));
      out -= 1;
      return commit() ? entered : { kind: "declined", entered: false };
    };
    const { service, deps } = world({ press, readUsage: vi.fn(async () => atLimit()) });
    const first = service.evaluate(config);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await Promise.all([first, service.evaluate(config), service.accountLimited(config, workKey)]);
    expect([most, vi.mocked(deps.press).mock.calls.length]).toEqual([1, 2]);
  });

  it("is not made when the switch is turned off while the CLI starts", async () => {
    const press = vi.fn(async (_c: HundredfoldConfig, _p: unknown, commit: () => boolean): Promise<PressResult> => {
      setWeeklyResetOptIn("claude", false);
      return commit() ? entered : { kind: "declined", entered: false };
    });
    const { service } = world({ press });
    await service.evaluate(config);
    expect([outcomes(), await press.mock.results[0].value]).toEqual([[], { kind: "declined", entered: false }]);
  });
});

describe("what changes between the reading and Enter", () => {
  beforeEach(() => setWeeklyResetOptIn("claude", true));

  /** A press that runs `meanwhile` while the CLI starts, then asks to record as the real one does. */
  function after(meanwhile: () => void) {
    return vi.fn(async (_c: HundredfoldConfig, _p: unknown, commit: () => boolean): Promise<PressResult> => {
      meanwhile();
      return commit() ? entered : { kind: "declined", entered: false };
    });
  }

  it("is not made when the profile is signed in to another Claude account by then", async () => {
    let who = "first";
    const press = after(() => { who = "second"; });
    const { service } = world({ identity: () => who, press });
    await service.evaluate(config);
    expect([outcomes(), await press.mock.results[0].value]).toEqual([[], { kind: "declined", entered: false }]);
  });

  it("is not made once the gateway is stopping, and nothing is read after that", async () => {
    let stop = () => {};
    const press = after(() => stop());
    const { service, deps } = world({ press });
    stop = () => service.stop();
    await service.evaluate(config);
    const readings = vi.mocked(deps.readUsage).mock.calls.length;
    await service.evaluate(config);
    expect([outcomes(), vi.mocked(deps.readUsage).mock.calls.length]).toEqual([[], readings]);
  });
});

describe("a profile signed in to another Claude account after the press", () => {
  it("proves nothing with that account's reading", async () => {
    setWeeklyResetOptIn("claude", true);
    let who = "default";
    const { service, deps } = world({
      identity: () => who,
      press: vi.fn(async (_c: HundredfoldConfig, _p: unknown, commit: () => boolean): Promise<PressResult> => {
        commit();
        who = "someone-else";
        return entered;
      }),
    });
    await service.evaluate(config);
    expect([outcomes(), vi.mocked(deps.cleared).mock.calls.length]).toEqual([["uncertain"], 0]);
  });
});

describe("a question Claude Code asks after Enter", () => {
  beforeEach(() => setWeeklyResetOptIn("claude", true));

  const asked = (): WeeklyResetDeps["press"] => pressing({ kind: "needs-person", entered: true });

  it("is recorded as used when a new reading shows the reset", async () => {
    const { service, deps, notices } = world({ press: asked() });
    await service.evaluate(config);
    expect([outcomes(), vi.mocked(deps.cleared).mock.calls.length, notices]).toEqual([["used"], 1, [expect.stringContaining("Used")]]);
  });

  it("is left for a person, who is told the reset may have been used, when no reading shows it", async () => {
    const { service, deps, notices } = world({ press: asked() }, atLimit);
    await service.evaluate(config);
    expect([outcomes(), vi.mocked(deps.cleared).mock.calls.length, notices]).toEqual([["needs-person"], 0, [expect.stringContaining("may have been used")]]);
  });
});

describe("a reading the CLI answered from its own copy", () => {
  beforeEach(() => setWeeklyResetOptIn("claude", true));

  it("is waited out and asked again before anything is pressed", async () => {
    const fetched = [Date.now() - 30_000];
    const { service, deps } = world({ fetchedAt: () => fetched.shift() ?? Date.now() + 60_000 });
    await service.evaluate(config);
    expect([vi.mocked(deps.press).mock.calls.length, outcomes()]).toEqual([1, ["used"]]);
  });

  it.each<[string, () => number | undefined]>([
    ["still is one", () => Date.now() - 30_000],
    ["cannot be dated", () => undefined],
  ])("presses nothing when the second reading %s", async (_name, fetchedAt) => {
    const { service, deps } = world({ fetchedAt });
    await service.evaluate(config);
    expect([vi.mocked(deps.press).mock.calls.length, vi.mocked(deps.readUsage).mock.calls.length]).toEqual([0, 2]);
  });

  it("is dated, and matched to the account, from the CLI's record", () => {
    const profile = claudeProfileFromDir(dirs[0]);
    fs.writeFileSync(path.join(dirs[0], ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-1" }, cachedUsageUtilization: { fetchedAtMs: 1234, accountUuid: "u-1" } }));
    expect([usageFetchedAt(profile, claudeIdentity(profile)!), usageFetchedAt(profile, "someone-else")]).toEqual([1234, undefined]);
  });
});

describe("the ledger", () => {
  beforeEach(() => setWeeklyResetOptIn("claude", true));

  /** The real press against a fake terminal, noting what was on disk as Enter arrived. */
  function realPress(seen: string[][]) {
    const cli = fakeCli({ onEnter: () => seen.push(outcomes()) });
    const press: WeeklyResetDeps["press"] = (_c, _p, commit) => pressLimitReset({ bin: "claude", cwd: ".", env: {}, commit, timings: TEST_TIMINGS, spawn: cli.spawn });
    return { cli, press };
  }

  it("holds the attempt as submitting before Enter is sent, and Enter is sent once", async () => {
    const seen: string[][] = [];
    const { cli, press } = realPress(seen);
    const { service } = world({ press });
    await service.evaluate(config);
    expect([seen, cli.log.filter((key) => key === "\r").length, outcomes()]).toEqual([[["submitting"]], 1, ["used"]]);
  });

  it("that cannot be written means no Enter", async () => {
    const seen: string[][] = [];
    const { cli, press } = realPress(seen);
    const { service } = world({ press, writeLedger: () => { throw new Error("disk full"); } });
    await service.evaluate(config);
    expect([seen, cli.log.includes("\r")]).toEqual([[], false]);
  });

  it("that cannot be read means nothing is read or pressed, and it is left as it is", async () => {
    fs.mkdirSync(path.dirname(CLAUDE_WEEKLY_RESET_LEDGER_FILE), { recursive: true });
    fs.writeFileSync(CLAUDE_WEEKLY_RESET_LEDGER_FILE, "{ half");
    const { service, deps } = world();
    await service.evaluate(config);
    setWeeklyResetOptIn("claude", false);
    expect([vi.mocked(deps.press).mock.calls, fs.readFileSync(CLAUDE_WEEKLY_RESET_LEDGER_FILE, "utf-8")]).toEqual([[], "{ half"]);
  });

  it("with a submitting record after a restart reads it as uncertain, tells the operator and never retries it", async () => {
    writeWeeklyResetLedger({ attempts: [{ account: "claude", identity: "default", at: iso(-0.1), windowResetsAt: iso(3), outcome: "submitting" }], notOfferedToldAt: {} });
    const { service, deps, notices } = world();
    await service.evaluate(config);
    await world({ notify: (message) => notices.push(message) }).service.evaluate(config);
    expect([outcomes(), vi.mocked(deps.press).mock.calls.length, notices.length]).toEqual([["uncertain"], 0, 1]);
    expect(notices[0]).toContain("could not confirm");
  });

  it("is still honoured by a new service", async () => {
    const first = world();
    await first.service.evaluate(config);
    const second = world();
    await second.service.evaluate(config);
    expect([vi.mocked(first.deps.press).mock.calls.length, vi.mocked(second.deps.press).mock.calls.length]).toEqual([1, 0]);
  });
});

describe("two profiles on one Claude account", () => {
  it("press once between them", async () => {
    setWeeklyResetOptIn(workKey, true);
    setWeeklyResetOptIn(twinKey, true);
    // Both read at their limit throughout: only the account they share can stop the second press.
    const { service, deps } = world({ identity: () => "the-same-account", readUsage: vi.fn(async () => atLimit()) });
    await service.evaluate(config);
    await service.evaluate(config);
    expect(vi.mocked(deps.press).mock.calls.length).toBe(1);
  });

  it("press once each when they are two accounts", async () => {
    setWeeklyResetOptIn(workKey, true);
    setWeeklyResetOptIn(twinKey, true);
    const { service, deps } = world({ readUsage: vi.fn(async () => atLimit()) });
    await service.evaluate(config);
    expect(vi.mocked(deps.press).mock.calls.length).toBe(2);
  });

  it("are told apart by the account the CLI records, which an unreadable profile has none of", () => {
    for (const dir of dirs) fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-1" } }));
    const [work, twin] = dirs.map((dir) => claudeIdentity(claudeProfileFromDir(dir)));
    expect([work, work === twin, work?.includes("u-1")]).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/), true, false]);
    fs.writeFileSync(path.join(dirs[1], ".claude.json"), "{}");
    expect(claudeIdentity(claudeProfileFromDir(dirs[1]))).toBeUndefined();
  });

  it("are both let go after the reset, though a kept reading writes the spent window down again for each until nearly two minutes on", async () => {
    for (const dir of dirs) fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "u-1" } }));
    setWeeklyResetOptIn(workKey, true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const spent = { status: "live" as const, windows: [{ name: "5h", usedPercent: 100, resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600 }] };
      const stale = () => { for (const key of [workKey, twinKey]) noteLimitReading(key, { ...spent, refreshedAt: new Date().toISOString() }); };
      const states = () => [workKey, twinKey].map((key) => readEngineHealth()[key]?.state);
      let enteredAt = 0;
      const press = vi.fn(async (_c: HundredfoldConfig, _p: unknown, commit: () => boolean): Promise<PressResult> => {
        commit();
        enteredAt = Date.now();
        // The CLI answers from its copy for a minute, and the gateway keeps that answer for another.
        for (const after of [1_000, 59_000, 119_000]) setTimeout(stale, after);
        return entered;
      });
      const askedAfter: number[] = [];
      const readUsage = vi.fn(async () => {
        if (enteredAt === 0) return atLimit();
        askedAfter.push(Date.now() - enteredAt);
        return afterReset();
      });
      const run = new ClaudeWeeklyReset({ now: () => Date.now(), identity: claudeIdentity, fetchedAt: () => Date.now() + 60_000, press, readUsage, notify: () => {} }).evaluate(config);
      await vi.waitFor(() => expect(enteredAt).toBeGreaterThan(0));
      await vi.advanceTimersByTimeAsync(119_500);
      expect([states(), askedAfter]).toEqual([["exhausted", "exhausted"], []]);
      await vi.advanceTimersByTimeAsync(PROOF_AFTER_MS - 119_500);
      await run;
      expect([outcomes(), states(), askedAfter]).toEqual([["used"], ["ok", "ok"], [PROOF_AFTER_MS]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("press nothing for a profile whose account is unknown", async () => {
    setWeeklyResetOptIn(workKey, true);
    const { service, deps } = world({ identity: () => undefined });
    await service.evaluate(config);
    expect(vi.mocked(deps.readUsage).mock.calls).toEqual([]);
  });
});

describe("a turn that finds an account at its limit", () => {
  it("is announced to the gateway, for Claude accounts only", () => {
    const heard: string[] = [];
    onClaudeAccountLimited((account) => heard.push(account));
    recordAccountRateLimit("claude", "claude", "Claude", undefined);
    recordAccountRateLimit("codex", "codex", "Codex", undefined);
    onClaudeAccountLimited(undefined);
    expect(heard).toEqual(["claude"]);
  });
});

describe("after a proven reset", () => {
  const spentUntil = () => Math.floor(Date.now() / 1000) + 3 * 3600;
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  /** The real clearing, over readings that list no 5-hour window once the reset is in. */
  function proven(over: Partial<WeeklyResetDeps> = {}) {
    return new ClaudeWeeklyReset({ identity: () => "default", fetchedAt: () => Date.now() + 60_000, press: pressing(), readUsage: vi.fn().mockResolvedValueOnce(atLimit()).mockResolvedValue(afterReset()), notify: () => {}, proofDelaysMs: [0], ...over });
  }
  const record = (window?: string, about: { host?: string } = {}) =>
    recordEngineUnavailable("claude", "a limit", spentUntil(), new Date(), { ...(window ? { window } : {}), ...about });

  beforeEach(() => {
    setWeeklyResetOptIn("claude", true);
    fs.rmSync(usageHistoryPath("claude"), { force: true });
    fs.rmSync(path.join(HUNDREDFOLD_HOME, "tmp", "engine-health.json"), { force: true });
  });

  it.each<[string, () => void]>([
    ["names the 5-hour window, as a reading records it", () => record("5h")],
    ["names no window, as a turn records it", () => recordAccountRateLimit("claude", "claude", "Claude", spentUntil())],
  ])("ends a limit record that %s, though the new reading lists no 5-hour window, and wakes a waiting chat", async (_name, limited) => {
    const watch = earlyResetWatch("claude", "claude", () => Date.now())!;
    await tick();
    limited();
    // A reading of the spent window stored seconds before, which the history would fold the next one into.
    recordUsageSample({ at: Date.now(), windows: [{ name: "5h", usedPercent: 100, resetsAt: spentUntil() }] }, usageHistoryPath("claude"));
    expect([readEngineHealth().claude?.state, watch.wakeAt(spentUntil() * 1000)]).toEqual(["exhausted", undefined]);
    await tick();
    await proven().evaluate(config);
    expect([readEngineHealth().claude?.state, watch.wakeAt(spentUntil() * 1000)?.reset.kind]).toEqual(["ok", "lifted"]);
  });

  it.each<[string, () => void]>([
    ["the week", () => record("7d")],
    ["one model's week", () => record("7d Fable")],
    ["a signed-out login", () => record(undefined, { host: os.hostname() })],
  ])("leaves a record of %s", async (_name, limited) => {
    limited();
    await tick();
    await proven().evaluate(config);
    expect([outcomes(), readEngineHealth().claude?.state]).toEqual([["used"], "exhausted"]);
  });

  /** What writes the limit down again: a reading of the CLI's old copy, or a turn that was already out. */
  const limitedAgain = () => {
    recordAccountRateLimit("claude", "claude", "Claude", spentUntil());
    record("5h");
  };
  const limitState = () => [outcomes(), readEngineHealth().claude?.state, readClaudeUsageState("claude").lastResetsAt !== undefined];

  it("ends a limit recorded between the press and the reading that proves the reset", async () => {
    const readUsage = vi.fn()
      .mockResolvedValueOnce(atLimit())
      .mockImplementationOnce(async () => { limitedAgain(); return atLimit(); })
      .mockResolvedValue(afterReset());
    await proven({ readUsage, proofDelaysMs: [0, 10] }).evaluate(config);
    expect(limitState()).toEqual([["used"], "ok", false]);
  });

  it("leaves a limit recorded after the proving reading was asked for", async () => {
    const readUsage = vi.fn()
      .mockResolvedValueOnce(atLimit())
      .mockImplementationOnce(async () => { await tick(); limitedAgain(); return afterReset(); });
    await proven({ readUsage }).evaluate(config);
    expect(limitState()).toEqual([["used"], "exhausted", true]);
  });

  it("forgets the CLI limit remembered from before the press", async () => {
    recordClaudeRateLimit(spentUntil(), "claude");
    await tick();
    await proven().evaluate(config);
    expect(readClaudeUsageState("claude").lastResetsAt).toBeUndefined();
  });
});
