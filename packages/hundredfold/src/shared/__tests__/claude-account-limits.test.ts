/**
 * Live limits per local Claude account (FR-071, FR-073, FR-078).
 *
 * Each named profile is read the way the default one is, by asking the Claude
 * CLI under that profile's own `CLAUDE_CONFIG_DIR` and never under
 * `$CLAUDE_CODE_OAUTH_TOKEN` (the default account's). The gateway reads no
 * token and makes no request to Anthropic itself, so there is no credential for
 * a log, a file or a child environment to hold, and nothing refreshes one. With
 * one account the response is exactly as before: no `accounts` key at all.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Employee, EngineLimitsResponse, HundredfoldConfig } from "../types.js";

const childEnvs: Array<Record<string, string | undefined>> = [];
const keychainServices: string[] = [];
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const execFile = ((cmd: string, args: string[], opts: unknown, cb?: (...a: unknown[]) => void) => {
    const callback = (typeof opts === "function" ? opts : cb) as (...a: unknown[]) => void;
    const options = (typeof opts === "object" && opts ? opts : {}) as { env?: Record<string, string | undefined> };
    if (cmd === "security") {
      keychainServices.push(args[args.indexOf("-s") + 1]!);
      callback(new Error("The specified item could not be found in the keychain."), "", "");
      return undefined as never;
    }
    childEnvs.push(options.env ?? {});
    callback(null, JSON.stringify({ subscriptionType: options.env?.CLAUDE_CONFIG_DIR ? "max-friend" : "max" }), "");
    return undefined as never;
  }) as unknown as typeof real.execFile;
  return { ...real, execFile };
});

const SECRET = "sk-ant-oat01-FRIEND-ACCESS-SECRET";
const REFRESH = "sk-ant-ort01-FRIEND-REFRESH-SECRET";
const ENV_TOKEN = "sk-ant-oat01-DEFAULT-ENV";

/** The CLI exchange is the one seam (it runs against a stand-in binary in claude-cli-usage.test.ts). */
const controlCalls: Array<{ subtype: string; profileDir: string | null; env: Record<string, string> }> = [];
/** What the CLI says for a named profile (`friendAnswer`) and for the default account. Unset: a CLI with no reading. */
let friendAnswer: ClaudeControlResult | undefined;
/** Runs inside the usage request, before it answers: a limit another session records while the reading is out. */
let duringRead: (() => Promise<void>) | undefined;
vi.mock("../claude-cli-control.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../claude-cli-control.js")>();
  return {
    ...real,
    claudeControlRequest: async (options: { subtype: string; profile?: { dir: string } | null; env?: NodeJS.ProcessEnv }): Promise<ClaudeControlResult> => {
      const profile = options.profile ?? null;
      controlCalls.push({ subtype: options.subtype, profileDir: profile?.dir ?? null, env: real.claudeControlEnv(profile as never, options.env) });
      await duringRead?.();
      if (profile) return friendAnswer ?? { ok: false, reason: "error" };
      return { ok: true, response: { rate_limits: usage(12) } };
    },
  };
});
import type { ClaudeControlResult } from "../claude-cli-control.js";

let ROOT: string;
let PROFILE_DIR: string;
let friendKey: string;
let mod: {
  collectEngineLimits: (c: HundredfoldConfig, o?: { engine?: string; fresh?: boolean }) => Promise<EngineLimitsResponse>;
  registerAccountRoster: (source: () => Iterable<Employee>) => void;
  invalidateModelRegistry: () => void;
  recordEngineUnavailable: (engine: string, reason: string, resetsAt?: number, now?: Date, about?: { window?: string }) => void;
  readEngineHealth: () => Record<string, { state: string; clearedAt?: string }>;
  collectClaudeLimits: (c: HundredfoldConfig, profile?: null) => Promise<EngineLimitsResponse["engines"][string]>;
  claudeSnapshotFile: (dir: string, account?: string) => string | null;
  registerSessionAccountResolver: (r: ((id: string) => string | undefined) | undefined) => void;
  clearClaudeCliUsageCache: () => void;
};
/** Every request the gateway itself makes: none may reach Anthropic. */
const fetchCalls: string[] = [];

const cfg = (): HundredfoldConfig => ({
  gateway: { port: 7799, host: "127.0.0.1" },
  engines: { default: "claude", claude: { bin: process.execPath, model: "opus" } },
  models: { claude: { default: "opus", models: [{ id: "opus", supportsEffort: true, effortLevels: ["low"] }] } },
  connectors: {},
}) as unknown as HundredfoldConfig;

