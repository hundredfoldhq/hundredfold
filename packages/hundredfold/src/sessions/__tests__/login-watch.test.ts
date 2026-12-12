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
import { checkEngineLogins, observeEngineLoginOutcome } from "../login-watch.js";

const NOW = new Date("2026-12-12T12:00:00.000Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const settle = () => { for (const run of hoisted.pending.splice(0)) run(); };

let dir: string;
const config = (): HundredfoldConfig => ({
  engines: { default: "claude", claude: { accounts: { work: { configDir: path.join(dir, "claude-work") } } }, codex: {} },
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
    expect(hoisted.sent[0]).toContain("is not usable");

    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "x", refresh_token: "y" } }));
    await checkEngineLogins(config(), at(2 * HOUR));
    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: {} }));
    await checkEngineLogins(config(), at(3 * HOUR));
    settle();
    expect(hoisted.sent).toHaveLength(2);
  });
});
