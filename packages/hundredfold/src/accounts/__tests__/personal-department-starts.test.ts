import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-starts-"));

/**
 * T105 (call C83). The test of every route that starts an employee on a Todo is run twice, once with an outside employee
 * and once with one of the person's own: the outside employee is refused by all of them, as before, and the personal one
 * starts by each route in the table and by no other. A shared Todo given to one stays on its board. The routes come from the
 * source, so a route written later has to come here before this passes.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
  return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
});

const START_ROUTE = /^\/api\/(delegations|sessions|decisions\/:id\/answer|member\/decisions\/:id\/answer|member\/todos\/:id\/comments|work-items\/:id(\/(dispatch|assign|comments))?)$/;
const routesIn = (file: string): string[] =>
  [...fs.readFileSync(file, "utf-8").matchAll(/["'`](\/api\/[A-Za-z0-9_/:.-]*)["'`]/g)].map((match) => match[1]!).filter((route) => START_ROUTE.test(route));

/** Every route the source names that can hand work to an employee: start, delegate, assign, tag or answer. */
function startRoutes(): string[] {
  const files = ["gateway", "accounts", "decisions"].flatMap((dir) => sourceFiles(path.join(src, dir)));
  return [...new Set(files.flatMap(routesIn))].sort();
}

/** Each route above and the case below that drives it. */
const CASE_FOR_ROUTE: Record<string, string> = {
  "/api/delegations": "delegation",
  "/api/sessions": "a new chat",
  "/api/decisions/:id/answer": "an answer",
  "/api/member/decisions/:id/answer": "an answer",
  "/api/member/todos/:id/comments": "a mention",
  "/api/work-items/:id": "an assignment",
  "/api/work-items/:id/assign": "an assignment",
  "/api/work-items/:id/comments": "a mention",
  "/api/work-items/:id/dispatch": "Dispatch",
};

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let boardOwner: Member;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
let identity: typeof import("../../mcp/identity.js");
let stopRouting: () => void;

const PERSONAL = "planner";
const SECOND = "planner-two";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  await w.makePersonalEmployee(h, s.opBoard, "@operator", SECOND);
  await w.reloadOrg(h);
  boardOwner = await h.join("bo@example.test", "owner", "ops", "Bo Owner");
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  identity = await import("../../mcp/identity.js");
  // The gateway routes a comment's mentions as the server wires it.
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 120_000);
afterAll(async () => { stopRouting?.(); await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const other = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const asSession = (sessionId: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: sessionId,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
});
const tool = (sessionId: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(sessionId), ...(body === undefined ? {} : { body }) });
const chat = (employee: string) => registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee } as never).id;

/** A Todo on this board, given to this employee by the person. */
async function todoFor(board: string, employee: string | undefined, title = "Plan the week"): Promise<string> {
  const made = await op("POST", "/api/work-items", { title, department: board });
  expect(made.status, made.text).toBe(201);
  const id = made.body.workItem.id as string;
  if (employee) expect((await op("POST", `/api/work-items/${id}/assign`, { assignee: employee })).status).toBe(200);
  return id;
}
const employeesOn = (id: string): Array<string | null> => registry.listSessionsByWorkItem(id).map((session) => session.employee);
const boardOf = (id: string) => store.getWorkItem(id)!.department;

describe("the table of routes that hand work to an employee", () => {
  it("is read from the source, and each route has its case here", () => {
    const routes = startRoutes();
    expect(routes.length).toBeGreaterThan(6);
    expect(routes.filter((route) => !(route in CASE_FOR_ROUTE))).toEqual([]);
  });
});

