import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-speech-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));

/**
 * T106 (call C84): what a person's own employee may say. Its sessions carry the personal board's mark from the write that makes
 * them, and that one mark holds back none of what it says in its own words (a message, a delegation, a new Todo, a comment,
 * an edit) and travels to nobody; the standing places stay shut, a Todo is never moved off the board, and any other private
 * board's mark works exactly as before. Driven over the routes a session uses, beside the same session without the allowance.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let marks: typeof import("../../calendar/privacy/marks.js");
let rules: typeof import("../../gateway/private-mark-rules.js");
let departmentRules: typeof import("../../gateway/department-scope/rules.js");

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  await w.makePersonalEmployee(h, s.opBoard, "@operator", "scribe");
  await w.reloadOrg(h);
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  marks = await import("../../calendar/privacy/marks.js");
  rules = await import("../../gateway/private-mark-rules.js");
  departmentRules = await import("../../gateway/department-scope/rules.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
}, 120_000);
afterAll(async () => { await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const tool = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });

/** A chat as the app makes one: a person's own, with that person behind it. */
async function chat(employee: string | null, actsFor: "@operator" | null = "@operator"): Promise<string> {
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const created = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee, people: ["@operator"] } as never);
  if (actsFor) recordRequester(h.db, created.id, { person: actsFor, source: "started", scopeBoard: null });
  return created.id;
}
const carried = (sessionId: string): string[] => marks.boardsOfSession(h.db, sessionId);

describe("the planner's own board", () => {
  it("is its mark from the write that makes the chat, and nothing else", async () => {
    const planner = await chat(s.planner);
    expect(carried(planner)).toEqual([s.opBoard]);
    expect(marks.boardsHeldBack(h.db, planner)).toEqual([]);
    expect(marks.carriesOnlyItsOwnBoard(h.db, planner)).toBe(true);
    // An ordinary employee's chat that read the same board is held back by it, as it always was.
    expect(marks.boardsHeldBack(h.db, s.opChat)).toEqual([s.opBoard]);
    expect(marks.carriesOnlyItsOwnBoard(h.db, s.opChat)).toBe(false);
  });

  it("is carried by a copy of its chat, which takes every mark, and by no message it sends", async () => {
    const planner = await chat(s.planner);
    const copy = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never).id;
    const sent = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never).id;
    marks.copyMarks(h.db, planner, copy);
    marks.inheritMarks(h.db, planner, sent);
    expect([carried(copy), carried(sent)]).toEqual([[s.opBoard], []]);
    // The duplicate route copies with the first, not the second.
    const route = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "../../gateway/api.ts"), "utf-8");
    expect(route).toContain("copyMarks(initDb(), params.id, newSession.id)");
    expect(route).not.toContain("inheritMarks(initDb(), params.id, newSession.id)");
  });

  it("is read with a calendar title and a Todo of the board, and still adds no other mark", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    expect((await tool(planner, "GET", "/api/calendar/series")).status).toBeLessThan(500);
    expect(carried(planner)).toEqual([s.opBoard]);
  });
});

