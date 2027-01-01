import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";

const TEST_HOME = path.join(os.tmpdir(), "hundredfold-login-watch-test");
vi.mock("../../shared/paths.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/paths.js")>()),
  HUNDREDFOLD_HOME: path.join(os.tmpdir(), "hundredfold-login-watch-test"),
}));

const hoisted = vi.hoisted(() => ({
  sent: [] as string[],
  events: [] as (string | undefined)[],
  deliver: true,
  pending: [] as (() => void)[],
}));

// Delivery lands on a later tick in production; keep that shape.
vi.mock("../callbacks.js", () => ({
  notifyOperatorChannel: vi.fn((message: string, onResult?: (sent: boolean) => void, event?: string) => {
    hoisted.sent.push(message);
    hoisted.events.push(event);
    hoisted.pending.push(() => onResult?.(hoisted.deliver));
  }),
}));
vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: vi.fn(() => true),
}));
vi.mock("../../shared/logger.js", () => ({
  logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { registerRemoteLoginReader, type RemoteLoginFacts } from "../../shared/engine-logins.js";
import { DEFAULT_CLAUDE_ACCOUNT } from "../../shared/engine-account.js";
import { DEFAULT_LOGIN_WARNING_KEY } from "../../shared/claude-auth-outage.js";
import { readEngineHealth } from "../../shared/engine-health.js";
import { registerAccountRoster } from "../../shared/engine-limits-accounts.js";
import { engineAvailable } from "../../shared/models.js";
import { observeClaudeTurnOutcome, refuseClaudeLaunch } from "../claude-auth-watch.js";
import { checkEngineLogins, observeEngineLoginOutcome } from "../login-watch.js";

const NOW = new Date("2026-12-12T12:00:00.000Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const settle = () => { for (const run of hoisted.pending.splice(0)) run(); };

let dir: string;
const config = (): HundredfoldConfig => ({
  engines: { default: "claude", claude: { accounts: { work: { configDir: path.join(dir, "claude-work") } } }, codex: {}, opencode: {} },
  connectors: {},
}) as unknown as HundredfoldConfig;

function writeClaude(configDir: string, refreshAt: number | undefined): void {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, ".credentials.json"), JSON.stringify({
    claudeAiOauth: { accessToken: "sk-ant-oat01-A", refreshToken: "sk-ant-ort01-R", expiresAt: NOW.getTime() + 6 * HOUR, ...(refreshAt === undefined ? {} : { refreshTokenExpiresAt: refreshAt }) },
  }));
}

beforeEach(() => {
  fs.rmSync(TEST_HOME, { recursive: true, force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "login-watch-fixture-"));
  hoisted.sent.length = 0;
  hoisted.events.length = 0;
  hoisted.pending.length = 0;
  hoisted.deliver = true;
  vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "claude"));
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  vi.stubEnv("CODEX_HOME", path.join(dir, "codex"));
  vi.stubEnv("XDG_DATA_HOME", path.join(dir, "data"));
  registerRemoteLoginReader(undefined);
  writeClaude(path.join(dir, "claude"), NOW.getTime() + 90 * DAY);
  writeClaude(path.join(dir, "claude-work"), NOW.getTime() + 90 * DAY);
});
afterEach(() => {
  registerAccountRoster(() => []);
  vi.unstubAllEnvs();
  registerRemoteLoginReader(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(TEST_HOME, { recursive: true, force: true });
});

describe("expiry warnings", () => {
  it("nothing is said while every login is far from its expiry", async () => {
    await checkEngineLogins(config(), NOW);
    expect(hoisted.sent).toEqual([]);
  });

  it("a login inside the window warns once, naming engine, profile, host and the renewal; later ticks stay quiet", async () => {
    writeClaude(path.join(dir, "claude-work"), NOW.getTime() + 20 * HOUR);

    await checkEngineLogins(config(), NOW);
    settle();
    await checkEngineLogins(config(), at(15 * 60_000));
    await checkEngineLogins(config(), at(30 * 60_000));

    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.events).toEqual(["claudeAuth"]);
    expect(hoisted.sent[0]).toContain("Claude login `work` on");
    expect(hoisted.sent[0]).toContain("expires in 20 h");
    expect(hoisted.sent[0]).toContain("CLAUDE_CONFIG_DIR=");
    expect(hoisted.sent[0]).toContain("claude auth login");
    expect(hoisted.sent[0]).not.toContain("sk-ant");
  });

  it("a renewed login warns again, but only for a later expiry's window", async () => {
    const work = path.join(dir, "claude-work");
    writeClaude(work, NOW.getTime() + 20 * HOUR);
    await checkEngineLogins(config(), NOW);
    settle();
    expect(hoisted.sent).toHaveLength(1);

    // Renewal: a new login moves the expiry weeks out. Quiet.
    writeClaude(work, NOW.getTime() + 30 * DAY);
    await checkEngineLogins(config(), at(HOUR));
    expect(hoisted.sent).toHaveLength(1);

    // Weeks later that new expiry enters its window: one new alert, then silence again.
    const later = at(29 * DAY + 12 * HOUR);
    await checkEngineLogins(config(), later);
    settle();
    await checkEngineLogins(config(), new Date(later.getTime() + HOUR));
    expect(hoisted.sent).toHaveLength(2);
    expect(hoisted.sent[1]).toContain("expires in");
  });

  it("each login keeps its own warning: two profiles inside the window send two alerts", async () => {
    writeClaude(path.join(dir, "claude"), NOW.getTime() + 10 * HOUR);
    writeClaude(path.join(dir, "claude-work"), NOW.getTime() + 20 * HOUR);
    await checkEngineLogins(config(), NOW);
    settle();
    await checkEngineLogins(config(), at(HOUR));
    expect(hoisted.sent).toHaveLength(2);
  });

  it("an alert that did not land is tried again on the next tick", async () => {
    writeClaude(path.join(dir, "claude-work"), NOW.getTime() + 20 * HOUR);
    hoisted.deliver = false;
    await checkEngineLogins(config(), NOW);
    settle();
    hoisted.deliver = true;
    await checkEngineLogins(config(), at(15 * 60_000));
    settle();
    await checkEngineLogins(config(), at(30 * 60_000));
    expect(hoisted.sent).toHaveLength(2);
  });

  it("a login already past its stated expiry is announced once, as having expired", async () => {
    writeClaude(path.join(dir, "claude-work"), NOW.getTime() - 3 * HOUR);
    await checkEngineLogins(config(), NOW);
    settle();
    await checkEngineLogins(config(), at(HOUR));
    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.sent[0]).toContain("expired 3 h ago");
  });

  it("a remote host that did not answer says nothing: unknown is never announced", async () => {
    const remoteDev = { name: "r", department: "d", rank: "senior", engine: "codex", persona: "", remoteHost: "buildbox", remoteUser: "dev" } as Employee;
    const { registerAccountRoster } = await import("../../shared/engine-limits-accounts.js");
    registerAccountRoster(() => [remoteDev]);
    registerRemoteLoginReader(async () => undefined);
    try {
      const logins = await checkEngineLogins(config(), NOW);
      expect(logins.find((login) => login.key === "codex@dev@buildbox")?.state).toBe("unknown");
      expect(hoisted.sent).toEqual([]);
    } finally {
      registerAccountRoster(() => []);
    }
  });

  it("a remote login inside the window warns, naming the remote host", async () => {
    const remoteDev = { name: "r", department: "d", rank: "senior", engine: "claude", persona: "", remoteHost: "buildbox", remoteUser: "dev" } as Employee;
    const { registerAccountRoster } = await import("../../shared/engine-limits-accounts.js");
    registerAccountRoster(() => [remoteDev]);
    const facts: RemoteLoginFacts = { claude: { "": { found: true, hasAccess: true, hasRefresh: true, refreshExpiresAt: NOW.getTime() + 6 * HOUR } } };
    registerRemoteLoginReader(async () => facts);
    try {
      await checkEngineLogins(config(), NOW);
      settle();
      await checkEngineLogins(config(), at(HOUR));
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("on buildbox expires in 6 h");
    } finally {
      registerAccountRoster(() => []);
    }
  });
});

