import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-held-tools-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
// The engine's version has passed its check: a start on one that has not is refused first (member-todo-start-held.test.ts).
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * T114 (call C93). What a board member's own employee, held, may do: every route of the gateway asked by one, from the source and
 * the route tables so a route written later is covered; every tool of the full belt; each row of the table in the spec, once where it
 * may and once where it may not, with who is recorded; what each read shows beside what the member's own route shows; the calendar.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const NOT_THERE = "Not available to this assistant";

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let cleoBoard: string;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
let identity: typeof import("../../mcp/identity.js");
let router: typeof import("../../gateway/held-router.js");
let tools: typeof import("../../mcp/held-chat-tools.js");
let standing: typeof import("../../sessions/held/standing.js");
let stopRouting: () => void;

const PLANNER = "cleos-planner";
const SCRIBE = "cleos-scribe";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo@example.test", "collaborator", "ops", "Cleo");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  // A start is asked about the member's assistants first, as a chat is.
  expect((await world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
  cleoBoard = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, PLANNER);
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, SCRIBE);
  await w.reloadOrg(h);
  // Its person turns their own calendar on, in the app: an employee cannot.
  expect((await h.as(cleo, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  identity = await import("../../mcp/identity.js");
  router = await import("../../gateway/held-router.js");
  tools = await import("../../mcp/held-chat-tools.js");
  standing = await import("../../sessions/held/standing.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 120_000);
afterAll(async () => { stopRouting?.(); await h?.close(); });

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
/** A request made as a session, the way the gateway's tool server makes one. */
const as = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });
const member = (m: Member, method: string, url: string, body?: unknown) => h.as(m, method, url, body);

/** A held session of this member's employee, made as the gateway makes one: the hold, and the member behind it, in one write. */
function heldSession(m: Member, employee: string, list?: readonly string[]): string {
  const person = `user:${m.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  const created = registry.createSession({
    engine: "claude", source: "web", sourceRef: `held-tools:${Math.random()}`, sessionKey: `held-tools:${Math.random()}`, employee,
    held: list ? { ...grant, tools: [...list] } : grant, people: [person],
  } as never);
  return created.id;
}

describe("every route of the gateway, asked by a held session", () => {
  const sourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
  const concrete = (route: string): string => route.replace(/:[A-Za-z]+/g, "x1").replace(/\*/g, "x1");

  /** Every route the source names, the read rules, the scope tables and the member routes list: the held router is asked about each. */
  async function everyRoute(): Promise<string[]> {
    const literals = ["gateway", "calendar", "accounts", "mcp", "decisions", "cron", "plugins", "voice", "terminals"]
      .flatMap((dir) => (fs.existsSync(path.join(src, dir)) ? sourceFiles(path.join(src, dir)) : []))
      .flatMap((file) => [...fs.readFileSync(file, "utf-8").matchAll(/["'`](\/api\/[A-Za-z0-9_/:.*-]*)/g)].map((match) => match[1]!));
    const { READ_RULES } = await import("../../gateway/private-read-rules.js");
    const { REFUSED_ROUTES, SCOPED_ROUTES } = await import("../../gateway/department-scope/rules.js");
    const { MEMBER_ROUTES } = await import("../member-routes.js");
    return [...new Set([
      ...literals, ...Object.keys(READ_RULES), ...SCOPED_ROUTES.map((row) => row.route), ...Object.keys(REFUSED_ROUTES), ...MEMBER_ROUTES.map((row) => row.pattern),
    ])].filter((route) => route.startsWith("/api/")).map(concrete).sort();
  }

  it("answers the listed ones and none other: every other route is not there, whatever the method", async () => {
    const id = heldSession(cleo, PLANNER);
    const hold = (await import("../../sessions/held/held-sessions.js")).getHold(id)!;
    const routes = await everyRoute();
    expect(routes.length).toBeGreaterThan(150);
    const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
    const asked = routes.flatMap((route) => methods.map((method) => ({ route, method })));
    const unlisted = asked.filter(({ route, method }) => !router.heldRouteFor(hold.tools, method, route));
    const listed = asked.filter(({ route, method }) => router.heldRouteFor(hold.tools, method, route));
    // The scan reaches every row of the table: a row no route names would be a route nobody asks about.
    const { matchRoute } = await import("../../gateway/route-helpers.js");
    expect(router.HELD_ROUTES.filter((row) => !asked.some(({ route, method }) => method === row.method && matchRoute(row.pattern, route)))).toEqual([]);
    expect(listed.length).toBeGreaterThan(40);
    const wrong: string[] = [];
    for (let at = 0; at < unlisted.length; at += 24) {
      await Promise.all(unlisted.slice(at, at + 24).map(async ({ route, method }) => {
        const reply = await as(id, method, route, method === "GET" || method === "DELETE" ? undefined : {});
        if (reply.status !== 404 || reply.body?.error !== NOT_THERE) wrong.push(`${method} ${route} -> ${reply.status} ${reply.text.slice(0, 80)}`);
      }));
    }
    expect(wrong).toEqual([]);
    // Each listed one is answered by the router's own handler, never by the general one: the answer is not the closed door.
    const listedAnswers = new Set<string>();
    for (const { route, method } of listed.filter((one) => one.method === "GET")) {
      const reply = await as(id, method, route);
      if (reply.body?.error === NOT_THERE) listedAnswers.add(`${method} ${route}`);
    }
    expect([...listedAnswers]).toEqual([]);
  }, 180_000);

  it("is the same routes the general router answers to anybody else: the control sees what the held session does not", async () => {
    const id = heldSession(cleo, PLANNER);
    const ordinary = registry.createSession({ engine: "claude", source: "web", sourceRef: `plain:${Math.random()}`, employee: "alice" } as never).id;
    for (const route of ["/api/cron", "/api/org", "/api/costs", "/api/connectors", "/api/calendar/rules", "/api/skills"]) {
      const held = await as(id, "GET", route);
      expect({ route, status: held.status, error: held.body?.error }).toEqual({ route, status: 404, error: NOT_THERE });
      const control = await as(ordinary, "GET", route);
      expect(control.body?.error, route).not.toBe(NOT_THERE);
    }
  });

  it("is not got round by a path that means another: the router's own parse refuses it or finds nothing", async () => {
    const id = heldSession(cleo, PLANNER);
    for (const target of ["/api/./cron", "/api/work-items/../cron", "//api/cron", "/api/work-items/%2e%2e/cron", "/api/work-items/..%2F..%2Fcron", "/api\\cron", "/api/cron?/api/work-items", "/api/cron#/api/work-items", "/api/work-items%00/../cron"]) {
      const reply = await as(id, "GET", target);
      expect([400, 404], target).toContain(reply.status);
      expect(JSON.stringify(reply.body), target).not.toMatch(/"jobs"|"schedule"/);
    }
  });

  it("holds a session to the list written when it was made, not to anything it says", async () => {
    const narrow = heldSession(cleo, PLANNER, ["held_check", "get_work_item"]);
    const read = await as(narrow, "GET", `/api/work-items/${s.sharedTodo}`);
    expect(read.status).toBe(200);
    const write = await as(narrow, "POST", "/api/work-items", { title: "not on its list" });
    expect({ status: write.status, error: write.body?.error }).toEqual({ status: 404, error: NOT_THERE });
    expect((await as(narrow, "GET", `/api/work-items/${s.sharedTodo}/comments`)).body?.error).toBe(NOT_THERE);
    // What it says it is makes no difference: a header naming a tool it does not have, or a body naming a list.
    const claimed = await h.request("POST", "/api/work-items", { bearer: true, headers: { ...asSession(narrow), "x-hundredfold-tools": "create_work_item" }, body: { title: "x", tools: ["create_work_item"] } });
    expect(claimed.body?.error).toBe(NOT_THERE);
  });

  it("refuses a request that names a held session without proving it is that session", async () => {
    const id = heldSession(cleo, PLANNER);
    const ordinary = registry.createSession({ engine: "claude", source: "web", sourceRef: `plain:${Math.random()}` } as never).id;
    const headers = asSession(id);
    const named = { [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id };
    for (const bad of [
      named,
      { ...named, [identity.CALLER_SESSION_CAPABILITY_HEADER]: "forged" },
      { ...named, [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(ordinary) },
      { ...headers, [identity.CALLER_SESSION_CAPABILITY_HEADER]: `${headers[identity.CALLER_SESSION_CAPABILITY_HEADER]}x` },
    ]) {
      const reply = await h.request("GET", `/api/work-items/${s.sharedTodo}`, { bearer: true, headers: bad });
      expect(reply.status).toBe(403);
    }
    // And without the gateway's own token the auth gate answers before any of this.
    expect((await h.request("GET", `/api/work-items/${s.sharedTodo}`, { headers })).status).toBe(401);
  });

  it("stops answering the moment its person is no longer a member", async () => {
    const dana = await h.join("dana@example.test", "collaborator", "ops", "Dana");
    const id = heldSession(dana, "danas-planner");
    expect((await as(id, "GET", `/api/work-items/${s.sharedTodo}`)).status).toBe(200);
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(dana.userId);
    const refused = await as(id, "GET", `/api/work-items/${s.sharedTodo}`);
    expect(refused.status).toBe(403);
  });
});