/** The routes of the table, once with the outside employee and once with the person's own, by the person on their own board. */
describe.each([
  ["an outside employee", "alice", false],
  ["one of the person's own employees", PERSONAL, true],
] as const)("%s, on a Todo of the personal board", (_label, employee, own) => {
  it("is started by Dispatch only when it is the person's own, and with no Todo Dispatcher between", async () => {
    const id = await todoFor(s.opBoard, employee);
    const reply = await op("POST", `/api/work-items/${id}/dispatch`, {});
    if (!own) {
      expect([reply.status, reply.body.code]).toEqual([409, "personal_board"]);
      expect(employeesOn(id)).toEqual([]);
      return;
    }
    expect(reply.status, reply.text).toBeLessThan(300);
    expect(employeesOn(id)).toEqual([employee]);
    expect(employeesOn(id)).not.toContain("todo-dispatcher");
    expect(boardOf(id)).toBe(s.opBoard);
  });

  it("is started by a dispatch set for later, when it comes", async () => {
    const id = await todoFor(s.opBoard, employee);
    const at = new Date(Date.now() + 2 * 3600_000).toISOString();
    const armed = await op("POST", `/api/work-items/${id}/dispatch`, { at });
    if (!own) {
      expect([armed.status, armed.body.code]).toEqual([409, "personal_board"]);
      return;
    }
    expect(armed.status, armed.text).toBeLessThan(300);
    expect(employeesOn(id)).toEqual([]);
    const { fireDueDispatchSchedules } = await import("../../gateway/dispatch-schedule-fire.js");
    // Time passes: the start date it was armed for has come.
    (await import("../../work-items/start-date.js")).writeWorkItemStartAt(h.db, id, new Date(Date.now() - 60_000).toISOString());
    expect(fireDueDispatchSchedules(h.context, { now: new Date() })).toMatchObject({ fired: 1 });
    expect(employeesOn(id)).toEqual([employee]);
  });

  it("is delegated to by the person, with an existing Todo", async () => {
    const id = await todoFor(s.opBoard, undefined);
    const reply = await op("POST", "/api/delegations", { workItemId: id, employee, task: "do it" });
    if (!own) {
      expect([reply.status, reply.body.code]).toEqual([409, "personal_board"]);
      expect([employeesOn(id), store.getWorkItem(id)!.assignee]).toEqual([[], null]);
      return;
    }
    expect(reply.status, reply.text).toBeLessThan(300);
    expect([employeesOn(id), store.getWorkItem(id)!.assignee, boardOf(id)]).toEqual([[employee], employee, s.opBoard]);
  });

  it("is woken by a mention from the person, and a second mention reaches the session it already has", async () => {
    const id = await todoFor(s.opBoard, undefined);
    const comment = await op("POST", `/api/work-items/${id}/comments`, { body: `@${employee} please look` });
    expect(comment.status, comment.text).toBeLessThan(300);
    expect(employeesOn(id)).toEqual(own ? [employee] : []);
    const told = (): number => h.db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE source_id = ? AND delivery_kind = 'todo-mention'").pluck().get(id) as number;
    const before = told();
    expect((await op("POST", `/api/work-items/${id}/comments`, { body: `@${employee} and again` })).status).toBeLessThan(300);
    expect(employeesOn(id)).toEqual(own ? [employee] : []);
    expect(told() - before).toBe(own ? 1 : 0);
  });
});