const usage = (percent: number) => ({ limits: [{ kind: "session", percent, resets_at: "2099-01-01T00:00:00Z" }] });

function writeCredentials(expiresAt: number): void {
  fs.writeFileSync(path.join(PROFILE_DIR, ".credentials.json"), JSON.stringify({
    claudeAiOauth: { accessToken: SECRET, refreshToken: REFRESH, expiresAt, refreshTokenExpiresAt: Date.now() + 86_400_000 },
  }));
}

function everyFile(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? everyFile(full) : [full];
  });
}

beforeAll(async () => {
  ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-account-limits-"));
  PROFILE_DIR = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-friend-profile-")), ".claude-friend");
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  fs.mkdirSync(path.join(ROOT, "tmp", "engine-limits", "claude"), { recursive: true });
  process.env.HUNDREDFOLD_HOME = ROOT;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = ENV_TOKEN;
  delete process.env.HUNDREDFOLD_CLAUDE_USAGE_API;
  vi.stubGlobal("fetch", async (url: string) => {
    fetchCalls.push(String(url));
    throw new Error("the gateway must not make this request");
  });
  const profile = await import("../claude-profile.js");
  friendKey = `claude:${profile.claudeProfileFromDir(PROFILE_DIR).key}`;
  mod = {
    ...(await import("../engine-limits.js")),
    ...(await import("../engine-limits-accounts.js")),
    ...(await import("../models.js")),
    ...(await import("../engine-health.js")),
    ...(await import("../engine-limits-claude.js")),
    ...(await import("../engine-account.js")),
    ...(await import("../claude-cli-usage.js")),
  } as typeof mod;
});

afterAll(() => {
  delete process.env.HUNDREDFOLD_HOME;
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  vi.unstubAllGlobals();
  mod.registerAccountRoster(() => []);
});

beforeEach(() => {
  fetchCalls.length = 0;
  mod.clearClaudeCliUsageCache();
  controlCalls.length = 0;
  friendAnswer = { ok: true, response: { rate_limits: usage(71) } };
  duringRead = undefined;
  childEnvs.length = 0;
  keychainServices.length = 0;
  writeCredentials(Date.now() + 3600_000);
  fs.rmSync(path.join(ROOT, "tmp", "engine-health.json"), { force: true });
  mod.invalidateModelRegistry();
});

const operator = { name: "op", engine: "claude" } as Employee;
const sideDev = () => ({ name: "side-dev", engine: "claude", claudeConfigDir: PROFILE_DIR }) as Employee;

describe("one Claude account (FR-078)", () => {
  it("answers exactly as before: no accounts key", async () => {
    mod.registerAccountRoster(() => [operator]);
    const res = await mod.collectEngineLimits(cfg(), { engine: "claude" });
    // `logins` is its own additive block (engine-logins.ts), not an account list: what FR-078 pins is the absence of `accounts`.
    expect(Object.keys(res).filter((key) => key !== "logins")).toEqual(["generatedAt", "default", "engines"]);
  });
});