/** The list, written out: a tool or a route added to the table is a change to this file, which is where somebody decides it. */
const EXPECTED_TOOLS = [
  "held_check", "list_work_items", "search_work_items", "get_work_item", "get_work_item_tree", "list_work_item_comments", "list_work_item_attachments",
  "create_work_item", "edit_work_item", "update_work_item", "comment_work_item", "assign_work_item", "dispatch_work_item", "delegate_task",
  "spawn_session", "send_to_session", "read_session", "list_sessions", "stop_session", "calendar",
  "list_notes", "read_note", "create_note", "update_note",
];
const EXPECTED_CALENDAR_OPS = ["read", "set_todo", "busy", "time_off", "override", "work_block", "skip", "run", "replan_from_now"];
const EXPECTED_ROUTES = [
  "list_work_items GET /api/work-items", "search_work_items GET /api/search/work-items", "get_work_item GET /api/work-items/:id", "edit_work_item GET /api/work-items/:id",
  "get_work_item_tree GET /api/work-items/:id/tree", "list_work_item_comments GET /api/work-items/:id/comments", "list_work_item_attachments GET /api/work-items/:id/attachments",
  "create_work_item POST /api/work-items", "edit_work_item PATCH /api/work-items/:id", "update_work_item POST /api/work-items/:id/status",
  "comment_work_item POST /api/work-items/:id/comments", "assign_work_item POST /api/work-items/:id/assign", "dispatch_work_item POST /api/work-items/:id/dispatch",
  "delegate_task POST /api/delegations", "spawn_session POST /api/sessions", "send_to_session POST /api/sessions/:id/message", "read_session GET /api/sessions/:id",
  "list_sessions GET /api/sessions/:id/children", "list_sessions GET /api/sessions", "stop_session POST /api/sessions/:id/stop",
  "list_notes GET /api/notes", "read_note GET /api/notes/read", "create_note POST /api/notes", "update_note PUT /api/notes",
  "calendar GET /api/calendar", "calendar GET /api/work-items/:id/schedule", "calendar PATCH /api/work-items/:id/schedule",
  "calendar POST /api/calendar/busy", "calendar PATCH /api/calendar/busy/:id", "calendar DELETE /api/calendar/busy/:id", "calendar POST /api/calendar/time-off",
  "calendar PUT /api/calendar/overrides/:date", "calendar DELETE /api/calendar/overrides/:date", "calendar POST /api/calendar/day-load/:date/defer",
  "calendar POST /api/calendar/blocks", "calendar PATCH /api/calendar/blocks/:id", "calendar DELETE /api/calendar/blocks/:id",
  "calendar POST /api/calendar/occurrences/:todoId/skip", "calendar POST /api/calendar/runs", "calendar POST /api/calendar/replan-from-now",
  "calendar_run_context POST /api/calendar/run-turn/context", "calendar_run_submit POST /api/calendar/run-turn/submit",
  "* POST /api/internal/held/tools-served",
];

