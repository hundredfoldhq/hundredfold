import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, encodedId, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/**
 * Four edges of the private-content rules: what a session that has read something private may still do to a Todo's
 * dates (FR-078, plan call C49), delegating a Todo to a board the operator is not on (FR-073), the two answers for a
 * Todo that is hidden and one that is not there (FR-073), and a session's own id read through an encoded path (FR-078).
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");
fs.writeFileSync(path.join(home, "org", "resident.yaml"),
  "name: resident\ndisplayName: Resident\ndepartment: household\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
}, 60_000);
afterAll(stopRouteHarness);
beforeEach(() => clearPrivacy(db));

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const newSession = (employee: string, extra: Record<string, unknown> = {}): string =>
  registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee, ...extra } as never).id;
const createTodo = async (body: Record<string, unknown>): Promise<{ id: string; version: number }> => {
  const made = (await call("POST", "/api/work-items", body)).body.workItem;
  return { id: made.id, version: made.version };
};
const missingLike = (id: string): string => `${id.slice(0, id.lastIndexOf("-"))}-99999`;
const todoOf = async (id: string) => (await call("GET", `/api/work-items/${id}`)).body.workItem;

describe("a session carrying private content may change a Todo's dates and nothing else (plan call C49)", () => {
  let open: string;
  let marked: string;
  const DUE = "2027-03-01T10:00:00.000Z";
  const START = "2027-02-01T10:00:00.000Z";

  beforeEach(async () => {
    makePrivate(db, "home");
    grantEmployee(db, "home", "insider");
    open = (await createTodo({ title: "release", department: "platform" })).id;
    marked = newSession("insider");
    markSession(db, marked, "home");
  });

  const edit = async (body: Record<string, unknown>, id = open, from = marked) => {
    const { version } = await todoOf(id);
    return call("PATCH", `/api/work-items/${id}`, { expectedVersion: version, ...body }, asSession(from));
  };

  it("sets and clears its due and start dates, together or apart", async () => {
    for (const body of [{ dueAt: DUE }, { startAt: START }, { dueAt: null }, { dueAt: DUE, startAt: START }]) {
      const reply = await edit(body);
      expect(reply.status, JSON.stringify([body, reply.body])).toBe(200);
    }
    expect(await todoOf(open)).toMatchObject({ dueAt: DUE, startAt: START });
  });

  it("sets them by the version header alone, as the tool's retry does", async () => {
    const { version } = await todoOf(open);
    const reply = await call("PATCH", `/api/work-items/${open}`, { dueAt: DUE }, { ...asSession(marked), "if-match": `"${version}"` });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
  });

  // Each of these is refused with the mark's own code, and the Todo is left as it was.
  it.each([
    ["a reason", { dueAt: DUE, reason: "the roofer is in on Monday" }],
    ["a title beside the date", { dueAt: DUE, title: "roofer Monday" }],
    ["a body beside the date", { startAt: START, body: "roofer Monday" }],
    ["a person beside the date", { dueAt: DUE, assignee: "insider" }],
    ["a priority beside the date", { dueAt: DUE, priority: 1 }],
    ["a department beside the date", { dueAt: DUE, department: "home" }],
    ["an idempotency key, which is kept as text", { dueAt: DUE, idempotencyKey: "the roofer is in on Monday" }],
    ["a date-only flag beside the date", { dueAt: DUE, dueDateOnly: false }],
    ["a date that is an object, which could carry words", { dueAt: { note: "the roofer is in on Monday" } }],
    ["a date that is a number", { startAt: 1_800_000_000 }],
    ["no date at all", { title: "roofer Monday" }],
  ])("is refused %s", async (_name, body) => {
    const before = await todoOf(open);
    const reply = await edit(body);
    expect([reply.status, reply.body.code], JSON.stringify(reply.body)).toEqual([403, "private_mark"]);
    expect(await todoOf(open)).toEqual(before);
  });

  it("is refused a version that is not a number, which would be kept as the text it was sent as", async () => {
    const reply = await call("PATCH", `/api/work-items/${open}`, { dueAt: DUE, expectedVersion: "the roofer is in" }, asSession(marked));
    expect([reply.status, reply.body.code]).toEqual([403, "private_mark"]);
  });

  it("still cannot change the date of a Todo on a private board it is not on, which answers as for one that is not there", async () => {
    makePrivate(db, "vault");
    const hidden = (await createTodo({ title: "deed", department: "vault" })).id;
    const reply = await edit({ dueAt: DUE }, hidden);
    expect(reply.status).toBe(404);
    expect((await todoOf(hidden)).dueAt).toBeNull();
  });

  it("is still held to what the route reads as a date, and the text it was sent is kept nowhere", async () => {
    const reply = await edit({ dueAt: "the roofer is in on Monday" });
    expect([reply.status, reply.body.code]).toEqual([400, "todo_invalid_patch"]);
    expect(JSON.stringify(reply.body)).not.toContain("roofer");
    expect(JSON.stringify(db.prepare("SELECT detail FROM work_item_events WHERE work_item_id = ?").all(open))).not.toContain("roofer");
  });

  it("is still held to the department scope its session is bound to", async () => {
    db.prepare("UPDATE sessions SET scope_department = 'ops' WHERE id = ?").run(marked);
    const before = await todoOf(open);
    const reply = await edit({ dueAt: DUE });
    expect(reply.status).toBeGreaterThanOrEqual(403);
    expect(reply.body.code, JSON.stringify(reply.body)).not.toBe("private_mark");
    expect(await todoOf(open)).toEqual(before);
  });

  it("still writes a whole private board's Todo as before", async () => {
    const mine = (await createTodo({ title: "roof", department: "home" })).id;
    expect((await edit({ title: "roof quote" }, mine)).status).toBe(200);
  });
});

describe("delegating a Todo moves it to the delegate's board", () => {
  /** A private board a member made, which the operator is not on, and an open Todo that has not yet been given to anyone. */
  async function boardOfOthers(): Promise<{ id: string }> {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const member = createUser(db, { email: `mia${Math.random()}@example.test`, displayName: "mia", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    upsertGrant(db, { userId: member.id, department: "household", role: "owner", grantedBy: "@operator" });
    makePrivate(db, "household", { changedBy: `user:${member.id}` });
    return createTodo({ title: "paint the hall", department: "platform" });
  }

  it("is refused when that board is private and the operator is not on it, without naming the board", async () => {
    const { id } = await boardOfOthers();
    const reply = await call("POST", "/api/delegations", { workItemId: id, employee: "resident", task: "paint it" });
    expect(reply.status, JSON.stringify(reply.body)).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(reply.body)).not.toContain("household");
    expect(await todoOf(id)).toMatchObject({ department: "platform", assignee: null });
    expect(registry.listSessionsByWorkItem(id)).toEqual([]);
  });

  it("is refused for a new task too, which would be made on that board", async () => {
    await boardOfOthers();
    const reply = await call("POST", "/api/delegations", { employee: "resident", task: "paint it" });
    expect([reply.status, reply.body.code], JSON.stringify(reply.body)).toEqual([409, "private_board_unseen"]);
    expect(JSON.stringify(reply.body)).not.toContain("household");
    expect(registry.listSessions().filter((session) => session.employee === "resident")).toEqual([]);
  });

  it("is refused by assigning too, which moves it the same way", async () => {
    const { id } = await boardOfOthers();
    const reply = await call("POST", `/api/work-items/${id}/assign`, { assignee: "resident" });
    expect(reply.status, JSON.stringify(reply.body)).toBe(409);
    expect(JSON.stringify(reply.body)).not.toContain("household");
    expect(await todoOf(id)).toMatchObject({ department: "platform", assignee: null });
  });

  it("still lets the same caller assign a Todo that does not move, to an employee on its board or to the operator", async () => {
    const { id } = await boardOfOthers();
    for (const assignee of ["route-worker", "@operator"]) {
      const reply = await call("POST", `/api/work-items/${id}/assign`, { assignee });
      expect(reply.status, `${assignee}: ${JSON.stringify(reply.body)}`).toBe(200);
      expect((await todoOf(id)).department).toBe("platform");
    }
  });

  it("does not refuse a sub-Todo, which is on its root's board whoever it is given to, and stays readable", async () => {
    const { id: root } = await boardOfOthers();
    const step = (await call("POST", "/api/work-items", { title: "prime", parentId: root })).body.workItem.id as string;
    const assigned = await call("POST", `/api/work-items/${step}/assign`, { assignee: "resident" });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(200);
    const other = (await call("POST", "/api/work-items", { title: "paint", parentId: root })).body.workItem.id as string;
    const delegated = await call("POST", "/api/delegations", { workItemId: other, employee: "resident", task: "paint it" });
    expect(delegated.status, JSON.stringify(delegated.body)).toBe(201);
    for (const id of [step, other]) expect((await call("GET", `/api/work-items/${id}`)).status, id).toBe(200);
  });

  it("is refused to a session that is not on that board either", async () => {
    const { id } = await boardOfOthers();
    const reply = await call("POST", "/api/delegations", { workItemId: id, employee: "resident", task: "paint it" }, asSession(newSession("insider")));
    expect(reply.status, JSON.stringify(reply.body)).toBeGreaterThanOrEqual(400);
    expect(await todoOf(id)).toMatchObject({ department: "platform", assignee: null });
  });

  it("still goes through when the operator is on that board", async () => {
    makePrivate(db, "household");
    const { id } = await createTodo({ title: "paint the hall", department: "platform" });
    const reply = await call("POST", "/api/delegations", { workItemId: id, employee: "resident", task: "paint it" });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    expect(await todoOf(id)).toMatchObject({ department: "household", assignee: "resident" });
  });
});

