import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, encodedId, grantEmployee, makePrivate } from "../../__tests__/private-boards-fixture.js";
import {
  at, call, choose, expectOnlyMarkedWrites, expectStatus, freshGoogle, holdFirst, later, MONDAY, readCalendar, settle, startSync, stopSync, timed,
  toolHeaders, WORK, writes, type SyncHarness,
} from "./sync-harness.js";

/**
 * FR-072 on external events: ignoring one, unlinking one and making one a Todo are whoever did it's, listed for the
 * calendar's owner when that was somebody else. What a sync brings in stays Google's.
 */

let h: SyncHarness;
let agent: Record<string, string>;
const EVENT = `/api/calendar/events/${encodeURIComponent(WORK)}/m1`;

beforeAll(async () => {
  h = await startSync();
});
afterAll(stopSync);
beforeEach(async () => {
  await freshGoogle();
  clearPrivacy(h.db);
  makePrivate(h.db, "mine", { personalOwner: "@operator" });
  grantEmployee(h.db, "mine", "route-worker");
  agent = await toolHeaders();
  h.google.userAdds(WORK, "m1", timed(MONDAY, "11:00", "12:00", "Client call"));
  await choose({ id: WORK });
});
afterEach(() => expectOnlyMarkedWrites());

interface Change {
  id: string; actor: string; source: string; entity: string; entityId: string; reason: string | null; undoable: boolean;
  todoId?: string; title?: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null;
}
const listed = async (who: Record<string, string> = {}): Promise<Change[]> =>
  (await expectStatus(call("GET", "/api/calendar/changes?owner=@operator&limit=200", undefined, who), 200)).changes
    .filter((change: Change) => change.source !== "placer");
const undo = (id: string, who: Record<string, string> = {}) => call("POST", `/api/calendar/changes/${id}/undo`, {}, who);
/** With its length, as a client sends it: a body that need not be there is read only when one is announced. */
function send(method: string, url: string, body: Record<string, unknown>, who: Record<string, string>) {
  const sent = { owner: "@operator", ...body };
  return call(method, url, sent, { ...who, "content-length": String(JSON.stringify(sent).length) });
}
const asAgent = (method: string, url: string, body: Record<string, unknown> = {}, status = 200) => expectStatus(send(method, url, body, agent), status);