describe("every tool of the full belt", () => {
  it("is on the written list or closed: nothing is offered, recorded or served that this file does not name", () => {
    expect([...Object.keys(tools.HELD_CHAT_FIELDS), "held_check"].sort()).toEqual([...EXPECTED_TOOLS].sort());
    expect([...tools.HELD_CALENDAR_OPS]).toEqual(EXPECTED_CALENDAR_OPS);
    expect(router.HELD_ROUTES.map((row) => `${row.tool} ${row.method} ${row.pattern}`)).toEqual(EXPECTED_ROUTES);
  });

  it("is offered to a held session only when it is on the list, and the list is what the gateway has recorded", async () => {
    const { buildTools } = await import("../../mcp/server.js");
    const belt = buildTools({ notesEnabled: true, calendarEnabled: true });
    const beltNames = belt.map((tool) => tool.name);
    const offered = tools.buildHeldChatTools();
    const offeredNames = offered.map((tool) => tool.name);
    const listed = Object.keys(tools.HELD_CHAT_FIELDS);
    // Every tool the belt has has a verdict here: on the list, or closed by not being on it.
    for (const name of beltNames) expect(offeredNames.includes(name), name).toBe(listed.includes(name));
    expect([...offeredNames].sort()).toEqual(["held_check", ...listed].sort());
    expect(listed.filter((name) => !beltNames.includes(name))).toEqual([]);
    expect(beltNames).not.toContain("held_check");
    // The list the gateway records for a new session is the one it offers.
    expect(standing.holdDecision(h.db, `user:${cleo.userId}`, "held-chat")).toMatchObject({ kind: "held" });
    expect(((standing.holdDecision(h.db, `user:${cleo.userId}`, "held-chat") as { grant: { tools: string[] } }).grant.tools).sort()).toEqual([...offeredNames].sort());
    // A field the belt's tool does not have is not offered, and nothing else is accepted.
    for (const tool of offered.filter((one) => one.name !== "held_check")) {
      const original = belt.find((one) => one.name === tool.name)!;
      expect(Object.keys(tool.inputSchema.properties).filter((name) => !(name in original.inputSchema.properties)), tool.name).toEqual([]);
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
      expect(Object.keys(tool.inputSchema.properties).filter((name) => !tools.HELD_CHAT_FIELDS[tool.name]!.includes(name)), tool.name).toEqual([]);
    }
  });

  it("is served only by a route of the table: every tool on the list has one, and no route is for a tool that is off it", async () => {
    const listed = new Set([...Object.keys(tools.HELD_CHAT_FIELDS), "held_check"]);
    const rows = router.HELD_ROUTES.map((row) => row.tool);
    expect(rows.filter((tool) => ![...listed, "*", "calendar_run_context", "calendar_run_submit"].includes(tool))).toEqual([]);
    expect(Object.keys(tools.HELD_CHAT_FIELDS).filter((name) => !rows.includes(name))).toEqual([]);
    // The tools that were left out are not served by any route, by name.
    const { buildTools } = await import("../../mcp/server.js");
    for (const tool of buildTools({ notesEnabled: true, calendarEnabled: true }).map((one) => one.name).filter((name) => !listed.has(name))) {
      expect(rows, tool).not.toContain(tool);
    }
  });

  it("offers only the calendar's ops that are its person's: no rule, setting or Google account, and no op of the full tool that is not named", () => {
    const calendar = tools.buildHeldChatTools().find((tool) => tool.name === "calendar")!;
    const ops = (calendar.inputSchema.properties.op as { enum: string[] }).enum;
    expect(ops).toEqual([...tools.HELD_CALENDAR_OPS]);
    expect(ops.filter((op) => /rule|setting|google|connect|board|confirm|move/i.test(op))).toEqual([]);
  });
});