describe("a refused login", () => {
  const REFUSED = "Request failed: 401 Unauthorized (invalid token sk-live-SECRETSECRETSECRET)";

  it("alerts once per outage, never carries the token, and alerts again after it recovered and failed anew", () => {
    observeEngineLoginOutcome("codex", undefined, REFUSED, NOW);
    settle();
    observeEngineLoginOutcome("codex", undefined, REFUSED, at(60_000));
    observeEngineLoginOutcome("codex", undefined, REFUSED, at(120_000));
    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.sent[0]).toContain("Codex login on");
    expect(hoisted.sent[0]).toContain("codex login");
    expect(hoisted.sent[0]).not.toContain("SECRETSECRET");

    // A turn that authenticated closes the outage; the next refusal is a new one.
    observeEngineLoginOutcome("codex", undefined, undefined, at(HOUR));
    observeEngineLoginOutcome("codex", undefined, REFUSED, at(2 * HOUR));
    settle();
    expect(hoisted.sent).toHaveLength(2);
  });

  it("shows on the next pass as refused, and says nothing more", async () => {
    observeEngineLoginOutcome("codex", undefined, REFUSED, NOW);
    settle();
    const logins = await checkEngineLogins(config(), at(15 * 60_000));
    expect(logins.find((login) => login.key === "codex")?.state).toBe("refused");
    expect(hoisted.sent).toHaveLength(1);
  });

  it("ignores failures that are not about the login", () => {
    observeEngineLoginOutcome("codex", undefined, "403 forbidden: model not enabled for this account", NOW);
    observeEngineLoginOutcome("codex", undefined, "ECONNRESET", NOW);
    expect(hoisted.sent).toEqual([]);
  });

  it("a remote host's refusal is its own login's outage", () => {
    const remoteDev = { name: "r", department: "d", rank: "senior", engine: "codex", persona: "", remoteHost: "buildbox", remoteUser: "dev" } as Employee;
    observeEngineLoginOutcome("codex", remoteDev, REFUSED, NOW);
    observeEngineLoginOutcome("codex", undefined, REFUSED, at(1000));
    settle();
    expect(hoisted.sent).toHaveLength(2);
    expect(hoisted.sent[0]).toContain("on buildbox");
  });

  it("a login with no readable expiry that is signed out is announced once, and re-arms after it is signed in", async () => {
    fs.mkdirSync(path.join(dir, "codex"), { recursive: true });
    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: {} }));
    await checkEngineLogins(config(), NOW);
    settle();
    await checkEngineLogins(config(), at(HOUR));
    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.sent[0]).toContain("Codex is signed out");

    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "x", refresh_token: "y" } }));
    await checkEngineLogins(config(), at(2 * HOUR));
    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: {} }));
    await checkEngineLogins(config(), at(3 * HOUR));
    settle();
    expect(hoisted.sent).toHaveLength(2);
  });
});

