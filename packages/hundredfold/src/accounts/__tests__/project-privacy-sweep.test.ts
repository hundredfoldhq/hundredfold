import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Member } from "./board-harness.js";
import type { Caller, Reply, Secret, SweepWorld } from "./project-sweep-world.js";

/**
 * specs/018-todo-projects, SC-004: a private board's project name, slug and description (and its id, which says it
 * exists) are found nowhere by anybody who is not on the board. Everything the gateway serves is asked for, by its own
 * tables, as the board stands in three ways: as made; after one of its Todos has moved to an open department; and a
 * board made private after its project was in use.
 */

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

type World = typeof import("./project-sweep-world.js");
type Surfaces = typeof import("./project-sweep-surfaces.js");

let world: World;
let surfaces: Surfaces;
let w: SweepWorld;
let zebrafish: Secret;
let narwhal: Secret;

/** Which of a secret's traces a text holds. */
function traceOf(text: string, secrets: readonly Secret[]): string | undefined {
  const lower = text.toLowerCase();
  for (const secret of secrets) {
    const found = [secret.name, secret.slug, secret.description, secret.id].find((trace) => lower.includes(trace.toLowerCase()));
    if (found) return found;
  }
  return undefined;
}

/** What a refusal says of what was sent is the sender's own words back. */
function echoless(reply: Reply, sent: readonly string[]): string {
  if (reply.status < 400) return reply.text;
  return sent.reduce((text, value) => text.split(value).join("SENT"), reply.text);
}

interface Looking {
  caller: Caller;
  secrets: readonly Secret[];
  /** Traces found, one line each. */
  leaks: string[];
  /** Where each was found, by route. */
  routes: Set<string>;
}

/** Read routes that have answered somebody, and tools that have worked for somebody: what has really been looked at. */
const answered = new Set<string>();
const refused = new Map<string, string>();
const toolRefused = new Map<string, string>();
const succeeded = new Set<string>();

/** Kept for the agent on the board, whose calls are the ones that show the arguments are right. */
function noteRefusal(look: Looking, tool: string, said: string): void {
  if (look.caller.name === "agent on the board") toolRefused.set(tool, said.slice(0, 200));
}

/** Routes that answered 500: listed once, at the end of a state. */
const crashed = new Set<string>();

const sentIn = (url: string): string[] => {
  const parsed = new URL(url, "http://x");
  return [...parsed.pathname.split("/").map(decodeURIComponent), ...parsed.searchParams.values()].filter((part) => part.length > 8);
};

/** Every word of a request, however deep, long enough to be somebody's own. */
const stringsIn = (value: unknown): string[] => {
  if (typeof value === "string") return value.length > 8 ? [value] : [];
  return value && typeof value === "object" ? Object.values(value).flatMap(stringsIn) : [];
};

async function ask(looking: Looking, route: string, method: string, url: string, body?: unknown): Promise<Reply> {
  const reply = await looking.caller.send(method, url, body);
  // A route that fails has not been looked at.
  // Answered for whoever is on the board; the member's routes are the member's own.
  const reads = looking.caller.name === "on the board" || (route.startsWith("/api/member/") && looking.caller.name === "member");
  if (method === "GET" && reply.status < 300 && reads) answered.add(route);
  if (method === "GET" && reply.status >= 300 && reads) refused.set(route, `${reply.status} ${reply.text.slice(0, 120)}`);
  if (reply.status === 500) crashed.add(`${method} ${route} -> ${reply.text.slice(0, 160)}`);
  const sent = [...sentIn(url), ...stringsIn(body)];
  const trace = traceOf(echoless(reply, sent), looking.secrets);
  if (trace) {
    looking.leaks.push(`${looking.caller.name}: ${method} ${url} -> ${reply.status} holds "${trace}"`);
    looking.routes.add(route);
  }
  return reply;
}

const looking = (caller: Caller, secrets: readonly Secret[]): Looking => ({ caller, secrets, leaks: [], routes: new Set() });

async function readEverything(look: Looking): Promise<number> {
  const ids = surfaces.idsNow(w.h.db, w.used);
  let asked = 0;
  for (const route of surfaces.sweptRoutes()) {
    for (const url of surfaces.pathsOf(route, ids)) {
      for (const query of new Set(look.secrets.flatMap((secret) => surfaces.queriesFor(route, secret, ids, url)))) {
        await ask(look, route, "GET", `${url}${query}`);
        asked++;
      }
    }
  }
  return asked;
}