describe("what it may do, row by row", () => {
  /** A Todo on the member's own personal board, made by the member's hand. */
  async function ownTodo(title = "Plan the week"): Promise<string> {
    const made = await member(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title });
    expect(made.status).toBe(201);
    return made.body.workItem.id as string;
  }
  const createdBy = (id: string) => (h.db.prepare("SELECT created_by, source_ref, assignee FROM work_items WHERE id = ?").get(id) as { created_by: string; source_ref: string; assignee: string | null });
  const autoStart = (id: string): unknown => h.db.prepare("SELECT auto_start FROM work_item_auto_start WHERE work_item_id = ?").pluck().get(id);

  it("lists and searches every board its person is on, by their rules, and no other", async () => {
    const id = heldSession(cleo, PLANNER);
    const mine = await ownTodo("Plan the week list");
    const listed = await as(id, "GET", "/api/work-items?limit=200");
    expect(listed.status).toBe(200);
    const ids = (listed.body.workItems as Array<{ id: string }>).map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([mine, s.sharedTodo]));
    for (const hidden of [s.opTodo, s.otherTodo, s.hiringTodo]) expect(ids).not.toContain(hidden);
    // A board it is not on, named: nothing, as a member naming it gets nothing.
    const named = await as(id, "GET", `/api/work-items?department=${s.opBoard}&limit=50`);
    expect(named.body.workItems).toEqual([]);
    const found = await as(id, "GET", "/api/search/work-items?text=Shared&limit=20");
    expect((found.body.workItems as Array<{ id: string }>).map((item) => item.id)).toContain(s.sharedTodo);
    const secret = await as(id, "GET", `/api/search/work-items?text=${encodeURIComponent("Heron-merger-plan")}&limit=20`);
    expect(secret.body.workItems).toEqual([]);
    const sameForMember = await member(cleo, "GET", `/api/member/boards/ops/todos?limit=100`);
    expect(sameForMember.status).toBe(200);
  });

  it("opens a Todo, its tree, comments and attachment names as the member's own route does, with no session, cost or outside name", async () => {
    const id = heldSession(cleo, PLANNER);
    const mine = await ownTodo("Open me");
    // Something that is not the member's: a session linked to it, and a comment from the company's employee on it.
    const outside = registry.createSession({ engine: "claude", source: "web", sourceRef: `outside:${Math.random()}`, employee: "alice" } as never).id;
    store.linkSession(mine, outside, "alice", "execute", { via: "dispatch" } as never);
    await member(cleo, "POST", `/api/member/todos/${mine}/comments`, { body: "a word from the member" });
    for (const [heldUrl, memberUrl, pick] of [
      [`/api/work-items/${mine}`, `/api/member/todos/${mine}`, ({ employeeWork: _work, ...rest }: any) => rest],
      [`/api/work-items/${mine}/tree`, `/api/member/todos/${mine}/tree`, (b: any) => b],
      [`/api/work-items/${mine}/comments`, `/api/member/todos/${mine}/comments`, (b: any) => ({ ...b, limit: undefined, offset: undefined })],
      [`/api/work-items/${mine}/attachments`, `/api/member/todos/${mine}/attachments`, (b: any) => b],
    ] as const) {
      const theirs = await as(id, "GET", heldUrl);
      const ours = await member(cleo, "GET", memberUrl);
      expect(theirs.status, heldUrl).toBe(200);
      // The held read carries the private-board notice a session is told (the member's own page shows it in the app instead).
      const { privateNotice: _notice, ...theirsBody } = theirs.body;
      expect(pick(theirsBody), heldUrl).toEqual(pick(ours.body));
      expect(theirs.text, heldUrl).not.toContain(outside);
      expect(theirs.text, heldUrl).not.toMatch(/"(costUsd|cost|sessionId|sessions|transcript)"/);
    }
    // One it may not read is one that does not exist, whatever is asked of it.
    for (const hidden of [s.opTodo, s.otherTodo, s.hiringTodo, "wi_0000000000000000"]) {
      for (const suffix of ["", "/tree", "/comments", "/attachments"]) {
        const reply = await as(id, "GET", `/api/work-items/${hidden}${suffix}`);
        expect([hidden, suffix, reply.status]).toEqual([hidden, suffix, 404]);
      }
    }
  });

  it("makes a Todo on the personal board, or on a shared one where its person may, recorded as the member's own, with nothing set off", async () => {
    const id = heldSession(cleo, PLANNER);
    const personal = await as(id, "POST", "/api/work-items", { title: "From the agent" });
    expect(personal.status).toBe(201);
    const row = createdBy(personal.body.workItem.id);
    expect(row.created_by).toBe(`user:${cleo.userId}`);
    expect(row.source_ref).toContain(id);
    expect(row.assignee).toBeNull();
    expect(autoStart(personal.body.workItem.id)).toBe(0);
    const shared = await as(id, "POST", "/api/work-items", { title: "From the agent, shared", department: "ops" });
    expect(shared.status).toBe(201);
    expect(createdBy(shared.body.workItem.id)).toMatchObject({ created_by: `user:${cleo.userId}`, assignee: null });
    expect(autoStart(shared.body.workItem.id)).toBe(0);
    // Where its person may not: a board that is another's, and one where they only read.
    for (const department of [s.opBoard, s.otherBoard, s.hiringBoard]) {
      const refused = await as(id, "POST", "/api/work-items", { title: "No", department });
      expect([department, refused.status]).toEqual([department, 403]);
    }
    const mel = heldSession(s.member, "mels-planner");
    const viewer = await as(mel, "POST", "/api/work-items", { title: "A viewer's agent", department: "ops" });
    expect(viewer.status).toBe(403);
    const { count } = h.db.prepare("SELECT COUNT(*) AS count FROM work_items WHERE title = 'A viewer''s employee'").get() as { count: number };
    expect(count).toBe(0);
    // It can name nobody to do it, and no field it was not offered.
    for (const extra of [{ assignee: "alice" }, { autoStart: true }, { department: "ops", labels: ["x"] }, { createdBy: "operator" }]) {
      const refused = await as(id, "POST", "/api/work-items", { title: "Extra", ...extra });
      expect([JSON.stringify(extra), refused.status]).toEqual([JSON.stringify(extra), 400]);
    }
  });

  it("comments where its person may comment, recorded as the member's, with the session that wrote it kept beside", async () => {
    const id = heldSession(cleo, PLANNER);
    const wrote = await as(id, "POST", `/api/work-items/${s.sharedTodo}/comments`, { body: "A word from the agent" });
    expect(wrote.status).toBe(201);
    const row = h.db.prepare("SELECT c.author, c.author_kind, m.session_id FROM work_item_comments c LEFT JOIN work_item_comment_meta m ON m.comment_id = c.id WHERE c.body = ?").get("A word from the agent") as { author: string; author_kind: string; session_id: string };
    expect(row).toEqual({ author: `user:${cleo.userId}`, author_kind: "system", session_id: id });
    // The member's own page shows it as theirs, not the employee's session.
    const page = await member(cleo, "GET", `/api/member/todos/${s.sharedTodo}/comments`);
    expect(JSON.stringify(page.body)).not.toContain(id);
    // Where its person only reads, it does not comment; nor where it cannot see.
    const mel = heldSession(s.member, "mels-planner");
    expect((await as(mel, "POST", `/api/work-items/${s.sharedTodo}/comments`, { body: "A viewer's word" })).status).toBe(403);
    for (const hidden of [s.opTodo, s.hiringTodo]) expect((await as(id, "POST", `/api/work-items/${hidden}/comments`, { body: "No" })).status).toBe(404);
  });

  it("edits title, text, priority and times of a Todo it made or holds, in a tree its person may edit, and of no other", async () => {
    const id = heldSession(cleo, PLANNER);
    // One it made itself: its person's own hand's Todos are theirs, and are not for it to rename (personal-department-held-writes.test.ts).
    const mine = (await as(id, "POST", "/api/work-items", { title: "Edit me" })).body.workItem.id as string;
    const version = (await as(id, "GET", `/api/work-items/${mine}`)).body.workItem.version as number;
    const edited = await as(id, "PATCH", `/api/work-items/${mine}`, { title: "Edited by the agent", priority: 2, dueAt: "2030-01-02T10:00:00.000Z", expectedVersion: version });
    expect(edited.status).toBe(200);
    expect(store.getWorkItem(mine)!.title).toBe("Edited by the agent");
    const events = h.db.prepare("SELECT actor FROM work_item_events WHERE work_item_id = ? AND kind <> 'created'").pluck().all(mine);
    expect(events.length).toBeGreaterThan(0);
    expect([...new Set(events)]).toEqual([`user:${cleo.userId}`]);
    // A tree the operator made is the operator's: its person comments on it, and so does the employee.
    const theirs = await as(id, "PATCH", `/api/work-items/${s.sharedTodo}`, { title: "No", expectedVersion: store.getWorkItem(s.sharedTodo)!.version });
    expect(theirs.status).toBe(403);
    expect(store.getWorkItem(s.sharedTodo)!.title).toBe("Shared roadmap");
    // No field it was not offered, and none without the version it read.
    expect((await as(id, "PATCH", `/api/work-items/${mine}`, { assignee: "alice", expectedVersion: version + 1 })).status).toBe(400);
    expect((await as(id, "PATCH", `/api/work-items/${mine}`, { title: "No version" })).status).toBe(428);
  });

  it("moves the status of a Todo it holds on the personal board, and of nothing else", async () => {
    const id = heldSession(cleo, PLANNER);
    const mine = await ownTodo("Hold me");
    // It holds a Todo that is given to it, and no other.
    expect((await as(id, "POST", `/api/work-items/${mine}/status`, { status: "executing" })).status).toBe(403);
    expect((await member(cleo, "POST", `/api/member/todos/${mine}/assign`, { assignee: PLANNER })).status).toBe(200);
    for (const status of ["executing", "backlog", "executing", "blocked", "executing", "in_review"]) {
      // A move into blocked rests on a comment of the mover's own that tags who it waits on: the refusal says whom.
      if (status === "blocked") {
        const bare = await as(id, "POST", `/api/work-items/${mine}/status`, { status, blockKind: "needs_input" });
        expect(bare.status).toBe(400);
        expect((await as(id, "POST", `/api/work-items/${mine}/comments`, { body: "Waiting" })).status).toBe(201);
        const tag = /@[A-Za-z0-9_]+/.exec((await as(id, "POST", `/api/work-items/${mine}/status`, { status, blockKind: "needs_input" })).body.error as string)![0];
        expect((await as(id, "POST", `/api/work-items/${mine}/comments`, { body: `Waiting on ${tag}` })).status).toBe(201);
      }
      const moved = await as(id, "POST", `/api/work-items/${mine}/status`, { status, ...(status === "blocked" ? { blockKind: "needs_input" } : {}) });
      expect([status, moved.status]).toEqual([status, 200]);
    }
    expect((await as(id, "POST", `/api/work-items/${mine}/status`, { status: "done" })).status).toBe(403);
    // A sub-Todo below the one it holds may be closed by it.
    const sub = await as(id, "POST", "/api/work-items", { title: "Below", parentId: mine });
    expect(sub.status).toBe(201);
    expect((await as(id, "POST", `/api/work-items/${sub.body.workItem.id}/status`, { status: "done" })).status).toBe(200);
    // Not on a shared board, not on another's, and the actor is the member's.
    expect((await as(id, "POST", `/api/work-items/${s.sharedTodo}/status`, { status: "executing" })).status).toBe(403);
    expect((await as(id, "POST", `/api/work-items/${s.opTodo}/status`, { status: "executing" })).status).toBe(404);
    const actors = h.db.prepare("SELECT DISTINCT actor FROM work_item_events WHERE work_item_id = ? AND kind <> 'created'").pluck().all(mine);
    expect(actors.every((actor) => actor === `user:${cleo.userId}`)).toBe(true);
  });

  it("assigns, starts and delegates on the personal board, to its own department, and nowhere else", async () => {
    const id = heldSession(cleo, PLANNER);
    const mine = await ownTodo("Give me away");
    const given = await as(id, "POST", `/api/work-items/${mine}/assign`, { assignee: SCRIBE });
    expect(given.status).toBe(200);
    expect(store.getWorkItem(mine)!.assignee).toBe(SCRIBE);
    // The company's employees, an owner's and another member's are not its to give work to.
    for (const outsider of [s.outsider, s.planner, s.sams, s.members, "nobody-at-all"]) {
      const refused = await as(id, "POST", `/api/work-items/${mine}/assign`, { assignee: outsider });
      expect([outsider, refused.status]).toEqual([outsider, 403]);
    }
    expect(store.getWorkItem(mine)!.assignee).toBe(SCRIBE);
    // A shared Todo stays unassigned, and so does one of another's.
    for (const todo of [s.sharedTodo, s.opTodo]) {
      const refused = await as(id, "POST", `/api/work-items/${todo}/assign`, { assignee: SCRIBE });
      expect([todo, [403, 404].includes(refused.status)]).toEqual([todo, true]);
      expect(store.getWorkItem(todo)!.assignee).not.toBe(SCRIBE);
    }
    // Start: its own employee on the personal board; a later start is not offered.
    expect((await as(id, "POST", `/api/work-items/${mine}/dispatch`, { at: "2030-01-01T00:00:00.000Z" })).status).toBe(403);
    expect((await as(id, "POST", `/api/work-items/${s.sharedTodo}/dispatch`, {})).status).toBe(403);
    const started = await as(id, "POST", `/api/work-items/${mine}/dispatch`, {});
    expect([200, 201]).toContain(started.status);
    const worker = registry.getSession(started.body.sessionId)!;
    expect(worker.employee).toBe(SCRIBE);
    expect((await import("../../sessions/held/held-sessions.js")).getHold(worker.id)).toMatchObject({ person: `user:${cleo.userId}` });
    // Delegate: tracked work for its own employee, a Todo of the personal board; for any other it is refused.
    const delegated = await as(id, "POST", "/api/delegations", { task: "Look into it", employee: SCRIBE });
    expect(delegated.status).toBe(201);
    expect(store.getWorkItem(delegated.body.workItemId)).toMatchObject({ assignee: SCRIBE, department: cleoBoard, createdBy: `user:${cleo.userId}` });
    for (const outsider of [s.outsider, s.planner, s.sams, s.members]) {
      const refused = await as(id, "POST", "/api/delegations", { task: "Look into it", employee: outsider });
      expect([outsider, refused.status]).toEqual([outsider, 403]);
    }
    expect((await as(id, "POST", "/api/delegations", { task: "Look into it", employee: SCRIBE, workItemId: s.sharedTodo })).status).toBe(403);
  });

  it("starts, writes in, reads, lists and stops chats with its own department, and none other", async () => {
    const id = heldSession(cleo, PLANNER);
    const opened = await as(id, "POST", "/api/sessions", { prompt: "Hello", employee: SCRIBE });
    expect(opened.status).toBe(201);
    const chat = opened.body.id as string;
    expect((await import("../../sessions/held/held-sessions.js")).getHold(chat)).toMatchObject({ person: `user:${cleo.userId}` });
    expect((await as(id, "POST", `/api/sessions/${chat}/message`, { message: "Another word" })).status).toBe(200);
    const read = await as(id, "GET", `/api/sessions/${chat}?last=5`);
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).toContain("Another word");
    expect(read.text).not.toMatch(/"(costUsd|cost|transportMeta|claudeConfigDir|engineSessionId)"/);
    const children = await as(id, "GET", `/api/sessions/${id}/children`);
    expect((children.body as Array<{ id: string }>).map((one) => one.id)).toContain(chat);
    const stopped = await as(id, "POST", `/api/sessions/${chat}/stop`, {});
    expect(stopped.status).toBe(200);
    // A company employee's, an owner's, a member's own chat and one nobody made do not exist for it.
    const outside = registry.createSession({ engine: "claude", source: "web", sourceRef: `outside:${Math.random()}`, employee: s.outsider } as never).id;
    for (const target of [outside, s.opChat, s.otherChat, "00000000-0000-4000-8000-000000000000"]) {
      expect([target, (await as(id, "GET", `/api/sessions/${target}`)).status]).toEqual([target, 404]);
      expect([target, (await as(id, "POST", `/api/sessions/${target}/message`, { message: "Hi" })).status]).toEqual([target, 404]);
      expect([target, (await as(id, "POST", `/api/sessions/${target}/stop`, {})).status]).toEqual([target, 404]);
    }
    for (const employee of [s.outsider, s.planner, s.sams, s.members]) {
      const refused = await as(id, "POST", "/api/sessions", { prompt: "Hello", employee });
      expect([employee, refused.status]).toEqual([employee, 403]);
    }
    // Not for itself, and no model, engine or other field it was not offered.
    expect((await as(id, "POST", "/api/sessions", { prompt: "Hello" })).status).toBe(403);
    expect((await as(id, "POST", "/api/sessions", { prompt: "Hello", employee: SCRIBE, engine: "codex", model: "opus" })).status).toBe(400);
  });
});

