import fs from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";
import type { HundredfoldConfig } from "../../shared/types.js";

/** The `dated-resets` writes and the `datedResets` on each local Claude account. No CLI is ever started. */

const SPARE_DIR = "/srv/operator/.claude-spare";
const REMOTE_DIR = "/home/operator/.claude-b";
const BASE = "/api/engine-limits/dated-resets";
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
let recordFile: string;

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  (context as unknown as { getConfig: () => HundredfoldConfig }).getConfig = withAccounts;
  const accounts = await import("../../shared/claude-accounts-config.js");
  spareKey = accounts.declaredClaudeAccounts(withAccounts())[0].key;
  awayKey = accounts.declaredRemoteClaudeAccounts(withAccounts())[0].key;
  recordFile = (await import("../../shared/paths.js")).CLAUDE_DATED_RESET_FILE;
}, 60_000);
afterAll(stopRouteHarness);
beforeEach(() => fs.rmSync(recordFile, { force: true }));

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const limits = async () => (await call("GET", "/api/engine-limits?engine=claude")).body;
const card = async (account: string) => (await limits()).accounts.claude.find((entry: { account: string }) => entry.account === account);
const add = (body: unknown, headers?: Record<string, string>) => call("POST", BASE, body, headers);
const autoUse = (body: unknown, headers?: Record<string, string>) => call("PUT", `${BASE}/auto-use`, body, headers);
const EMPTY = { autoUse: false, offered: "unknown", resets: [] };

describe("GET /api/engine-limits", () => {
  it("shows every local account empty, and nothing on a remote one", async () => {
    expect((await limits()).engines.claude.datedResets).toEqual(EMPTY);
    expect((await card("claude")).datedResets).toEqual(EMPTY);
    expect((await card(spareKey)).datedResets).toEqual(EMPTY);
    expect(await card(awayKey)).not.toHaveProperty("datedResets");
  });
});

describe("the writes", () => {
  it("adds a held reset to one account, marks it used and held again, and deletes it", async () => {
    const useBy = inDays(5);
    const added = await add({ account: spareKey, kind: "fable", useBy });
    const held = { id: expect.any(String), kind: "fable", useBy, source: "entered", state: "held" };
    expect([added.status, added.body]).toEqual([200, { account: spareKey, datedResets: { ...EMPTY, resets: [held] } }]);
    expect((await card(spareKey)).datedResets.resets).toEqual([held]);
    expect((await card("claude")).datedResets.resets).toEqual([]);

    const one = `${BASE}/${added.body.datedResets.resets[0].id}`;
    expect((await call("PATCH", one, { state: "used" })).body.datedResets.resets[0].state).toBe("used");
    expect((await call("PATCH", one, { state: "held" })).body.datedResets.resets[0].state).toBe("held");
    const deleted = await call("DELETE", one);
    expect([deleted.status, deleted.body]).toEqual([200, { account: spareKey, datedResets: EMPTY }]);
    expect(fs.readdirSync(home)).not.toContain("config.yaml");
  });

  it("switches automatic use on and off for one account", async () => {
    const on = await autoUse({ account: "claude", enabled: true });
    expect([on.status, on.body]).toEqual([200, { account: "claude", datedResets: { ...EMPTY, autoUse: true } }]);
    expect((await card(spareKey)).datedResets.autoUse).toBe(false);
    expect((await autoUse({ account: "claude", enabled: false })).body.datedResets.autoUse).toBe(false);
  });

  it("are all refused to an agent's session, and change nothing", async () => {
    const identity = await import("../../mcp/identity.js");
    const session = registry.createSession({ engine: "stub", source: "web", sourceRef: "web:dated-agent", connector: "web", employee: "route-worker" });
    const headers = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
    };
    const id = (await add({ account: "claude", kind: "full", useBy: inDays(5) })).body.datedResets.resets[0].id;
    const before = fs.readFileSync(recordFile, "utf-8");
    const answers = [
      await add({ account: "claude", kind: "full", useBy: inDays(5) }, headers),
      await autoUse({ account: "claude", enabled: true }, headers),
      await call("PATCH", `${BASE}/${id}`, { state: "used" }, headers),
      await call("DELETE", `${BASE}/${id}`, undefined, headers),
      await add({ account: "claude", kind: "full", useBy: inDays(5) }, { [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE }),
    ];
    expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403, 403, 403]);
    expect(fs.readFileSync(recordFile, "utf-8")).toBe(before);
  });

  it.each<[string, () => unknown]>([
    ["a remote account", () => ({ account: awayKey, kind: "full", useBy: inDays(5) })],
    ["an unknown account", () => ({ account: "claude:00000000", kind: "full", useBy: inDays(5) })],
    ["an unknown kind", () => ({ account: "claude", kind: "monthly", useBy: inDays(5) })],
    ["a past date", () => ({ account: "claude", kind: "full", useBy: inDays(-1) })],
    ["no date", () => ({ account: "claude", kind: "full" })],
    ["a date that is not one", () => ({ account: "claude", kind: "full", useBy: "tomorrow" })],
    ["a date years off", () => ({ account: "claude", kind: "full", useBy: inDays(900) })],
  ])("refuse to add %s", async (_name, body) => {
    expect((await add(body())).status).toBe(400);
    expect(fs.existsSync(recordFile)).toBe(false);
  });

  it("refuse a bad state, a bad switch and an unknown reset", async () => {
    const id = (await add({ account: "claude", kind: "full", useBy: inDays(5) })).body.datedResets.resets[0].id;
    expect((await call("PATCH", `${BASE}/${id}`, { state: "uncertain" })).status).toBe(400);
    expect((await autoUse({ account: "claude", enabled: "yes" })).status).toBe(400);
    expect((await call("PATCH", `${BASE}/nope`, { state: "used" })).status).toBe(404);
    expect((await call("DELETE", `${BASE}/nope`)).status).toBe(404);
  });

  it("answer 409 and leave a record that cannot be read as it is", async () => {
    fs.writeFileSync(recordFile, "{ not json");
    expect((await add({ account: "claude", kind: "full", useBy: inDays(5) })).status).toBe(409);
    expect((await autoUse({ account: "claude", enabled: true })).status).toBe(409);
    expect((await call("DELETE", `${BASE}/nope`)).status).toBe(409);
    expect((await card("claude")).datedResets).toEqual(EMPTY);
    expect(fs.readFileSync(recordFile, "utf-8")).toBe("{ not json");
  });
});

describe("hundredfold limits", () => {
  it("prints one line per held reset", async () => {
    const { datedResetLines } = await import("../../cli/limits.js");
    expect(datedResetLines(withAccounts())).toEqual([]);
    await add({ account: spareKey, kind: "fable", useBy: inDays(5) });
    await add({ account: spareKey, kind: "full", useBy: inDays(9) });
    const used = (await add({ account: "claude", kind: "weekly", useBy: inDays(2) })).body.datedResets.resets[0].id;
    await call("PATCH", `${BASE}/${used}`, { state: "used" });
    expect(datedResetLines(withAccounts())).toEqual([
      expect.stringMatching(/^One-off Fable limit reset, spare: use by /),
      expect.stringMatching(/^One-off full limit reset, spare: use by /),
    ]);
  });
});
