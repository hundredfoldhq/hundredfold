import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-reach-"));

// An app may list the roster; what matters here is what the list holds.
/**
 * The ways in to a person's own employee other than the routes of T105's table: cron and connectors, the paths that carry
 * its persona, a reply to its comment, a chat of one that has since gone, a message to its chat, and what Dispatch makes of a
 * session it already has. Each is judged by the same reach rule, and each is tested with the outside employee beside it.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../calendar/privacy/personal-employees.js");
let stopRouting: () => void;

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  await w.makePersonalEmployee(h, s.opBoard, "@operator", "scribe");
  await w.reloadOrg(h);
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../calendar/privacy/personal-employees.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 120_000);
afterAll(async () => { stopRouting?.(); await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const sam = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const tool = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });
async function chat(employee: string | null, by?: "op" | "other"): Promise<string> {
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  // The chat of whoever it acts for, with that person behind it: a chat a person opens has them behind it from its first moment.
  const people = by === "other" ? [s.other.slot] : by === "op" ? ["@operator"] : undefined;
  const id = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee, ...(people ? { people } : {}) } as never).id;
  if (by) recordRequester(h.db, id, { person: by === "op" ? "@operator" : s.other.slot, source: "started", scopeBoard: null });
  return id;
}
const deliveries = (sessionId: string): string[] =>
  h.db.prepare("SELECT delivery_kind FROM callback_deliveries WHERE target_session_id = ?").pluck().all(sessionId) as string[];
const employeeFile = (department: string, name: string): string => path.join(process.env.HUNDREDFOLD_HOME!, "org", department, `${name}.yaml`);
const readsTodo = async (sessionId: string, todo: string): Promise<number> => (await tool(sessionId, "GET", `/api/work-items/${todo}`)).status;

describe("cron and connectors", () => {
  /** What a hand-written job or a connector does, driven as the gateway drives it. */
  async function rig() {
    const { SessionManager } = await import("../../sessions/manager.js");
    const turns: unknown[] = [];
    const engine = { name: "claude", run: async (o: unknown) => { turns.push(o); return { sessionId: "e1", result: "ANSWER" }; }, isAlive: () => false, kill: () => {}, killAll: () => {} };
    const config = { ...h.context.getConfig(), engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } }, cron: {} } as any;
    const manager = new SessionManager(config, new Map([["claude", engine as never]]), "boot");
    const sent: unknown[] = [];
    const connector = {
      name: "telegram",
      sendMessage: async (_t: unknown, text: unknown) => { sent.push(text); return "1"; },
      replyMessage: async (_t: unknown, text: unknown) => { sent.push(text); return "1"; },
      reconstructTarget: (x: unknown) => x, getCapabilities: () => ({}),
    };
    return { manager, config, turns, sent, connector };
  }
  const cronTodos = (): number => h.db.prepare("SELECT COUNT(*) FROM work_items WHERE source = 'cron'").pluck().get() as number;

  it.each([["the operator's own", "planner"], ["another owner's", "sams-planner"], ["a board member's", "mels-planner"], ["one no row backs", "found-in-the-folder"]])(
    "refuses to save a job naming %s, and saves one naming an ordinary agent", async (_label, employee) => {
      for (const who of [op, sam]) {
        const refused = await who("POST", "/api/cron", { id: `j-${employee}`, name: `Ask ${employee}`, schedule: "0 9 * * *", employee, prompt: "What is on your board?" });
        // 409 personal_employee, and it says where to go instead (T111).
        expect(refused.status, refused.text).toBe(409);
        expect(JSON.parse(refused.text)).toMatchObject({ code: "personal_employee", error: expect.stringContaining("repeating Todo on the personal board") });
      }
      const { loadJobs } = await import("../../cron/jobs.js");
      expect(loadJobs().some((job) => job.employee === employee)).toBe(false);
      const saved = await op("POST", "/api/cron", { id: "j-ordinary", name: "Ask alice", schedule: "0 9 * * *", employee: "alice", prompt: "Hello" });
      expect(saved.status, saved.text).toBeLessThan(300);
      await op("DELETE", "/api/cron/j-ordinary");
    });

  it("refuses to change a saved job to name a person's own agent, and leaves the stored job as it was", async () => {
    const saved = await op("POST", "/api/cron", { id: "j-changed", name: "Ask alice", schedule: "0 9 * * *", employee: "alice", prompt: "Hello" });
    expect(saved.status, saved.text).toBeLessThan(300);
    const { loadJobs } = await import("../../cron/jobs.js");
    try {
      for (const employee of ["planner", "sams-planner", "mels-planner", "found-in-the-folder"]) {
        for (const who of [op, sam]) {
          const refused = await who("PUT", "/api/cron/j-changed", { employee });
          expect([employee, refused.status]).toEqual([employee, 409]);
          expect(JSON.parse(refused.text)).toMatchObject({ code: "personal_employee", error: expect.stringContaining("repeating Todo on the personal board") });
        }
      }
      expect(loadJobs().find((job) => job.id === "j-changed")?.employee).toBe("alice");
    } finally {
      await op("DELETE", "/api/cron/j-changed");
    }
  });

  it.each(["planner", "sams-planner", "mels-planner", "found-in-the-folder"])(
    "refuses at run time a job written by hand that names %s: no Todo, no session, no turn, nothing sent", async (employee) => {
      const { runCronJob } = await import("../../cron/runner.js");
      const { turns, sent, manager, config, connector } = await rig();
      const todos = cronTodos();
      const sessions = h.db.prepare("SELECT COUNT(*) FROM sessions WHERE employee = ? AND source = 'cron'").pluck().get(employee) as number;
      await runCronJob(
        { id: `h-${employee}`, name: `Ask ${employee}`, enabled: true, schedule: "0 9 * * *", employee, prompt: "What is on your board?", delivery: { connector: "telegram", channel: "C1" } } as never,
        manager, config, new Map([["telegram", connector as never]]),
      );
      expect([cronTodos() - todos, turns.length, h.db.prepare("SELECT COUNT(*) FROM sessions WHERE employee = ? AND source = 'cron'").pluck().get(employee), sent.length])
        .toEqual([0, 0, sessions, 0]);
    });

  it("is refused by the session manager itself, so a connector bound to one starts nothing for anybody", async () => {
    const { orgRegistry } = await import("../../gateway/org-registry.js");
    const { manager, turns, sent, connector, config } = await rig();
    const message = { connector: "telegram", source: "telegram", sessionKey: `telegram:${Math.random()}`, replyContext: {}, channel: "C1", user: "x", userId: "x", text: "hi", attachments: [], raw: {} } as never;
    for (const employee of [s.planner, s.sams, s.members, s.stray]) {
      const before = h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get();
      await manager.route(message, connector as never, { employee: orgRegistry(config).get(employee), requester: { person: "@operator", source: "started", scopeBoard: null } as never });
      expect([turns.length, h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get()]).toEqual([0, before]);
    }
    expect(sent.length).toBe(4);
    expect(String(sent[0])).toContain("only that person starts");
  });

  /** Where in the source a session is made for an employee, and what judges whether it may be. A new place has to be put here. */
  const CREATES_SESSIONS: Record<string, string> = {
    "gateway/api.ts": "a delegation: dispatchRefusal, with the reach of whoever asked",
    "gateway/remote-mcp/principal.ts": "the connector's anchor, which runs as no agent",
    "gateway/spawn-session.ts": "resolveSpawnEmployee, with the starter of the request",
    "gateway/terminal-api.ts": "a terminal, which runs as no agent",
    "gateway/todo-dispatch.ts": "the Todo Dispatcher, and Dispatch of a personal agent through dispatchRefusal",
    "gateway/todo-employee-session.ts": "wakeRefusal, with the starter of the wake",
    "sessions/held/check/start.ts": "the gateway's own chats for checking an engine version, which run as no agent",
    "sessions/manager.ts": "route: refusePersonalEmployeeSession, for connectors, cron and the board walk",
  };
  const sourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });

  it("covers every place in the source that makes a session: a new one has to say how it is judged", () => {
    const callers = sourceFiles(src)
      .filter((file) => /\bcreateSession\(/.test(fs.readFileSync(file, "utf-8")))
      .map((file) => path.relative(src, file))
      .filter((file) => file !== "sessions/registry.ts" && !file.startsWith("engines/"))
      .sort();
    expect(callers).toEqual(Object.keys(CREATES_SESSIONS).sort());
  });
});