describe("its calendar", () => {
  it("tells it of the repeat behind a Todo only while its person holds the board the repeat is on", async () => {
    const { upsertGrant, removeGrant } = await import("../board-members.js");
    const id = heldSession(cleo, PLANNER);
    const grant = (department: string) => upsertGrant(h.db, { userId: cleo.userId, department, role: "collaborator", grantedBy: s.op.slot });
    const told = (body: { seriesId: unknown; repeat: unknown }) => ({ seriesId: body.seriesId, repeat: body.repeat });
    /** What the assistant and its person are each told, on a read and on a write. */
    const both = async (todo: string, estimateMin: number) => {
      const read = await as(id, "GET", `/api/work-items/${todo}/schedule`);
      const own = await member(cleo, "GET", `/api/member/todos/${todo}/schedule`);
      const set = await as(id, "PATCH", `/api/work-items/${todo}/schedule`, { expectedVersion: read.body.version, estimateMin });
      const ownSet = await member(cleo, "PATCH", `/api/member/todos/${todo}/schedule`, { expectedVersion: set.body.version, estimateMin });
      for (const reply of [read, own, set, ownSet]) expect(reply.status, reply.text).toBe(200);
      return { assistant: [told(read.body), told(set.body)], person: [told(own.body), told(ownSet.body)] };
    };
    let series: string;
    let todo: string;
    // Its person holds `ops` from the start; `design` is lent for this case alone, and taken back however it ends.
    grant("design");
    try {
      const made = await member(cleo, "POST", "/api/calendar/series", {
        board: "design", template: { title: "Weekly-review" }, rule: { freq: "daily", interval: 1 }, kind: "skippable", leadMin: 0,
      });
      expect(made.status, made.text).toBe(201);
      series = made.body.series.id as string;
      todo = h.db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ?").pluck().get(series) as string;
      // The one Todo goes to a board its person keeps: it stays theirs to read, whatever becomes of the repeat's board.
      const moved = await world.asOwner(h, s.op, "PATCH", `/api/work-items/${todo}`, { department: "ops", expectedVersion: store.getWorkItem(todo)!.version });
      expect(moved.status, moved.text).toBe(200);

      const held = await both(todo, 30);
      expect(held.assistant).toEqual(held.person);
      expect(held.person[0]).toMatchObject({ seriesId: series, repeat: { title: "Weekly-review" } });
    } finally {
      removeGrant(h.db, cleo.userId, "design");
    }

    const lost = await both(todo, 45);
    expect(lost.assistant).toEqual(lost.person);
    expect(lost.person).toEqual([{ seriesId: null, repeat: null }, { seriesId: null, repeat: null }]);
  });

  it("is its person's only: it reads and places work there, and the operator's and another member's do not exist for it", async () => {
    const id = heldSession(cleo, PLANNER);
    const read = await as(id, "GET", "/api/calendar?from=2031-03-03&to=2031-03-10");
    expect(read.status).toBe(200);
    for (const owner of ["@operator", `user:${s.member.userId}`, s.other.slot]) {
      const asked = await as(id, "GET", `/api/calendar?from=2031-03-03&to=2031-03-10&owner=${encodeURIComponent(owner)}`);
      expect([owner, asked.status, asked.text.slice(0, 120)]).toEqual([owner, expect.any(Number), expect.any(String)]);
      expect([403, 404], `${owner} ${asked.text}`).toContain(asked.status);
      expect(asked.text, owner).not.toContain("Heron-merger-plan");
    }
    // Work placed and time taken: written for its person, by the employee, and the member's own view shows both.
    const mine = (await member(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title: "Place me" })).body.workItem.id as string;
    const version = (await as(id, "GET", `/api/work-items/${mine}/schedule`)).body.version as number;
    const placed = await as(id, "PATCH", `/api/work-items/${mine}/schedule`, { expectedVersion: version, autoSchedule: true, estimateMin: 60 });
    expect(placed.status).toBe(200);
    expect((await member(cleo, "GET", `/api/member/todos/${mine}/schedule`)).body.estimateMin).toBe(60);
    const off = await as(id, "POST", "/api/calendar/time-off", { from: "2031-03-03", to: "2031-03-03", reason: "test" });
    expect([200, 201], off.text).toContain(off.status);
    const busy = await as(id, "POST", "/api/calendar/busy", { start: "2031-03-05T10:00:00.000Z", end: "2031-03-05T11:00:00.000Z", title: "Dentist" });
    expect([200, 201], busy.text).toContain(busy.status);
    // Where it is not its person's: the other member's Todo is not on this calendar to place.
    const foreign = await as(id, "PATCH", `/api/work-items/${s.otherTodo}/schedule`, { expectedVersion: 1, autoSchedule: true, estimateMin: 60 });
    expect([403, 404]).toContain(foreign.status);
  });

  it("has no rule, setting, Google account or move off a private board", async () => {
    const id = heldSession(cleo, PLANNER);
    for (const [method, route] of [
      ["GET", "/api/calendar/rules"], ["PUT", "/api/calendar/rules"], ["PATCH", "/api/calendar/settings"], ["GET", "/api/calendar/settings"],
      ["POST", "/api/calendar/google/connect"], ["GET", "/api/calendar/google"], ["DELETE", "/api/calendar/google/connections/x1"],
      ["PATCH", "/api/calendar/operator-account"], ["POST", "/api/calendar/series"], ["GET", "/api/calendar/series"],
    ] as const) {
      const reply = await as(id, method, route, method === "GET" ? undefined : {});
      expect([method, route, reply.status, reply.body?.error]).toEqual([method, route, 404, NOT_THERE]);
    }
  });

  it("has no way to confirm a move of work off a private board: the repeating-Todo routes that take one are not its own", async () => {
    const id = heldSession(cleo, PLANNER);
    const made = await member(cleo, "POST", "/api/calendar/series", {
      board: cleoBoard, template: { title: "Private repeat" }, rule: { freq: "daily", interval: 1 }, kind: "skippable", leadMin: 0,
    });
    expect(made.status, made.text).toBe(201);
    const series = made.body.series.id as string;
    // The move a calendar route guards is a series' change of board: asked with every confirmation it knows, it is not there.
    for (const body of [{ board: "ops" }, { board: "ops", confirmBoardMove: true }, { board: "ops", confirm: true }]) {
      const moved = await as(id, "PATCH", `/api/calendar/series/${series}`, body);
      expect([JSON.stringify(body), moved.status, moved.body?.error]).toEqual([JSON.stringify(body), 404, NOT_THERE]);
    }
    expect((await member(cleo, "GET", "/api/calendar/series")).body.series.find((one: { id: string }) => one.id === series).board).toBe(cleoBoard);
    // And the Todo itself, asked to leave on its schedule or on an edit, stays where it is.
    const todo = (await as(id, "POST", "/api/work-items", { title: "Private plan" })).body.workItem.id as string;
    const version = (await as(id, "GET", `/api/work-items/${todo}/schedule`)).body.version as number;
    expect((await as(id, "PATCH", `/api/work-items/${todo}/schedule`, { expectedVersion: version, department: "ops", confirmBoardMove: true })).status).toBe(400);
    expect((await as(id, "PATCH", `/api/work-items/${todo}`, { department: "ops", expectedVersion: store.getWorkItem(todo)!.version })).status).toBe(400);
    expect(store.getWorkItem(todo)!.department).toBe(cleoBoard);
  });
});