describe("two local Claude accounts (FR-071, FR-073)", () => {
  it("reads each through the CLI under its own login and lists both, the default first", async () => {
    mod.registerAccountRoster(() => [operator, sideDev()]);
    const res = await mod.collectEngineLimits(cfg(), { engine: "claude" });

    expect(res.engines.claude.windows?.[0]?.usedPercent).toBe(12);
    const [first, second] = res.accounts!.claude!;
    expect(first).toMatchObject({ account: "claude", label: "claude", employees: ["op"], location: { kind: "local" } });
    expect(first!.windows).toEqual(res.engines.claude.windows);
    expect(second).toMatchObject({ account: friendKey, label: ".claude-friend", employees: ["side-dev"], status: "live", accountPlan: "max-friend" });
    expect(second!.windows?.[0]?.usedPercent).toBe(71);
    expect(second!.noReading).toBeUndefined();
  });

  it("asks the CLI under the named account's own config dir, without $CLAUDE_CODE_OAUTH_TOKEN, and under nothing of the sort for the default", async () => {
    mod.registerAccountRoster(() => [operator, sideDev()]);
    await mod.collectEngineLimits(cfg(), { engine: "claude" });

    expect(controlCalls.map((call) => [call.subtype, call.profileDir]).sort()).toEqual([["get_usage", PROFILE_DIR], ["get_usage", null]].sort());
    const friend = controlCalls.find((call) => call.profileDir === PROFILE_DIR)!;
    const operatorCall = controlCalls.find((call) => call.profileDir === null)!;
    expect(friend.env.CLAUDE_CONFIG_DIR).toBe(PROFILE_DIR);
    expect(friend.env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(operatorCall.env.CLAUDE_CODE_OAUTH_TOKEN).toBe(ENV_TOKEN);
  });

  it("sends nothing to Anthropic itself, and no credential reaches a file, child environment or log", async () => {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); }));
    mod.registerAccountRoster(() => [operator, sideDev()]);
    await mod.collectEngineLimits(cfg(), { engine: "claude" });
    spies.forEach((spy) => spy.mockRestore());

    // The gateway made no request of its own: the CLI is the only thing that talks to Anthropic.
    expect(fetchCalls).toEqual([]);
    // Its credentials file is untouched, and its token is nowhere the gateway wrote.
    expect(fs.readFileSync(path.join(PROFILE_DIR, ".credentials.json"), "utf-8")).toContain(REFRESH);
    for (const file of everyFile(ROOT)) expect(fs.readFileSync(file, "utf-8")).not.toContain(SECRET);
    expect(JSON.stringify(childEnvs)).not.toContain(SECRET);
    const friendEnv = childEnvs.find((env) => env.CLAUDE_CONFIG_DIR === PROFILE_DIR);
    expect(friendEnv).toBeDefined();
    // The default account's token stays out of the named profile's `claude auth status`.
    expect(friendEnv!.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(logged.join("\n")).not.toContain(SECRET);
    // Each account keeps its own history; the default keeps today's file.
    const histories = fs.readdirSync(path.join(ROOT, "tmp", "engine-limits")).filter((name) => name.startsWith("claude-usage-history"));
    expect(histories.sort()).toEqual(["claude-usage-history.json", `claude-usage-history.${encodeURIComponent(friendKey)}.json`].sort());
  });

  it("shows an account whose CLI reports no usage as having no live reading", async () => {
    friendAnswer = { ok: true, response: { rate_limits: null } };
    mod.registerAccountRoster(() => [operator, sideDev()]);
    const res = await mod.collectEngineLimits(cfg(), { engine: "claude" });
    expect(res.accounts!.claude![1]).toMatchObject({ account: friendKey, noReading: true });
    expect(controlCalls).toHaveLength(2);
  });

  it("marks an account recorded at its limit", async () => {
    const until = Math.floor(Date.now() / 1000) + 3600;
    // The reading carries no 7d window, so it cannot say the limit on it lifted.
    mod.recordEngineUnavailable(friendKey, "usage limit", until, undefined, { window: "7d" });
    mod.registerAccountRoster(() => [operator, sideDev()]);
    const res = await mod.collectEngineLimits(cfg(), { engine: "claude" });
    expect(res.accounts!.claude![1]!.exhausted).toEqual({ until: new Date(until * 1000).toISOString() });
    expect(res.accounts!.claude![0]!.exhausted).toBeUndefined();
  });
});