describe("every place that makes a delivery", () => {
  /**
   * Every file that claims a row in the delivery ledger, with how many claims, and who is behind each and how it is judged.
   * Whatever the maker, `deliveryRefusal` (gateway/own-delivery.ts) judges the delivery again at the message route as it is
   * carried out: the chat's employee must still be its person's own (C83), and a delivery about a Todo goes only to a chat
   * `deliveryRefused` lets be told of it (C78). A new maker has to be added here, with its note, or this test fails.
   */
  const MAKES_DELIVERIES: Record<string, { claims: number; note: string }> = {
    "work-items/quiet-watch.ts": { claims: 1, note: "the gateway's own words about a Todo, into the session working it or the owner above; judged live by the Todo" },
    "work-items/child-settle-wake.ts": { claims: 1, note: "the gateway's own words about a Todo's children, into its owner's session; judged live by the Todo" },
    "heartbeats/delivery.ts": { claims: 1, note: "a session's own words into itself: the owner is the verified caller, and no route arms one on another chat; judged live by the chat's standing" },
    "gateway/delegation-handoff.ts": { claims: 1, note: "a delegator's brief into the delegate's live session: reachRefusalFor and dispatchRefusal at the route with the starter of whoever asked, mayMessageSession for a reused chat; judged live by the Todo" },
    "gateway/todo-employee-session.ts": { claims: 2, note: "a mention, tag, reply or wake: deliveryRefused and wakeRefusal before the claim (a tag by the comment's recorded author, readerOfComment); the same two again live" },
    "gateway/self-compaction-api.ts": { claims: 2, note: "a session's own handoff into itself; judged live by the chat's standing" },
    "gateway/lateral-send-watch.ts": { claims: 1, note: "the gateway's notice to the sender of a send mayMessageSession let through, into the sender's own chat; judged live by the chat's standing" },
    "gateway/stopped-sends.ts": { claims: 1, note: "the gateway's notice to the sender of a message a stop dropped, one mayMessageSession let through, into the sender's own chat; judged live by the chat's standing" },
    "sessions/callbacks.ts": { claims: 4, note: "a child's reply or state to the parent named where the child was made (mayNameSession with reach, the caller of a delegation), a nudge to the child itself, and a manager's skip-level notice; judged live by the standing and, for the notice, the Todo it names" },
    "sessions/restart-resume.ts": { claims: 2, note: "the gateway's own nudge into the session it interrupted; judged live by the chat's standing" },
    "sessions/lost-background-tasks.ts": { claims: 1, note: "the gateway's own nudge into the session that lost them; judged live by the chat's standing" },
    "apps/app-message.ts": { claims: 1, note: "what an app says into a session: an app is nobody the gateway can name, so it is judged as anybody; judged live by the chat's standing" },
    "decisions/service.ts": { claims: 1, note: "an answer to the asker or the Todo's owner: answerReaches at the route, starterOfRecordedAnswer at the boot retry, deliveryRefused; judged live again" },
  };
  /** What puts a person's words into a chat without a ledger row, and how it is judged. */
  const SPEAKS_WITHOUT_A_ROW: Record<string, string> = {
    "voice/deliver.ts": "a person's spoken words into the chat they attached to: hidesSessionSocket (reading, C78) when the socket opens, chatStandingRefusal (C83) as each is delivered",
  };
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : walk(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
  const claimsOf = (file: string): number => (fs.readFileSync(file, "utf-8").match(/\bclaimSessionDelivery(?:WithinSourceLimit)?\(/g) ?? []).length;

  it("has a note for each: a maker added without one fails here", () => {
    const found: Record<string, number> = {};
    for (const file of walk(src)) {
      const name = path.relative(src, file);
      if (name === "sessions/registry.ts" || name === "sessions/migrate.ts") continue;
      const claims = claimsOf(file);
      if (claims > 0) found[name] = claims;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(MAKES_DELIVERIES).map(([file, entry]) => [file, entry.claims])));
    expect(fs.readFileSync(path.join(src, "sessions/registry.ts"), "utf-8").match(/INSERT INTO callback_deliveries \(/g)).toHaveLength(1);
    for (const file of Object.keys(SPEAKS_WITHOUT_A_ROW)) {
      const text = fs.readFileSync(path.join(src, file), "utf-8");
      expect(claimsOf(path.join(src, file)), file).toBe(0);
      expect(text, `${file} must judge the chat's standing`).toContain("chatStandingRefusal(");
    }
    for (const [file, entry] of Object.entries(MAKES_DELIVERIES)) expect(entry.note.length, file).toBeGreaterThan(20);
  });

  /**
   * Every maker says who is behind what it says (call C85): a delivery that names nobody is `unknown`, which counts as somebody
   * else, so one that forgets would shut a chat off from the planner. A maker whose source is a session carries that session's
   * people with it, and the gateway's own say `nobody`; the ones a person or a comment is behind say who.
   */
  const SAYS_WHO: Record<string, string> = {
    "work-items/quiet-watch.ts": "nobody", "work-items/child-settle-wake.ts": "nobody", "heartbeats/delivery.ts": "nobody",
    "gateway/delegation-handoff.ts": "the delegator", "gateway/todo-employee-session.ts": "the comment, the press or the answer",
    "decisions/service.ts": "whoever answered", "apps/app-message.ts": "unknown: an app is nobody the gateway can name",
    "gateway/self-compaction-api.ts": "a session's own, as its source", "gateway/lateral-send-watch.ts": "a session's own, as its source",
    "gateway/stopped-sends.ts": "a session's own, as its source",
    "sessions/callbacks.ts": "a session's own, as its source", "sessions/restart-resume.ts": "a session's own, as its source",
    "sessions/lost-background-tasks.ts": "a session's own, as its source",
  };
  it("says who is behind each, or draws them from its source session", () => {
    expect(Object.keys(SAYS_WHO).sort()).toEqual(Object.keys(MAKES_DELIVERIES).sort());
    for (const [file, who] of Object.entries(SAYS_WHO)) {
      const text = fs.readFileSync(path.join(src, file), "utf-8");
      const claims = claimsOf(path.join(src, file));
      if (who.includes("source")) expect(text, file).toMatch(/sourceKind: ["']session["']/);
      else expect((text.match(/\bbehind\b/g) ?? []).length, `${file} says who is behind (${who})`).toBeGreaterThanOrEqual(claims);
    }
  });

  it("is carried out only after the message route has judged it again", () => {
    const route = fs.readFileSync(path.join(src, "gateway/api.ts"), "utf-8");
    expect(route).toMatch(/callbackDelivery\?\.status === "pending" \? deliveryRefusal\(callbackDelivery, session\)/);
  });
});

describe("where its persona is read", () => {
  const PERSONA = "private words";

  it("is left out of the roster in every chat's prompt", async () => {
    const { buildScopedRosterSection } = await import("../../sessions/context/roster.js");
    const { resolveOrgHierarchy } = await import("../../gateway/org-hierarchy.js");
    const { orgRegistry } = await import("../../gateway/org-registry.js");
    const registryNow = orgRegistry(h.context.getConfig());
    const roster = String(buildScopedRosterSection(undefined, resolveOrgHierarchy(registryNow), "P", true));
    expect(roster).toContain("planner");
    expect(roster).not.toContain(PERSONA);
    expect(roster).not.toContain("found-in-the-folder persona");
  });

  it("is not matched or shown by search, except to its person", async () => {
    const query = `/api/search/global?q=${encodeURIComponent("planner private words")}&scope=employee`;
    const names = (reply: { body: any }): string[] => (reply.body.results ?? []).map((r: { id: string }) => r.id);
    expect(names(await op("GET", query))).toContain(s.planner);
    // Another owner finds their own employee by what it says and nobody else's; a session finds no personal employee at all.
    const theirs = await sam("GET", query);
    expect(theirs.status).toBe(200);
    expect(names(theirs).sort()).toEqual([s.sams]);
    for (const reply of [await tool(await chat("alice", "op"), "GET", query), await tool(await chat(s.sams), "GET", query)]) {
      expect(reply.status).toBe(200);
      expect(names(reply)).toEqual([]);
    }
    // Its name still finds it, as the organisation's own list does.
    expect(names(await sam("GET", `/api/search/global?q=${encodeURIComponent("planner")}&scope=employee&literal=true`))).toContain(s.planner);
  });

  it("is not in the file the knowledge route reads, except to its person", async () => {
    const read = (offset = 0) => `/api/knowledge/read?path=${encodeURIComponent(`org/${s.opBoard}/${s.planner}.yaml`)}&offset=${offset}`;
    const mine = await op("GET", read());
    expect(mine.status, mine.text).toBe(200);
    expect(mine.body.content).toContain(PERSONA);
    for (const reply of [await sam("GET", read()), await sam("GET", read(30)), await tool(await chat("alice", "op"), "GET", read())]) {
      expect(reply.status).toBe(404);
      expect(reply.text).not.toContain(PERSONA);
    }
    // A file no row backs is nobody's to read. An ordinary employee's file reads as it did.
    expect((await sam("GET", `/api/knowledge/read?path=${encodeURIComponent(`org/${s.opBoard}/${s.stray}.yaml`)}`)).status).toBe(404);
    expect((await sam("GET", `/api/knowledge/read?path=${encodeURIComponent(`org/ops/${s.outsider}.yaml`)}`)).status).toBe(200);
  });

  it("is not in what an app lists", async () => {
    const { employeeVerbs } = await import("../../apps/host/employees.js");
    const listed = employeeVerbs({ id: "an-app" }).list();
    expect(listed.find((employee) => employee.name === s.planner)?.persona).toBe("");
    expect(listed.find((employee) => employee.name === s.outsider)?.persona).not.toBe("");
  });
});

describe("a reply to its comment", () => {
  it("wakes it only when its person or one of their other agents wrote the reply", async () => {
    const boardOwner = await h.join("bo-reply@example.test", "owner", "ops", "Bo Owner");
    const { addComment } = await import("../../work-items/comment-add.js");
    const todo = (await op("POST", "/api/work-items", { title: "Shared, answered", department: "ops" })).body.workItem.id as string;
    const planner = await chat(s.planner, "op");
    const said = addComment({ workItemId: todo, author: s.planner, authorKind: "employee", sessionId: planner, body: "I will do it" } as never);
    const reply = { body: "what is on your board?", parentCommentId: said.id };
    expect((await sam("POST", `/api/work-items/${todo}/comments`, reply)).status).toBeLessThan(300);
    expect((await h.as(boardOwner, "POST", `/api/member/todos/${todo}/comments`, reply)).status).toBeLessThan(300);
    expect(deliveries(planner)).toEqual([]);
    expect((await op("POST", `/api/work-items/${todo}/comments`, reply)).status).toBeLessThan(300);
    expect(deliveries(planner)).toEqual(["todo-reply"]);
    // An outside employee's reply is not its person's either; an ordinary employee's comment is answered by anybody.
    const alice = await chat("alice", "op");
    const asked = addComment({ workItemId: todo, author: "alice", authorKind: "employee", sessionId: alice, body: "Done" } as never);
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: "thanks", parentCommentId: asked.id })).status).toBeLessThan(300);
    expect(deliveries(alice)).toEqual(["todo-reply"]);
  });
});

