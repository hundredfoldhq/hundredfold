import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, context, home, startRouteHarness, stopRouteHarness } from "./todo-route-harness.js";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";
import { eventually } from "../../sessions/__tests__/helpers/turn-parity-harness.js";
import { refreshDepartments } from "../department-registry.js";
import { setDepartmentScopeResolver } from "../../work-items/department-scope.js";

/**
 * Every way a session starts through the API lands on the boosted account while a boost is on, and routes as it always did
 * with none: a new chat, a spawn, a delegation, a Todo's Dispatcher and an agent woken on a Todo. `route-worker` is an agent
 * on codex, so a boost also has to move it to Claude with the model its engine maps to; the connector and cron start is in
 * `sessions/__tests__/account-boost-routed.test.ts`.
 */

// A real folder with a sign-in file: a scoped turn checks its profile exists and is signed in before it runs.
const SPARE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "boost-starts-spare-"));
fs.writeFileSync(path.join(SPARE_DIR, ".credentials.json"), "{\"claudeAiOauth\":{}}\n");
const HOUR = 3_600_000;
const BOOST_FILE = path.join(home, "state", "account-boost.json");

fs.writeFileSync(path.join(home, "org", "claude-worker.yaml"),
  "name: claude-worker\ndisplayName: Claude Worker\ndepartment: platform\nrank: employee\nengine: claude\nmodel: opus\npersona: test\n");

// A scoped department: its own folder under `org/`, with the file that confines it and the agents that belong to it.
fs.mkdirSync(path.join(home, "org", "lab"), { recursive: true });
fs.writeFileSync(path.join(home, "org", "lab", "department.yaml"), "scope: scoped\nmcp: [dept-docs]\n");
fs.writeFileSync(path.join(home, "org", "lab", "lab-claude.yaml"),
  "name: lab-claude\ndisplayName: Lab Claude\ndepartment: lab\nrank: employee\nengine: claude\nmodel: opus\npersona: test\n");
fs.writeFileSync(path.join(home, "org", "lab", "lab-opencode.yaml"),
  "name: lab-opencode\ndisplayName: Lab Opencode\ndepartment: lab\nrank: employee\nengine: opencode\nmodel: opencode-go/glm-5\npersona: test\n");
// A scoped Claude turn asks the CLI its version before it runs (claudeMdExcludes).
const CLAUDE_STUB = path.join(home, "claude-stub");
fs.writeFileSync(CLAUDE_STUB, '#!/bin/sh\necho "2.1.300 (Claude Code)"\n', { mode: 0o755 });

const harnessConfig = context.getConfig;
function config(): HundredfoldConfig {
  const base = JSON.parse(JSON.stringify(harnessConfig())) as HundredfoldConfig;
  Object.assign(base.engines.claude as unknown as Record<string, unknown>, { bin: CLAUDE_STUB, accounts: { spare: { configDir: SPARE_DIR } } });
  Object.assign(base.engines as unknown as Record<string, unknown>, { opencode: { bin: process.execPath, mode: "server", model: "opencode-go/glm-5" } });
  Object.assign(base.models as unknown as Record<string, unknown>, { opencode: { default: "opencode-go/glm-5", models: [{ id: "opencode-go/glm-5" }] } });
  Object.assign(base.mcp as unknown as Record<string, unknown>, { custom: { "dept-docs": { command: "docs-server" }, "company-only": { command: "company-server" } } });
  Object.assign(base.engines.codex as unknown as Record<string, unknown>, { fallbackModelMap: { "gpt-5.6-sol": "sonnet" } });
  return base;
}

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let store: Awaited<ReturnType<typeof startRouteHarness>>["workItems"];
let spareKey: string;

function boost(over: Record<string, unknown> = {}): void {
  fs.mkdirSync(path.dirname(BOOST_FILE), { recursive: true });
  fs.writeFileSync(BOOST_FILE, JSON.stringify({
    account: spareKey, startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 3 * HOUR).toISOString(), endsAtSource: "custom", ...over,
  }));
}

beforeAll(async () => {
  ({ registry, workItems: store } = await startRouteHarness());
  spareKey = `claude:${(await import("../../shared/claude-profile.js")).claudeProfileFromDir(SPARE_DIR).key}`;
  (context as unknown as { getConfig: () => HundredfoldConfig }).getConfig = config;
}, 60_000);
afterAll(async () => {
  await stopRouteHarness();
  fs.rmSync(SPARE_DIR, { recursive: true, force: true });
});
beforeEach(() => fs.rmSync(BOOST_FILE, { force: true }));