describe("engines this instance does not have or use", () => {
  const signedOutCodex = () => {
    fs.mkdirSync(path.join(dir, "codex"), { recursive: true });
    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: {} }));
  };

  it("says nothing about an engine that is not installed, whatever its auth file holds", async () => {
    signedOutCodex();
    vi.mocked(engineAvailable).mockImplementation((_config, name) => name !== "codex");
    const logins = await checkEngineLogins(config(), NOW);
    settle();
    expect(logins.map((login) => login.engine)).not.toContain("codex");
    expect(hoisted.sent).toEqual([]);
    vi.mocked(engineAvailable).mockImplementation(() => true);
  });

  it("leaves out an installed engine that was never signed in and nothing uses", async () => {
    const logins = await checkEngineLogins(config(), NOW);
    expect([...new Set(logins.map((login) => login.engine))]).toEqual(["claude"]);
  });
});

describe("Claude: one alert for one dead login", () => {
  /** The default login in use, so it is judged rather than listed as unused. */
  const defaultInUse = () => registerAccountRoster(() => [{ name: "dev", engine: "claude", department: "d", rank: "senior", persona: "" } as Employee]);
  const writeDead = (refreshAt: number | undefined) => {
    fs.mkdirSync(path.join(dir, "claude"), { recursive: true });
    fs.writeFileSync(path.join(dir, "claude", ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "sk-ant-oat01-A", refreshToken: "sk-ant-ort01-R", expiresAt: NOW.getTime() - HOUR, ...(refreshAt === undefined ? {} : { refreshTokenExpiresAt: refreshAt }) },
    }));
  };

  it("a signed-out default login: the launch path says it once; the watcher adds nothing", async () => {
    defaultInUse();
    fs.rmSync(path.join(dir, "claude"), { recursive: true, force: true });
    await checkEngineLogins(config(), NOW);
    refuseClaudeLaunch(undefined, NOW);
    settle();
    await checkEngineLogins(config(), at(HOUR));
    refuseClaudeLaunch(undefined, at(HOUR));
    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.sent[0]).toContain("Claude");
  });

  it("an expired refresh token told by the watcher is not told again by the launch path", async () => {
    defaultInUse();
    writeDead(NOW.getTime() - 2 * HOUR);
    await checkEngineLogins(config(), NOW);
    settle();
    expect(refuseClaudeLaunch(undefined, at(60_000))).toBeDefined();
    settle();
    await checkEngineLogins(config(), at(HOUR));
    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.sent[0]).toContain("expired 2 h ago");
  });

  it("an expired refresh token told by the launch path is not told again by the watcher", async () => {
    defaultInUse();
    writeDead(NOW.getTime() - 2 * HOUR);
    expect(refuseClaudeLaunch(undefined, NOW)).toBeDefined();
    settle();
    await checkEngineLogins(config(), at(60_000));
    settle();
    await checkEngineLogins(config(), at(HOUR));
    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.sent[0]).toContain("Claude authentication failed");
  });

  it("a login nothing runs on, with no credentials, pages no one", async () => {
    fs.rmSync(path.join(dir, "claude"), { recursive: true, force: true });
    const logins = await checkEngineLogins(config(), NOW);
    expect(logins.find((login) => login.key === "claude")?.state).toBe("unknown");
    expect(hoisted.sent).toEqual([]);
  });

  it("an upgrade does not repeat a warning the operator already has for the default login", async () => {
    expect(DEFAULT_LOGIN_WARNING_KEY).toBe(DEFAULT_CLAUDE_ACCOUNT);
    const expiresAt = NOW.getTime() + 20 * HOUR;
    writeClaude(path.join(dir, "claude"), expiresAt);
    fs.mkdirSync(path.join(TEST_HOME, "tmp"), { recursive: true });
    fs.writeFileSync(path.join(TEST_HOME, "tmp", "claude-auth-outage.json"), JSON.stringify({ outages: {}, refreshExpiryWarnedFor: expiresAt }));
    await checkEngineLogins(config(), NOW);
    expect(hoisted.sent).toEqual([]);
  });
});