describe("a personal employee is reached by no other route, and by nobody else", () => {
  it("is not started by the board walk, auto-start or a sweep", async () => {
    const id = await todoFor(s.opBoard, PERSONAL);
    const { startTodoDispatcher } = await import("../../gateway/todo-dispatch.js");
    expect(startTodoDispatcher(store.getWorkItem(id)!, h.context, { actor: "board-walk" })).toMatchObject({ ok: false, status: 409 });
    const { noAutoStartReason } = await import("../../board-walk/board.js");
    expect(noAutoStartReason(store.getWorkItem(id)!)).toBe("on a personal board");
    const shared = await todoFor("ops", PERSONAL);
    expect(noAutoStartReason(store.getWorkItem(shared)!)).toBe("assigned to a personal employee");
    expect(startTodoDispatcher(store.getWorkItem(shared)!, h.context, {})).toMatchObject({ ok: false, status: 409 });
    expect([employeesOn(id), employeesOn(shared)]).toEqual([[], []]);
  });

  it("is reached by another of the person's own, and by no outside employee's session and no other person's", async () => {
    // On the personal board the others cannot even read the Todo; on a shared one they can, and are refused the employee.
    const mine = await todoFor(s.opBoard, SECOND);
    const shared = await todoFor("ops", undefined, "Shared, to be given");
    for (const id of [mine, shared]) {
      const outside = await tool(chat("alice"), "POST", "/api/delegations", { workItemId: id, employee: PERSONAL, task: "do it" });
      const sams = await tool(chat(s.sams), "POST", "/api/delegations", { workItemId: id, employee: PERSONAL, task: "do it" });
      // The other person's employee carries their own board's mark, which holds nothing back now (call C84), so what refuses it is the
      // reach rule: the same as for any outside employee.
      expect([outside.status, sams.status]).toEqual(id === mine ? [404, 404] : [409, 409]);
      if (id === shared) expect(outside.body.code).toBe("personal_employee");
      expect(employeesOn(id)).toEqual([]);
    }
    const sibling = await tool(chat(SECOND), "POST", "/api/delegations", { workItemId: mine, employee: PERSONAL, task: "do it" });
    expect(sibling.status, sibling.text).toBeLessThan(300);
    expect(employeesOn(mine)).toEqual([PERSONAL]);
  });

  it("is started by a hook only on its person's personal board", async () => {
    const { dispatchRefusal } = await import("../../calendar/privacy/dispatch-refusal.js");
    const mine = store.getWorkItem(await todoFor(s.opBoard, undefined))!;
    const shared = store.getWorkItem(await todoFor("ops", undefined))!;
    expect(dispatchRefusal(h.db, mine, PERSONAL, { kind: "hook" })).toBeUndefined();
    expect(dispatchRefusal(h.db, shared, PERSONAL, { kind: "hook" })?.code).toBe("personal_employee");
    expect(dispatchRefusal(h.db, mine, "alice", { kind: "hook" })?.code).toBe("personal_board");
    expect(dispatchRefusal(h.db, mine, PERSONAL)?.code).toBe("personal_employee");
  });

  it("is started in a new chat only by its person and their own employees", async () => {
    const chatOf = (who: "op" | "other" | "gateway") =>
      who === "gateway" ? h.operator("POST", "/api/sessions", { employee: PERSONAL, prompt: "hello" })
        : (who === "op" ? op : other)("POST", "/api/sessions", { employee: PERSONAL, prompt: "hello" });
    expect((await chatOf("op")).status).toBe(201);
    expect((await chatOf("gateway")).status).toBe(201);
    const refused = await chatOf("other");
    expect([refused.status, refused.body.error]).toEqual([403, expect.stringContaining("only that person")]);
    const bySession = await tool(chat("alice"), "POST", "/api/sessions", { employee: PERSONAL, prompt: "hello" });
    expect(bySession.status).toBe(403);
  });
});