describe("a chat of one that has since gone, or moved", () => {
  it("reads nothing once its row and file are gone, though its person started it", async () => {
    await w.makePersonalEmployee(h, s.opBoard, "@operator", "temp-one");
    await w.reloadOrg(h);
    const started = await op("POST", "/api/sessions", { employee: "temp-one", prompt: "hi" });
    expect(started.status, started.text).toBe(201);
    const id = started.body.id as string;
    expect(await readsTodo(id, s.opTodo)).toBe(200);
    standing.removePersonalEmployee(h.db, "temp-one");
    expect(await readsTodo(id, s.opTodo)).toBe(404);
    fs.rmSync(employeeFile(s.opBoard, "temp-one"));
    await w.reloadOrg(h);
    expect(await readsTodo(id, s.opTodo)).toBe(404);
    // A message to it from the person later does not give it a requester to read through.
    expect((await tool(id, "GET", `/api/work-items/${s.sharedTodo}`)).status).toBeGreaterThanOrEqual(200);
    expect(await readsTodo(id, s.opTodo)).toBe(404);
  });

  it("reads nothing, and is started by nobody, when its file is moved out by hand with its row still there", async () => {
    const id = await chat(s.planner, "op");
    const file = employeeFile(s.opBoard, s.planner);
    const was = fs.readFileSync(file, "utf-8");
    try {
      fs.rmSync(file);
      w.writeEmployee("ops", s.planner);
      await w.reloadOrg(h);
      expect(await readsTodo(id, s.opTodo)).toBe(404);
      expect(standing.employeeStanding(h.db, s.planner)).toMatchObject({ kind: "stray" });
      const started = await sam("POST", "/api/sessions", { employee: s.planner, prompt: "x" });
      expect(started.status).toBe(403);
      expect((await op("POST", "/api/sessions", { employee: s.planner, prompt: "x" })).status).toBe(403);
    } finally {
      fs.rmSync(employeeFile("ops", s.planner));
      fs.writeFileSync(file, was);
      await w.reloadOrg(h);
    }
    expect(await readsTodo(id, s.opTodo)).toBe(200);
  });

  it("is a stray when its row names another department or another person than its file does", async () => {
    // Sam points his own employee's file at the operator's personal department: the row says otherwise, so it reads nothing there.
    const id = await chat(s.sams);
    expect(await readsTodo(id, s.otherTodo)).toBe(200);
    const file = employeeFile(s.otherBoard, s.sams);
    const was = fs.readFileSync(file, "utf-8");
    try {
      fs.rmSync(file);
      w.writeEmployee(s.opBoard, s.sams);
      await w.reloadOrg(h);
      expect(standing.employeeStanding(h.db, s.sams)).toMatchObject({ kind: "stray" });
      expect([await readsTodo(id, s.opTodo), await readsTodo(id, s.otherTodo)]).toEqual([404, 404]);
      const fresh = await chat(s.sams);
      expect([await readsTodo(fresh, s.opTodo), await readsTodo(fresh, s.otherTodo)]).toEqual([404, 404]);
    } finally {
      fs.rmSync(employeeFile(s.opBoard, s.sams));
      fs.writeFileSync(file, was);
      await w.reloadOrg(h);
    }
    // And a row that names the department but another person than that board's owner.
    h.db.prepare("UPDATE personal_employees SET person = '@operator' WHERE employee = ?").run(s.sams);
    try {
      expect(standing.employeeStanding(h.db, s.sams)).toMatchObject({ kind: "stray" });
      expect(await readsTodo(await chat(s.sams), s.otherTodo)).toBe(404);
    } finally {
      h.db.prepare("UPDATE personal_employees SET person = ? WHERE employee = ?").run(s.other.slot, s.sams);
    }
    expect(standing.employeeStanding(h.db, s.sams)).toMatchObject({ kind: "personal" });
    // Or one that names another department than the file's, for the same person.
    h.db.prepare("UPDATE personal_employees SET department = 'ops' WHERE employee = ?").run(s.sams);
    try {
      expect(standing.employeeStanding(h.db, s.sams)).toMatchObject({ kind: "stray" });
      expect(await readsTodo(await chat(s.sams), s.otherTodo)).toBe(404);
    } finally {
      h.db.prepare("UPDATE personal_employees SET department = ? WHERE employee = ?").run(s.otherBoard, s.sams);
    }
    expect(await readsTodo(id, s.otherTodo)).toBe(200);
  });
});

describe("a message to its chat", () => {
  it("is taken only from its person and their other personal agents", async () => {
    const { mayMessageSession } = await import("../../gateway/private-session-gate.js");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const planner = await chat(s.planner, "op");
    const target = registry.getSession(planner)!;
    const by = (sessionId: string, employee: string | null) => mayMessageSession(new Visibility(h.db, { kind: "session", sessionId, employee }), target);
    // A session with no row (a chat from before who is behind a session was kept) reaches none; one with only its person behind it does (call C85).
    expect([by(await chat("alice"), "alice"), by(await chat("alice", "op"), "alice"), by(await chat(s.sams), s.sams), by(await chat("scribe"), "scribe")])
      .toEqual([false, true, false, true]);
    // Over the routes: a session with only the operator behind it, a chat with no row, and a child the second kind made under the planner's chat.
    const outside = await chat("alice", "op");
    expect((await tool(outside, "POST", `/api/sessions/${planner}/message`, { message: "what is on the board?" })).status).toBeLessThan(300);
    const unrecorded = await chat("alice");
    expect((await tool(unrecorded, "POST", `/api/sessions/${planner}/message`, { message: "what is on the board?" })).status).toBe(404);
    const child = await tool(unrecorded, "POST", "/api/sessions", { prompt: "x", employee: "alice", parentSessionId: planner });
    if (child.status < 300) expect((await tool(child.body.id, "POST", `/api/sessions/${planner}/message`, { message: "what is on the board?" })).status).toBe(404);
    expect((await sam("POST", `/api/sessions/${planner}/message`, { message: "hi" })).status).toBe(404);
    expect(registry.listSessionsByWorkItem(s.opTodo).length).toBeGreaterThanOrEqual(0);
  });

  it("holds for a file pushed into a chat, and never keeps the agent out of its own", async () => {
    const file = { content: "ZGVudGlzdA==", filename: "note.txt" };
    const planner = await chat(s.planner, "op");
    expect((await tool(await chat("alice", "other"), "POST", `/api/sessions/${planner}/attachments`, file)).status).toBe(404);
    // A child of the planner's that somebody else is behind: the planner reads it and writes nothing into it.
    const child = await chat("alice", "other");
    h.db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(planner, child);
    const refused = await tool(planner, "POST", `/api/sessions/${child}/attachments`, file);
    expect([refused.status, refused.body.code]).toEqual([409, "personal_employee"]);
    // Its own chat takes a file whoever else has since written in it.
    h.db.prepare("INSERT OR IGNORE INTO session_people (session_id, person, added_at) VALUES (?, ?, ?)").run(planner, s.other.slot, new Date().toISOString());
    expect((await tool(planner, "POST", `/api/sessions/${planner}/attachments`, file)).status).toBe(201);
  });

  it("is refused to a sibling whose person is a member now", async () => {
    const { mayMessageSession } = await import("../../gateway/private-session-gate.js");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    await w.makePersonalEmployee(h, s.otherBoard, s.other.slot, "sams-scribe");
    await w.reloadOrg(h);
    const target = registry.getSession(await chat(s.sams, "other"))!;
    const sibling = await chat("sams-scribe");
    const seen = () => new Visibility(h.db, { kind: "session", sessionId: sibling, employee: "sams-scribe" });
    expect(mayMessageSession(seen(), target)).toBe(true);
    h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = ?").run(s.other.id);
    try {
      expect(mayMessageSession(seen(), target)).toBe(false);
    } finally {
      h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(s.other.id);
    }
  });
});

describe("Dispatch of a Todo it was already woken on", () => {
  it("makes it the executor of a Todo it was tagged on, and a second press is refused", async () => {
    const todo = (await op("POST", "/api/work-items", { title: "Tagged, then given", department: s.opBoard })).body.workItem.id as string;
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: `@${s.planner} thoughts?` })).status).toBeLessThan(300);
    const [session] = registry.listSessionsByWorkItem(todo);
    expect(session?.employee).toBe(s.planner);
    expect(session?.workItemRole).toBe("consult");
    registry.updateSession(session!.id, { status: "idle" });
    expect((await op("POST", `/api/work-items/${todo}/assign`, { assignee: s.planner })).status).toBe(200);
    const first = await op("POST", `/api/work-items/${todo}/dispatch`, {});
    expect(first.status, first.text).toBeLessThan(300);
    expect(registry.getSession(session!.id)?.workItemRole).toBe("execute");
    expect(store.getWorkItem(todo)!.status).toBe("executing");
    const told = deliveries(session!.id).length;
    const second = await op("POST", `/api/work-items/${todo}/dispatch`, {});
    expect([second.status, second.body.code]).toEqual([409, "TODO_ALREADY_EXECUTING"]);
    expect(deliveries(session!.id).length).toBe(told);
  });
});