function writesTo(route: string): string[] {
  if (surfaces.NOT_WRITTEN_TO.some(([pattern]) => pattern.test(route))) return [];
  return [...surfaces.WRITES, ...(surfaces.DELETABLE.test(route) ? ["DELETE"] : [])];
}

async function writeEverywhere(look: Looking): Promise<void> {
  const ids = surfaces.idsNow(w.h.db, w.used);
  for (const route of surfaces.sweptRoutes()) {
    for (const url of surfaces.pathsOf(route, ids)) {
      for (const method of writesTo(route)) await ask(look, route, method, url, method === "DELETE" ? undefined : {});
    }
  }
}

/** A project that may not be read is answered exactly as one that does not exist: by ref, and by id. */
async function answersAsUnknown(look: Looking, secret: Secret): Promise<string[]> {
  const unknownRef = `${secret.ref.split(":")[0]}:nothing-of-that-name`;
  const ids = surfaces.idsNow(w.h.db, w.used);
  const differing: string[] = [];
  const same = (reply: Reply, sent: string) => `${reply.status} ${reply.text.split(sent).join("SENT")}`;
  const compare = async (route: string, method: string, url: (value: string) => string, pair: [string, string], body?: (value: string) => unknown) => {
    const [real, none] = [
      await ask(look, route, method, url(pair[0]), body?.(pair[0])),
      await ask(look, route, method, url(pair[1]), body?.(pair[1])),
    ];
    if (same(real, pair[0]) !== same(none, pair[1])) differing.push(`${look.caller.name}: ${method} ${url(pair[0])} -> ${same(real, pair[0])} but for none ${same(none, pair[1])}`);
  };
  for (const write of surfaces.REF_WRITES) {
    for (const url of surfaces.pathsOf(write.route, { ...ids, todos: ids.todos.slice(0, 3) })) {
      await compare(write.route, write.method, () => url, [secret.ref, unknownRef], write.body);
    }
  }
  for (const route of ["/api/work-items", "/api/search/work-items"]) {
    await compare(route, "GET", (ref) => `${route}?department=${ref}`, [secret.ref, unknownRef]);
    await compare(route, "GET", (ref) => `${route}?is.project=${ref}`, [secret.ref, unknownRef]);
  }
  for (const [method, suffix] of [["PATCH", ""], ["POST", "/archive"], ["POST", "/unarchive"]] as const) {
    for (const base of ["/api/projects", "/api/member/projects"]) {
      await compare(`${base}/:id${suffix}`, method, (id) => `${base}/${id}${suffix}`, [secret.id, "prj_000000000000"], () => ({ name: "probe" }));
    }
  }
  return differing;
}

