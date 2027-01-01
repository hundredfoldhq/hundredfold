import fs from "node:fs";
import path from "node:path";
import type { BoardHarness, BoardReply, Member } from "./board-harness.js";
import type { Owner, Seeded } from "./operator-world.js";

/**
 * The world the project privacy sweep looks through (specs/018-todo-projects, SC-004): a gateway with a private board that
 * holds a project, used the way a project is used, and everybody who is not on that board. `insider` is the one agent
 * granted on it; `alice` is an open agent, `scout` a scoped one, `planner` the member's own.
 */

export interface Secret {
  id: string;
  ref: string;
  name: string;
  slug: string;
  description: string;
}

export interface Reply {
  status: number;
  text: string;
  body: any;
}

export interface Caller {
  name: string;
  send(method: string, url: string, body?: unknown): Promise<Reply>;
}

export interface Captured {
  /** Hook payloads handed to a command, one JSON text each. */
  commands: () => string[];
  /** Text sent through a connector by a notify hook. */
  notified: string[];
}

export interface SweepWorld {
  h: BoardHarness;
  s: Seeded;
  member: Member;
  vault: string;
  /** Every Todo a project was used on, newest last. */
  used: string[];
  captured: Captured;
}

const AGENT_HEADERS = async (sessionId: string): Promise<Record<string, string>> => {
  const identity = await import("../../mcp/identity.js");
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: sessionId,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId)!,
  };
};

export const replyOf = (reply: BoardReply): Reply => ({ status: reply.status, text: reply.text, body: reply.body });

export const ownerCaller = (h: BoardHarness, name: string, owner: Pick<Owner, "cookie">): Caller => ({
  name,
  send: async (method, url, body) => replyOf(await h.request(method, url, { cookie: owner.cookie, ...(body === undefined ? {} : { body }) })),
});

export const agentCaller = async (h: BoardHarness, name: string, sessionId: string): Promise<Caller> => {
  const headers = await AGENT_HEADERS(sessionId);
  return {
    name,
    send: async (method, url, body) => replyOf(await h.request(method, url, { bearer: true, headers, ...(body === undefined ? {} : { body }) })),
  };
};

export async function expectOk(pending: Promise<Reply>, label: string): Promise<any> {
  const reply = await pending;
  if (reply.status >= 300) throw new Error(`${label}: ${reply.status} ${reply.text}`);
  return reply.body;
}