describe("a Todo the caller may not read is answered as one that is not there", () => {
  const same = (hidden: { status: number; body: unknown }, missing: { status: number; body: unknown }, ids: [string, string]) => {
    const text = (reply: { body: unknown }, id: string) => JSON.stringify(reply.body).split(id).join("<id>");
    expect([hidden.status, text(hidden, ids[0])]).toEqual([missing.status, text(missing, ids[1])]);
  };

  it("on capture-landing, to the operator", async () => {
    makePrivate(db, "household", { personalOwner: "user:u1" });
    const { id } = await createTodo({ title: "mine", department: "household" });
    const missing = missingLike(id);
    expect((await call("GET", `/api/work-items/${id}`)).status, "the operator cannot read it").toBe(404);
    const [hidden, gone] = [await call("POST", `/api/work-items/${id}/capture-landing`, {}), await call("POST", `/api/work-items/${missing}/capture-landing`, {})];
    same(hidden, gone, [id, missing]);
  });

  it("on capture-landing, to a session", async () => {
    makePrivate(db, "household", { personalOwner: "user:u1" });
    const { id } = await createTodo({ title: "mine", department: "household" });
    const missing = missingLike(id);
    const caller = asSession(newSession("insider"));
    same(await call("POST", `/api/work-items/${id}/capture-landing`, {}, caller), await call("POST", `/api/work-items/${missing}/capture-landing`, {}, caller), [id, missing]);
  });

  it("on capture-landing, to a tool whose identity was lost", async () => {
    makePrivate(db, "household", { personalOwner: "user:u1" });
    const { id } = await createTodo({ title: "mine", department: "household" });
    const missing = missingLike(id);
    const lost = { [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE };
    same(await call("POST", `/api/work-items/${id}/capture-landing`, {}, lost), await call("POST", `/api/work-items/${missing}/capture-landing`, {}, lost), [id, missing]);
  });

  // The named answer belongs to the one method whose handler gives it: another method answers as for any Todo that is not there.
  it.each([
    ["/dispatch", "POST"], ["/dispatch-schedule", "DELETE"], ["/sessions/x/detach", "POST"], ["/sessions/x/reattach", "POST"], ["/capture-landing", "POST"],
  ])("on %s, by every method but %s", async (suffix, own) => {
    makePrivate(db, "household", { personalOwner: "user:u1" });
    const { id } = await createTodo({ title: "mine", department: "household" });
    const missing = missingLike(id);
    const caller = asSession(newSession("insider"));
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((candidate) => candidate !== own)) {
      for (const headers of [{}, caller]) {
        same(await call(method, `/api/work-items/${id}${suffix}`, {}, headers), await call(method, `/api/work-items/${missing}${suffix}`, {}, headers), [id, missing]);
      }
    }
  });

  it("still answers the operator who can read the Todo that capture-landing needs a session", async () => {
    const { id } = await createTodo({ title: "open", department: "platform" });
    expect((await call("POST", `/api/work-items/${id}/capture-landing`, {})).status).toBe(403);
  });
});