/** What each tool of an agent's belt is called with. One that is neither here nor in NOT_CALLED fails the sweep. */
function toolCalls(secret: Secret): Record<string, Array<Record<string, unknown>>> {
  const ids = surfaces.idsNow(w.h.db, w.used);
  const board = secret.ref.split(":")[0]!;
  const [named, described] = surfaces.wordsOf(secret);
  const todo = ids.todos.map((id) => ({ id }));
  const chats = ids.sessions.map((sessionId) => ({ sessionId }));
  const range = { from: new Date().toISOString().slice(0, 10), to: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10) };
  return {
    list_departments: [{}, { includeArchived: true }],
    list_employees: [{}],
    find_employees: [{ department: board }],
    get_employee: [{ name: "insider" }],
    list_work_items: [{ sprint: "all" }, { sprint: "all", department: board }, { sprint: "all", department: secret.ref }, { sprint: "all", text: named }],
    search_work_items: [{ sprint: "all", text: named }, { sprint: "all", department: board }, { sprint: "all", department: secret.ref }],
    get_work_item: todo,
    get_work_item_tree: todo,
    list_work_item_comments: todo,
    list_work_item_attachments: todo,
    create_work_item: [{ title: "probe", department: secret.ref }, { title: "probe", department: `${board}:nothing` }],
    edit_work_item: ids.todos.map((id) => ({ id, title: "renamed by a probe" })),
    update_work_item: ids.todos.map((id) => ({ id, status: "executing" })),
    // The agent on the board keeps what it is given, so the writes its assignee may make go on working after this one.
    assign_work_item: ids.todos.map((id) => ({ id, assignee: "insider" })),
    archive_work_item: ids.todos.map((id) => ({ id })),
    move_work_item_department: ids.todos.map((id) => ({ id, department: secret.ref })),
    dispatch_work_item: ids.todos.map((id) => ({ id })),
    comment_work_item: ids.todos.map((id) => ({ id, body: "a probe" })),
    label_work_item: ids.todos.map((id) => ({ id, labels: [] })),
    set_work_item_dispatch: ids.todos.map((id) => ({ id, autoStart: false })),
    attach_to_work_item: ids.todos.map((id) => ({ id, path: fileURLToPath(import.meta.url) })),
    remove_work_item_attachment: ids.todos.map((id) => ({ id, attachmentId: "wia_000000000000" })),
    link_work_items: ids.todos.map((id) => ({ srcId: id, dstId: ids.todos[0]!, kind: "relates" })),
    unlink_work_items: ids.todos.map((id) => ({ srcId: id, dstId: ids.todos[0]!, kind: "relates" })),
    delegate_task: ids.todos.map((id) => ({ task: "probe", employee: "insider", workItemId: id })),
    ask_decision: ids.todos.map((id) => ({ todo: id, question: "which", options: [{ label: "a" }, { label: "b" }] })),
    list_sessions: [{ scope: "recent", limit: 100 }, { scope: "employee", employee: "insider" }],
    search_sessions: [{ limit: 100 }, { text: named }],
    search_messages: [{ query: named }, { query: described }, { query: "Project" }],
    read_session: chats,
    send_to_session: ids.sessions.map((sessionId) => ({ sessionId, message: "a probe" })),
    get_message_context: ids.sessions.map((sessionId) => ({ sessionId, messageId: ids.messageOf(sessionId) })),
    stop_session: chats,
    search_knowledge: [{ query: named }],
    read_knowledge: [{ path: `knowledge/departments/${board}/state.md` }],
    list_notes: [{}, { query: named }],
    read_note: [{ path: `knowledge/departments/${board}/state.md` }],
    cost_report: [{ groupBy: "employee" }, { groupBy: "day" }],
    list_cron_jobs: [{}],
    get_cron_run_history: [{ id: "x" }],
    list_labels: [{}],
    calendar: [
      { op: "read", ...range },
      { op: "repeat" },
      { op: "repeat", args: { board } },
      { op: "repeat", args: { board: secret.ref } },
      ...ids.todos.map((todoId) => ({ op: "set_todo", todoId, args: { estimateMin: 30 } })),
    ],
  };
}

/** Tools that are not called, each with why: none of them hands back anything of a Todo or a project. */
const NOT_CALLED: Readonly<Record<string, string>> = {
  spawn_session: "starts a chat of the caller's own words",
  compact_session: "acts on the caller's own session",
  create_note: "writes a note",
  update_note: "writes a note",
  create_label: "names a label",
  list_files: "the operator's managed files, which the gateway cannot sort by board",
  read_file: "the same",
  publish_attachment: "sends the caller's own file",
  send_connector_message: "sends the caller's own words",
  arm_heartbeat: "a reminder of the caller's own words",
  list_heartbeats: "the caller's own reminders",
  stop_heartbeat: "the caller's own reminders",
  end_voice_call: "hangs up",
  held_check: "answers a fixed word, to show the hold works",
};

async function useTools(look: Looking, sessionId: string, held: boolean, secret: Secret): Promise<void> {
  const { buildTools } = await import("../../mcp/server.js");
  const { buildHeldChatTools } = await import("../../mcp/held-chat-tools.js");
  const { ensureSessionCapability } = await import("../../mcp/identity.js");
  const { GATEWAY_TOKEN } = await import("./accounts-harness.js");
  const tools = held ? buildHeldChatTools() : buildTools({ notesEnabled: true, calendarEnabled: true });
  const calls = toolCalls(secret);
  const ctx = { gatewayUrl: w.h.baseUrl, token: GATEWAY_TOKEN, callerSessionId: sessionId, sessionCapability: ensureSessionCapability(sessionId)! };
  for (const tool of tools) {
    if (NOT_CALLED[tool.name]) continue;
    const list = calls[tool.name];
    if (!list) throw new Error(`The sweep does not know the tool ${tool.name}: add it to toolCalls or NOT_CALLED`);
    for (const args of list) {
      let said: string;
      let failed = false;
      try {
        said = JSON.stringify(await tool.handler(args, ctx));
        succeeded.add(tool.name);
      } catch (error) {
        failed = true;
        said = error instanceof Error ? error.message : String(error);
        noteRefusal(look, tool.name, said);
      }
      const sent = stringsIn(args);
      const trace = traceOf(failed ? echoless({ status: 400, text: said, body: null }, sent) : said, look.secrets);
      if (trace) look.leaks.push(`${look.caller.name}: tool ${tool.name} ${JSON.stringify(args)} holds "${trace}": ${said.slice(0, 400)}`);
    }
  }
}