describe("outage alerts that did not land", () => {
  it("a refused turn's alert is tried again on the next refusal, then spent", () => {
    hoisted.deliver = false;
    observeEngineLoginOutcome("codex", undefined, "Request failed: 401 Unauthorized", NOW);
    settle();
    hoisted.deliver = true;
    observeEngineLoginOutcome("codex", undefined, "Request failed: 401 Unauthorized", at(60_000));
    settle();
    observeEngineLoginOutcome("codex", undefined, "Request failed: 401 Unauthorized", at(120_000));
    expect(hoisted.sent).toHaveLength(2);
  });

  it("a signed-out login's alert is tried again on the next pass, then spent", async () => {
    fs.mkdirSync(path.join(dir, "codex"), { recursive: true });
    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: {} }));
    hoisted.deliver = false;
    await checkEngineLogins(config(), NOW);
    settle();
    hoisted.deliver = true;
    await checkEngineLogins(config(), at(15 * 60_000));
    settle();
    await checkEngineLogins(config(), at(30 * 60_000));
    expect(hoisted.sent).toHaveLength(2);
  });
});

describe("a new login closes a refusal", () => {
  it("a Codex login refused by a turn reads ok once auth.json changes, and refusing again alerts anew", async () => {
    const authFile = path.join(dir, "codex", "auth.json");
    fs.mkdirSync(path.dirname(authFile), { recursive: true });
    fs.writeFileSync(authFile, JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "a", refresh_token: "r" } }));
    observeEngineLoginOutcome("codex", undefined, "Request failed: 401 Unauthorized", NOW);
    settle();
    let logins = await checkEngineLogins(config(), at(60_000));
    expect(logins.find((login) => login.key === "codex")?.state).toBe("refused");

    // Someone logs in again: a different file, so not the credentials that failed.
    fs.writeFileSync(authFile, JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "a2", refresh_token: "r2", extra: "grows the file" } }));
    logins = await checkEngineLogins(config(), at(2 * 60_000));
    expect(logins.find((login) => login.key === "codex")?.state).toBe("ok");

    observeEngineLoginOutcome("codex", undefined, "Request failed: 401 Unauthorized", at(3 * 60_000));
    settle();
    expect(hoisted.sent).toHaveLength(2);
  });
});