const pickOf = (id: string) => (registry.getSession(id)!.transportMeta as { accountPick?: { picked: string; reason: string } } | null)?.accountPick;

/** The ways to start a session for `employee`: each answers the id of the session it made. */
const STARTS: Array<[string, (employee: string) => Promise<string>]> = [
  ["a new chat", async (employee) => (await call("POST", "/api/sessions", { prompt: "hello", employee })).body.id],
  ["a spawn that names no agent's engine", async (employee) => (await call("POST", "/api/sessions", { message: "hello", employee, title: "spawned" })).body.id],
  ["a delegation", async (employee) => (await call("POST", "/api/delegations", { employee, task: "do it" })).body.sessionId],
  ["an agent woken on a Todo", async (employee) => {
    const { wakeEmployeeOnTodo } = await import("../todo-employee-session.js");
    const item = store.createWorkItem({ title: "Wake target", source: "human" });
    const { orgRegistry } = await import("../org-registry.js");
    const woken = wakeEmployeeOnTodo(context, {
      workItemId: item.id, title: item.title, message: "Look.", displayMessage: "Look.", deliveryKind: "todo-mention", sourceId: item.id, sourceAttempt: "wake-1",
      role: "consult", actor: "operator", from: null, employee: orgRegistry(config()).get(employee) as Employee,
    } as Parameters<typeof wakeEmployeeOnTodo>[1]);
    return (woken as unknown as { session: { id: string } }).session.id;
  }],
  ["a Todo's Dispatcher", async () => (await call("POST", `/api/work-items/${store.createWorkItem({ title: "Route me", source: "human", assignee: "route-worker" }).id}/dispatch`, {})).body.sessionId],
];

describe.each(STARTS)("%s", (_name, start) => {
  it("starts an agent of another engine on the boosted account, on Claude, with the model its engine maps to", async () => {
    boost();
    const id = await start("route-worker");
    expect(id).toEqual(expect.any(String));
    const session = registry.getSession(id)!;
    expect(session).toMatchObject({ engine: "claude", claudeConfigDir: SPARE_DIR });
    expect(pickOf(id)).toMatchObject({ picked: spareKey, reason: "boost" });
    // A Dispatcher is the built-in agent: it has no model of its own to map.
    if (session.employee === "route-worker") expect(session.model).toBe("sonnet");
  });

  it("routes as it always did with no boost", async () => {
    const id = await start("route-worker");
    expect(registry.getSession(id)).toMatchObject({ engine: "codex", claudeConfigDir: null });
    expect(pickOf(id)).toBeUndefined();
  });

  it("routes as it always did once the boost has ended", async () => {
    boost({ startedAt: new Date(Date.now() - 2 * HOUR).toISOString(), endsAt: new Date(Date.now() - HOUR).toISOString() });
    const id = await start("route-worker");
    expect(registry.getSession(id)).toMatchObject({ engine: "codex", claudeConfigDir: null });
    expect(pickOf(id)).toBeUndefined();
  });
});

describe("a session that names its own engine", () => {
  it("keeps the engine and model it named, boost or none", async () => {
    boost();
    const { body } = await call("POST", "/api/sessions", { prompt: "hello", employee: "route-worker", engine: "codex", model: "gpt-5.5" });
    expect(registry.getSession(body.id)).toMatchObject({ engine: "codex", model: "gpt-5.5", claudeConfigDir: null });
    expect(pickOf(body.id)).toBeUndefined();
  });

  it("keeps the profile it named: a Claude session on the default login stays there", async () => {
    boost();
    const { body } = await call("POST", "/api/sessions", { prompt: "hello", employee: "claude-worker", engine: "claude:@own" });
    expect(registry.getSession(body.id)).toMatchObject({ engine: "claude", claudeConfigDir: null });
    expect(pickOf(body.id)).toBeUndefined();
  });

  it("keeps a Todo's own engine override", async () => {
    boost();
    const item = store.createWorkItem({ title: "Override me", source: "human", assignee: "route-worker" });
    expect((await call("PUT", `/api/work-items/${item.id}/dispatch-config`, { engine: "codex" })).status).toBeLessThan(300);
    const { body } = await call("POST", `/api/work-items/${item.id}/dispatch`, {});
    expect(registry.getSession(body.sessionId)).toMatchObject({ engine: "codex", claudeConfigDir: null });
  });
});