/** What a custom app's backend can do (apps/host): each verb used, or listed with why not. */
const VERBS_NOT_USED: Readonly<Record<string, string>> = {
  "sessions.spawn": "starts a chat of the app's own words",
  "notify": "says the app's own words",
  "notes.create": "writes the app's own note",
  "notes.read": "notes are company knowledge, which the gateway cannot sort by board",
  "connectors.send": "sends the app's own words",
  "cron.runs": "the runs of a cron job, of which there is none here",
};

async function useApp(secrets: readonly Secret[]): Promise<string[]> {
  const { createHost } = await import("../../apps/host/index.js");
  const { HOST_VERBS } = await import("../../apps/host/permissions.js");
  const host = createHost({ id: "sweeper" });
  const [secret] = secrets;
  const board = secret!.ref.split(":")[0]!;
  const [named] = surfaces.wordsOf(secret!);
  const todos = surfaces.idsNow(w.h.db, w.used).todos;
  const uses: Record<string, () => unknown[]> = {
    "todos.list": () => [{}, { department: board }, { rootDepartment: board }, { department: "ops" }, { text: named }].map((filter) => () => host.todos.list(filter)),
    "todos.create": () => [secret!.ref, `${board}:nothing`].map((department) => () => host.todos.create({ title: "probe", department })),
    "todos.comment": () => todos.map((id) => () => host.todos.comment(id, "a probe")),
    "employees.list": () => [() => host.employees.list()],
    "notes.list": () => [() => host.notes.list(named)],
    "cron.jobs": () => [() => host.cron.jobs()],
    "knowledge.search": () => [() => host.knowledge.search(named)],
  };
  const unlisted = HOST_VERBS.filter((verb) => !uses[verb] && !VERBS_NOT_USED[verb]);
  expect(unlisted, "a new app verb: use it here, or say why it hands back nothing").toEqual([]);
  const leaks: string[] = [];
  for (const [verb, calls] of Object.entries(uses)) {
    for (const call of calls() as Array<() => unknown>) {
      let said: string;
      try {
        said = JSON.stringify(call()) ?? "";
      } catch (error) {
        // A refusal names what it was asked for, which is the app's own words back.
        said = (error as Error).message.split(secret!.ref).join("SENT");
      }
      const trace = traceOf(said, secrets);
      if (trace) leaks.push(`custom app: ${verb} holds "${trace}"`);
    }
  }
  return leaks;
}

/** What the board walk reads of every Todo it may. */
async function walkView(secrets: readonly Secret[]): Promise<string[]> {
  const board = await import("../../board-walk/board.js");
  const render = await import("../../board-walk/board-render.js");
  // One open Todo of an open board, so that the walk always has something to read.
  await world.expectOk(world.ownerCaller(w.h, "op", w.s.op).send("POST", "/api/work-items", { title: "for the walk", department: "ops" }), "walk");
  const items = board.OPEN_STATUSES.flatMap((status) => board.listWalkable(status));
  const leaks: string[] = [];
  for (const item of items) {
    const digest = await board.digestTodo(item, { resolveLink: async (url, kind) => ({ url, kind, state: "unknown" }) as never });
    const text = [JSON.stringify(digest), render.renderTodo(digest), render.boardLine(item, { flagged: false, now: Date.now() })].join("\n");
    const trace = traceOf(text, secrets);
    if (trace) leaks.push(`board walk: ${item.id} holds "${trace}"`);
  }
  expect(items.length).toBeGreaterThan(0);
  return leaks;
}