describe("what it may say", () => {
  it("passes on what it read of its person's: a message to a colleague, who goes on working freely", async () => {
    const planner = await chat(s.planner);
    const colleague = await chat("alice");
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const sent = await tool(planner, "POST", `/api/sessions/${colleague}/message`, { message: "there's a clash at three on Thursday" });
    expect(sent.status, sent.text).toBeLessThan(300);
    // Nothing of the board travelled with it.
    expect(carried(colleague)).toEqual([]);
    expect(marks.markedBoards(h.db, [colleague])).toEqual([]);
    const hears = await tool(colleague, "POST", "/api/work-items", { title: "Move Thursday's review", department: "ops" });
    expect(hears.status, hears.text).toBe(201);
  });

  it("makes a Todo on an open board, comments and edits on one, which an ordinary session that read the board may not", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const made = await tool(planner, "POST", "/api/work-items", { title: "Send last year's invoices to the accountant", department: "ops" });
    expect(made.status, made.text).toBe(201);
    const todo = made.body.workItem.id as string;
    expect((await tool(planner, "POST", `/api/work-items/${todo}/comments`, { body: "the accountant wants them by Friday" })).status).toBeLessThan(300);
    expect((await tool(planner, "PATCH", `/api/work-items/${todo}`, { title: "Send the invoices to the accountant by Friday", expectedVersion: (await tool(planner, "GET", `/api/work-items/${todo}`)).body.workItem.version })).status).toBeLessThan(300);
    // The same write from a session held back by the same board is refused, as today.
    for (const [method, url, body] of [
      ["POST", "/api/work-items", { title: "x", department: "ops" }],
      ["POST", `/api/work-items/${todo}/comments`, { body: "x" }],
      ["PATCH", `/api/work-items/${todo}`, { title: "x", expectedVersion: 1 }],
    ] as const) {
      const held = await tool(s.opChat, method, url, body);
      expect([method, url, held.body?.code]).toEqual([method, url, "private_mark"]);
    }
  });

  it("hands over no file: an attachment is not its own words, and is held to the mark like any other session's", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const open = (await tool(planner, "POST", "/api/work-items", { title: "For a file", department: "ops" })).body.workItem.id as string;
    for (const url of [`/api/work-items/${open}/attachments`, `/api/work-items/${s.opTodo}/attachments`]) {
      const held = await tool(planner, "POST", url, { path: "/etc/hostname" });
      // The Todo on its own board is the one place the mark lets a write go; the open board's is held.
      expect([url, held.body?.code === "private_mark"]).toEqual([url, url.includes(open)]);
    }
    expect(marks.carriesOnlyItsOwnBoard(h.db, planner)).toBe(true);
  });

  it("makes no repeating Todo on an open board: it goes on publishing with nobody looking", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const body = (board: string) => ({ board, template: { title: "Weekly review", estimateMin: 60 }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: "2026-12-14" });
    const open = await tool(planner, "POST", "/api/calendar/series", body("ops"));
    expect([open.status, open.body.code]).toEqual([403, "private_mark"]);
    // The same session's other writes in its own words are not held, and its own board's repeat is not held by the mark.
    const own = await tool(planner, "POST", "/api/calendar/series", body(s.opBoard));
    expect(own.body.code).not.toBe("private_mark");
  });

  it("delegates to a colleague: a session that acts for nobody and carries no mark, and can't open the board by naming it", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const delegated = await tool(planner, "POST", "/api/delegations", { employee: "alice", task: "Move Thursday's review: there's a clash at three" });
    expect(delegated.status, delegated.text).toBeLessThan(300);
    const child = delegated.body.sessionId as string;
    expect(carried(child)).toEqual([]);
    const { requesterOf } = await import("../../calendar/privacy/requesters.js");
    expect(requesterOf(h.db, child)).toBeUndefined();
    expect((await tool(child, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(404);
    expect(carried(child)).toEqual([]);
    // One it starts for another of its person's own employees is its person's too.
    const own = await tool(planner, "POST", "/api/sessions", { prompt: "keep a note", employee: "scribe" });
    expect(own.status, own.text).toBeLessThan(300);
    expect(requesterOf(h.db, own.body.id as string)).toMatchObject({ person: "@operator" });
  });

  it("tells a chat the person opened with a company employee, which stays free to write on its own board", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const theirs = await chat("alice");
    expect((await tool(planner, "POST", `/api/sessions/${theirs}/message`, { message: "what is on Thursday?" })).status).toBeLessThan(300);
    expect(carried(theirs)).toEqual([]);
    // The reply it gets back marks nobody either way.
    expect((await tool(theirs, "POST", `/api/sessions/${planner}/message`, { message: "the review is at three" })).status).toBeLessThan(300);
    expect(carried(planner)).toEqual([s.opBoard]);
  });
});

