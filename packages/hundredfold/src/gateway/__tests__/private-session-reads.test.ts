import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/**
 * FR-078 on the session reads: a session carrying private content, by being linked to a private Todo or by having
 * received some, is read by the board's members and by itself. Everyone else is answered as for no session at all.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let gate: typeof import("../private-session-gate.js");
let linked: string;
let marked: string;
let open: string;
let todoId: string;

function newSession(employee: string | null, title: string): string {
  const session = registry.createSession({
    engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, title, ...(employee ? { employee } : {}),
  } as never);
  registry.insertMessage(session.id, "user", `${title} zebrafish`);
  return session.id;
}

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

let outsider: string;
let insider: string;

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
  gate = await import("../private-session-gate.js");
  outsider = newSession("route-worker", "outsider");
  insider = newSession("insider", "insider");
  todoId = (await call("POST", "/api/work-items", { title: "roof", department: "home" })).body.workItem.id;
  linked = newSession("insider", "linked chat");
  db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todoId, linked);
  marked = newSession("insider", "marked chat");
  open = newSession("route-worker", "open chat");
  for (const id of [linked, marked, open]) db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(outsider, id);
  for (const id of [linked, marked, open]) registry.pinChat(id);
});
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
  markSession(db, marked, "home");
});

const READS = ["", "/messages", "/children", "/context?message=none", "/transcript", "/queue", "/waits"];

describe("a session carrying private content", () => {
  it.each(READS)("answers GET %s to a non-member as for no session at all", async (suffix) => {
    for (const id of [linked, marked]) {
      const refused = await call("GET", `/api/sessions/${id}${suffix}`, undefined, asSession(outsider));
      const unknown = await call("GET", `/api/sessions/11111111-1111-4111-8111-111111111111${suffix}`, undefined, asSession(outsider));
      expect(refused.status, `${id}${suffix}`).toBe(404);
      expect(refused.body).toEqual(unknown.body);
    }
  });

  it("is read by a member, by the operator and by itself", async () => {
    for (const headers of [asSession(insider), {}, asSession(marked)]) {
      expect((await call("GET", `/api/sessions/${marked}`, undefined, headers)).status).toBe(200);
    }
  });

  it("is left out of the flat list of an open Todo's sessions", async () => {
    const todo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id;
    db.prepare("UPDATE sessions SET work_item_id = ? WHERE id IN (?, ?)").run(todo, marked, open);
    try {
      const reply = await call("GET", `/api/work-items/${todo}/sessions`, undefined, asSession(outsider));
      expect(reply.status).toBe(200);
      expect(JSON.stringify(reply.body)).toContain(open);
      expect(idsIn(reply.body)).toEqual([]);
      expect(JSON.stringify(reply.body)).not.toContain("marked chat");
    } finally {
      db.prepare("UPDATE sessions SET work_item_id = NULL WHERE id IN (?, ?)").run(marked, open);
    }
  });

  it("is named to a non-member by nothing its parent waits on", async () => {
    registry.updateSession(marked, { status: "running" });
    try {
      const reply = await call("GET", `/api/sessions/${outsider}/waits`, undefined, asSession(outsider));
      expect(reply.status).toBe(200);
      expect(JSON.stringify(reply.body)).not.toContain("marked chat");
    } finally {
      registry.updateSession(marked, { status: "idle" });
    }
  });

  // Its answer would go back to whoever asked.
  it("takes no message from a session off the board, but from the one it reports to and its own children", async () => {
    const [boss, stranger, member] = [newSession("route-worker", "boss"), newSession("route-worker", "stranger"), newSession("insider", "member")];
    const [asked, child] = [newSession("insider", "asked"), newSession("route-worker", "child")];
    markSession(db, asked, "home");
    db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(boss, asked);
    db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(asked, child);
    const ask = async (from: string, to = asked) => (await call("POST", `/api/sessions/${to}/message`, { message: "what is the quote?" }, asSession(from))).status;
    expect([await ask(stranger), await ask(stranger, "11111111-1111-4111-8111-111111111111")]).toEqual([404, 404]);
    for (const from of [boss, child, member]) expect(await ask(from), from).toBeLessThan(300);
  });

  it("is not handed a brief by a delegation from off the board, which it would answer", async () => {
    const todo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id;
    // The delegator is the Todo's assignee, so only the private session stands in the way.
    db.prepare("UPDATE work_items SET assignee = 'route-worker' WHERE id = ?").run(todo);
    const working = newSession("insider", "working");
    markSession(db, working, "home");
    db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo, working);
    const delegator = newSession("route-worker", "delegator");
    const reply = await call("POST", "/api/delegations", { workItemId: todo, employee: "insider", task: "what is the quote?" }, asSession(delegator));
    expect([reply.status, reply.body.code], JSON.stringify(reply.body)).toEqual([409, "private_session"]);
  });

  // A scheduler run is linked to no Todo: its marks are the only record of what its transcript holds.
  it("is decided by its marks alone", async () => {
    const run = registry.createSession({ engine: "codex", source: "cron", sourceRef: "cron:run", employee: "insider" } as never).id;
    markSession(db, run, "home");
    expect(registry.getSession(run)!.workItemId ?? null).toBeNull();
    const read = async (who: string) => (await call("GET", `/api/sessions/${run}/messages`, undefined, asSession(who))).status;
    expect([await read(outsider), await read(insider)]).toEqual([404, 200]);
    expect(JSON.stringify((await call("GET", "/api/sessions?limit=0", undefined, asSession(outsider))).body)).not.toContain(run);
  });

  // Only a person may copy, rename or archive, and the operator is not on a board a member made private.
  it("is not copied, renamed or archived back to an operator who is not on the board", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const member = createUser(db, { email: "mia@example.test", displayName: "mia", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    upsertGrant(db, { userId: member.id, department: "home", role: "owner", grantedBy: "@operator" });
    makePrivate(db, "home", { changedBy: `user:${member.id}` });
    for (const [method, suffix, body] of [["POST", "/duplicate", {}], ["PATCH", "", { title: "renamed" }], ["POST", "/archive", {}]] as const) {
      expect((await call(method, `/api/sessions/${marked}${suffix}`, body)).status, `${method} ${suffix}`).toBe(404);
    }
    expect(registry.getSession(marked)).toMatchObject({ title: "marked chat" });
  });
});

const LISTS = [
  "/api/sessions", "/api/sessions?limit=0", "/api/sessions?pinned=1", "/api/sessions?q=chat", "/api/sessions?group=insider",
  "/api/search/sessions?text=chat", "/api/search/messages?q=zebrafish",
];

const idsIn = (body: unknown): string[] => {
  const text = JSON.stringify(body);
  return [linked, marked].filter((id) => text.includes(id));
};

describe("session lists and searches", () => {
  it.each(LISTS)("%s leaves out what the caller may not read", async (url) => {
    expect(idsIn((await call("GET", url, undefined, asSession(outsider))).body)).toEqual([]);
    // Agents' default lists leave private boards out, members' too; a person keeps their own.
    expect(idsIn((await call("GET", url, undefined, asSession(insider))).body)).toEqual([]);
    expect(idsIn((await call("GET", url)).body).length).toBeGreaterThan(0);
  });

  it("shows a member the sessions it names, and a non-member nothing for naming them", async () => {
    for (const url of [`/api/sessions?idPrefix=${marked.slice(0, 8)}`, `/api/search/messages?q=zebrafish&sessionId=${marked}`]) {
      expect(idsIn((await call("GET", url, undefined, asSession(insider))).body), url).toEqual([marked]);
      expect(idsIn((await call("GET", url, undefined, asSession(outsider))).body), url).toEqual([]);
    }
  });

  it("leaves them out of a parent's children", async () => {
    const children = await call("GET", `/api/sessions/${outsider}/children`, undefined, asSession(outsider));
    expect(children.status).toBe(200);
    expect(JSON.stringify(children.body)).toContain(open);
    expect(idsIn(children.body)).toEqual([]);
  });

  it("leaves them out of a Todo's session tree", async () => {
    const tree = await call("GET", `/api/work-items/${todoId}/sessions?tree=1`, undefined, asSession(insider));
    expect(idsIn(tree.body)).toContain(linked);
    const openTodo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id;
    db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(openTodo, marked);
    const reply = await call("GET", `/api/work-items/${openTodo}/sessions?tree=1`, undefined, asSession(outsider));
    db.prepare("UPDATE sessions SET work_item_id = NULL WHERE id = ?").run(marked);
    expect(reply.status).toBe(200);
    expect(idsIn(reply.body)).toEqual([]);
  });

  it("is unchanged while no board is private", async () => {
    clearPrivacy(db);
    for (const url of LISTS) expect(idsIn((await call("GET", url, undefined, asSession(outsider))).body).length, url).toBeGreaterThan(0);
  });
});

describe("the sockets that stream a session", () => {
  it("do not open for someone who may not read it", () => {
    const nobody = () => ({ kind: "nobody" as const });
    const operator = () => ({ kind: "person" as const, slots: ["@operator"] });
    for (const url of [`/ws/pty/${marked}`, `/ws/voice/${linked}?resume=1`]) {
      expect(gate.hidesSessionSocket(url, nobody), url).toBe(true);
      expect(gate.hidesSessionSocket(url, operator), url).toBe(false);
    }
    expect(gate.hidesSessionSocket(`/ws/pty/${open}`, nobody)).toBe(false);
    expect(gate.hidesSessionSocket("/ws", nobody)).toBe(false);
  });
});