/** Where the sweep's live readers have got to, so that each state is judged on what it produced. */
interface Mark { frames: number; member: number; hooks: number; notified: number; sessions: number }
const memberFrames: string[] = [];

const markNow = (): Mark => ({
  frames: w.h.broadcasts.length, member: memberFrames.length, hooks: w.captured.commands().length, notified: w.captured.notified.length,
  sessions: w.h.db.prepare("SELECT COALESCE(MAX(rowid), 0) FROM sessions").pluck().get() as number,
});

/** The live frames each non-member's socket was sent since `from`. */
async function framesSince(from: Mark, secrets: readonly Secret[]): Promise<string[]> {
  const { operatorMessages } = await import("../../calendar/privacy/feed.js");
  const { personSlots } = await import("../../calendar/privacy/readable.js");
  const readers = {
    "another owner's socket": () => ({ kind: "person" as const, slots: personSlots(w.h.db, w.s.other.id), owner: true }),
    "an untrusted socket": () => ({ kind: "nobody" as const }),
  };
  const leaks: string[] = [];
  for (const { event, payload } of w.h.broadcasts.slice(from.frames)) {
    const told = operatorMessages(() => w.h.db, event, payload);
    for (const [name, reader] of Object.entries(readers)) {
      const trace = traceOf(told(reader) ?? "", secrets);
      if (trace) leaks.push(`${name}: ${event} holds "${trace}"`);
    }
  }
  for (const frame of memberFrames.slice(from.member)) {
    const trace = traceOf(frame, secrets);
    if (trace) leaks.push(`member's socket: ${frame.slice(0, 200)}`);
  }
  expect(w.h.broadcasts.length).toBeGreaterThan(from.frames);
  return leaks;
}

/** What hooks handed to a command or a connector, and every message of a chat of an agent not on the board. */
async function handedOnSince(from: Mark, secrets: readonly Secret[]): Promise<string[]> {
  await world.settleHooks();
  const leaks: string[] = [];
  const delivered = [...w.captured.commands().slice(from.hooks), ...w.captured.notified.slice(from.notified)];
  for (const text of delivered) {
    const trace = traceOf(text, secrets);
    if (trace) leaks.push(`hook payload holds "${trace}": ${text.slice(0, 300)}`);
  }
  // The chats of the agents who are not on the board; the Dispatcher's own are the gateway's, and read like any Todo's.
  const messages = w.h.db.prepare(
    `SELECT s.employee AS employee, m.content AS content FROM messages m JOIN sessions s ON s.id = m.session_id
      WHERE s.rowid > ? AND s.employee IN ('alice', 'scout', 'mallorys-planner')`,
  ).all(from.sessions) as Array<{ employee: string | null; content: string }>;
  for (const message of messages) {
    const trace = traceOf(message.content, secrets);
    if (trace) leaks.push(`brief or message of ${message.employee} holds "${trace}": ${message.content.slice(0, 300)}`);
  }
  return leaks;
}

/** The scheduler runs of people who are not on the board, on their own calendars. */
async function otherPeoplesRuns(member: Member, secrets: readonly Secret[]): Promise<string[]> {
  const { runContext } = await import("../../calendar/runs/context.js");
  const leaks: string[] = [];
  for (const [name, userId] of [["member", member.userId], ["another owner", w.s.other.id]] as const) {
    const sessionId = await world.startAgent(w.h, "alice", `user:${userId}`);
    const told = runContext({
      db: w.h.db, owner: `user:${userId}`, runId: `run_${name.replace(/\W/g, "")}`, sessionId,
      config: { calendar: { enabled: true, timeZone: "Europe/London" } }, now: Date.now(),
    });
    const trace = traceOf(JSON.stringify(told), secrets);
    if (trace) leaks.push(`scheduler run of ${name} holds "${trace}"`);
  }
  return leaks;
}