const makeTodo = async (who = agent, reason?: string): Promise<string> => (await expectStatus(send("POST", `${EVENT}/todo`, { reason }, who), 201)).todoId;
const event = async () => (await readCalendar()).external[0];
const scheduleOf = (id: string) => expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);
const todoOf = async (id: string) => (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
const edit = async (id: string, patch: Record<string, unknown>) =>
  expectStatus(call("PATCH", `/api/work-items/${id}`, { ...patch, expectedVersion: (await todoOf(id)).version }), 200);

describe("an employee's doing with an external event", () => {
  it("is listed as theirs, with the reason given: ignored, made a Todo, unlinked", async () => {
    await asAgent("PATCH", EVENT, { ignored: true, reason: "you said it is optional" });
    const [ignored] = await listed();
    expect(ignored).toMatchObject({
      actor: "employee:route-worker", source: "tool", entity: "event", title: "Client call", reason: "you said it is optional", undoable: true,
      before: { ignored: false }, after: { ignored: true },
    });
    expect(ignored!.todoId).toBeUndefined();

    const todoId = await makeTodo(agent, "to prepare for it");
    const [made] = await listed();
    expect(made).toMatchObject({
      actor: "employee:route-worker", source: "tool", entity: "todo_schedule", todoId, title: "Client call", reason: "to prepare for it", undoable: false,
      before: null, after: { fixedStart: at(MONDAY, "11:00"), fixedDurationMin: 60, fromEvent: true },
    });

    await asAgent("DELETE", `${EVENT}/todo`, { reason: "it was cancelled" });
    const all = await listed();
    expect(all[0]).toMatchObject({
      actor: "employee:route-worker", source: "tool", entity: "event", todoId, title: "Client call", reason: "it was cancelled", undoable: true,
      before: { todoId }, after: { todoId: null },
    });
    expect(all).toHaveLength(3);
    expect(all.filter((change) => change.source === "sync")).toEqual([]);
  });

  it("is not listed for the owner when it was the owner's own, nor when it changed nothing", async () => {
    await expectStatus(call("PATCH", EVENT, { ignored: true }), 200);
    await makeTodo({});
    await expectStatus(call("DELETE", `${EVENT}/todo`), 200);
    await asAgent("PATCH", EVENT, { ignored: true });
    expect(await listed()).toEqual([]);
    expect(h.db.prepare("SELECT DISTINCT actor FROM calendar_changes WHERE source = 'web'").pluck().all()).toEqual(["@operator"]);
  });

  it("leaves what a rule made of an event Google's", async () => {
    await expectStatus(call("PATCH", "/api/calendar/google", { todoRules: { calendars: [WORK] } }), 200);
    await h.sync();
    expect((await listed())[0]).toMatchObject({ actor: "google", source: "sync", entity: "todo_schedule", after: { fromEvent: true }, undoable: false });
  });
});

describe("an employee taken off the board while Google is answering", () => {
  it("makes no Todo of the event, and leaves nothing behind", async () => {
    const count = (table: string) => h.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get();
    const before = [count("work_items"), count("calendar_changes")];
    const held = holdFirst((sent) => sent.method === "GET" && sent.url.pathname.endsWith("/events/m1"));
    const asked = send("POST", `${EVENT}/todo`, {}, agent);
    await held.reached;
    h.db.prepare("DELETE FROM board_employee_grants").run();
    held.release();
    const reply = await asked;
    expect([reply.status, reply.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    expect([count("work_items"), count("calendar_changes")]).toEqual(before);
    expect((await event()).todoId ?? null).toBeNull();
    // Asked by someone who may, it is made as if nobody had tried.
    expect(await scheduleOf(await makeTodo({}))).toMatchObject({ fixedStart: at(MONDAY, "11:00") });
  });

  it("makes none on a board they were taken off meanwhile, though they may still read the event", async () => {
    (await import("../../../work-items/store.js")).ensureDepartmentRegistered("home");
    makePrivate(h.db, "home");
    grantEmployee(h.db, "home", "route-worker");
    const before = h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get();
    const held = holdFirst((sent) => sent.method === "GET" && sent.url.pathname.endsWith("/events/m1"));
    const asked = send("POST", `${EVENT}/todo`, { board: "home" }, agent);
    await held.reached;
    h.db.prepare("DELETE FROM board_employee_grants WHERE department = 'home'").run();
    held.release();
    expect([(await asked).status, h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get()]).toEqual([400, before]);
    grantEmployee(h.db, "home", "route-worker");
    expect((await todoOf((await expectStatus(send("POST", `${EVENT}/todo`, { board: "home" }, agent), 201)).todoId)).department).toBe("home");
  });

  it("does the same on a member's calendar, which is then closed to them altogether", async () => {
    const { createUser } = await import("../../../accounts/users.js");
    const { updateOwnerSettings } = await import("../../store.js");
    const { saveConnectionSettings } = await import("../connections.js");
    const owner = `user:${createUser(h.db, { email: "mia@example.test", displayName: "Mia", passwordHash: null, createdBy: "@operator" }).id}`;
    const { auth, sync, config } = h.services();
    updateOwnerSettings(h.db, owner, { enabled: true }, config);
    const { state } = auth.start(owner);
    await auth.finish(state, `http://127.0.0.1:7799/api/calendar/google/callback?state=${state}&code=SECRET-code`, owner);
    saveConnectionSettings(h.db, owner, { readCalendars: [{ id: WORK, name: "Work" }] });
    makePrivate(h.db, "attic", { personalOwner: owner });
    grantEmployee(h.db, "attic", "route-worker");
    await sync.sync(owner);
    const todos = () => h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get();
    const before = todos();
    const held = holdFirst((sent) => sent.method === "GET" && sent.url.pathname.endsWith("/events/m1"));
    const asked = send("POST", `${EVENT}/todo`, { owner }, agent);
    await held.reached;
    h.db.prepare("DELETE FROM board_employee_grants").run();
    held.release();
    expect([(await asked).status, todos()]).toEqual([403, before]);
    grantEmployee(h.db, "attic", "route-worker");
    const { todoId } = await expectStatus(send("POST", `${EVENT}/todo`, { owner }, agent), 201);
    expect(h.db.prepare("SELECT fixed_start FROM todo_schedule WHERE todo_id = ?").pluck().get(todoId)).toBe(at(MONDAY, "11:00"));
  });
});

describe("taking it back", () => {
  it("counts an ignored event again, once", async () => {
    await asAgent("PATCH", EVENT, { ignored: true });
    const [change] = await listed();
    await expectStatus(undo(change!.id), 200);
    expect(await event()).toMatchObject({ ignored: false });
    expect((await undo(change!.id)).body.code).toBe("calendar_change_superseded");
    // Ignored again by the owner since: theirs, and not the change's to take back.
    await expectStatus(call("PATCH", EVENT, { ignored: true }), 200);
    expect((await undo(change!.id)).status).toBe(409);
    expect(await event()).toMatchObject({ ignored: true });
  });

  it("ties an unlinked event and its Todo again, writes nothing to Google for it, and the Todo follows once more", async () => {
    const todoId = await makeTodo();
    await h.sync();
    await asAgent("DELETE", `${EVENT}/todo`);
    const [change] = await listed();
    const sent = writes().length;
    await expectStatus(undo(change!.id), 200);
    expect(await event()).toMatchObject({ todoId });
    await settle();
    await h.sync();
    expect(writes().slice(sent).filter((call) => call.url.pathname.includes(encodeURIComponent(WORK)))).toEqual([]);
    expect(await scheduleOf(todoId)).toMatchObject({ fixedStart: at(MONDAY, "11:00") });
    await later();
    h.google.userEdits(WORK, "m1", { start: { dateTime: at(MONDAY, "15:00") }, end: { dateTime: at(MONDAY, "15:30") } });
    await h.sync();
    expect(await scheduleOf(todoId)).toMatchObject({ fixedStart: at(MONDAY, "15:00"), fixedDurationMin: 30 });
    expect((await undo(change!.id)).status).toBe(409);
  });

  it("leaves them apart when the Todo has changed since, which the next sync would write to the event", async () => {
    const todoId = await makeTodo();
    await asAgent("DELETE", `${EVENT}/todo`);
    await edit(todoId, { title: "Call the client" });
    const [change] = await listed();
    expect(change).toMatchObject({ entity: "event", undoable: false });
    expect((await undo(change!.id)).body.code).toBe("calendar_change_superseded");
    await edit(todoId, { title: "Client call" });
    expect((await listed())[0]).toMatchObject({ undoable: true });
    h.db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = ?").run(at(MONDAY, "08:00"), todoId);
    expect((await listed())[0]).toMatchObject({ undoable: false });
  });

  it("leaves them apart when the Todo is on another calendar since", async () => {
    const todoId = await makeTodo();
    await asAgent("DELETE", `${EVENT}/todo`);
    const [change] = await listed();
    expect(change).toMatchObject({ undoable: true });
    h.db.prepare("UPDATE todo_schedule SET owner = 'user:someone' WHERE todo_id = ?").run(todoId);
    expect((await listed()).find(({ id }) => id === change!.id)).toMatchObject({ undoable: false });
    expect((await undo(change!.id)).body.code).toBe("calendar_change_superseded");
    expect((await event()).todoId ?? null).toBeNull();
  });

  it("ties it to no Todo but the one it last had", async () => {
    await makeTodo();
    await asAgent("DELETE", `${EVENT}/todo`);
    const [first] = await listed();
    const second = await makeTodo();
    await asAgent("DELETE", `${EVENT}/todo`);
    expect((await undo(first!.id)).body.code).toBe("calendar_change_superseded");
    expect((await event()).todoId ?? null).toBeNull();
    await expectStatus(undo((await listed())[0]!.id), 200);
    expect(await event()).toMatchObject({ todoId: second });
  });

  it("leaves them apart when the event has another Todo since", async () => {
    await makeTodo();
    await asAgent("DELETE", `${EVENT}/todo`);
    const [change] = await listed();
    const second = await makeTodo({});
    expect((await undo(change!.id)).status).toBe(409);
    expect(await event()).toMatchObject({ todoId: second });
  });

  it("does not unmake a Todo, and says what to do instead", async () => {
    const todoId = await makeTodo();
    // Nobody gave a reason, and none is put in their mouth; the Todo's own history says where its time is from.
    expect((await listed())[0]!.reason).toBeNull();
    const told = h.db.prepare("SELECT actor, json_extract(detail, '$.reason') AS reason FROM work_item_events WHERE work_item_id = ? AND kind = 'metadata_edited'").all(todoId);
    expect(told).toEqual([{ actor: "route-worker", reason: "Turned into a Todo from Google Calendar" }]);
    const refused = await undo((await listed())[0]!.id);
    expect(refused.body).toMatchObject({ code: "calendar_change_not_undoable", error: expect.stringMatching(/unlink the event if it still has one, and close the Todo/) });
    expect(await event()).toMatchObject({ todoId });
  });
});

describe("the sync, after an employee made the Todo", () => {
  it("finds nothing to push back or to take over", async () => {
    const todoId = await makeTodo();
    const before = { version: (await todoOf(todoId)).version, sent: writes().length };
    await settle();
    await h.sync();
    await h.sync();
    expect((await todoOf(todoId)).version).toBe(before.version);
    expect(writes().slice(before.sent)).toEqual([]);
  });

  it("still takes a title changed in Google before the Todo was made and read after", async () => {
    vi.setSystemTime(new Date(at(MONDAY, "08:01")));
    h.google.userEdits(WORK, "m1", { summary: "Client call, moved" });
    vi.setSystemTime(new Date(at(MONDAY, "08:05")));
    const todoId = await makeTodo();
    await h.sync();
    expect((await todoOf(todoId)).title).toBe("Client call, moved");
    expect(writes().filter((call) => call.url.pathname.includes(encodeURIComponent(WORK)))).toEqual([]);
  });

  it("sends a later change made here to an event that is the owner's", async () => {
    const todoId = await makeTodo();
    await later();
    await edit(todoId, { title: "Call the client" });
    await h.sync();
    expect(h.google.standing(WORK)[0]).toMatchObject({ summary: "Call the client" });
  });
});

describe("who is told", () => {
  const other = async () => {
    const identity = await import("../../../mcp/identity.js");
    const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}` } as never);
    const { recordRequester } = await import("../../privacy/requesters.js");
    recordRequester(h.db, session.id, { person: "@operator", source: "started", scopeBoard: null } as never);
    return { id: session.id, headers: { [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: session.id, [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id) } };
  };

  it("is nobody who may not read the calendar's events, not even that there was one", async () => {
    await asAgent("PATCH", EVENT, { ignored: true });
    const todoId = await makeTodo();
    await asAgent("DELETE", `${EVENT}/todo`);
    const rows = await listed();
    h.db.prepare("DELETE FROM board_employee_grants").run();
    const reply = await expectStatus(call("GET", "/api/calendar/changes?owner=@operator&limit=200", undefined, agent), 200);
    expect(reply.changes.filter((change: Change) => change.source !== "placer")).toEqual([]);
    for (const secret of ["Client call", WORK, todoId]) expect(JSON.stringify(reply)).not.toContain(secret);
    for (const row of rows) expect((await undo(row.id, agent)).status).toBe(404);
    expect(await event()).toMatchObject({ ignored: true });
  });

  it("takes a reason from a session that has read those events, and none from one told of another private board", async () => {
    const { markSession } = await import("../../__tests__/private-boards-fixture.js");
    const { boardsOfSession } = await import("../../privacy/marks.js");
    const worker = await toolHeaders();
    const id = worker[(await import("../../../mcp/identity.js")).CALLER_SESSION_HEADER]!;
    await expectStatus(call("GET", "/api/calendar?owner=@operator&from=2027-01-04&to=2027-01-06", undefined, worker), 200);
    expect(boardsOfSession(h.db, id)).toEqual(["mine"]);
    const tries = [["PATCH", EVENT, { ignored: true }, 200], ["POST", `${EVENT}/todo`, {}, 201], ["DELETE", `${EVENT}/todo`, {}, 200]] as const;
    for (const [method, url, body, status] of tries) await expectStatus(send(method, url, { ...body, reason: "it is optional" }, worker), status);
    // The employee reads the owner's personal board and is not on this one.
    makePrivate(h.db, "home");
    markSession(h.db, id, "home");
    const encoded = `/api/calendar/events/${encodedId(WORK)}/${encodedId("m1")}`;
    for (const [method, path, body] of tries) {
      for (const url of [path, path.replace(EVENT, encoded)]) {
        expect((await send(method, url, { ...body, reason: "zebrafish" }, worker)).body.code, `${method} ${url}`).toBe("private_mark");
      }
    }
    // Nor does one go to a board that may not have the event's words.
    expect((await send("POST", `${encoded}/todo`, { board: "platform" }, worker)).body.code).toBe("private_mark");
    await expectStatus(send("PATCH", encoded, { ignored: true }, worker), 200);
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_changes WHERE reason LIKE '%zebrafish%'").pluck().get()).toBe(0);
    await expectStatus(send("PATCH", EVENT, { ignored: false }, worker), 200);
  });

  it("marks a session that is told of one with the owner's personal board", async () => {
    await asAgent("PATCH", EVENT, { ignored: true });
    const reader = await other();
    const { boardsOfSession } = await import("../../privacy/marks.js");
    expect(boardsOfSession(h.db, reader.id)).toEqual([]);
    expect(await listed(reader.headers)).toHaveLength(1);
    expect(boardsOfSession(h.db, reader.id)).toEqual(["mine"]);
  });
});