describe("its calendar, asked by a Todo's id", () => {
  type Reply = Awaited<ReturnType<typeof as>>;
  const answer = (reply: Reply) => [reply.status, reply.text];

  /** A Todo of an owner's, with scheduling fields there to be given away. */
  async function estimated(who: typeof s.op, todo: string): Promise<string> {
    const version = (await world.asOwner(h, who, "GET", `/api/work-items/${todo}/schedule`)).body.version as number;
    const set = await world.asOwner(h, who, "PATCH", `/api/work-items/${todo}/schedule`, { expectedVersion: version, estimateMin: 90 });
    expect(set.status, set.text).toBe(200);
    return todo;
  }
  const unknownLike = (todo: string): string => `${todo.slice(0, todo.lastIndexOf("-"))}-999999`;

  /** Every way a held session names a Todo on its calendar, each with what that Todo is asked. */
  const asked = (id: string, todo: string) => [
    as(id, "GET", `/api/work-items/${todo}/schedule`),
    as(id, "PATCH", `/api/work-items/${todo}/schedule`, { expectedVersion: 1, estimateMin: 30 }),
    as(id, "PATCH", `/api/work-items/${todo}/schedule`, { expectedVersion: 999, estimateMin: 30 }),
    as(id, "PATCH", `/api/work-items/${todo}/schedule`, {}),
    as(id, "POST", "/api/calendar/blocks", { todoId: todo, start: "2031-04-01T09:00:00.000Z", end: "2031-04-01T10:00:00.000Z" }),
    as(id, "POST", `/api/calendar/occurrences/${todo}/skip`, {}),
  ];

  it("judges a Todo by its person's access, on reads and writes alike", async () => {
    const id = heldSession(cleo, PLANNER);
    const elsewhere = (await world.asOwner(h, s.op, "POST", "/api/work-items", { title: "Elsewhere-secret", department: "design" })).body.workItem.id as string;
    for (const [who, todo] of [[s.op, s.opTodo], [s.other, s.hiringTodo], [s.op, elsewhere]] as const) {
      await estimated(who, todo);
      const before = store.getWorkItem(todo)!.version;
      const theirs = await Promise.all(asked(id, todo));
      const nothing = await Promise.all(asked(id, unknownLike(todo)));
      expect(theirs.map(answer), todo).toEqual(nothing.map(answer));
      expect(theirs.map((reply) => reply.status), todo).toEqual(theirs.map(() => 404));
      expect(store.getWorkItem(todo)!.version, todo).toBe(before);
    }
  });

  it("answers for its person's own Todos as before", async () => {
    const id = heldSession(cleo, PLANNER);
    const mine = (await member(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title: "Still mine" })).body.workItem.id as string;
    for (const todo of [mine, s.sharedTodo]) {
      const read = await as(id, "GET", `/api/work-items/${todo}/schedule`);
      expect(read.status, read.text).toBe(200);
    }
    const version = (await as(id, "GET", `/api/work-items/${mine}/schedule`)).body.version as number;
    const set = await as(id, "PATCH", `/api/work-items/${mine}/schedule`, { expectedVersion: version, estimateMin: 45 });
    expect(set.status, set.text).toBe(200);
    const placed = await as(id, "POST", "/api/calendar/blocks", { todoId: mine, start: "2031-04-02T09:00:00.000Z", end: "2031-04-02T10:00:00.000Z" });
    expect(placed.status, placed.text).toBe(201);
    expect((await as(id, "GET", "/api/calendar?from=2031-04-01&to=2031-04-08")).text).toContain("Still mine");
  });

  it("follows a board grant that has since been taken back", async () => {
    const { upsertGrant, removeGrant } = await import("../board-members.js");
    const id = heldSession(cleo, PLANNER);
    upsertGrant(h.db, { userId: cleo.userId, department: "design", role: "collaborator", grantedBy: s.op.slot });
    let lost: string; let block: string; let occurrence: string;
    try {
      lost = (await member(cleo, "POST", "/api/member/boards/design/todos", { title: "Lost-board-work" })).body.workItem.id as string;
      const version = (await member(cleo, "GET", `/api/member/todos/${lost}/schedule`)).body.version as number;
      expect((await member(cleo, "PATCH", `/api/member/todos/${lost}/schedule`, { expectedVersion: version, estimateMin: 60 })).status).toBe(200);
      // Filed by another, so that nothing but the board grant opens it: a creator keeps the roots they filed.
      h.db.prepare("UPDATE work_items SET created_by = ? WHERE id = ?").run(s.op.slot, lost);
      const placed = await member(cleo, "POST", "/api/calendar/blocks", { todoId: lost, start: "2031-05-05T09:00:00.000Z", end: "2031-05-05T10:00:00.000Z" });
      expect(placed.status, placed.text).toBe(201);
      block = placed.body.block.id as string;
      const made = await member(cleo, "POST", "/api/calendar/series", {
        board: "design", template: { title: "Lost-board-repeat" }, rule: { freq: "daily", interval: 1 }, kind: "skippable", leadMin: 0,
      });
      expect(made.status, made.text).toBe(201);
      occurrence = h.db.prepare("SELECT id FROM work_items WHERE title = 'Lost-board-repeat'").pluck().get() as string;
      h.db.prepare("UPDATE work_items SET created_by = ? WHERE id = ?").run(s.op.slot, occurrence);
      expect((await as(id, "GET", `/api/work-items/${lost}/schedule`)).status).toBe(200);
    } finally {
      removeGrant(h.db, cleo.userId, "design");
    }

    const calendar = await as(id, "GET", "/api/calendar?from=2031-05-01&to=2031-05-10");
    expect(calendar.status).toBe(200);
    expect(calendar.text).not.toContain("Lost-board-work");
    expect(calendar.text).not.toContain(lost);
    expect((calendar.body.blocks as Array<{ id: string }>).map((one) => one.id)).toContain(block);
    // Block for block and warning for warning what its person's own calendar shows them.
    const own = await member(cleo, "GET", "/api/calendar?from=2031-05-01&to=2031-05-10");
    for (const part of ["blocks", "atRisk", "unscheduled", "deadlines", "overdue"]) expect(calendar.body[part], part).toEqual(own.body[part]);
    for (const todo of [lost, occurrence]) {
      const theirs = await Promise.all(asked(id, todo));
      const nothing = await Promise.all(asked(id, unknownLike(todo)));
      expect(theirs.map(answer), todo).toEqual(nothing.map(answer));
    }
    for (const [method, body] of [["PATCH", { doneMin: 30 }], ["PATCH", { pinned: false }], ["DELETE", undefined]] as const) {
      const theirs = await as(id, method, `/api/calendar/blocks/${block}`, body);
      const nothing = await as(id, method, "/api/calendar/blocks/no-such-block", body);
      expect(answer(theirs), method).toEqual(answer(nothing));
      expect(theirs.status, method).toBe(404);
    }
  });
});