describe("a shared Todo given to a personal employee", () => {
  it("stays on its own board, whoever gave it, and by every route that gives one", async () => {
    const assigned = await todoFor("ops", PERSONAL);
    expect([boardOf(assigned), store.getWorkItem(assigned)!.assignee]).toEqual(["ops", PERSONAL]);
    const patched = await op("POST", "/api/work-items", { title: "By the pen", department: "ops" });
    const patchId = patched.body.workItem.id as string;
    const edit = await op("PATCH", `/api/work-items/${patchId}`, { assignee: PERSONAL, expectedVersion: patched.body.workItem.version });
    expect(edit.status, edit.text).toBe(200);
    expect(boardOf(patchId)).toBe("ops");
    const delegated = await op("POST", "/api/work-items", { title: "By delegation", department: "ops" });
    const delegateId = delegated.body.workItem.id as string;
    expect((await op("POST", "/api/delegations", { workItemId: delegateId, employee: PERSONAL, task: "do it" })).status).toBeLessThan(300);
    expect(boardOf(delegateId)).toBe("ops");
    // Dispatch starts the person's own employee on it directly, and leaves it where it is.
    const dispatched = await op("POST", `/api/work-items/${assigned}/dispatch`, {});
    expect(dispatched.status, dispatched.text).toBeLessThan(300);
    expect([employeesOn(assigned), boardOf(assigned)]).toEqual([[PERSONAL], "ops"]);
  });

  it("is not moved onto the personal board by a delegation with no Todo from somebody off that board, and is by its person", async () => {
    const byPerson = await op("POST", "/api/delegations", { employee: PERSONAL, task: "Plan my week", title: "Plan my week" });
    expect(byPerson.status, byPerson.text).toBeLessThan(300);
    const mine = store.getWorkItem(byPerson.body.workItemId ?? byPerson.body.workItem?.id)!;
    expect(mine.department).toBe(s.opBoard);
    // Somebody who cannot read the board: the same delegation puts the Todo where one for an employee with no department goes.
    const { personalMintBoard } = await import("../../calendar/privacy/dispatch-refusal.js");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const off = new Visibility(h.db, { kind: "person", slots: [s.other.slot] });
    const on = new Visibility(h.db, { kind: "person", slots: ["@operator"] });
    expect([personalMintBoard(h.db, PERSONAL, off), personalMintBoard(h.db, PERSONAL, on), personalMintBoard(h.db, "alice", off)]).toEqual([null, s.opBoard, undefined]);
  });

  it("is assigned, dispatched and tagged by another owner: refused, or kept and waking nobody", async () => {
    const id = await todoFor("ops", undefined, "Shared and mine");
    const assign = await other("POST", `/api/work-items/${id}/assign`, { assignee: PERSONAL });
    expect([assign.status, assign.body.code]).toEqual([409, "personal_employee"]);
    const patch = await other("PATCH", `/api/work-items/${id}`, { assignee: PERSONAL, expectedVersion: store.getWorkItem(id)!.version });
    expect([patch.status, patch.body.code]).toEqual([409, "personal_employee"]);
    expect(store.getWorkItem(id)!.assignee).toBeNull();
    const given = await todoFor("ops", PERSONAL, "Already given");
    const dispatch = await other("POST", `/api/work-items/${given}/dispatch`, {});
    expect([dispatch.status, dispatch.body.code]).toEqual([409, "personal_employee"]);
    const delegate = await other("POST", "/api/delegations", { workItemId: id, employee: PERSONAL, task: "do it" });
    expect([delegate.status, delegate.body.code]).toEqual([409, "personal_employee"]);
    const tag = await other("POST", `/api/work-items/${given}/comments`, { body: `@${PERSONAL} are you there?` });
    expect(tag.status).toBeLessThan(300);
    expect(employeesOn(given)).toEqual([]);
    const comments = (await other("GET", `/api/work-items/${given}/comments`)).body.comments as Array<{ body: string }>;
    expect(comments.some((comment) => comment.body.includes(`@${PERSONAL} are you there?`))).toBe(true);
    expect(comments.some((comment) => /was not woken/.test(comment.body))).toBe(true);
    expect(employeesOn(id)).toEqual([]);
  });

  it("is assigned, dispatched and tagged by a board member: refused, or kept and waking nobody", async () => {
    const given = await todoFor("ops", PERSONAL, "Given on the shared board");
    for (const [method, url, body] of [
      ["POST", `/api/work-items/${given}/assign`, { assignee: PERSONAL }],
      ["POST", `/api/work-items/${given}/dispatch`, {}],
      ["POST", "/api/delegations", { workItemId: given, employee: PERSONAL, task: "do it" }],
      ["POST", "/api/sessions", { employee: PERSONAL, prompt: "hello" }],
    ] as const) {
      const reply = await h.as(boardOwner, method, url, body);
      expect(reply.status, `${method} ${url}`).toBeGreaterThanOrEqual(400);
    }
    const tag = await h.as(boardOwner, "POST", `/api/member/todos/${given}/comments`, { body: `@${PERSONAL} hello` });
    expect(tag.status, tag.text).toBeLessThan(300);
    expect(employeesOn(given)).toEqual([]);
    expect(store.getWorkItem(given)!.assignee).toBe(PERSONAL);
  });

  it("is told an answer only by its person: another owner's and a board owner's are kept and tell nobody", async () => {
    const item = store.createWorkItem({ title: "Needs a decision", department: "ops", assignee: PERSONAL, status: "executing" });
    const todo = item.id;
    const asker = chat(PERSONAL);
    store.linkSession(todo, asker);
    registry.updateSession(asker, { status: "running" });
    // Its first words on a shared board are C84's (a later child); the question is put the way the gateway's own tool does.
    const { askDecision } = await import("../../decisions/service.js");
    const ask = async () => askDecision(asker, {
      workItemId: todo, question: "Which day?", options: [{ label: "Thursday" }, { label: "Friday" }], recommended: 1,
    }).row.id;
    const delivered = () => h.db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?").pluck().get(asker) as number;

    const first = await ask();
    expect((await other("POST", `/api/decisions/${first}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    expect(delivered()).toBe(0);
    const second = await ask();
    expect((await h.as(boardOwner, "POST", `/api/member/decisions/${second}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    expect(delivered()).toBe(0);
    const third = await ask();
    expect((await op("POST", `/api/decisions/${third}/answer`, { option: 2, surface: "todo" })).status).toBe(200);
    expect(delivered()).toBe(1);
  });
});