describe("the standing places stay shut", () => {
  it("refuses every route of the refused table exactly as it does a session that read the board", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const ordinary = s.opChat;
    expect(Object.keys(rules.WRITES_BY_REFUSED_ROUTE).sort()).toEqual(Object.keys(departmentRules.REFUSED_ROUTES).sort());
    const concrete = (pattern: string): string => pattern.replace(/:[a-zA-Z]+/g, "x").replace(/\*$/, "x");
    for (const pattern of Object.keys(rules.WRITES_BY_REFUSED_ROUTE)) {
      const url = concrete(pattern);
      const [mine, theirs] = [await tool(planner, "POST", url, {}), await tool(ordinary, "POST", url, {})];
      expect([pattern, mine.status, mine.body?.code]).toEqual([pattern, theirs.status, theirs.body?.code]);
    }
  });

  it("refuses shared notes, skills, labels, sprints, connectors, hooks, cron and configuration by name", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    for (const [method, url, body] of [
      ["POST", "/api/notes", { path: "knowledge/dentist.md", content: "dentist on Thursday" }],
      ["PUT", "/api/notes", { path: "knowledge/dentist.md", content: "dentist on Thursday" }],
      ["POST", "/api/skills", { name: "dentist" }],
      ["POST", "/api/labels", { name: "dentist" }],
      ["POST", "/api/sprints", { name: "dentist" }],
      ["POST", "/api/connectors/telegram/send", { text: "dentist on Thursday" }],
      ["POST", "/api/hooks", { name: "dentist" }],
      ["POST", "/api/cron", { name: "dentist", prompt: "dentist on Thursday" }],
      ["PUT", "/api/config", { gateway: {} }],
    ] as const) {
      const refused = await tool(planner, method, url, body);
      expect([method, url, refused.status, refused.body?.code]).toEqual([method, url, 403, "private_mark"]);
    }
  });

  it("refuses moving a Todo of the board, or its parent, off it, by each route that can", async () => {
    const planner = await chat(s.planner);
    const sub = (await op("POST", "/api/work-items", { title: "Sub of the tax return", department: s.opBoard, parentId: s.opTodo })).body.workItem.id as string;
    const shared = s.sharedTodo;
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    for (const [method, url, body] of [
      ["POST", `/api/work-items/${s.opTodo}/department`, { department: "ops" }],
      ["PATCH", `/api/work-items/${s.opTodo}`, { department: "ops" }],
      ["PUT", `/api/work-items/${s.opTodo}/parent`, { parentId: shared }],
      ["PUT", `/api/work-items/${sub}/parent`, { parentId: shared }],
      ["PUT", `/api/work-items/${sub}/parent`, { parentId: null }],
      ["POST", `/api/work-items/${s.opTodo}/assign`, { assignee: "alice" }],
    ] as const) {
      const moved = await tool(planner, method, url, body);
      expect([method, url, moved.status >= 400]).toEqual([method, url, true]);
    }
    const after = await op("GET", `/api/work-items/${s.opTodo}`);
    expect(after.body.workItem.department ?? after.body.workItem.board).toBe(s.opBoard);
    expect((await op("GET", `/api/work-items/${sub}`)).body.workItem.parentId).toBe(s.opTodo);
  });
});

describe("a move off the board", () => {
  it("is refused to its employee in a chat the operator started, whatever it confirms: the board's own rule would have let the operator", async () => {
    const { todoBoardMoveRefusal } = await import("../../gateway/todo-board-move.js");
    const planner = await chat(s.planner);
    const ordinary = await chat("alice");
    const request = { headers: {} } as never;
    const as = (id: string) => ({ kind: "session" as const, callerId: id, session: registry.getSession(id)! });
    const move = { from: s.opBoard, to: null };
    const refused = todoBoardMoveRefusal(request, h.context, as(planner), move, true);
    expect(refused).toMatchObject({ status: 409, body: { code: "personal_board" } });
    expect(refused?.body.error).toContain("does not move a Todo off its person's board");
    // Moving something onto the board, or between two others, is none of this rule's.
    expect(todoBoardMoveRefusal(request, h.context, as(planner), { from: null, to: s.opBoard }, true)?.body.error ?? "").not.toContain("does not move a Todo off");
    expect(todoBoardMoveRefusal(request, h.context, as(ordinary), move, true)?.body.error ?? "").not.toContain("does not move a Todo off");
  });
});

describe("another private board it has read as well", () => {
  it("holds it to every refusal of today, beside the personal board's", async () => {
    const made = await op("POST", "/api/boards", { name: "Finance" });
    expect(made.status, made.text).toBeLessThan(300);
    const finance = made.body.department as string;
    const financeTodo = (await op("POST", "/api/work-items", { title: "Quarterly figures", department: finance })).body.workItem.id as string;
    const planner = await chat(s.planner);
    // A chat that acts for nobody, which is on no private board.
    const colleague = await chat("alice", null);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    expect((await tool(planner, "POST", `/api/sessions/${colleague}/message`, { message: "free to say" })).status).toBeLessThan(300);
    // It opens a Todo of a private board the colleague is not on.
    expect((await tool(planner, "GET", `/api/work-items/${financeTodo}`)).status).toBe(200);
    expect(carried(planner).sort()).toEqual([finance, s.opBoard].sort());
    expect(marks.carriesOnlyItsOwnBoard(h.db, planner)).toBe(false);
    for (const [method, url, body] of [
      ["POST", `/api/sessions/${colleague}/message`, { message: "figures" }],
      ["POST", "/api/work-items", { title: "figures", department: "ops" }],
      ["POST", "/api/delegations", { employee: "alice", task: "figures" }],
      ["POST", `/api/work-items/${s.sharedTodo}/comments`, { body: "figures" }],
      ["PATCH", `/api/work-items/${s.sharedTodo}`, { title: "figures" }],
    ] as const) {
      const held = await tool(planner, method, url, body);
      expect([method, url, held.status, held.body?.code]).toEqual([method, url, 403, "private_mark"]);
    }
    // A new chat is free again.
    const fresh = await chat(s.planner);
    expect((await tool(fresh, "POST", `/api/sessions/${colleague}/message`, { message: "free again" })).status).toBeLessThan(300);
  });
});