describe("a session of an agent that is already on Claude", () => {
  it("keeps its model and is pinned to the boosted account", async () => {
    boost();
    const { body } = await call("POST", "/api/sessions", { prompt: "hello", employee: "claude-worker" });
    expect(registry.getSession(body.id)).toMatchObject({ engine: "claude", model: "opus", claudeConfigDir: SPARE_DIR });
    expect(pickOf(body.id)).toMatchObject({ reason: "boost" });
  });

  it("is not pinned while the boosted account is at its limit, nor is an agent that was on another engine moved", async () => {
    boost();
    const until = new Date(Date.now() + HOUR).toISOString();
    const health = path.join(home, "tmp", "engine-health.json");
    fs.mkdirSync(path.dirname(health), { recursive: true });
    fs.writeFileSync(health, JSON.stringify({ [spareKey]: { state: "exhausted", until, recheckAt: until } }));
    try {
      const kept = await call("POST", "/api/sessions", { prompt: "hello", employee: "claude-worker" });
      expect(registry.getSession(kept.body.id)).toMatchObject({ engine: "claude", claudeConfigDir: null });
      expect(pickOf(kept.body.id)).toBeUndefined();
      const other = await call("POST", "/api/sessions", { prompt: "hello", employee: "route-worker" });
      expect(registry.getSession(other.body.id)).toMatchObject({ engine: "codex" });
    } finally {
      fs.rmSync(health, { force: true });
    }
  });
});

describe("sessions that already exist", () => {
  it("do not move when a boost is turned on", async () => {
    const before = (await call("POST", "/api/sessions", { prompt: "hello", employee: "route-worker" })).body.id as string;
    boost();
    expect(registry.getSession(before)).toMatchObject({ engine: "codex", claudeConfigDir: null });
    expect(pickOf(before)).toBeUndefined();
  });
});

describe("an agent confined to a department", () => {
  beforeAll(() => refreshDepartments());
  afterAll(() => setDepartmentScopeResolver(null));

  it("is pinned to the boosted account like any other agent already on Claude", async () => {
    boost();
    const { body } = await call("POST", "/api/sessions", { prompt: "hello", employee: "lab-claude" });
    expect(registry.getSession(body.id)).toMatchObject({ engine: "claude", model: "opus", claudeConfigDir: SPARE_DIR });
    expect(pickOf(body.id)).toMatchObject({ picked: spareKey, reason: "boost" });
  });

  // A scoped opencode agent cannot start on a Windows gateway, and the claude stub is a shell script.
  it.skipIf(process.platform === "win32")("moves one on opencode to Claude, where it stays scoped: its department, the stage directory, its MCP set only", async () => {
    const manager = context.sessionManager as unknown as { getEngine: (name: string) => unknown };
    const original = manager.getEngine;
    const runs: Array<{ cwd: string; resolvedMcp?: { mcpServers?: Record<string, unknown> } }> = [];
    manager.getEngine = () => ({ name: "claude", run: async (opts: (typeof runs)[number]) => (runs.push(opts), new Promise(() => {})), isAlive: () => false, kill: () => {}, killAll: () => {} });
    try {
      boost();
      const { body } = await call("POST", "/api/sessions", { prompt: "hello", employee: "lab-opencode" });
      expect(registry.getSession(body.id)).toMatchObject({ engine: "claude", claudeConfigDir: SPARE_DIR, scopeDepartment: "lab" });
      expect(pickOf(body.id)).toMatchObject({ picked: spareKey, reason: "boost" });
      await eventually(() => runs.length > 0);
      const { departmentStageDir } = await import("../department-scope/paths.js");
      expect(runs[0]!.cwd).toBe(departmentStageDir("lab"));
      const servers = Object.keys(runs[0]!.resolvedMcp?.mcpServers ?? {});
      expect(servers).toContain("dept-docs");
      expect(servers).not.toContain("company-only");
    } finally {
      manager.getEngine = original;
    }
  });

  it("starts as it did with no boost once the boost is off", async () => {
    const { body } = await call("POST", "/api/sessions", { prompt: "hello", employee: "lab-claude" });
    expect(registry.getSession(body.id)).toMatchObject({ engine: "claude", claudeConfigDir: null });
    expect(pickOf(body.id)).toBeUndefined();
  });
});