describe("opencode: a refused key", () => {
  it("is announced once, in words that do not repeat themselves", async () => {
    const dataDir = path.join(dir, "data", "opencode");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "auth.json"), JSON.stringify({ "opencode-go": { type: "api", key: "sk-fixture-NOTLEAKED" } }));
    fs.mkdirSync(path.join(TEST_HOME, "tmp"), { recursive: true });
    fs.writeFileSync(path.join(TEST_HOME, "tmp", "engine-health.json"), JSON.stringify({
      "opencode/opencode-go": { state: "exhausted", failureClass: "auth", reason: "bad key", observedAt: NOW.toISOString(), host: os.hostname() },
    }));
    await checkEngineLogins(config(), NOW);
    settle();
    await checkEngineLogins(config(), at(15 * 60_000));
    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.sent[0]).toContain("opencode login `opencode-go`");
    expect(hoisted.sent[0]).toContain("A request was refused as unauthenticated");
    expect(hoisted.sent[0]).not.toMatch(/refused: A request was refused/);
    expect(hoisted.sent[0]).not.toContain("..");
    expect(hoisted.sent[0]).not.toContain("NOTLEAKED");
  });
});

describe("Claude: one alert for one expired login, on every profile and account, in either order", () => {
  const AUTH_FAILED = "Interactive turn failed: authentication_failed";
  const EXPIRED_AT = NOW.getTime() - 2 * HOUR;
  const writeExpired = (configDir: string, refreshAt: number) => {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "sk-ant-oat01-A", refreshToken: "sk-ant-ort01-R", expiresAt: NOW.getTime() - HOUR, refreshTokenExpiresAt: refreshAt },
    }));
  };
  const renew = (configDir: string) => {
    fs.writeFileSync(path.join(configDir, ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "sk-ant-oat01-B", refreshToken: "sk-ant-ort01-S", expiresAt: NOW.getTime() + 6 * HOUR, refreshTokenExpiresAt: NOW.getTime() + 90 * DAY },
    }));
  };

  describe("a named local profile", () => {
    const workDir = () => path.join(dir, "claude-work");
    const worker = () => ({ name: "w", department: "d", rank: "senior", engine: "claude", persona: "", claudeConfigDir: workDir() }) as Employee;
    beforeEach(() => {
      registerAccountRoster(() => [worker()]);
      writeExpired(workDir(), EXPIRED_AT);
    });

    it("watcher first, then refused turns: one alert", async () => {
      const logins = await checkEngineLogins(config(), NOW);
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("expired 2 h ago");
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, at(60_000));
      settle();
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, at(120_000));
      settle();
      await checkEngineLogins(config(), at(HOUR));
      settle();
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, at(HOUR + 60_000));
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(logins.filter((login) => login.engine === "claude" && login.state === "expired")).toHaveLength(1);
    });

    it("refused turn first, then the watcher: one alert", async () => {
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, NOW);
      settle();
      await checkEngineLogins(config(), at(60_000));
      settle();
      await checkEngineLogins(config(), at(HOUR));
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("Claude authentication failed");
    });

    it("the pass that reads the renewed login clears what health held against it", async () => {
      await checkEngineLogins(config(), NOW);
      settle();
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, at(60_000));
      const held = () => Object.entries(readEngineHealth(at(16 * 60_000))).find(([key]) => key.startsWith("claude:"))?.[1];
      await checkEngineLogins(config(), at(2 * 60_000));
      expect(held()).toMatchObject({ state: "exhausted" });
      renew(workDir());
      await checkEngineLogins(config(), at(15 * 60_000));
      expect(held()).toMatchObject({ state: "ok", clearedAt: at(15 * 60_000).toISOString() });
    });

    it("a refusal after the profile was signed in again is news, and is told", async () => {
      await checkEngineLogins(config(), NOW);
      settle();
      renew(workDir());
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, at(60_000));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[1]).toContain("Claude authentication failed");
    });

    it("an outage already told and recovered is not followed by a late \"expired\" message", async () => {
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, NOW);
      settle();
      await checkEngineLogins(config(), at(60_000));
      settle();
      observeClaudeTurnOutcome(worker(), undefined, at(120_000));
      settle();
      await checkEngineLogins(config(), at(HOUR));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[0]).toContain("Claude authentication failed");
      expect(hoisted.sent.some((message) => message.includes("expired 2 h ago"))).toBe(false);
    });

    it("an \"expired\" message that did not land is sent again on the next pass", async () => {
      hoisted.deliver = false;
      await checkEngineLogins(config(), NOW);
      settle();
      hoisted.deliver = true;
      await checkEngineLogins(config(), at(15 * 60_000));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[1]).toContain("expired 2 h");
    });

    it("compares the profile's stated expiry, whatever the wall clock says", async () => {
      // Dates well past the wall clock, so a reader that used it would see the login as still live.
      const later = new Date("2031-06-01T12:00:00.000Z");
      writeExpired(workDir(), later.getTime() - 2 * HOUR);
      await checkEngineLogins(config(), later);
      settle();
      expect(hoisted.sent).toHaveLength(1);
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, new Date(later.getTime() + 60_000));
      settle();
      expect(hoisted.sent).toHaveLength(1);
    });

    it("a refused turn whose alert did not land leaves the watcher to say it has expired, once", async () => {
      hoisted.deliver = false;
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, NOW);
      settle();
      hoisted.deliver = true;
      await checkEngineLogins(config(), at(60_000));
      settle();
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, at(120_000));
      settle();
      await checkEngineLogins(config(), at(HOUR));
      settle();
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, at(HOUR + 60_000));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[0]).toContain("Claude authentication failed");
      expect(hoisted.sent[1]).toContain("expired 2 h");
    });

    it("while a refused turn's alert is in flight the watcher waits, and stays quiet once it lands", async () => {
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, NOW);
      await checkEngineLogins(config(), at(60_000));
      settle();
      await checkEngineLogins(config(), at(HOUR));
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("Claude authentication failed");
    });

    it("an expiry warning that did not land leaves the refused turn to say it", async () => {
      hoisted.deliver = false;
      await checkEngineLogins(config(), NOW);
      settle();
      hoisted.deliver = true;
      observeClaudeTurnOutcome(worker(), AUTH_FAILED, at(60_000));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[1]).toContain("Claude authentication failed");
    });
  });

  describe("a remote account", () => {
    const remoteDev = { name: "r", department: "d", rank: "senior", engine: "claude", persona: "", remoteHost: "buildbox", remoteUser: "dev", remoteClaudeConfigDir: "/home/dev/.claude-work" } as Employee;
    let facts: RemoteLoginFacts;
    beforeEach(() => {
      registerAccountRoster(() => [remoteDev]);
      facts = { claude: { "/home/dev/.claude-work": { found: true, hasAccess: true, hasRefresh: true, accessExpiresAt: NOW.getTime() - HOUR, refreshExpiresAt: EXPIRED_AT } } };
      registerRemoteLoginReader(async () => facts);
    });

    it("watcher first, then refused turns: one alert", async () => {
      await checkEngineLogins(config(), NOW);
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("on buildbox expired 2 h ago");
      observeClaudeTurnOutcome(remoteDev, AUTH_FAILED, at(60_000));
      settle();
      observeClaudeTurnOutcome(remoteDev, AUTH_FAILED, at(120_000));
      settle();
      const logins = await checkEngineLogins(config(), at(HOUR));
      settle();
      observeClaudeTurnOutcome(remoteDev, AUTH_FAILED, at(HOUR + 60_000));
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(logins.find((login) => login.location === "remote")?.state).toBe("expired");
    });

    it("refused turn first, then the watcher: one alert", async () => {
      observeClaudeTurnOutcome(remoteDev, AUTH_FAILED, NOW);
      settle();
      await checkEngineLogins(config(), at(60_000));
      settle();
      await checkEngineLogins(config(), at(HOUR));
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("Claude authentication failed");
    });

    it("once the watch reads the renewed login, the quiet outage closes and the next refusal is told", async () => {
      await checkEngineLogins(config(), NOW);
      settle();
      facts = { claude: { "/home/dev/.claude-work": { found: true, hasAccess: true, hasRefresh: true, accessExpiresAt: NOW.getTime() + 6 * HOUR, refreshExpiresAt: NOW.getTime() + 90 * DAY } } };
      // Before the watch has read the host again, a refusal is taken for the expiry already told.
      observeClaudeTurnOutcome(remoteDev, AUTH_FAILED, at(60_000));
      settle();
      expect(hoisted.sent).toHaveLength(1);
      // This read sees the new login and closes the quiet outage; the Engines page reads it as ok from then on.
      await checkEngineLogins(config(), at(15 * 60_000));
      const logins = await checkEngineLogins(config(), at(16 * 60_000));
      expect(logins.find((login) => login.location === "remote")?.state).toBe("ok");
      expect(hoisted.sent).toHaveLength(1);
      observeClaudeTurnOutcome(remoteDev, AUTH_FAILED, at(16 * 60_000));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[1]).toContain("Claude authentication failed");
    });

    it("a host that did not answer keeps the told expiry: no alert either way", async () => {
      await checkEngineLogins(config(), NOW);
      settle();
      registerRemoteLoginReader(async () => undefined);
      await checkEngineLogins(config(), at(15 * 60_000));
      observeClaudeTurnOutcome(remoteDev, AUTH_FAILED, at(16 * 60_000));
      settle();
      expect(hoisted.sent).toHaveLength(1);
    });
  });

  describe("the default login, on a failed turn", () => {
    beforeEach(() => {
      registerAccountRoster(() => [{ name: "dev", engine: "claude", department: "d", rank: "senior", persona: "" } as Employee]);
      writeExpired(path.join(dir, "claude"), EXPIRED_AT);
    });

    it("watcher first, then a refused turn: one alert", async () => {
      await checkEngineLogins(config(), NOW);
      settle();
      observeClaudeTurnOutcome(undefined, AUTH_FAILED, at(60_000));
      settle();
      await checkEngineLogins(config(), at(HOUR));
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("expired 2 h ago");
    });

    it("a refused turn while the login is only warned as expiring soon is news, and is told", async () => {
      writeClaude(path.join(dir, "claude"), NOW.getTime() + 20 * HOUR);
      await checkEngineLogins(config(), NOW);
      settle();
      expect(hoisted.sent[0]).toContain("expires in 20 h");
      observeClaudeTurnOutcome(undefined, AUTH_FAILED, at(60_000));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[1]).toContain("Claude authentication failed");
    });

    it("refused turn first, then the watcher: one alert", async () => {
      observeClaudeTurnOutcome(undefined, AUTH_FAILED, NOW);
      settle();
      await checkEngineLogins(config(), at(60_000));
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("Claude authentication failed");
    });

    it("a refused turn whose alert did not land leaves the watcher to say it has expired, once", async () => {
      hoisted.deliver = false;
      observeClaudeTurnOutcome(undefined, AUTH_FAILED, NOW);
      settle();
      hoisted.deliver = true;
      await checkEngineLogins(config(), at(60_000));
      settle();
      expect(refuseClaudeLaunch(undefined, at(120_000))).toBeDefined();
      observeClaudeTurnOutcome(undefined, AUTH_FAILED, at(180_000));
      settle();
      await checkEngineLogins(config(), at(HOUR));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[1]).toContain("expired 2 h");
    });
  });
});