describe("a session reading its own record through an encoded path", () => {
  const LAPSED = "2026-01-01T00:00:00.000Z";
  const lastRead = (id: string) => db.prepare("SELECT last_at FROM session_private_marks WHERE session_id = ?").pluck().get(id) as string;

  it.each([
    ["a plain id", (id: string) => id],
    ["an encoded id", encodedId],
  ])("is a read of what the session holds: %s", async (_name, shown) => {
    makePrivate(db, "home");
    grantEmployee(db, "home", "insider");
    const own = newSession("insider");
    markSession(db, own, "home");
    expect(lastRead(own)).toBe(LAPSED);
    for (const suffix of ["", "/messages"]) {
      db.prepare("UPDATE session_private_marks SET last_at = ? WHERE session_id = ?").run(LAPSED, own);
      const reply = await call("GET", `/api/sessions/${shown(own)}${suffix}`, undefined, asSession(own));
      expect(reply.status, suffix).toBe(200);
      expect(lastRead(own) > LAPSED, `${shown(own)}${suffix}`).toBe(true);
    }
  });

  it("is still not a read of itself when it asks for its children", async () => {
    makePrivate(db, "home");
    grantEmployee(db, "home", "insider");
    const own = newSession("insider");
    markSession(db, own, "home");
    for (const shown of [own, encodedId(own)]) {
      db.prepare("UPDATE session_private_marks SET last_at = ? WHERE session_id = ?").run(LAPSED, own);
      await call("GET", `/api/sessions/${shown}/children`, undefined, asSession(own));
      expect(lastRead(own), shown).toBe(LAPSED);
    }
  });
});