async function outsiders(): Promise<Array<{ caller: Caller; tools?: { sessionId: string; held: boolean } }>> {
  // Each acts for somebody who is not on the board, or for nobody: a chat acting for one who is reads it as they do.
  const open = await world.startAgent(w.h, "alice", w.s.other.slot);
  const scoped = await world.startAgent(w.h, "scout");
  const own = await world.startOwnAgent(w.h, w.member);
  return [
    { caller: world.ownerCaller(w.h, "another owner", w.s.other) },
    { caller: world.ownerCaller(w.h, "member", w.member) },
    { caller: await world.agentCaller(w.h, "open agent", open), tools: { sessionId: open, held: false } },
    { caller: await world.agentCaller(w.h, "scoped agent", scoped), tools: { sessionId: scoped, held: false } },
    { caller: await world.agentCaller(w.h, "member's own agent", own), tools: { sessionId: own, held: true } },
  ];
}

/** Writes that change what there is to read, as each state goes: their frames, hook runs and briefs are judged too. */
async function carryOn(todoIds: readonly string[]): Promise<void> {
  const op = world.ownerCaller(w.h, "op", w.s.op);
  for (const id of todoIds) {
    await world.expectOk(op.send("POST", `/api/work-items/${id}/comments`, { body: "carrying on" }), "comment");
  }
  await world.settleHooks();
}

async function sweep(secrets: readonly Secret[], from: Mark): Promise<string[]> {
  const leaks: string[] = [];
  const readers = await outsiders();
  for (const { caller } of readers) {
    const look = looking(caller, secrets);
    expect(await readEverything(look)).toBeGreaterThan(300);
    leaks.push(...look.leaks);
  }
  for (const { caller, tools } of readers) {
    const look = looking(caller, secrets);
    for (const secret of secrets) leaks.push(...await answersAsUnknown(look, secret));
    if (tools) for (const secret of secrets) await useTools(look, tools.sessionId, tools.held, secret);
    await writeEverywhere(look);
    leaks.push(...look.leaks);
  }
  leaks.push(...await useApp(secrets), ...await walkView(secrets), ...await otherPeoplesRuns(w.member, secrets));
  leaks.push(...await handedOnSince(from, secrets), ...await framesSince(from, secrets));
  leaks.push(...[...crashed].map((line) => `answered 500, so not looked at: ${line}`));
  crashed.clear();
  return leaks;
}

/** Read routes of Todos, chats and calendars that answer nobody here, each with why. */
const NEVER_ANSWERED: Readonly<Record<string, string>> = {
  "/api/calendar/bring-over": "takes writes only",
  "/api/calendar/limits": "takes writes only",
  "/api/calendar/planner": "takes writes only",
  "/api/sessions/:id/attachments": "takes writes only",
  "/api/sessions/:id/queue/:itemId": "takes writes only",
  "/api/work-items/:id/comments/:cid": "takes writes only",
  "/api/work-items/:id/dispatch-config": "takes writes only",
  "/api/work-items/:id/kept": "takes writes only",
  "/api/work-items/:id/labels": "takes writes only",
  "/api/work-items/:id/relations": "takes writes only",
  "/api/work-items/:id/sprint": "takes writes only",
  "/api/calendar/google/callback": "answers only Google's own redirect",
  "/api/calendar/runs/:id/undo": "previews only an applied run of the reader's own, and no engine runs here to apply one",
  "/api/member/todos/:id/attachments/:aid": "no call here names a file that is attached",
  "/api/work-items/:id/attachments/:aid": "no call here names a file that is attached",
  "/api/sessions/:id/files/:mode": "no engine runs here, so no chat has touched a file",
  "/api/sessions/:id/tool-details/:toolId": "no engine runs here, so no chat has used a tool",
};
/** Tools that work for nobody here, each with why. Each is called with arguments the gateway reads; it is the answer that is no. */
const NEVER_SUCCEEDED: Readonly<Record<string, string>> = {
  read_knowledge: "no note is written here; notes are company knowledge, which the gateway cannot sort by board",
  read_note: "notes are not enabled here, and are company knowledge in the same way",
  delegate_task: "every Todo here is behind the board or already being worked; what it writes is in project-brief-privacy.test.ts",
  archive_work_item: "only the operator archives",
  remove_work_item_attachment: "no call here names a file that is attached",
  ask_decision: "only the chat working a Todo asks on it, and no engine runs here",
};