function writeAgent(department: string, name: string): void {
  const dir = path.join(process.env.HUNDREDFOLD_HOME!, "org", department);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: claude\nmodel: sonnet\npersona: test agent\n`);
}

/** A session of `employee`, acting for `person`; with none given it acts for nobody. */
export async function startAgent(h: BoardHarness, employee: string, person?: string): Promise<string> {
  const { createSession } = await import("../../sessions/registry.js");
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const id = createSession({ engine: "claude", source: "web", sourceRef: `web:${employee}:${Math.random()}`, employee } as never).id;
  if (person) recordRequester(h.db, id, { person, source: "started", scopeBoard: null });
  return id;
}

/** The member's own agent: a held chat of their personal employee. */
export async function startOwnAgent(h: BoardHarness, member: Member): Promise<string> {
  const person = `user:${member.userId}`;
  const standing = await import("../../sessions/held/standing.js");
  const { grant } = standing.holdDecision(h.db, person, "held-chat") as { grant: object };
  const { createSession } = await import("../../sessions/registry.js");
  return createSession({
    engine: "claude", source: "web", sourceRef: `held:${Math.random()}`, sessionKey: `held:${Math.random()}`,
    employee: "mallorys-planner", held: grant, people: [person],
  } as never).id;
}

/** The harness's idle queue answers only what starting a chat asks; every route is called here. */
function completeQueue(h: BoardHarness): void {
  const queue = { ...h.context.sessionManager.getQueue(), isPaused: () => false, pauseQueue: () => {}, getPendingCount: () => 0 };
  h.context.sessionManager.getQueue = () => queue;
}

async function installHooks(h: BoardHarness): Promise<Captured> {
  const file = path.join(h.home, "hook-payloads.jsonl");
  const notified: string[] = [];
  h.context.connectors.set("notify", {
    name: "notify",
    sendMessage: async (_target: unknown, text: string) => void notified.push(text),
    getHealth: () => ({ status: "running", capabilities: {} }),
    getCapabilities: () => ({}),
  });
  const { TODO_HOOK_EVENTS } = await import("../../shared/board-hooks-config.js");
  const event = [...TODO_HOOK_EVENTS];
  h.context.config.hooks = [
    { name: "record", event, action: { command: { run: `cat >> ${file}; echo >> ${file}` } } },
    { name: "tell", event, action: { notify: { connector: "notify", channel: "c", text: "{{todo.title}} {{todo.project.ref}} {{todo.project.name}}" } } },
    { name: "wake", event: "todo.commented", action: { spawn: { employee: "alice", prompt: "{{todo.title}} in {{todo.project.name}} {{todo.project.ref}}" } } },
  ];
  (await import("../../board-hooks/index.js")).installBoardHooks(h.context);
  return {
    commands: () => (fs.existsSync(file) ? fs.readFileSync(file, "utf-8").split("\n").filter(Boolean) : []),
    notified,
  };
}

/** Let every queued hook run finish. */
export async function settleHooks(): Promise<void> {
  const { listRuns } = await import("../../board-hooks/run-store.js");
  const running = () => listRuns({ limit: 200 }).runs.some((run) => run.status === "running");
  for (let waited = 0; waited < 200; waited++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    if (!running()) return;
  }
  throw new Error("hook runs did not settle");
}

export const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function calendarOnFor(h: BoardHarness, s: Seeded, member: Member): Promise<void> {
  for (const cookie of [s.op.cookie, s.other.cookie, member.cookie]) {
    await expectOk(ownerCaller(h, "settings", { cookie }).send("PATCH", "/api/calendar/settings", { enabled: true }), "calendar on");
  }
}

export async function startSweepWorld(): Promise<SweepWorld> {
  // The accounts harness sets the home as it is loaded, so it is loaded before anything is written there.
  const world = await import("./operator-world.js");
  const personal = await import("./personal-world.js");
  writeAgent("ops", "insider");
  writeAgent("lab", "scout");
  fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "lab", "department.yaml"), "name: lab\nscope: scoped\n");
  const h = await world.startWorld();
  // Memory on, so that its routes answer: while it is off each is a 404 and the sweep would prove nothing about them.
  h.context.config.memory = { enabled: true, backend: { type: "mem0", url: "http://127.0.0.1:1", apiKey: "test-key" } };
  // No engine runs here: the Dispatcher is told the gateway's tools can be attached, as the route tests are.
  (await import("../../mcp/attachment.js")).setHundredfoldAttachGate({ ok: true });
  completeQueue(h);
  const s = await world.seedWorld(h);
  const { ensureDepartmentRegistered } = await import("../../work-items/store.js");
  for (const slug of ["lab", "later"]) ensureDepartmentRegistered(slug);
  const member = await h.join("mallory@example.test", "collaborator", "ops", "Mallory");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  const memberBoard = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
  await personal.makePersonalEmployee(h, memberBoard, `user:${member.userId}`, "mallorys-planner");
  await personal.reloadOrg(h);
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  const captured = await installHooks(h);
  await calendarOnFor(h, s, member);
  const vault = (await expectOk(ownerCaller(h, "op", s.op).send("POST", "/api/boards", { name: "Vault" }), "vault")).department as string;
  await expectOk(ownerCaller(h, "op", s.op).send("PUT", `/api/boards/${vault}/employees/insider`), "grant");
  return { h, s, member, vault, captured, used: [] };
}

export async function makeProject(w: SweepWorld, department: string, name: string, description: string): Promise<Secret> {
  const made = await expectOk(ownerCaller(w.h, "op", w.s.op).send("POST", `/api/departments/${department}/projects`, { name, description }), "project");
  return { id: made.id, ref: made.ref, name, slug: made.ref.split(":")[1], description };
}

/**
 * What memory could hand on of a project: a line in its board's own store that spells it out, and lines in the company
 * store that came from its Todos and the chats on them, which must not be followed back once the board is closed.
 */
async function remember(w: SweepWorld, secret: Secret, todos: readonly string[]): Promise<void> {
  const { memoryService } = await import("../../memory/runtime.js");
  const board = `board:${secret.ref.split(":")[0]}` as const;
  const said = `${secret.name}: ${secret.description}`;
  const own = memoryService().write({ stores: [board], store: board, text: said, by: { kind: "person", id: w.s.op.slot }, rule: "named" });
  // What the review list could hand on: the board's entry and a note that spells the project out.
  memoryService().suggest({ entry: own, kind: "move", target: "company", source: "api", note: said });
  for (const todoId of todos) {
    const sessionId = (w.h.db.prepare("SELECT id FROM sessions WHERE work_item_id = ? LIMIT 1").pluck().get(todoId) as string | undefined) ?? null;
    const line = memoryService().write({ stores: ["company"], store: "company", text: "a line somebody remembered", by: { kind: "employee", id: "insider", sessionId, todoId }, rule: "default" });
    memoryService().suggest({ entry: line, kind: "move", target: board, source: "api", note: said });
  }
}

/** The Todo, calendar, decision and dispatch writes a project sees in ordinary use. Answers the ids of what was made. */
export async function useProject(w: SweepWorld, secret: Secret, titles: string): Promise<{ root: string; sub: string; other: string }> {
  const op = ownerCaller(w.h, "op", w.s.op);
  const create = async (title: string, extra: Record<string, unknown> = {}) =>
    (await expectOk(op.send("POST", "/api/work-items", { title: `${titles} ${title}`, department: secret.ref, ...extra }), title)).workItem.id as string;
  const root = await create("root");
  const department = secret.ref.split(":")[0];
  const sub = (await expectOk(op.send("POST", "/api/work-items", { title: `${titles} sub`, department, parentId: root }), "sub")).workItem.id as string;
  const other = await create("other");
  await expectOk(op.send("POST", `/api/work-items/${root}/comments`, { body: "a note" }), "comment");
  await expectOk(op.send("POST", `/api/work-items/${other}/assign`, { assignee: "insider" }), "assign");
  await expectOk(op.send("POST", `/api/work-items/${other}/dispatch`, {}), "dispatch");
  const insider = await agentCaller(w.h, "insider", await startAgent(w.h, "insider"));
  await expectOk(insider.send("POST", "/api/decisions", { question: "which", options: [{ label: "a" }, { label: "b" }], todo: other }), "decision");
  await plan(op, root);
  await expectOk(op.send("POST", "/api/calendar/series", {
    template: { title: `${titles} weekly` }, rule: { freq: "weekly", interval: 1 }, kind: "must_do", startsOn: day(1), leadMin: 0, board: secret.ref,
  }), "series");
  await settleHooks();
  w.used.push(root, sub, other);
  await remember(w, secret, [root, sub, other]);
  return { root, sub, other };
}

/** An estimate and a block on the caller's calendar, or on `owner`'s when named. */
async function plan(who: Caller, todoId: string, owner?: string, todos = "/api/work-items"): Promise<void> {
  const held = await expectOk(who.send("GET", `${todos}/${todoId}/schedule`), "schedule");
  const on = owner ? { owner } : {};
  await expectOk(who.send("PATCH", `${todos}/${todoId}/schedule`, { ...on, expectedVersion: held.version, estimateMin: 60, autoSchedule: true }), "estimate");
  await expectOk(who.send("POST", "/api/calendar/blocks", { ...on, todoId, start: `${day(2)}T09:00:00.000Z`, end: `${day(2)}T10:00:00.000Z` }), "block");
}


/**
 * While the board is still open, the people who will be left outside it put its project's Todos on their own calendars, and
 * one of them files a Todo that is then moved into it: what is theirs to be told of once the board is closed to them.
 */
export async function useAsOthers(w: SweepWorld, secret: Secret, titles: string): Promise<void> {
  const op = ownerCaller(w.h, "op", w.s.op);
  const department = secret.ref.split(":")[0]!;
  const { upsertGrant } = await import("../board-members.js");
  upsertGrant(w.h.db, { userId: w.member.userId, department, role: "collaborator", grantedBy: w.s.op.id });
  const other = ownerCaller(w.h, "another owner", w.s.other);
  const member = ownerCaller(w.h, "member", w.member);

  const theirs = (await expectOk(op.send("POST", "/api/work-items", { title: `${titles} for another owner`, department: secret.ref }), "theirs")).workItem.id as string;
  await plan(other, theirs, w.s.other.slot);
  await expectOk(other.send("POST", "/api/calendar/series", {
    template: { title: `${titles} of another owner` }, rule: { freq: "weekly", interval: 1 }, kind: "must_do", startsOn: day(1), leadMin: 0, board: secret.ref,
  }), "their series");

  const filed = (await expectOk(member.send("POST", "/api/member/boards/ops/todos", { title: `${titles} filed by a member`, department: "ops" }), "member's Todo")).workItem.id as string;
  await expectOk(op.send("POST", `/api/work-items/${filed}/department`, { department: secret.ref, confirm: true }), "move it in");
  const held = (await expectOk(op.send("POST", "/api/work-items", { title: `${titles} on a member's calendar`, department: secret.ref }), "held")).workItem.id as string;
  await plan(member, held, `user:${w.member.userId}`, "/api/member/todos");
  // One they keep after the board closes, so their calendar is not an empty one.
  const kept = (await expectOk(op.send("POST", "/api/work-items", { title: `${titles} kept by a member`, department: "ops" }), "kept")).workItem.id as string;
  await plan(member, kept, `user:${w.member.userId}`, "/api/member/todos");
  await settleHooks();
  w.used.push(theirs, filed, held, kept);
}

/** Whoever was let on only while it was open. */
export async function takeOffBoard(w: SweepWorld, department: string): Promise<void> {
  await expectOk(ownerCaller(w.h, "op", w.s.op).send("DELETE", `/api/boards/${department}/members/${w.member.userId}`), "take the member off");
}
