import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CALLER_SESSION_HEADER, ensureSessionCapability } from "../identity.js";
import type { HundredfoldMcpContext, HundredfoldMcpTool } from "../toolkit.js";
import { inProcessGatewayFetch, seedPlatformOrg } from "./helpers/in-process-gateway.js";

/* The sprint an agent's Todo list and search read when the caller names none: the sprint of the
 * Todo the session works, else the running sprint plus Todos in no sprint; `sprint` names others or
 * `all`; the page says which scope it applied. Driven through the real tools and gateway routes. */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-mcp-sprint-scope-home-"));

let buildWorkItemTools: typeof import("../work-item-tools.js").buildWorkItemTools;
let api: typeof import("../../gateway/api.js");
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");

type Scope = { applied: string; sprints: string[]; parentTodo?: string; reason?: string; note: string };
type Page = { workItems: Array<{ id: string; title: string }>; sprintScope?: Scope; hint: string };

function tool(name: string): HundredfoldMcpTool {
  const found = buildWorkItemTools().find((t) => t.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
}

function ctxFor(callerSessionId: string): HundredfoldMcpContext {
  return {
    gatewayUrl: "http://gateway.test",
    fetchFn: inProcessGatewayFetch(api),
    callerSessionId,
    sessionCapability: ensureSessionCapability(callerSessionId),
  };
}

const ids = {} as Record<"alpha" | "alphaChild" | "beta" | "gamma" | "bare", string>;
let betaSprintId = "";

function session(label: string, todoId?: string, parentSessionId?: string): HundredfoldMcpContext {
  const created = registry.createSession({
    engine: "codex", source: "web", sourceRef: `scope-${label}`, title: label, employee: "platform-dev",
    ...(parentSessionId ? { parentSessionId } : {}),
  });
  if (todoId) store.linkSession(todoId, created.id);
  return ctxFor(created.id);
}

async function list(ctx: HundredfoldMcpContext, args: Record<string, unknown> = {}): Promise<Page> {
  return (await tool("list_work_items").handler({ text: "scopewidget", limit: 50, ...args }, ctx)) as Page;
}
async function search(ctx: HundredfoldMcpContext, args: Record<string, unknown> = {}): Promise<Page> {
  return (await tool("search_work_items").handler({ text: "scopewidget", limit: 50, ...args }, ctx)) as Page;
}
const titles = (page: Page) => page.workItems.map((w) => w.title).sort();

beforeAll(async () => {
  seedPlatformOrg(process.env.HUNDREDFOLD_HOME!);
  ({ buildWorkItemTools } = await import("../work-item-tools.js"));
  api = await import("../../gateway/api.js");
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  (await import("../../shared/db.js")).initDb();
  const { createSprint, startSprint } = await import("../../work-items/sprints.js");
  const alpha = createSprint({ name: "Scope Alpha" });
  const beta = createSprint({ name: "Scope Beta" });
  const gamma = createSprint({ name: "Scope Gamma" });
  betaSprintId = beta.id;
  startSprint(alpha.id);
  ids.alpha = store.createWorkItem({ title: "scopewidget alpha", assignee: "platform-dev", sprint: alpha.id }).id;
  ids.alphaChild = store.createWorkItem({ title: "scopewidget alpha child", assignee: "platform-dev", parentId: ids.alpha }).id;
  ids.beta = store.createWorkItem({ title: "scopewidget beta", assignee: "platform-dev", sprint: beta.id }).id;
  ids.gamma = store.createWorkItem({ title: "scopewidget gamma", assignee: "platform-dev", sprint: gamma.id }).id;
  ids.bare = store.createWorkItem({ title: "scopewidget bare", assignee: "platform-dev", sprint: null }).id;
}, 60_000);

describe("agent Todo list and search default to a sprint", () => {
  it("a session working a Todo reads that Todo's sprint, and the page says so", async () => {
    const ctx = session("on-beta", ids.beta);
    const page = await list(ctx);
    expect(titles(page)).toEqual(["scopewidget beta"]);
    expect(page.sprintScope).toMatchObject({ applied: "parent-sprint", sprints: ["Scope Beta"], parentTodo: ids.beta });
    expect(page.sprintScope!.note).toMatch(/Other sprints .* are left out/);
    expect(page.hint).toContain('sprint: "all"');
  });

  it("a sub-task parent reads its root's sprint, as the board shows it", async () => {
    const page = await list(session("on-alpha-child", ids.alphaChild));
    expect(titles(page)).toEqual(["scopewidget alpha", "scopewidget alpha child"]);
    expect(page.sprintScope).toMatchObject({ applied: "parent-sprint", sprints: ["Scope Alpha"], parentTodo: ids.alphaChild });
  });

  it("a session spawned by one that works a Todo inherits that Todo", async () => {
    const parent = session("spawner", ids.gamma);
    const child = session("spawned", undefined, parent.callerSessionId);
    const page = await list(child);
    expect(titles(page)).toEqual(["scopewidget gamma"]);
    expect(page.sprintScope).toMatchObject({ applied: "parent-sprint", parentTodo: ids.gamma });
  });

  it("with no Todo to inherit it reads the running sprint plus Todos in no sprint", async () => {
    const page = await list(session("no-todo"));
    expect(titles(page)).toEqual(["scopewidget alpha", "scopewidget alpha child", "scopewidget bare"]);
    expect(page.sprintScope).toMatchObject({ applied: "active-and-unsprinted", sprints: ["Scope Alpha", "none"] });
    expect(page.sprintScope!.parentTodo).toBeUndefined();
  });

  it("a Todo in no sprint has none to inherit: the fallback applies and names that Todo", async () => {
    const page = await list(session("on-bare", ids.bare));
    expect(titles(page)).toEqual(["scopewidget alpha", "scopewidget alpha child", "scopewidget bare"]);
    expect(page.sprintScope).toMatchObject({ applied: "active-and-unsprinted", parentTodo: ids.bare });
    expect(page.sprintScope!.note).toContain(`${ids.bare} is in no sprint`);
  });

  it("search is scoped the same way", async () => {
    const page = await search(session("search-on-beta", ids.beta));
    expect(titles(page)).toEqual(["scopewidget beta"]);
    expect(page.sprintScope).toMatchObject({ applied: "parent-sprint", sprints: ["Scope Beta"] });
    const fallback = await search(session("search-no-todo"));
    expect(titles(fallback)).toEqual(["scopewidget alpha", "scopewidget alpha child", "scopewidget bare"]);
    expect(fallback.sprintScope!.applied).toBe("active-and-unsprinted");
  });

  it("names one sprint, several, or none; a list accepts names, ids and the filter words", async () => {
    const ctx = session("explicit", ids.beta);
    const gamma = await list(ctx, { sprint: "scope gamma" });
    expect(titles(gamma)).toEqual(["scopewidget gamma"]);
    expect(gamma.sprintScope).toMatchObject({ applied: "named", sprints: ["scope gamma"] });
    const several = await list(ctx, { sprint: ["Scope Alpha", betaSprintId, "none"] });
    expect(titles(several)).toEqual(["scopewidget alpha", "scopewidget alpha child", "scopewidget bare", "scopewidget beta"]);
    const none = await list(ctx, { sprint: "none" });
    expect(titles(none)).toEqual(["scopewidget bare"]);
    const searched = await search(ctx, { sprint: ["Scope Gamma", "active"] });
    expect(titles(searched)).toEqual(["scopewidget alpha", "scopewidget alpha child", "scopewidget gamma"]);
    expect(searched.sprintScope!.applied).toBe("named");
  });

  it("sprint all reads the whole board and reports it", async () => {
    const ctx = session("all-of-it", ids.beta);
    const page = await list(ctx, { sprint: "all" });
    expect(titles(page)).toEqual(["scopewidget alpha", "scopewidget alpha child", "scopewidget bare", "scopewidget beta", "scopewidget gamma"]);
    expect(page.sprintScope).toMatchObject({ applied: "all", sprints: [] });
    expect(page.hint).not.toContain("widen");
    expect(titles(await search(ctx, { sprint: "ALL" }))).toHaveLength(5);
    // `all` with another entry is a contradiction, refused rather than guessed at.
    await expect(list(ctx, { sprint: ["all", "none"] })).rejects.toThrow(/sprint all stands alone/);
  });

  it("asking about one Todo's tree, or a desk, is not scoped to a sprint", async () => {
    const ctx = session("tree", ids.beta);
    const children = await list(ctx, { parentId: ids.alpha, text: undefined });
    expect(children.workItems.map((w) => w.id)).toEqual([ids.alphaChild]);
    expect(children.sprintScope).toMatchObject({ applied: "all" });
    expect(children.sprintScope!.reason).toMatch(/parentId, rootId or descendantOf/);
    const family = await list(ctx, { rootId: ids.gamma, text: undefined });
    expect(family.workItems.map((w) => w.id)).toEqual([ids.gamma]);
    const desk = await list(ctx, { needsAttentionFor: "me", text: undefined });
    expect(desk.sprintScope).toMatchObject({ applied: "all" });
    expect(desk.sprintScope!.reason).toMatch(/needsAttentionFor/);
  });

  it("an empty scoped page still carries the scope, and the hint points past it", async () => {
    const ctx = session("empty", ids.beta);
    const page = await list(ctx, { text: "scopewidget gamma" });
    expect(page.workItems).toEqual([]);
    expect(page.sprintScope!.applied).toBe("parent-sprint");
    expect(page.hint).toMatch(/No matches.*Scope Beta.*sprint: "all"/);
  });

  it("the gateway leaves the web board's own reads alone: no scope, no sprintScope, every Todo", async () => {
    const fetchFn = inProcessGatewayFetch(api);
    for (const route of ["/api/work-items?text=scopewidget&limit=50", "/api/search/work-items?text=scopewidget&limit=50"]) {
      const res = await fetchFn(`http://gateway.test${route}`);
      const body = JSON.parse(await res.text()) as { workItems: unknown[]; sprintScope?: unknown };
      expect(res.status).toBe(200);
      expect(body.workItems).toHaveLength(5);
      expect(body.sprintScope).toBeUndefined();
    }
    const all = await fetchFn("http://gateway.test/api/work-items?text=scopewidget&sprint=all");
    expect((JSON.parse(await all.text()) as { workItems: unknown[] }).workItems).toHaveLength(5);
    const clash = await fetchFn("http://gateway.test/api/work-items?sprint=all&sprint=none");
    expect(clash.status).toBe(400);
  });

  it("a request naming a session without its capability is refused, never read as that session's scope", async () => {
    const real = session("forged");
    const res = await inProcessGatewayFetch(api)("http://gateway.test/api/work-items?text=scopewidget&limit=50", {
      headers: { [CALLER_SESSION_HEADER]: real.callerSessionId! },
    });
    expect(res.status).toBe(403);
  });

  it("no sprint may be named all, so the word is never a sprint of its own", async () => {
    const { createSprint } = await import("../../work-items/sprints.js");
    expect(() => createSprint({ name: "All" })).toThrow(/reserved/);
  });
});
