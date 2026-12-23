import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-powers-"));

/**
 * T101 (call C78), from the other side: another owner account keeps every power over the company, which is what asking
 * for the owner role and not for the `@operator` slot is for. And every place that decides who the operator is, from both
 * sides, since one left on the wrong side either leaks or takes a power away.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
}, 90_000);
afterAll(async () => { await h?.close(); });

const as = (who: "op" | "other", method: string, url: string, body?: unknown) => w.asOwner(h, who === "op" ? s.op : s.other, method, url, body);

describe("what another owner account does with the company, as before", () => {
  it("writes on open boards, comments, and changes people and settings", async () => {
    const made = await as("other", "POST", "/api/work-items", { title: "Written by the other owner", department: "ops" });
    expect(made.status, made.text).toBe(201);
    expect((await as("other", "POST", `/api/work-items/${s.sharedTodo}/comments`, { body: "A word" })).status).toBeLessThan(300);
    expect((await as("other", "GET", "/api/people")).status).toBe(200);
    expect((await as("other", "GET", "/api/config")).status).toBe(200);
    expect((await as("other", "GET", "/api/cron")).status).toBe(200);
    const sharedPage = await as("other", "GET", `/api/work-items/${s.sharedTodo}`);
    expect(sharedPage.status).toBe(200);
  });

  it("makes a department private, is the owner of it from that step, and the operator is not on a board another owner made", async () => {
    const done = await as("other", "PATCH", "/api/departments/design", { private: true });
    expect(done.status, done.text).toBe(200);
    const { getGrant } = await import("../board-members.js");
    expect(getGrant(h.db, s.other.id, "design")?.role).toBe("owner");
    const todo = await as("other", "POST", "/api/work-items", { title: "Design-only plan", department: "design" });
    expect(todo.status, todo.text).toBe(201);
    const id = todo.body.workItem.id as string;
    expect((await as("other", "GET", `/api/work-items/${id}`)).status).toBe(200);
    expect((await as("op", "GET", `/api/work-items/${id}`)).status).toBe(404);
    // The other way: the operator makes one private and is on it, and the other owner is not.
    expect((await as("op", "PATCH", "/api/departments/ops", { private: true })).status).toBe(200);
    expect((await as("op", "GET", `/api/work-items/${s.sharedTodo}`)).status).toBe(200);
    expect((await as("other", "GET", `/api/work-items/${s.sharedTodo}`)).status).toBe(404);
    // Put back, so what follows reads an open board.
    expect((await as("op", "PATCH", "/api/departments/ops", { private: false, confirm: true })).status).toBe(200);
  });

  it("sets off a board hook as the owner it is, not as a member of the board", async () => {
    const { actingMemberIdOf, boardMemberIdOf } = await import("../../calendar/privacy/readable.js");
    const { creatorOf } = await import("../../board-hooks/actor.js");
    // Who acted: any owner acts with the company's powers, so a hook is told of an operator.
    expect(actingMemberIdOf(h.db, s.other.slot)).toBeUndefined();
    expect(actingMemberIdOf(h.db, s.op.slot)).toBeUndefined();
    // Whose calendar it is: the other owner's is a member's, and the operator's is the operator's.
    expect(boardMemberIdOf(h.db, s.other.slot)).toBe(s.other.id);
    expect(boardMemberIdOf(h.db, s.op.slot)).toBeUndefined();
    expect(boardMemberIdOf(h.db, "@operator")).toBeUndefined();
    const item = (createdBy: string) => ({ id: "TST-1", createdBy, source: "human" } as never);
    const event = { actor: "operator" } as never;
    expect(creatorOf(event, item(s.other.slot)).kind).toBe("operator");
    expect(creatorOf(event, item(s.op.slot)).kind).toBe("operator");
  });

  it("holds the owner role everywhere it was asked as the slot: writing on every board it reads, series, Google, stopping a run", async () => {
    const { holdsOwnerRole } = await import("../../calendar/privacy/readable.js");
    const { ownerStanding } = await import("../../calendar/series-access.js");
    const { ownerMayWriteTo } = await import("../../calendar/google/boards.js");
    expect(holdsOwnerRole(h.db, s.other.slot)).toBe(true);
    expect(holdsOwnerRole(h.db, "@operator")).toBe(true);
    // Another owner writes on a board they read that they are not a member of (an open one), and not on one they cannot read.
    expect(ownerStanding(h.db, s.other.slot, "ops")).toBe("write");
    expect(ownerStanding(h.db, s.other.slot, s.opBoard)).toBe("none");
    expect(ownerMayWriteTo(h.db, s.other.slot, "ops")).toBe(true);
    expect(ownerStanding(h.db, s.op.slot, s.otherBoard)).toBe("none");
  });
});

describe("every place that decides who the operator is, from both sides", () => {
  it("personSlots: the operator holds both, another owner their own, the gateway's own work the operator's, a disabled account none", async () => {
    const { personSlots } = await import("../../calendar/privacy/readable.js");
    expect(personSlots(h.db, s.op.id)).toEqual([s.op.slot, "@operator"]);
    expect(personSlots(h.db, s.other.id)).toEqual([s.other.slot]);
    expect(personSlots(h.db, undefined)).toEqual(["@operator"]);
    expect(personSlots(h.db, "usr_does_not_exist")).toEqual([]);
  });

  it("isInstanceOwner (the role) still says both are owners, and the stand-in question says only one stands for the operator", async () => {
    const { accountStandsForOperator, ownerRoleStandsForOperator } = await import("../../calendar/operator-mode.js");
    const { holdsOwnerRole } = await import("../../calendar/privacy/readable.js");
    for (const owner of [s.op, s.other]) expect(holdsOwnerRole(h.db, owner.slot)).toBe(true);
    expect([s.op, s.other].map((owner) => accountStandsForOperator(h.db, owner.id))).toEqual([true, false]);
    expect([s.op, s.other].map((owner) => ownerRoleStandsForOperator(h.db, owner.id))).toEqual([true, false]);
  });

  it("operatorIsMember: on a board the operator made private, not on one another owner made", async () => {
    const { operatorIsMember } = await import("../../calendar/privacy/readable.js");
    const board = (changedBy: string) => ({ department: "x", personalOwner: null, changedBy });
    expect(operatorIsMember(h.db, board("@operator"))).toBe(true);
    expect(operatorIsMember(h.db, board(s.op.slot))).toBe(true);
    expect(operatorIsMember(h.db, board(s.other.slot))).toBe(false);
  });

  it("boardMemberIdOf and the blocked-Todo addressee: the other owner's Todo is theirs, the operator's is the operator's", async () => {
    const { blockerAddressee } = await import("../../work-items/blocker-addressee.js");
    const { writeTodoPerson } = await import("../../work-items/todo-people.js");
    const { getWorkItem } = await import("../../work-items/store.js");
    writeTodoPerson(h.db, s.otherTodo, s.other.slot, "@operator", new Date().toISOString());
    expect(blockerAddressee(h.db, getWorkItem(s.otherTodo)!).person).toBe(s.other.slot);
    writeTodoPerson(h.db, s.opTodo, s.op.slot, "@operator", new Date().toISOString());
    expect(blockerAddressee(h.db, getWorkItem(s.opTodo)!).person).toBe("@operator");
  });

  it("a remote connector acts for the account behind it, the operator's for the operator and nobody's for an email with no account", async () => {
    const { recordRemoteConnectorRequester, requesterOf } = await import("../../calendar/privacy/requesters.js");
    const { createSession } = await import("../../sessions/registry.js");
    const anchor = () => createSession({ engine: "claude", source: "remote-mcp", sourceRef: `remote-mcp:${Math.random()}` } as never).id;
    const [a, b, c] = [anchor(), anchor(), anchor()];
    recordRemoteConnectorRequester(h.db, a, s.op.email);
    recordRemoteConnectorRequester(h.db, b, s.other.email);
    recordRemoteConnectorRequester(h.db, c, "stranger@example.test");
    expect(requesterOf(h.db, a)?.person).toBe("@operator");
    expect(requesterOf(h.db, b)?.person).toBe(s.other.slot);
    expect(requesterOf(h.db, c)).toBeUndefined();
  });

  it("a session of theirs, and a connector's, reads what its person reads and no more", async () => {
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const { recordRequester, startedRequester, CONNECTOR_REQUESTER } = await import("../../calendar/privacy/requesters.js");
    const { createSession } = await import("../../sessions/registry.js");
    const sessionFor = (requester: Parameters<typeof recordRequester>[2]): InstanceType<typeof Visibility> => {
      const id = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never).id;
      recordRequester(h.db, id, requester);
      return new Visibility(h.db, { kind: "session", sessionId: id, employee: "alice" });
    };
    const theirs = sessionFor(startedRequester(s.other.id));
    expect(theirs.canReadTodo(s.opTodo)).toBe(false);
    expect(theirs.canReadTodo(s.otherTodo)).toBe(true);
    const operators = sessionFor(startedRequester(s.op.id));
    expect(operators.canReadTodo(s.opTodo)).toBe(true);
    expect(operators.canReadTodo(s.otherTodo)).toBe(false);
    // A messaging connector's chat is the operator's.
    expect(sessionFor(CONNECTOR_REQUESTER).canReadTodo(s.opTodo)).toBe(true);
  });

  it("a decision on a personal Todo is read by its owner alone, and the gateway's own question still finds the operator's", async () => {
    const { canReadDecision, operatorMay } = await import("../../calendar/privacy/decision-access.js");
    const { Visibility, personSlots } = await import("../../calendar/privacy/readable.js");
    const read = (owner: { id: string }, workItemId: string) => canReadDecision(
      new Visibility(h.db, { kind: "person", slots: personSlots(h.db, owner.id), owner: true }), { workItemId, askerSessionId: s.openChat });
    expect([read(s.op, s.opTodo), read(s.other, s.opTodo)]).toEqual([true, false]);
    expect([read(s.op, s.otherTodo), read(s.other, s.otherTodo)]).toEqual([false, true]);
    expect(operatorMay(h.db, (seen) => seen.canReadTodo(s.opTodo))).toBe(true);
  });

  it("a frame addressed to the operator's calendar, or to a Todo on their board, reaches their socket and not the other's", async () => {
    const { operatorMessages, socketReader } = await import("../../calendar/privacy/feed.js");
    const readerOf = (owner: { id: string }) => socketReader(() => h.db, true, { kind: "account", userId: owner.id });
    const frames = (event: string, payload: unknown) => {
      const send = operatorMessages(() => h.db, event, payload);
      return [send(readerOf(s.op)), send(readerOf(s.other))].map((text) => text !== null);
    };
    expect(frames("company:changed", { entity: "calendar", owner: "@operator" })).toEqual([true, false]);
    expect(frames("company:changed", { entity: "calendar", owner: s.other.slot })).toEqual([false, true]);
    const { getWorkItem } = await import("../../work-items/store.js");
    expect(frames("company:changed", { entity: "todo", action: "metadata-updated", id: s.opTodo, workItem: getWorkItem(s.opTodo) })).toEqual([true, false]);
  });
});
