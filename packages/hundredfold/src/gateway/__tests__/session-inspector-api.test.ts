import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { useContextMeterHarness } from "./session-context-api-harness.js";

/** `GET /api/sessions/:id/inspector` (specs/014-hero-ui/contracts/http.md) against the real gateway API and stores. */
const h = useContextMeterHarness();

type Store = typeof import("../../work-items/store.js");
type Detachments = typeof import("../../work-items/todo-detachments.js");
let store: Store;
let detachments: Detachments;

beforeAll(async () => {
  store = await import("../../work-items/store.js");
  detachments = await import("../../work-items/todo-detachments.js");
  const skills = path.join(process.env.HUNDREDFOLD_HOME!, "skills");
  for (const name of ["writing", "deploy", "notes"]) fs.mkdirSync(path.join(skills, name), { recursive: true });
});

const todo = (title: string) => store.createWorkItem({ title });
const inspect = (id: string) => h.request("GET", `/api/sessions/${id}/inspector`);

describe("GET /api/sessions/:id/inspector", () => {
  it("answers 404 for a session that does not exist", async () => {
    const res = await inspect("00000000-0000-4000-8000-000000000000");
    expect(res.status).toBe(404);
  });

  it("gives the main Todo from the execute link and every other Todo that linked the session, newest first", async () => {
    const s = h.newSession("claude");
    const older = todo("reviewed earlier");
    const mentioned = todo("mentioned on");
    const landed = todo("a brief landed here");
    const detached = todo("detached from");
    const main = todo("the work");
    store.linkSession(older.id, s.id, "operator", "review");
    store.linkSession(detached.id, s.id, "operator", "execute");
    detachments.detachSessionFromTodo({ todoId: detached.id, sessionId: s.id, by: "operator" });
    store.linkSession(mentioned.id, s.id, "operator", "consult");
    store.appendWorkItemEvent({ workItemId: landed.id, kind: "delegation_landed", actor: "operator", detail: { sessionId: s.id, via: "delegation" } });
    store.linkSession(main.id, s.id, "operator", "execute");

    const res = await inspect(s.id);
    expect(res.status).toBe(200);
    expect(res.body.todos.main).toEqual({ id: main.id, title: "the work", status: store.getWorkItem(main.id)!.status });
    expect(res.body.todos.others.map((t: { id: string }) => t.id)).toEqual([landed.id, mentioned.id, older.id]);
  });

  it("lists a review link as another Todo, not as the main one", async () => {
    const s = h.newSession("claude");
    const reviewed = todo("under review");
    store.linkSession(reviewed.id, s.id, "operator", "review");
    const { todos } = (await inspect(s.id)).body;
    expect(todos.main).toBeNull();
    expect(todos.others.map((t: { id: string }) => t.id)).toEqual([reviewed.id]);
  });

  it("does not count another session's links", async () => {
    const s = h.newSession("claude");
    const other = h.newSession("claude");
    store.linkSession(todo("theirs").id, other.id, "operator", "consult");
    expect((await inspect(s.id)).body.todos).toEqual({ main: null, others: [] });
  });

  it("finds a session's Todos through the session index, not a scan of every event", async () => {
    const { initDb } = await import("../../shared/db.js");
    const { SESSION_LINK_EVENTS_SQL } = await import("../session-inspector-api.js");
    const plan = initDb().prepare(`EXPLAIN QUERY PLAN ${SESSION_LINK_EVENTS_SQL}`).all("any") as Array<{ detail: string }>;
    const steps = plan.map((step) => step.detail).join(" | ");
    expect(steps).toContain("idx_wi_events_session");
    expect(steps).not.toMatch(/SCAN work_item_events(?! USING)/);
  });

  it("is not thrown by an event whose detail is not JSON", async () => {
    const s = h.newSession("claude");
    const linked = todo("linked");
    store.linkSession(linked.id, s.id, "operator", "consult");
    const { initDb } = await import("../../shared/db.js");
    initDb().prepare("INSERT INTO work_item_events (id, work_item_id, kind, detail, created_at) VALUES (?, ?, 'session_linked', 'not json', ?)")
      .run(`evt-bad-${s.id}`, linked.id, new Date().toISOString());
    const res = await inspect(s.id);
    expect(res.status).toBe(200);
    expect(res.body.todos.others.map((t: { id: string }) => t.id)).toEqual([linked.id]);
  });

  it("reads the engine, model, effort and profile from the session", async () => {
    const s = h.newSession("claude");
    h.registry.updateSession(s.id, { model: "opus", effortLevel: "high" } as never);
    const { engine } = (await inspect(s.id)).body;
    expect(engine).toMatchObject({ engine: "claude", model: "opus", effort: "high", profile: null });
  });

  it("names the declared Claude account a session runs on, and only on claude", async () => {
    const started = (engine: string) => h.registry.createSession({ engine, source: "web", sourceRef: `profile-${engine}-${Math.random()}`, claudeConfigDir: "/home/someone/.claude-work" });
    // No account in this config declares the directory, so the route names it by its key.
    expect((await inspect(started("claude").id)).body.engine.profile).toBeTypeOf("string");
    expect((await inspect(started("codex").id)).body.engine.profile).toBeNull();
  });

  it("lists the files uploaded into the session, newest first, once each, and nothing else", async () => {
    const s = h.newSession("claude");
    const insert = (role: string, media: unknown[]) => h.registry.insertMessage(s.id, role, "x", media as never);
    insert("user", [{ type: "image", url: "/api/files/aaa", name: "shot.png", size: 120 }]);
    insert("assistant", [{ type: "image", url: "/api/files/tool-img", name: "tool.png", size: 1 }]);
    insert("user", [
      { type: "file", url: "/api/files/bbb", name: "notes.pdf", size: 4096 },
      { type: "file", url: "https://elsewhere.example/x", name: "remote" },
      { type: "image", url: "/api/files/aaa", name: "shot.png", size: 120 },
      { type: "audio", url: "/api/files/ccc" },
    ]);
    // `aaa` was sent twice: it is listed once, where it was sent last.
    const { attachments } = (await inspect(s.id)).body;
    expect(attachments).toEqual([
      { name: "notes.pdf", url: "/api/files/bbb", kind: "file", size: 4096 },
      { name: "shot.png", url: "/api/files/aaa", kind: "image", size: 120 },
      { name: "File", url: "/api/files/ccc", kind: "file", size: null },
    ]);
  });

  it("lists the installed skills, sorted", async () => {
    const s = h.newSession("claude");
    expect((await inspect(s.id)).body.skills).toEqual(expect.arrayContaining(["deploy", "notes", "writing"]));
    const skills = (await inspect(s.id)).body.skills as string[];
    expect(skills).toEqual([...skills].sort((a, b) => a.localeCompare(b)));
  });

  it("names the MCP servers the gateway attaches, and none for an engine that takes no MCP", async () => {
    h.setExtraConfig({ mcp: { browser: { enabled: true }, fetch: { enabled: false }, gateway: { enabled: false } } });
    const s = h.newSession("claude");
    expect((await inspect(s.id)).body.mcpServers).toEqual(["browser"]);
    h.setExtraConfig({ mcp: { browser: { enabled: false }, fetch: { enabled: false }, gateway: { enabled: false } } });
    expect((await inspect(s.id)).body.mcpServers).toEqual([]);
  });

  it("does not log the MCP configuration warnings a turn logs, on every read", async () => {
    const { logger } = await import("../../shared/logger.js");
    const warn = vi.spyOn(logger, "warn");
    const before = process.env.BRAVE_API_KEY;
    delete process.env.BRAVE_API_KEY;
    try {
      h.setExtraConfig({ mcp: { search: { enabled: true }, browser: { enabled: false }, fetch: { enabled: false }, gateway: { enabled: false } } });
      const s = h.newSession("claude");
      expect((await inspect(s.id)).status).toBe(200);
      expect(warn.mock.calls.filter(([message]) => String(message).includes("MCP search enabled"))).toEqual([]);
    } finally {
      warn.mockRestore();
      if (before !== undefined) process.env.BRAVE_API_KEY = before;
    }
  });

  it("gives the session's spend, and null for scheduled sends (send-later is not in this build)", async () => {
    const s = h.newSession("claude");
    h.registry.accumulateSessionCost(s.id, 1.25, 1);
    const body = (await inspect(s.id)).body;
    expect(body.spendUsd).toBe(1.25);
    expect(body.scheduledSends).toBeNull();
  });

  it("reports what is unknown as null or empty for a fresh session", async () => {
    const s = h.newSession("claude", { conversation: false });
    const body = (await inspect(s.id)).body;
    expect(body).toMatchObject({
      sessionId: s.id,
      todos: { main: null, others: [] },
      engine: { engine: "claude", model: null, effort: null, profile: null },
      attachments: [],
      scheduledSends: null,
    });
  });

  it("has no fallback, skills or MCP servers for a terminal session", async () => {
    h.setExtraConfig({ mcp: { browser: { enabled: true }, fetch: { enabled: false }, gateway: { enabled: false } } });
    const s = h.newSession("terminal", { source: "terminal" });
    const body = (await inspect(s.id)).body;
    expect(body.engine.fallback).toBeNull();
    expect(body.skills).toEqual([]);
    expect(body.mcpServers).toEqual([]);
  });

  it("answers only GET", async () => {
    const s = h.newSession("claude");
    expect((await h.request("POST", `/api/sessions/${s.id}/inspector`, { body: {} })).status).not.toBe(200);
  });

  it("refuses a caller without the gateway's token as GET /api/sessions/:id does", async () => {
    const s = h.newSession("claude");
    const bare = { authorization: "" };
    const session = await h.request("GET", `/api/sessions/${s.id}`, { headers: bare });
    const inspector = await h.request("GET", `/api/sessions/${s.id}/inspector`, { headers: bare });
    expect(inspector.status).toBe(session.status);
  });
});

describe("GET /api/sessions/:id/context is unchanged by the inspector route", () => {
  it("still answers the search-hit window, and still requires its anchor", async () => {
    const s = h.newSession("claude");
    const anchor = h.registry.insertMessage(s.id, "user", "anchor text");
    const window = await h.request("GET", `/api/sessions/${s.id}/context?message=${anchor}`);
    expect(window.status).toBe(200);
    expect(window.body.anchorMessageId).toBe(anchor);
    expect(window.body.todos).toBeUndefined();
    const bare = await h.request("GET", `/api/sessions/${s.id}/context`);
    expect(bare.status).toBe(400);
  });
});