describe("a limit that lifted before its stated reset", () => {
  const spentMinutesAgo = (key: string, minutes: number) =>
    mod.recordEngineUnavailable(key, "usage limit", Math.floor(Date.now() / 1000) + 4 * 24 * 3600, new Date(Date.now() - minutes * 60_000));

  it("is cleared for every account by a readout that shows headroom", async () => {
    spentMinutesAgo("claude", 5);
    spentMinutesAgo(friendKey, 5);
    mod.registerAccountRoster(() => [operator, sideDev()]);

    const res = await mod.collectEngineLimits(cfg(), { engine: "claude" });

    const health = mod.readEngineHealth();
    expect(health.claude).toMatchObject({ state: "ok", clearedAt: expect.any(String) });
    expect(health[friendKey]).toMatchObject({ state: "ok", clearedAt: expect.any(String) });
    // The readout reports them as no longer exhausted.
    expect(res.accounts!.claude!.every((account) => account.exhausted === undefined)).toBe(true);
  });

  it("is cleared by the Claude collector alone, the way the board-walk tick reads it", async () => {
    spentMinutesAgo("claude", 5);

    await mod.collectClaudeLimits(cfg(), null);

    expect(mod.readEngineHealth().claude?.clearedAt).toBeDefined();
  });

  it("is not cleared for a named account with no live reading by its fresh status-line snapshot", async () => {
    friendAnswer = { ok: false, reason: "error" };
    spentMinutesAgo(friendKey, 10);
    const dir = path.join(ROOT, "tmp", "engine-limits", "claude");
    const file = path.join(dir, "friend-session.json");
    fs.writeFileSync(file, JSON.stringify({
      captured_at: new Date(Date.now() - 60_000).toISOString(),
      rate_limits: { five_hour: { used_percentage: 3, resets_at: 4_000_000_000 }, seven_day: { used_percentage: 1, resets_at: 4_000_000_000 } },
    }));
    mod.registerSessionAccountResolver((id) => (id === "friend-session" ? friendKey : "claude"));
    mod.registerAccountRoster(() => [operator, sideDev()]);
    try {
      const res = await mod.collectEngineLimits(cfg(), { engine: "claude" });

      expect(res.accounts!.claude![1]).toMatchObject({ account: friendKey, status: "snapshot" });
      expect(mod.readEngineHealth()[friendKey]?.state).toBe("exhausted");
    } finally {
      mod.registerSessionAccountResolver(undefined);
      fs.rmSync(file, { force: true });
    }
  });

  describe("a limit recorded while the usage read was out", () => {
    const limitMidFetch = () => {
      duringRead = async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        mod.recordEngineUnavailable("claude", "usage limit", Math.floor(Date.now() / 1000) + 4 * 24 * 3600);
        await new Promise((resolve) => setTimeout(resolve, 5));
      };
    };

    it("is not cleared by the Claude collector's reading, which was asked for before it", async () => {
      limitMidFetch();

      await mod.collectClaudeLimits(cfg(), null);

      expect(mod.readEngineHealth().claude?.state).toBe("exhausted");
    });

    it("is not cleared by the readout built on that reading either", async () => {
      limitMidFetch();
      mod.registerAccountRoster(() => [operator]);

      await mod.collectEngineLimits(cfg(), { engine: "claude" });

      expect(mod.readEngineHealth().claude?.state).toBe("exhausted");
    });
  });

  it("is not cleared by a kept reading the CLI gave before the limit was recorded", async () => {
    await mod.collectClaudeLimits(cfg(), null);
    await new Promise((resolve) => setTimeout(resolve, 10));
    mod.recordEngineUnavailable("claude", "usage limit", Math.floor(Date.now() / 1000) + 4 * 24 * 3600);

    // Served from the minute's cache: the CLI is not asked again, and what it said is as old as when it was asked.
    await mod.collectClaudeLimits(cfg(), null);

    expect(controlCalls).toHaveLength(1);
    expect(mod.readEngineHealth().claude?.state).toBe("exhausted");
  });

  it("asks the CLI again for a deliberate refresh, and that newer reading may clear it", async () => {
    await mod.collectClaudeLimits(cfg(), null);
    await new Promise((resolve) => setTimeout(resolve, 10));
    mod.recordEngineUnavailable("claude", "usage limit", Math.floor(Date.now() / 1000) + 4 * 24 * 3600);
    mod.registerAccountRoster(() => [operator]);
    // The clear needs a reading strictly newer than the record: asked in the same millisecond, it would not be.
    await new Promise((resolve) => setTimeout(resolve, 10));

    await mod.collectEngineLimits(cfg(), { engine: "claude", fresh: true });

    expect(controlCalls).toHaveLength(2);
    expect(mod.readEngineHealth().claude?.state).toBe("ok");
  });

  it("is not cleared by a reading older than the limit", async () => {
    // Observed after the reading the collector is about to take: the record is newer than the evidence.
    mod.recordEngineUnavailable("claude", "usage limit", Math.floor(Date.now() / 1000) + 4 * 24 * 3600, new Date(Date.now() + 60 * 60_000));

    await mod.collectClaudeLimits(cfg(), null);

    expect(mod.readEngineHealth().claude?.state).toBe("exhausted");
  });
});

describe("status-line snapshots are read per account", () => {
  it("takes only the account's own sessions' snapshots", () => {
    const dir = path.join(ROOT, "tmp", "engine-limits", "claude");
    const write = (id: string) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ rate_limits: { five_hour: { used_percentage: 1, resets_at: 4_000_000_000 } } }));
    write("operator-session");
    write("friend-session");
    mod.registerSessionAccountResolver((id) => (id === "friend-session" ? friendKey : "claude"));
    try {
      expect(path.basename(mod.claudeSnapshotFile(dir, friendKey)!)).toBe("friend-session.json");
      expect(path.basename(mod.claudeSnapshotFile(dir)!)).toBe("operator-session.json");
    } finally {
      mod.registerSessionAccountResolver(undefined);
      fs.rmSync(path.join(dir, "operator-session.json"));
      fs.rmSync(path.join(dir, "friend-session.json"));
    }
  });
});