describe("Claude: warned ahead, then the date passes, then turns are refused", () => {
  const AUTH_FAILED = "Interactive turn failed: authentication_failed";
  // The login's refresh token expires at NOW; the heads-up goes out 20 h before, the failure comes 2 h after.
  const EXPIRES = NOW.getTime();
  const BEFORE = at(-20 * HOUR);
  const AFTER = at(2 * HOUR);
  const creds = (configDir: string, live: boolean) => {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: "sk-ant-oat01-A", refreshToken: "sk-ant-ort01-R", expiresAt: live ? EXPIRES - 14 * HOUR : EXPIRES - HOUR, refreshTokenExpiresAt: EXPIRES },
    }));
  };

  const cases = [
    { name: "the default login", employee: () => ({ name: "d", department: "d", rank: "senior", engine: "claude", persona: "" }) as Employee, turnAs: () => undefined, configDir: () => path.join(dir, "claude"), remote: false },
    { name: "a named profile", employee: () => ({ name: "w", department: "d", rank: "senior", engine: "claude", persona: "", claudeConfigDir: path.join(dir, "claude-work") }) as Employee, turnAs: undefined, configDir: () => path.join(dir, "claude-work"), remote: false },
    { name: "a remote account", employee: () => ({ name: "r", department: "d", rank: "senior", engine: "claude", persona: "", remoteHost: "buildbox", remoteUser: "dev" }) as Employee, turnAs: undefined, configDir: () => "", remote: true },
  ];

  it("the default login: a launch preflight refuses after the date, and says it stopped working", async () => {
    registerAccountRoster(() => [cases[0].employee()]);
    creds(cases[0].configDir(), true);
    await checkEngineLogins(config(), BEFORE);
    settle();
    creds(cases[0].configDir(), false);
    expect(refuseClaudeLaunch(undefined, AFTER)).toBeDefined();
    settle();
    await checkEngineLogins(config(), at(3 * HOUR));
    settle();
    expect(hoisted.sent).toHaveLength(2);
    expect(hoisted.sent[1]).toContain("Claude authentication failed");
  });

  for (const c of cases) {
    const setUp = () => {
      registerAccountRoster(() => [c.employee()]);
      if (c.remote) {
        registerRemoteLoginReader(async () => ({ claude: { "": { found: true, hasAccess: true, hasRefresh: true, accessExpiresAt: EXPIRES - HOUR, refreshExpiresAt: EXPIRES } } }));
      } else {
        creds(c.configDir(), true);
      }
    };
    const turnEmployee = () => (c.turnAs ? c.turnAs() : c.employee());

    it(`${c.name}: the watcher says it has expired, and the refused turn adds nothing`, async () => {
      setUp();
      await checkEngineLogins(config(), BEFORE);
      settle();
      expect(hoisted.sent).toHaveLength(1);
      expect(hoisted.sent[0]).toContain("expires in 20 h");
      if (!c.remote) creds(c.configDir(), false);
      await checkEngineLogins(config(), AFTER);
      settle();
      observeClaudeTurnOutcome(turnEmployee(), AUTH_FAILED, at(2 * HOUR + 60_000));
      settle();
      await checkEngineLogins(config(), at(3 * HOUR));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[1]).toContain("expired 2 h ago");
    });

    it(`${c.name}: the refused turn says it stopped working, and the watcher adds nothing`, async () => {
      setUp();
      await checkEngineLogins(config(), BEFORE);
      settle();
      if (!c.remote) creds(c.configDir(), false);
      observeClaudeTurnOutcome(turnEmployee(), AUTH_FAILED, AFTER);
      settle();
      await checkEngineLogins(config(), at(2 * HOUR + 60_000));
      settle();
      await checkEngineLogins(config(), at(3 * HOUR));
      settle();
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.sent[0]).toContain("expires in 20 h");
      expect(hoisted.sent[1]).toContain("Claude authentication failed");
    });
  }
});

