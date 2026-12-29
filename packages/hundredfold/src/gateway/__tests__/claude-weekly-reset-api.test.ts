import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";
import type { HundredfoldConfig } from "../../shared/types.js";

/** `PUT /api/engine-limits/weekly-reset` and the `weeklyReset` on each local Claude account. No CLI is ever started. */

const SPARE_DIR = "/srv/operator/.claude-spare";
const REMOTE_DIR = "/home/operator/.claude-b";
const harnessConfig = context.getConfig;

function withAccounts(): HundredfoldConfig {
  const base = JSON.parse(JSON.stringify(harnessConfig())) as HundredfoldConfig;
  base.engines.claude.bin = "/nonexistent/claude";
  (base.engines.claude as unknown as Record<string, unknown>).accounts = {
    spare: { configDir: SPARE_DIR },
    away: { remoteHost: "build-host", configDir: REMOTE_DIR },
  };
  return base;
}

let registry: Registry;
let spareKey: string;
let awayKey: string;
let optInFile: string;

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  (context as unknown as { getConfig: () => HundredfoldConfig }).getConfig = withAccounts;
  const accounts = await import("../../shared/claude-accounts-config.js");
  spareKey = accounts.declaredClaudeAccounts(withAccounts())[0].key;
  awayKey = accounts.declaredRemoteClaudeAccounts(withAccounts())[0].key;
  optInFile = (await import("../../shared/paths.js")).CLAUDE_WEEKLY_RESET_FILE;
}, 60_000);
afterAll(stopRouteHarness);
beforeEach(() => fs.rmSync(optInFile, { force: true }));

const limits = async () => (await call("GET", "/api/engine-limits?engine=claude")).body;
const card = async (account: string) => (await limits()).accounts.claude.find((entry: { account: string }) => entry.account === account);
const put = (body: unknown, headers?: Record<string, string>) => call("PUT", "/api/engine-limits/weekly-reset", body, headers);

describe("GET /api/engine-limits", () => {
  it("shows every local account off and untried, and nothing on a remote one", async () => {
    const off = { enabled: false, state: "unknown" };
    expect((await limits()).engines.claude.weeklyReset).toEqual(off);
    expect((await card("claude")).weeklyReset).toEqual(off);
    expect((await card(spareKey)).weeklyReset).toEqual(off);
    expect(await card(awayKey)).not.toHaveProperty("weeklyReset");
  });
});

describe("PUT /api/engine-limits/weekly-reset", () => {
  it("switches one account on and off for the operator, in a file of its own", async () => {
    const on = await put({ account: spareKey, enabled: true });
    expect([on.status, on.body]).toEqual([200, { account: spareKey, weeklyReset: { enabled: true, state: "unknown" } }]);
    expect((await card(spareKey)).weeklyReset.enabled).toBe(true);
    expect((await card("claude")).weeklyReset.enabled).toBe(false);
    expect((await put({ account: spareKey, enabled: false })).body.weeklyReset.enabled).toBe(false);
    expect(fs.readdirSync(home)).not.toContain("config.yaml");
  });

  it("is refused to an agent's session, and changes nothing", async () => {
    const identity = await import("../../mcp/identity.js");
    const session = registry.createSession({ engine: "stub", source: "web", sourceRef: "web:reset-agent", connector: "web", employee: "route-worker" });
    const refused = await put({ account: "claude", enabled: true }, {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
    });
    expect([refused.status, refused.body.error]).toEqual([403, expect.stringMatching(/operator-only control-plane/)]);
    const unidentified = await put({ account: "claude", enabled: true }, { [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE });
    expect(unidentified.status).toBe(403);
    expect(fs.existsSync(optInFile)).toBe(false);
  });

  it.each([
    ["a remote account", () => ({ account: awayKey, enabled: true })],
    ["an unknown account", () => ({ account: "claude:00000000", enabled: true })],
    ["another engine", () => ({ account: "codex", enabled: true })],
    ["no enabled", () => ({ account: "claude" })],
    ["enabled as text", () => ({ account: "claude", enabled: "true" })],
  ])("refuses %s", async (_name, body) => {
    expect((await put(body())).status).toBe(400);
    expect(fs.existsSync(optInFile)).toBe(false);
  });
});

describe("hundredfold limits", () => {
  it("prints one line per account that is switched on", async () => {
    const { weeklyResetLines } = await import("../../cli/limits.js");
    expect(weeklyResetLines(withAccounts())).toEqual([]);
    await put({ account: spareKey, enabled: true });
    expect(weeklyResetLines(withAccounts())).toEqual(["Weekly 5-hour limit reset, spare: on"]);
  });
});