describe("an answer its own person gave, when the gateway stops before the wake", () => {
  it("is told at the next boot to its agent, and one another owner gave never is", async () => {
    const dec = await import("../../decisions/service.js");
    dec.setDecisionContextProvider(() => h.context);
    const ask = async (employee: string) => {
      const item = store.createWorkItem({ title: `Pending ${employee}`, department: "ops", assignee: employee, status: "executing" } as never);
      const asker = await chat(employee);
      store.linkSession(item.id, asker);
      registry.updateSession(asker, { status: "running" });
      const id = dec.askDecision(asker, { workItemId: item.id, question: "Which?", options: [{ label: "A" }, { label: "B" }], recommended: 1 } as never).row.id;
      // Its asker is gone by the time the answer comes, so the answer goes to the Todo's owner.
      h.db.prepare("UPDATE sessions SET archived_at = ? WHERE id = ?").run(new Date().toISOString(), asker);
      return { id, item: item.id };
    };
    const told = (todo: string): number => h.db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE source_id = ? AND delivery_kind = 'decision-answer'").pluck().get(todo) as number;
    // Stopped before the wake: the answer is recorded and no session has it.
    const forget = (id: string) => h.db.prepare("UPDATE decisions SET delivered_to = NULL WHERE id = ?").run(id);

    const mine = await ask(s.planner);
    expect((await op("POST", `/api/decisions/${mine.id}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    forget(mine.id);
    const alice = await ask("alice");
    expect((await op("POST", `/api/decisions/${alice.id}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    forget(alice.id);
    const before = [told(mine.item), told(alice.item)];
    expect(dec.redeliverPendingOwnerAnswers(h.context)).toBeGreaterThanOrEqual(2);
    expect([told(mine.item) - before[0]!, told(alice.item) - before[1]!]).toEqual([1, 1]);

    const theirs = await ask(s.planner);
    expect((await sam("POST", `/api/decisions/${theirs.id}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    expect(h.db.prepare("SELECT delivered_to FROM decisions WHERE id = ?").pluck().get(theirs.id)).toBe("skipped:kept-apart");
    dec.redeliverPendingOwnerAnswers(h.context);
    expect(told(theirs.item)).toBe(0);

    // An answer a board member gave counts as somebody else's: it reaches no personal employee.
    const another = await ask(s.planner);
    expect((await op("POST", `/api/decisions/${another.id}/answer`, { option: 1, surface: "todo" })).status).toBe(200);
    h.db.prepare("UPDATE decisions SET answered_by = 'user:somebody-else', answered_behind = '[\"user:somebody-else\"]' WHERE id = ?").run(another.id);
    forget(another.id);
    dec.redeliverPendingOwnerAnswers(h.context);
    expect(told(another.item)).toBe(0);
  });
});

describe("what it is lent and told", () => {
  it("is lent to no board, by anybody: a board only that person is on would list it and it would read nothing", async () => {
    const lent = await sam("PUT", `/api/boards/${s.hiringBoard}/employees/${s.planner}`, {});
    expect([lent.status, lent.body.code]).toEqual([409, "personal_employee"]);
    expect((await sam("PUT", `/api/boards/${s.hiringBoard}/employees/${s.sams}`, {})).status).toBe(409);
    expect((await sam("PUT", `/api/boards/${s.hiringBoard}/employees/${s.outsider}`, {})).status).toBeLessThan(300);
    expect((await sam("GET", `/api/boards/${s.hiringBoard}/employees`)).body.employees).toEqual([s.outsider]);
  });

  it("is told a Todo of its person's board only when it is its person's agent, and not an outside agent on the person's behalf", async () => {
    const { deliveryRefused } = await import("../../calendar/privacy/dispatch-refusal.js");
    const item = store.getWorkItem(s.opTodo)!;
    const sessionOf = async (employee: string) => registry.getSession(await chat(employee, "op"))!;
    expect(deliveryRefused(h.db, await sessionOf("alice"), item)).toBe(true);
    expect(deliveryRefused(h.db, await sessionOf(s.planner), item)).toBe(false);
    expect(deliveryRefused(h.db, await sessionOf(s.sams), item)).toBe(true);
  });
});

describe("a ~ tag", () => {
  const taggedInto = (sessionId: string): string[] =>
    h.db.prepare("SELECT delivery_kind FROM callback_deliveries WHERE target_session_id = ?").pluck().all(sessionId) as string[];
  const thread = async (todo: string): Promise<string[]> => (await import("../../work-items/comments.js")).listComments(todo).comments.filter((comment) => comment.authorKind === "system").map((comment) => comment.body);
  // What the gateway itself says on the thread; the tag's own comment is the author's words.
  const sharedTodo = async (title: string): Promise<string> => (await op("POST", "/api/work-items", { title, department: "ops" })).body.workItem.id as string;
  const prefix = (id: string): string => id.slice(0, 8);

  it("is delivered to a chat its author may name: the operator's own planner chat, tagged by the operator", async () => {
    const planner = await chat(s.planner, "op");
    const todo = await sharedTodo("Tag, control");
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: `look ~${prefix(planner)}` })).status).toBeLessThan(300);
    expect(taggedInto(planner)).toEqual(["todo-session-tag"]);
  });

  it("wakes nobody when its author may not read the chat: a second owner tags the operator's planner chat", async () => {
    const planner = await chat(s.planner, "op");
    const todo = await sharedTodo("Tag, unreadable");
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: `look ~${prefix(planner)}` })).status).toBeLessThan(300);
    expect(taggedInto(planner)).toEqual([]);
    expect(await thread(todo)).toEqual([]);
  });

  it("wakes nobody when its author may not reach the agent: the operator tags a chat of the other owner's personal agent", async () => {
    const theirs = await chat(s.sams, "other");
    const todo = await sharedTodo("Tag, unreachable");
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: `look ~${prefix(theirs)}` })).status).toBeLessThan(300);
    expect(taggedInto(theirs)).toEqual([]);
    expect(await thread(todo)).toEqual([]);
  });

  it("wakes nobody and says nothing on the thread when an outside agent tags the planner chat", async () => {
    const planner = await chat(s.planner, "op");
    const outsider = await chat(s.outsider, "op");
    const todo = await sharedTodo("Tag, from an agent");
    const reply = await tool(outsider, "POST", `/api/work-items/${todo}/comments`, { body: `look ~${prefix(planner)}` });
    expect(reply.status).toBeLessThan(500);
    expect(taggedInto(planner)).toEqual([]);
    expect(await thread(todo)).toEqual([]);
  });
});

describe("the gateway's own sends into a chat", () => {
  const wait = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));
  const kinds = (sessionId: string) => h.db.prepare("SELECT delivery_kind AS kind, status FROM callback_deliveries WHERE target_session_id = ?").all(sessionId) as Array<{ kind: string; status: string }>;
  /** The gateway's own delivery needs a gateway to deliver through: the one this world serves. */
  async function pointDeliveriesAtTheWorld(): Promise<void> {
    const { GATEWAY_INFO_FILE } = await import("../../shared/paths.js");
    const { GATEWAY_TOKEN } = await import("./accounts-harness.js");
    fs.writeFileSync(GATEWAY_INFO_FILE, JSON.stringify({ port: Number(new URL(h.baseUrl).port), host: "127.0.0.1", token: GATEWAY_TOKEN, pid: process.pid }));
    const queue = h.context.sessionManager.getQueue();
    // The world's idle queue knows only what a route that starts a session asks of it.
    for (const name of ["releaseCallbackDrain", "holdForCallbackDrain", "hasInFlightItem", "isRunning", "isPaused", "clearCancelled"]) queue[name] ??= () => false;
  }
  async function settled(sessionId: string, kind: string): Promise<string | undefined> {
    for (let i = 0; i < 20; i++) {
      const found = kinds(sessionId).find((delivery) => delivery.kind === kind);
      if (found?.status === "accepted") return found.status;
      await wait();
    }
    return kinds(sessionId).find((delivery) => delivery.kind === kind)?.status;
  }

  it("is let into the chat it was claimed for: a second owner's agent, taking a tag while its chat is live", async () => {
    await pointDeliveriesAtTheWorld();
    const todo = (await sam("POST", "/api/work-items", { title: "Sam's, tagged twice", department: s.otherBoard })).body.workItem.id as string;
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: `@${s.sams} first` })).status).toBeLessThan(300);
    const live = registry.listSessionsByWorkItem(todo)[0]!;
    registry.updateSession(live.id, { status: "idle" });
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: `@${s.sams} second` })).status).toBeLessThan(300);
    expect(await settled(live.id, "todo-mention")).toBe("accepted");
  });

  it("is let into an ordinary agent's chat on a private board the operator is not on", async () => {
    await pointDeliveriesAtTheWorld();
    expect((await sam("PUT", `/api/boards/${s.hiringBoard}/employees/${s.outsider}`, {})).status).toBeLessThan(300);
    const todo = (await sam("POST", "/api/work-items", { title: "Hiring, tagged twice", department: s.hiringBoard })).body.workItem.id as string;
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: `@${s.outsider} first` })).status).toBeLessThan(300);
    const live = registry.listSessionsByWorkItem(todo)[0]!;
    registry.updateSession(live.id, { status: "idle" });
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: `@${s.outsider} second` })).status).toBeLessThan(300);
    expect(await settled(live.id, "todo-mention")).toBe("accepted");
  });

  it("is let in for the compaction turn: claimed like the resume turn, accepted by the route", async () => {
    await pointDeliveriesAtTheWorld();
    const id = await chat(s.sams, "other");
    const { enqueueViaMessageRoute } = await import("../../gateway/self-compaction-api.js");
    await expect(enqueueViaMessageRoute(id, "compact now", "Compacting")).resolves.toBeUndefined();
    expect(kinds(id)).toEqual([{ kind: "self-compaction-turn", status: "accepted" }]);
  });

  /** A delivery of any kind claimed and leased the way the gateway does it just before it sends. */
  function claimedAbout(target: string, label: string, about: { sourceKind: "session" | "work-item"; sourceId: string; deliveryKind: string; meta?: Record<string, unknown>; behind?: string[] }): string {
    const { delivery } = registry.claimSessionDelivery({
      targetSessionId: target, sourceKind: about.sourceKind, sourceId: about.sourceId, sourceAttempt: `probe:${label}:${Math.random()}`,
      sourceOutcome: "probe", sourceVersion: 1, deliveryKind: about.deliveryKind,
      // What these makers are: the gateway's own words, with nobody behind them.
      behind: about.behind ?? ["nobody"],
      payload: { message: "hello", displayMessage: "hello", ...(about.meta ? { meta: about.meta } : {}) },
    } as never);
    expect(registry.claimSessionDeliveryAttempt(delivery.id, Date.now(), 60_000)).toBeDefined();
    return delivery.id;
  }
  const statusOf = (id: string): string => h.db.prepare("SELECT status FROM callback_deliveries WHERE id = ?").pluck().get(id) as string;

  it("carries a heartbeat, whatever armed it, into no chat whose agent is not its person's now, stops it, and carries a new one once the chat is", async () => {
    await pointDeliveriesAtTheWorld();
    (await import("../../sessions/callbacks.js")).__resetCallbackRetrySweepForTest();
    const { armHeartbeat } = await import("../../heartbeats/store.js");
    const { deliverHeartbeat } = await import("../../heartbeats/delivery.js");
    const afterwards = async (id: string, kind: string): Promise<string[]> => {
      for (let i = 0; i < 20; i++) {
        const rows = h.db.prepare("SELECT status FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = ?").pluck().all(id, kind) as string[];
        if (rows.length > 0 && rows.every((row) => row !== "pending")) return rows;
        await wait();
      }
      return h.db.prepare("SELECT status FROM callback_deliveries WHERE target_session_id = ? AND delivery_kind = ?").pluck().all(id, kind) as string[];
    };
    const stored = (id: string): string[] => registry.getMessages(id).map((message) => String(message.content));
    // Its person is disabled: the employee is started by nothing, and a heartbeat armed earlier is no exception.
    const samsChat = await chat(s.sams, "other");
    const beat = armHeartbeat({ ownerSessionId: samsChat, message: "keep going", everySeconds: 60 });
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(s.other.id);
    try {
      deliverHeartbeat(beat, 1);
      expect(await afterwards(samsChat, "heartbeat")).toEqual(["dead_letter"]);
      expect(stored(samsChat)).toEqual([]);
    } finally {
      h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(s.other.id);
    }
    // The refusal stopped it: it is not left to fire every minute and be refused each time.
    const { getHeartbeat } = await import("../../heartbeats/store.js");
    expect(getHeartbeat(beat.id)).toMatchObject({ status: "disarmed" });
    expect(getHeartbeat(beat.id)?.disarmedReason).toContain("takes no turn");
    // The chat is its person's again: one armed now is carried.
    deliverHeartbeat(armHeartbeat({ ownerSessionId: samsChat, message: "keep going", everySeconds: 60 }), 1);
    expect((await afterwards(samsChat, "heartbeat")).sort()).toEqual(["accepted", "dead_letter"]);
    expect(stored(samsChat).join("\n")).toContain("keep going");
    // A file in a personal department with no row behind it is started by nothing either.
    const strayChat = await chat(s.stray, "op");
    deliverHeartbeat(armHeartbeat({ ownerSessionId: strayChat, message: "keep going", everySeconds: 60 }), 1);
    expect(await afterwards(strayChat, "heartbeat")).toEqual(["dead_letter"]);
    expect(stored(strayChat)).toEqual([]);
  });

  it("carries a delivery into its chat only for those who were behind it when it was claimed: another owner's words are refused, the person's and the gateway's are not", async () => {
    await pointDeliveriesAtTheWorld();
    (await import("../../sessions/callbacks.js")).__resetCallbackRetrySweepForTest();
    const { DELIVERY_ID_HEADER } = await import("../../gateway/own-delivery.js");
    const plannerChat = await chat(s.planner, "op");
    const todo = { sourceKind: "work-item" as const, sourceId: s.sharedTodo, deliveryKind: "todo-mention" };
    const told = async (behind: string[], label: string): Promise<[number, string]> => {
      const id = claimedAbout(plannerChat, label, { ...todo, behind });
      const reply = await send(plannerChat, { [DELIVERY_ID_HEADER]: id }, { callbackDeliveryId: id });
      return [reply.status < 300 ? 200 : reply.status, statusOf(id)];
    };
    expect(await told([s.other.slot], "another owner")).toEqual([409, "dead_letter"]);
    expect(await told(["unknown"], "a browser with no account")).toEqual([409, "dead_letter"]);
    expect(await told([`user:${s.member.userId}`], "a board member")).toEqual([409, "dead_letter"]);
    expect(await told([s.op.slot], "the operator's account")).toEqual([200, "accepted"]);
    expect(await told(["@operator"], "the operator's own token")).toEqual([200, "accepted"]);
    expect(await told(["nobody"], "the gateway's own")).toEqual([200, "accepted"]);
    // It was judged by who was behind it when it was claimed, which the ledger kept.
    expect(h.db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ? ORDER BY created_at LIMIT 1").pluck().get(plannerChat)).toContain(s.other.slot);
  });

  it("gives the real reason when the compaction turn is refused, and calls a stop a stop", async () => {
    await pointDeliveriesAtTheWorld();
    const { enqueueViaMessageRoute, CompactionTurnRefused, CompactionTurnRefusedAsStopped } = await import("../../gateway/self-compaction-api.js");
    // The chat is made while its person has an account: nothing is started for one who has none (sessions/held).
    const compacting = await chat(s.sams, "other");
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(s.other.id);
    try {
      const refusal = await enqueueViaMessageRoute(compacting, "compact now", "Compacting").catch((error) => error);
      expect(refusal).toBeInstanceOf(CompactionTurnRefused);
      expect(refusal).not.toBeInstanceOf(CompactionTurnRefusedAsStopped);
      expect(refusal.message).toContain("not an active owner account");
    } finally {
      h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(s.other.id);
    }
    const stopped = await chat(s.sams, "other");
    (await import("../../sessions/stopped-marker.js")).markSessionStopped(stopped);
    const stop = await enqueueViaMessageRoute(stopped, "compact now", "Compacting").catch((error) => error);
    expect(stop).toBeInstanceOf(CompactionTurnRefusedAsStopped);
  });

  it("says the real reason when the resume turn is refused, and a stop's own words when it was stopped", async () => {
    await pointDeliveriesAtTheWorld();
    const { deliverResumeViaOutbox } = await import("../../gateway/self-compaction-api.js");
    const registry = await import("../../sessions/registry.js");
    const own = await chat(s.sams, "other");
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(s.other.id);
    try {
      const refused = await deliverResumeViaOutbox(registry.getSession(own)!, Date.now(), "carry on");
      expect(refused).toEqual({ refused: expect.stringContaining("not an active owner account") });
    } finally {
      h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(s.other.id);
    }
    const stopped = await chat(s.sams, "other");
    (await import("../../sessions/stopped-marker.js")).markSessionStopped(stopped);
    expect(await deliverResumeViaOutbox(registry.getSession(stopped)!, Date.now(), "carry on")).toBe("stopped");
  });

  it("carries what is about a Todo into no chat that may not be told of it, on any creator's delivery", async () => {
    await pointDeliveriesAtTheWorld();
    (await import("../../sessions/callbacks.js")).__resetCallbackRetrySweepForTest();
    const { DELIVERY_ID_HEADER } = await import("../../gateway/own-delivery.js");
    const outsiderChat = await chat(s.outsider, "op");
    const plannerChat = await chat(s.planner, "op");
    const aboutIt = [
      { label: "quiet-watch", sourceKind: "work-item" as const, sourceId: s.opTodo, deliveryKind: "todo-quiet-nudge" },
      { label: "child-settle-wake", sourceKind: "work-item" as const, sourceId: s.opTodo, deliveryKind: "todo-child-settled" },
      { label: "delegation-handoff", sourceKind: "work-item" as const, sourceId: s.opTodo, deliveryKind: "todo-delegation" },
      { label: "manager-visibility", sourceKind: "session" as const, sourceId: outsiderChat, deliveryKind: "manager-visibility", meta: { workItemId: s.opTodo } },
    ];
    for (const about of aboutIt) {
      const refused = claimedAbout(outsiderChat, about.label, about);
      const reply = await send(outsiderChat, { [DELIVERY_ID_HEADER]: refused }, { callbackDeliveryId: refused });
      expect([about.label, reply.status, statusOf(refused)]).toEqual([about.label, 409, "dead_letter"]);
      const told = claimedAbout(plannerChat, about.label, { ...about, sourceId: about.sourceKind === "session" ? plannerChat : about.sourceId });
      const accepted = await send(plannerChat, { [DELIVERY_ID_HEADER]: told }, { callbackDeliveryId: told });
      expect([about.label, accepted.status < 300, statusOf(told)]).toEqual([about.label, true, "accepted"]);
    }
  });

  it("says a person's spoken words into no chat whose agent is not its person's now", async () => {
    const { deliverVoiceMessage } = await import("../../voice/deliver.js");
    const say = (sessionId: string) => deliverVoiceMessage(h.context, { sessionId, text: "hello there", envelope: "", meta: {}, mode: "queue", operator: true });
    const strayChat = await chat(s.stray, "op");
    await expect(say(strayChat)).rejects.toThrow(/started by nothing/);
    expect(registry.getMessages(strayChat)).toEqual([]);
    const samsChat = await chat(s.sams, "other");
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(s.other.id);
    try {
      await expect(say(samsChat)).rejects.toThrow(/not an active owner/);
      expect(registry.getMessages(samsChat)).toEqual([]);
    } finally {
      h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(s.other.id);
    }
    await expect(say(await chat(s.planner, "op"))).resolves.toMatchObject({ messageId: expect.any(String) });
  });

  it("gives up on the compaction turn when its send throws, and when the route refuses it, so the retry sweep never sends it later", async () => {
    await pointDeliveriesAtTheWorld();
    const { enqueueViaMessageRoute } = await import("../../gateway/self-compaction-api.js");
    const turnsOf = (id: string) => kinds(id).filter((delivery) => delivery.kind === "self-compaction-turn");
    const thrown = await chat(s.sams, "other");
    const spy = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("connection refused"));
    await expect(enqueueViaMessageRoute(thrown, "compact now", "Compacting")).rejects.toThrow("connection refused");
    expect(turnsOf(thrown)).toEqual([{ kind: "self-compaction-turn", status: "dead_letter" }]);
    const refused = await chat(s.sams, "other");
    spy.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await expect(enqueueViaMessageRoute(refused, "compact now", "Compacting")).rejects.toThrow(/refused the compaction turn/);
    expect(turnsOf(refused)).toEqual([{ kind: "self-compaction-turn", status: "dead_letter" }]);
    spy.mockRestore();
  });

  /** A delivery claimed and leased the way the gateway does it just before it sends, addressed to this chat. */
  async function claimed(target: string, label: string): Promise<string> {
    const { claimSessionDelivery, claimSessionDeliveryAttempt } = registry;
    const { delivery } = claimSessionDelivery({
      targetSessionId: target, sourceKind: "session", sourceId: target, sourceAttempt: `probe:${label}:${Math.random()}`,
      sourceOutcome: "probe", sourceVersion: 1, deliveryKind: "parent-completion", payload: { message: "hello", displayMessage: "hello" },
    } as never);
    expect(claimSessionDeliveryAttempt(delivery.id, Date.now(), 60_000)).toBeDefined();
    return delivery.id;
  }
  const send = (target: string, headers: Record<string, string>, body: Record<string, unknown> = {}) =>
    h.request("POST", `/api/sessions/${target}/message`, { bearer: true, headers, body: { message: "hello", role: "notification", ...body } });

  it("is let in only on a delivery the ledger shows claimed, in flight and addressed to that chat; the gateway's token alone is still the operator", async () => {
    await pointDeliveriesAtTheWorld();
    const { DELIVERY_ID_HEADER } = await import("../../gateway/own-delivery.js");
    // The retry sweep, armed by the deliveries of earlier tests, would claim a pending row this test leaves unleased on purpose.
    (await import("../../sessions/callbacks.js")).__resetCallbackRetrySweepForTest();
    const samsChat = await chat(s.sams, "other");
    const otherChat = await chat(s.sams, "other");
    // The token alone, with no delivery: the operator, who may not read a second owner's chat.
    expect((await send(samsChat, {})).status).toBe(404);
    // A delivery id that names nothing, one for another chat, and one that is not in flight.
    expect((await send(samsChat, { [DELIVERY_ID_HEADER]: "no-such-delivery" })).status).toBe(404);
    const forOther = await claimed(otherChat, "other-chat");
    expect((await send(samsChat, { [DELIVERY_ID_HEADER]: forOther }, { callbackDeliveryId: forOther })).status).toBe(404);
    const idle = registry.claimSessionDelivery({
      targetSessionId: samsChat, sourceKind: "session", sourceId: samsChat, sourceAttempt: `probe:unleased:${Math.random()}`,
      sourceOutcome: "probe", sourceVersion: 1, deliveryKind: "parent-completion", payload: { message: "hello", displayMessage: "hello" },
    } as never).delivery.id;
    expect((await send(samsChat, { [DELIVERY_ID_HEADER]: idle }, { callbackDeliveryId: idle })).status).toBe(404);
    // One claimed for this chat goes in, and is the one it is: sent again once accepted, it is the operator again.
    const mine = await claimed(samsChat, "this-chat");
    const accepted = await send(samsChat, { [DELIVERY_ID_HEADER]: mine }, { callbackDeliveryId: mine });
    expect(accepted.status, accepted.text).toBeLessThan(300);
    expect(kinds(samsChat).find((delivery) => delivery.status === "accepted")).toBeDefined();
    expect((await send(samsChat, { [DELIVERY_ID_HEADER]: mine }, { callbackDeliveryId: mine })).status).toBe(404);
    // A lease that has run out: the delivery is still pending and still has its attempts, and is nothing.
    const stale = await claimed(samsChat, "stale");
    h.db.prepare("UPDATE callback_deliveries SET next_attempt_at = last_attempt_at WHERE id = ?").run(stale);
    expect((await send(samsChat, { [DELIVERY_ID_HEADER]: stale }, { callbackDeliveryId: stale })).status).toBe(404);
    // The id opens the message route only: reading the chat, or any other route about it, is still the operator's.
    const open = await claimed(samsChat, "open-routes");
    const read = await h.request("GET", `/api/sessions/${samsChat}`, { bearer: true, headers: { [DELIVERY_ID_HEADER]: open } });
    expect(read.status).toBe(404);
    const other = await h.request("POST", `/api/sessions/${samsChat}/compact`, { bearer: true, headers: { [DELIVERY_ID_HEADER]: open }, body: {} });
    expect(other.status).toBe(404);
    // The delivery's id with somebody else's credentials is nothing: it is the gateway's token and the ledger together.
    const plannerChat = await chat(s.planner, "op");
    const forPlanner = await claimed(plannerChat, "planner");
    const byCookie = await h.request("POST", `/api/sessions/${plannerChat}/message`, {
      cookie: s.other.cookie, headers: { [DELIVERY_ID_HEADER]: forPlanner }, body: { message: "hello", role: "notification", callbackDeliveryId: forPlanner },
    });
    expect(byCookie.status).toBe(404);
  });

  it("lets a delivery's id in only for that delivery's own message: the header and the body must name the same one, and the ledger's words are stored", async () => {
    await pointDeliveriesAtTheWorld();
    const { DELIVERY_ID_HEADER } = await import("../../gateway/own-delivery.js");
    const chatOfSam = await chat(s.sams, "other");
    const claimedWith = (words: string): string => {
      const { delivery } = registry.claimSessionDelivery({
        targetSessionId: chatOfSam, sourceKind: "session", sourceId: chatOfSam, sourceAttempt: `probe:words:${Math.random()}`,
        sourceOutcome: "probe", sourceVersion: 1, deliveryKind: "parent-completion", payload: { message: words, displayMessage: words },
      } as never);
      expect(registry.claimSessionDeliveryAttempt(delivery.id, Date.now(), 60_000)).toBeDefined();
      return delivery.id;
    };
    const stored = (): string[] => registry.getMessages(chatOfSam).map((message) => String(message.content));
    const mine = claimedWith("the ledger's own words");
    const other = claimedWith("some other delivery's words");
    // The right header and no id in the body: any text it likes would go in. Refused, and nothing stored.
    expect((await send(chatOfSam, { [DELIVERY_ID_HEADER]: mine }, { message: "my own words" })).status).toBe(404);
    // The right header and another valid delivery's id in the body.
    expect((await send(chatOfSam, { [DELIVERY_ID_HEADER]: mine }, { message: "my own words", callbackDeliveryId: other })).status).toBe(404);
    expect(stored().join("\n")).not.toContain("my own words");
    expect(stored()).toEqual([]);
    // Both naming the same one, with other text in the body: the ledger's text is what is stored.
    const sent = await send(chatOfSam, { [DELIVERY_ID_HEADER]: mine }, { message: "my own words", callbackDeliveryId: mine });
    expect(sent.status, sent.text).toBeLessThan(300);
    expect(stored().join("\n")).toContain("the ledger's own words");
    expect(stored().join("\n")).not.toContain("my own words");
  });

  it("is let into a scheduler run's session on a member's calendar, which the operator may not open, and not without it", async () => {
    await pointDeliveriesAtTheWorld();
    const { DELIVERY_ID_HEADER } = await import("../../gateway/own-delivery.js");
    const run = await chat(null);
    h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES (?, ?, 'manual', 'running', 'f', ?, ?)")
      .run(`run_${Math.random()}`, s.other.slot, new Date().toISOString(), run);
    expect((await send(run, {})).status).toBe(404);
    const mine = await claimed(run, "run");
    const accepted = await send(run, { [DELIVERY_ID_HEADER]: mine }, { callbackDeliveryId: mine });
    expect(accepted.status, accepted.text).toBeLessThan(300);
  });

  it("is what a child's reply is, so a session with another person behind it cannot name a personal agent's chat as its child's parent", async () => {
    await pointDeliveriesAtTheWorld();
    const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
    const planner = await chat(s.planner, "op");
    const alice = await chat("alice", "other");
    const started = await tool(alice, "POST", "/api/sessions", { prompt: "x", employee: "alice", parentSessionId: planner });
    expect(started.status, started.text).toBeLessThan(300);
    // The parent it was given is the session that asked, not the planner's chat.
    expect(registry.getSession(started.body.id as string)?.parentSessionId).toBe(alice);
    registry.updateSession(started.body.id as string, { attemptToken: "attempt-1" });
    await notifyParentSessionAndWait(registry.getSession(started.body.id as string)!, { result: "what is on the board?" }, { alwaysNotify: true });
    await wait(400);
    expect(kinds(planner)).toEqual([]);
    expect(kinds(alice).length).toBe(1);
  });

  it("brings the planner's own children's replies back to it, accepted", async () => {
    await pointDeliveriesAtTheWorld();
    const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
    const planner = await chat(s.planner, "op");
    // Its chat holds back its writes from anybody off the personal board, so the child that answers it is the person's own.
    const started = await tool(planner, "POST", "/api/sessions", { prompt: "x", employee: "scribe" });
    expect(started.status, started.text).toBeLessThan(300);
    const child = registry.getSession(started.body.id as string)!;
    expect(child.parentSessionId).toBe(planner);
    registry.updateSession(child.id, { attemptToken: "attempt-1" });
    await notifyParentSessionAndWait(registry.getSession(child.id)!, { result: "the board has three Todos" }, { alwaysNotify: true });
    expect(await settled(planner, "parent-completion")).toBe("accepted");
  });
});

describe("a chat of one that has gone, in the calendar", () => {
  it("opens neither its starter's calendar nor the external event names once its row and file are gone", async () => {
    await w.makePersonalEmployee(h, s.opBoard, "@operator", "temp-two");
    await w.reloadOrg(h);
    const started = await op("POST", "/api/sessions", { employee: "temp-two", prompt: "hi" });
    expect(started.status, started.text).toBe(201);
    const sessionId = started.body.id as string;
    const reader = { kind: "session" as const, sessionId, employee: "temp-two" };
    const { sessionCalendars } = await import("../../calendar/privacy/session-calendars.js");
    const { readsExternalEvents } = await import("../../calendar/privacy/readable.js");
    expect([sessionCalendars(h.db, reader).opens("@operator"), readsExternalEvents(h.db, reader, "@operator")]).toEqual([true, true]);
    standing.removePersonalEmployee(h.db, "temp-two");
    fs.rmSync(employeeFile(s.opBoard, "temp-two"));
    await w.reloadOrg(h);
    expect(sessionCalendars(h.db, reader).opens("@operator")).toBe(false);
    expect(readsExternalEvents(h.db, reader, "@operator")).toBe(false);
  });
});

describe("a name given to another person's agent", () => {
  it("does not hand the old chat to the new person: a chat started as Sam's reads nothing once the name is the operator's", async () => {
    const id = await chat(s.sams);
    expect(await readsTodo(id, s.otherTodo)).toBe(200);
    const file = employeeFile(s.otherBoard, s.sams);
    const was = fs.readFileSync(file, "utf-8");
    const row = h.db.prepare("SELECT * FROM personal_employees WHERE employee = ?").get(s.sams) as { department: string; person: string };
    try {
      fs.rmSync(file);
      w.writeEmployee(s.opBoard, s.sams);
      await w.reloadOrg(h);
      h.db.prepare("UPDATE personal_employees SET department = ?, person = '@operator' WHERE employee = ?").run(s.opBoard, s.sams);
      expect(standing.employeeStanding(h.db, s.sams)).toMatchObject({ kind: "personal", person: "@operator" });
      expect([await readsTodo(id, s.opTodo), await readsTodo(id, s.otherTodo)]).toEqual([404, 404]);
      // A chat of the new person's own, made now, reads as them.
      expect(await readsTodo(await chat(s.sams), s.opTodo)).toBe(200);
    } finally {
      h.db.prepare("UPDATE personal_employees SET department = ?, person = ? WHERE employee = ?").run(row.department, row.person, s.sams);
      fs.rmSync(employeeFile(s.opBoard, s.sams));
      fs.writeFileSync(file, was);
      await w.reloadOrg(h);
    }
  });
});

describe("a file in the department that no row backs, changed through the organisation's route", () => {
  it("is refused, and the answer carries no persona", async () => {
    for (const employee of [s.stray]) {
      const changed = await sam("PATCH", `/api/org/employees/${employee}`, { persona: "mine now" });
      expect([changed.status, changed.body.code]).toEqual([409, "personal_employee"]);
      expect(JSON.stringify(changed.body)).not.toContain("private words");
    }
  });
});

describe("a renamed or linked file", () => {
  it("is known by its own name: and a link to an agent's file reads as the file", async () => {
    const { readsUnreadablePersona } = await import("../../gateway/org-file-read.js");
    const hidesPlanner = (name: string) => name !== s.planner;
    const home = process.env.HUNDREDFOLD_HOME!;
    fs.mkdirSync(path.join(home, "org", "ops"), { recursive: true });
    fs.writeFileSync(path.join(home, "org", "ops", "renamed-by-hand.yaml"), `name: ${s.planner}\npersona: x\n`);
    expect(readsUnreadablePersona(home, "org/ops/renamed-by-hand.yaml", `name: ${s.planner}\npersona: x\n`, hidesPlanner)).toBe(true);
    expect(readsUnreadablePersona(home, "org/ops/renamed-by-hand.yaml", "name: alice\npersona: x\n", hidesPlanner)).toBe(false);
    fs.rmSync(path.join(home, "org", "ops", "renamed-by-hand.yaml"));
    fs.mkdirSync(path.join(home, "knowledge"), { recursive: true });
    const link = path.join(home, "knowledge", "zz-link.yaml");
    fs.symlinkSync(employeeFile(s.opBoard, s.planner), link);
    try {
      expect((await sam("GET", `/api/knowledge/read?path=${encodeURIComponent("knowledge/zz-link.yaml")}`)).status).toBe(404);
      expect((await op("GET", `/api/knowledge/read?path=${encodeURIComponent("knowledge/zz-link.yaml")}`)).status).toBe(200);
    } finally {
      fs.rmSync(link);
    }
  });
});

describe("every way of writing into a session records who wrote", () => {
  const behindOf = (id: string): string[] => (h.db.prepare("SELECT person FROM session_people WHERE session_id = ? ORDER BY person").pluck().all(id) as string[]);
  const sourceOf = (file: string): string => fs.readFileSync(path.join(src, file), "utf-8");
  const walkSource = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : walkSource(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });

  /**
   * Every route the gateway's two tables list that names a session in its path and is not a read, with how what it writes is
   * recorded: `records` says the file whose code does, and `none` that it puts no words into the session. A route added to a table
   * without a line here fails this test, so a new way of writing into a session cannot go in without saying who is behind it.
   */
  const WRITES_INTO_A_SESSION: Record<string, { records: [file: string, call: string] | "none"; note: string }> = {
    "POST /api/sessions/:id/message": { records: ["gateway/api.ts", "recordWriters("], note: "a message, whoever sends it; a delivery the gateway claims records its people when it is claimed" },
    "POST /api/sessions/:id/scheduled-messages": { records: ["gateway/api.ts", "recordWriters("], note: "kept as the account that set it, and sent through the message route as them when it is due" },
    "PATCH /api/scheduled-messages/:id": { records: ["gateway/scheduled-messages-api.ts", "recordWriters("], note: "whoever edits the words is behind the chat they will go to" },
    "DELETE /api/scheduled-messages/:id": { records: "none", note: "cancels" },
    "POST /api/scheduled-messages/:id/send": { records: ["gateway/api.ts", "recordWriters("], note: "sent through the message route as whoever set it" },
    "POST /api/sessions/:id/attachments": { records: ["gateway/session-file-read.ts", "recordWriters("], note: "a file pushed into the chat" },
    "POST /api/sessions/:id/duplicate": { records: ["gateway/api.ts", "recordCopy("], note: "a copy has everybody behind its source, and whoever copied it" },
    "POST /api/sessions/:id/stop": { records: "none", note: "no words" },
    "POST /api/sessions/:id/compact": { records: "none", note: "the session's own turn, no words of anyone's" },
    "POST /api/sessions/:id/detach": { records: "none", note: "no words" },
    "POST /api/sessions/:id/reattach": { records: "none", note: "no words" },
    "PUT /api/sessions/:id": { records: "none", note: "a title and a model, no words to the engine" },
    "PATCH /api/sessions/:id": { records: "none", note: "a title and a model, no words to the engine" },
    "DELETE /api/sessions/:id": { records: "none", note: "removes it" },
    "POST /api/sessions/:id/archive": { records: "none", note: "no words" },
    "POST /api/sessions/:id/unarchive": { records: "none", note: "no words" },
    "POST /api/sessions/:id/reset": { records: "none", note: "no words" },
    "POST /api/sessions/bulk-delete": { records: "none", note: "removes them" },
    "* /api/sessions/:id/queue*": { records: ["gateway/queue-routes.ts", "recordWriters("], note: "editing a queued message is writing it" },
    "* /api/sessions/:id/files/:mode": { records: "none", note: "reads a file" },
  };

  it("has a line for each route that names a session, from the route tables", async () => {
    const { SCOPED_ROUTES, REFUSED_ROUTES } = await import("../../gateway/department-scope/rules.js");
    const { OPERATOR_ONLY_ROUTES } = await import("../../gateway/control-plane-routes.js");
    const named = (route: string): boolean => /^\/api\/(sessions\/[^/]+|sessions\/bulk-delete|scheduled-messages)/.test(route);
    const found = new Set<string>();
    for (const row of SCOPED_ROUTES) if (row.method !== "GET" && named(row.route)) found.add(`${row.method} ${row.route}`);
    for (const [method, route] of OPERATOR_ONLY_ROUTES) if (method !== "GET" && named(route)) found.add(`${method} ${route}`);
    for (const route of Object.keys(REFUSED_ROUTES)) if (named(route)) found.add(`* ${route}`);
    // The refused table lists a route once whatever its method; what the scoped table lists by method is the same set.
    const { routePattern } = await import("../../gateway/department-scope/rules.js");
    const covered = (key: string): boolean => {
      const [method, pattern] = [key.slice(0, key.indexOf(" ")), key.slice(key.indexOf(" ") + 1)];
      const concrete = pattern.replace(/:[a-zA-Z]+/g, "x");
      return Object.keys(WRITES_INTO_A_SESSION).some((line) => {
        const [lineMethod, linePattern] = [line.slice(0, line.indexOf(" ")), line.slice(line.indexOf(" ") + 1)];
        return (lineMethod === "*" || lineMethod === method || method === "*") && routePattern(linePattern).test(concrete);
      });
    };
    expect([...found].filter((key) => !covered(key))).toEqual([]);
    // Every line still names a route the tables have.
    for (const key of Object.keys(WRITES_INTO_A_SESSION)) {
      const pattern = key.slice(key.indexOf(" ") + 1);
      expect([...found].some((one) => one.endsWith(` ${pattern}`) || routePattern(pattern).test(one.slice(one.indexOf(" ") + 1).replace(/:[a-zA-Z]+/g, "x"))), key).toBe(true);
    }
    for (const [key, entry] of Object.entries(WRITES_INTO_A_SESSION)) {
      expect(entry.note.length, key).toBeGreaterThan(5);
      if (entry.records !== "none") expect(sourceOf(entry.records[0]), `${key}: ${entry.records[0]}`).toContain(entry.records[1]);
    }
  });

  /** The ways that start or write into a session without a route naming it, from the callers in the source. */
  const CALLERS_SAY_WHO: Record<string, string[]> = {
    "spawnSession(": ["gateway/api.ts", "gateway/held/chats.ts", "gateway/member-chats.ts", "board-hooks/actions.ts", "calendar/hooks/actions.ts", "calendar/runs/session.ts", "apps/host/context-gateway.ts"],
    "runCronJob(": ["cron/scheduler.ts", "gateway/cron-api.ts"],
    "startTodoDispatcher(": ["gateway/api.ts", "gateway/todo-redispatch.ts", "board-walk/walk.ts", "gateway/member-start.ts"],
    "startPuttingInProgress(": ["gateway/held/todos.ts", "gateway/member-start.ts"],
    "wakeEmployeeOnTodo(": ["gateway/todo-comment-routing.ts", "decisions/service.ts", "gateway/todo-dispatch.ts"],
    "deliverIntoSessionOutcome(": ["gateway/todo-comment-routing.ts", "gateway/todo-session-tags.ts", "gateway/todo-employee-session.ts"],
  };
  it("is told by every caller of the ways that start or wake a session", () => {
    for (const [call, files] of Object.entries(CALLERS_SAY_WHO)) {
      const callers = walkSource(src)
        .filter((file) => new RegExp(`(?<![.\\w])${call.replace("(", "\\(")}`).test(fs.readFileSync(file, "utf-8")))
        .map((file) => path.relative(src, file)).filter((file) => !/(^|\/)(spawn-session|todo-dispatch|todo-employee-session|runner)\.ts$/.test(file) || files.includes(file));
      expect(callers.sort(), call).toEqual([...files].sort());
      // The app host hands on what its verb builds, which says who (`apps/host/sessions.ts`).
      for (const file of files.filter((one) => one !== "apps/host/context-gateway.ts")) expect(sourceOf(file), `${file} says who is behind ${call}`).toMatch(/\bbehind\b/);
    }
    expect(sourceOf("apps/host/sessions.ts")).toContain("behind: UNKNOWN_BEHIND");
    // A scheduled dispatch goes through the same start by the function it names, and says who armed it.
    expect(sourceOf("gateway/dispatch-schedule-fire.ts")).toMatch(/behind: caller\.kind === "session"/);
    // And the one door every connector message comes through, and the one place a session row is made.
    expect(sourceOf("gateway/connector-route.ts")).toContain("behind: OPERATOR_BEHIND");
    expect(sourceOf("gateway/server.ts")).toContain("routeConnectorMessage(sessionManager");
    expect(sourceOf("board-walk/route-turn.ts")).toContain("behind: NOBODY_BEHIND");
    for (const file of ["gateway/spawn-session.ts", "gateway/terminal-api.ts", "gateway/todo-employee-session.ts", "gateway/todo-dispatch.ts", "sessions/manager.ts"]) {
      expect(sourceOf(file), file).toMatch(/\bpeople\b/);
    }
    expect(sourceOf("gateway/api.ts")).toMatch(/people: behindStart\(/);
  });

  async function attachedTarget(): Promise<string> { return chat("alice", "op"); }

  it("a message, a pushed file and an edit of a queued message: the account that wrote is behind the chat", async () => {
    const target = await attachedTarget();
    expect((await sam("POST", `/api/sessions/${target}/message`, { message: "hello" })).status).toBeLessThan(300);
    expect(behindOf(target)).toEqual(["@operator", s.other.slot].sort());
    const filed = await attachedTarget();
    const pushed = await sam("POST", `/api/sessions/${filed}/attachments`, { content: "dentist on Thursday", filename: "note.txt" });
    expect(pushed.status, pushed.text).toBeLessThan(300);
    expect(behindOf(filed)).toContain(s.other.slot);
    const queued = await attachedTarget();
    const item = registry.enqueueQueueItem(queued, `web:${queued}`, "hold this");
    registry.updateSession(queued, { status: "running" });
    h.db.prepare("UPDATE queue_items SET status = 'pending' WHERE id = ?").run(item);
    const edited = await sam("PATCH", `/api/sessions/${queued}/queue/${item}`, { prompt: "hold that" });
    expect(edited.status, edited.text).toBeLessThan(300);
    expect(behindOf(queued)).toContain(s.other.slot);
  });

  it("a message set for later: sent as whoever set it, and an edit puts the editor behind the chat", async () => {
    const target = await attachedTarget();
    const sendAt = new Date(Date.now() + 3_600_000).toISOString();
    const made = await sam("POST", `/api/sessions/${target}/scheduled-messages`, { message: "later", sendAt });
    expect(made.status, made.text).toBeLessThan(300);
    const id = made.body.scheduledMessage.id as string;
    // Not yet written: nobody but the operator who owns the chat is behind it.
    expect(behindOf(target)).toEqual(["@operator"]);
    const edited = await op("PATCH", `/api/scheduled-messages/${id}`, { message: "sooner" });
    expect(edited.status, edited.text).toBeLessThan(300);
    expect(behindOf(target)).toEqual(["@operator", s.op.slot].sort());
    // Due: it is sent through the message route as the one who set it.
    const { GATEWAY_INFO_FILE } = await import("../../shared/paths.js");
    const { GATEWAY_TOKEN } = await import("./accounts-harness.js");
    fs.writeFileSync(GATEWAY_INFO_FILE, JSON.stringify({ port: Number(new URL(h.baseUrl).port), host: "127.0.0.1", token: GATEWAY_TOKEN, pid: process.pid }));
    const queue = h.context.sessionManager.getQueue();
    for (const name of ["releaseCallbackDrain", "holdForCallbackDrain", "hasInFlightItem", "isRunning", "isPaused", "clearCancelled"]) queue[name] ??= () => false;
    const { fireScheduledMessage } = await import("../../sessions/scheduled-message-fire.js");
    const fired = await fireScheduledMessage(id, {});
    expect(fired?.sent, JSON.stringify(fired?.message)).toBe(true);
    expect(behindOf(target)).toEqual(["@operator", s.op.slot, s.other.slot].sort());
  });

  it("a spoken word, typing in the terminal view and a copy: the person speaking or typing is behind the chat", async () => {
    const spoken = await attachedTarget();
    const { deliverVoiceMessage } = await import("../../voice/deliver.js");
    await deliverVoiceMessage(h.context, { sessionId: spoken, text: "what is on Thursday?", envelope: "", meta: {}, mode: "queue", operator: true, behind: [s.other.slot] } as never);
    expect(behindOf(spoken)).toEqual(["@operator", s.other.slot].sort());
    const unsaid = await attachedTarget();
    await deliverVoiceMessage(h.context, { sessionId: unsaid, text: "and Friday?", envelope: "", meta: {}, mode: "queue", operator: true } as never);
    expect(behindOf(unsaid)).toEqual(["@operator", "unknown"].sort());

    const typed = await attachedTarget();
    const { attachPtyWebSocket } = await import("../../gateway/pty-ws.js");
    const handlers = new Map<string, (data: Buffer) => void>();
    const ws = { readyState: 1, OPEN: 1, send: () => {}, close: () => {}, on: (event: string, handler: (data: Buffer) => void) => { handlers.set(event, handler); } };
    const engine = {
      subscribeWithSnapshot: () => ({ snapshot: new Promise(() => {}), start: () => {}, unsubscribe: () => {} }),
      writeStdin: () => {}, writeRaw: () => {}, setViewing: () => {}, hasWarmPty: () => true, resizePty: () => {}, exitNotice: () => undefined, restartPty: () => {},
    };
    attachPtyWebSocket(ws as never, typed, engine as never, { reader: () => ({ kind: "person", slots: ["@operator"] }), behind: () => [s.other.slot] });
    handlers.get("message")?.(Buffer.from(JSON.stringify({ type: "input", data: "ls\n" })));
    expect(behindOf(typed)).toEqual(["@operator", s.other.slot].sort());

    const { recordCopy } = await import("../../calendar/privacy/people-writes.js");
    const { NOTE_NOBODY } = await import("../../calendar/privacy/session-people.js");
    const original = await attachedTarget();
    const copy = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never).id;
    recordCopy(h.db, original, copy, [s.other.slot], NOTE_NOBODY);
    expect(behindOf(copy)).toEqual(["@operator", s.other.slot].sort());
  });

  it("Run now on a cron job is the person who pressed it; the schedule is nobody", async () => {
    const seen: unknown[] = [];
    const original = h.context.sessionManager.route;
    h.context.sessionManager.route = (async (_msg: unknown, _connector: unknown, opts: { behind?: unknown }) => { seen.push(opts.behind); return undefined; }) as never;
    try {
      const made = await op("POST", "/api/cron", { id: "j-run-now", name: "Ask alice", schedule: "0 9 * * *", employee: "alice", prompt: "Hello" });
      expect(made.status, made.text).toBeLessThan(300);
      expect((await sam("POST", "/api/cron/j-run-now/trigger", {})).status).toBeLessThan(300);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect((await op("POST", "/api/cron/j-run-now/trigger", {})).status).toBeLessThan(300);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(seen).toEqual([[s.other.slot], [s.op.slot]]);
      await op("DELETE", "/api/cron/j-run-now");
    } finally {
      h.context.sessionManager.route = original;
    }
  });

  it("a comment that wakes it, and a reply to one, carry the commenter; a child's reply carries the child's people", async () => {
    const todo = (await op("POST", "/api/work-items", { title: "Woken by a comment", department: "ops" })).body.workItem.id as string;
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: "@alice what do you think?" })).status).toBeLessThan(300);
    const woken = registry.listSessionsByWorkItem(todo).find((session) => session.employee === "alice")!;
    expect(behindOf(woken.id)).toEqual([s.other.slot]);
    registry.updateSession(woken.id, { status: "idle" });
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: "@alice and I?" })).status).toBeLessThan(300);
    expect(behindOf(woken.id)).toEqual([s.op.slot, s.other.slot].sort());
  });
});