describe("Claude: the watcher's own \"expired\" message does not land while a turn is refused", () => {
  const AUTH_FAILED = "Interactive turn failed: authentication_failed";
  const workDir = () => path.join(dir, "claude-work");
  const named = () => ({ name: "w", department: "d", rank: "senior", engine: "claude", persona: "", claudeConfigDir: workDir() }) as Employee;
  const plain = () => ({ name: "d", department: "d", rank: "senior", engine: "claude", persona: "" }) as Employee;

  for (const which of ["a named profile", "the default login"] as const) {
    it(`${which}: the message is sent again on the next pass, once, and refused turns stay quiet`, async () => {
      const isNamed = which === "a named profile";
      registerAccountRoster(() => [isNamed ? named() : plain()]);
      const configDir = isNamed ? workDir() : path.join(dir, "claude");
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(path.join(configDir, ".credentials.json"), JSON.stringify({
        claudeAiOauth: { accessToken: "sk-ant-oat01-A", refreshToken: "sk-ant-ort01-R", expiresAt: NOW.getTime() - HOUR, refreshTokenExpiresAt: NOW.getTime() - 2 * HOUR },
      }));
      const turnAs = isNamed ? named() : undefined;
      const delivered: string[] = [];
      const flush = () => {
        const batch = hoisted.pending.splice(0);
        const messages = hoisted.sent.slice(hoisted.sent.length - batch.length);
        for (const run of batch) run();
        if (hoisted.deliver) delivered.push(...messages);
      };

      await checkEngineLogins(config(), NOW); // "expired" is in flight
      observeClaudeTurnOutcome(turnAs, AUTH_FAILED, at(1_000)); // refused meanwhile: kept quiet on the strength of it
      hoisted.deliver = false;
      flush(); // and it does not land
      hoisted.deliver = true;
      for (let tick = 1; tick <= 3; tick++) {
        await checkEngineLogins(config(), at(tick * 15 * 60_000));
        flush();
        observeClaudeTurnOutcome(turnAs, AUTH_FAILED, at(tick * 15 * 60_000 + 60_000));
        flush();
      }
      expect(hoisted.sent).toHaveLength(2);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]).toContain("expired 2 h");
    });
  }
});