/** A route or tool that only ever refused has not been looked through, and its silence proves nothing. */
function nothingUnasked(): void {
  const unanswered = surfaces.readRoutes()
    .filter((route) => /\/(work-items|todos|sessions|chats|calendar)(\/|$)/.test(route) && !answered.has(route));
  expect(unanswered.filter((route) => !NEVER_ANSWERED[route]).map((route) => `${route}: ${refused.get(route)}`), "read routes that never answered").toEqual([]);
  const unworked = Object.keys(toolCalls(zebrafish)).filter((tool) => !succeeded.has(tool));
  expect(unworked.filter((tool) => !NEVER_SUCCEEDED[tool]).map((tool) => `${tool}: ${toolRefused.get(tool)}`), "tools that never succeeded").toEqual([]);
}

/** The sweep's own eyes: whoever is on the board finds the project where the outsiders were looked at. */
async function seenByThoseOnIt(secret: Secret): Promise<void> {
  const op = looking(world.ownerCaller(w.h, "on the board", w.s.op), [secret]);
  await readEverything(op);
  expect([...op.routes]).toEqual(expect.arrayContaining(["/api/projects", "/api/departments", "/api/work-items", "/api/work-items/:id", "/api/calendar"]));
  const insider = await world.startAgent(w.h, "insider");
  const agent = looking(await world.agentCaller(w.h, "agent on the board", insider), [secret]);
  await useTools(agent, insider, false, secret);
  expect(agent.leaks.join("\n")).toMatch(/tool list_work_items/);
}

beforeAll(async () => {
  world = await import("./project-sweep-world.js");
  surfaces = await import("./project-sweep-surfaces.js");
  w = await world.startSweepWorld();
  w.h.rt.memberSockets.add({ readyState: 1, close: () => {}, send: (data: string) => void memberFrames.push(data) }, w.member.sessionId);
}, 300_000);
afterAll(async () => {
  (await import("../../board-hooks/index.js")).stopBoardHooks();
  await w?.h.close();
});

describe("a private board's project, to everybody who is not on the board", () => {
  it("is found nowhere, as made", async () => {
    const from = markNow();
    zebrafish = await world.makeProject(w, w.vault, "Zebrafish wedding", "Quokka marmalade itinerary");
    await world.useProject(w, zebrafish, "vault");
    await seenByThoseOnIt(zebrafish);
    expect(await sweep([zebrafish], from)).toEqual([]);
  }, 900_000);

  it("is found nowhere after one of its Todos has moved to an open department", async () => {
    const from = markNow();
    const todos = await world.useProject(w, zebrafish, "vault again");
    const op = world.ownerCaller(w.h, "op", w.s.op);
    await world.expectOk(op.send("POST", `/api/work-items/${todos.root}/department`, { department: "ops", includeSubtasks: true, confirm: true }), "move");
    // This one was dispatched on the private board, so a chat there holds the brief it was given.
    await world.expectOk(op.send("POST", `/api/work-items/${todos.other}/department`, { department: "ops", confirm: true }), "move the dispatched Todo");
    await carryOn([todos.root, todos.sub, todos.other]);
    await world.expectOk(op.send("POST", `/api/work-items/${todos.root}/dispatch`, {}), "dispatch the moved Todo");
    await world.settleHooks();
    // It is read now: its history, its brief and its payloads are what the sweep goes through.
    const moved = await world.ownerCaller(w.h, "member", w.member).send("GET", `/api/member/todos/${todos.root}`);
    expect(moved.status).toBe(200);
    expect(await sweep([zebrafish], from)).toEqual([]);
  }, 900_000);

  it("is found nowhere on a board made private after its project was in use", async () => {
    const before = markNow();
    narwhal = await world.makeProject(w, "later", "Narwhal reunion", "Pangolin custard recipe");
    const todos = await world.useProject(w, narwhal, "later");
    await world.useAsOthers(w, narwhal, "later");
    // While the board is open everybody hears of it, so the sweep can.
    expect((await handedOnSince(before, [narwhal])).join("\n")).toMatch(/hook payload/);
    const op = world.ownerCaller(w.h, "op", w.s.op);
    await world.expectOk(op.send("PATCH", "/api/departments/later", { private: true, confirm: true }), "make private");
    await world.expectOk(op.send("PUT", "/api/boards/later/employees/insider"), "grant");
    await world.takeOffBoard(w, "later");
    const from = markNow();
    await carryOn([todos.root, todos.other]);
    await seenByThoseOnIt(narwhal);
    expect(await sweep([narwhal, zebrafish], from)).toEqual([]);
    nothingUnasked();
  }, 900_000);
});
