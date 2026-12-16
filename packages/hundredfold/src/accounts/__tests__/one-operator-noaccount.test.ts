import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";
import { GATEWAY_TOKEN } from "./accounts-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-noaccount-"));

/**
 * T102 (call C79), what has no account. Each row of the "no account" table, before and after the confirmation: a paired
 * browser, a connector whose email has none, a messaging connector, a cron, hook or board-walk session, a scheduler run, a
 * chat from an unlinked browser (one it started before and one it starts after), what was set for later, the time zone, a
 * department made private, and a script with the gateway's own token. Nobody is shut out: each loses only the personal
 * things, and has them back by signing in or connecting again.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;
let paired: string;
let account: typeof import("../../calendar/operator-account.js");
let requesters: typeof import("../../calendar/privacy/requesters.js");
let registry: typeof import("../../sessions/registry.js");

beforeAll(async () => {
  w = await import("./operator-world.js");
  account = await import("../../calendar/operator-account.js");
  requesters = await import("../../calendar/privacy/requesters.js");
  registry = await import("../../sessions/registry.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
  paired = await w.pairBrowser(h, "Kitchen tablet");
  await unconfirm();
}, 90_000);
afterAll(async () => { await h?.close(); });

/** The instance as it was before the confirmation, with the operator's account chosen. */
async function unconfirm(): Promise<void> {
  h.db.prepare("DELETE FROM calendar_operator_account").run();
  account.setOperatorAccount(h.db, s.op.id, s.op.slot);
}
const confirmNow = async (): Promise<void> => { account.setOperatorAccount(h.db, s.op.id, s.op.slot, new Date(Date.now() + 5).toISOString(), { confirm: true }); };
const wait = (ms = 12): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const newest = (): string => h.db.prepare("SELECT id FROM sessions ORDER BY created_at DESC, rowid DESC LIMIT 1").pluck().get() as string;
const chat = (): string => registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never).id;

const withPaired = (method: string, url: string, body?: unknown) => h.request(method, url, { cookie: paired, ...(body === undefined ? {} : { body }) });

describe("a paired browser, which has a device and no account", () => {
  it("reads the personal things before, and after loses them, keeps the company, and is offered the sign-in", async () => {
    expect((await withPaired("GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    expect((await withPaired("GET", "/api/calendar?from=2027-01-03&to=2027-01-10")).status).toBe(200);
    expect((await withPaired("GET", `/api/sessions/${s.opChat}`)).status).toBe(200);
    // Listed by name before the button.
    const list = (await w.asOwner(h, s.op, "GET", `/api/calendar/operator-account/closing?accountId=${s.op.id}`)).body;
    expect(list.browsers.map((device: { name: string }) => device.name)).toContain("Kitchen tablet");
    await confirmNow();
    await wait();
    expect((await withPaired("GET", `/api/work-items/${s.opTodo}`)).status).toBe(404);
    expect((await withPaired("GET", `/api/sessions/${s.opChat}`)).status).toBe(404);
    const calendar = await withPaired("GET", "/api/calendar?from=2027-01-03&to=2027-01-10");
    expect([calendar.status, calendar.body.code]).toEqual([403, "calendar_sign_in_required"]);
    // The company is unchanged: the open board, and the chat that read nothing private.
    expect((await withPaired("GET", `/api/work-items/${s.sharedTodo}`)).status).toBe(200);
    expect((await withPaired("GET", `/api/sessions/${s.openChat}`)).status).toBe(200);
    expect((await withPaired("GET", "/api/people")).status).toBe(200);
    // Signing in on it has them back.
    const signedIn = await w.signIn(h, s.op);
    expect((await h.request("GET", `/api/work-items/${s.opTodo}`, { cookie: signedIn })).status).toBe(200);
  });

  it("is refused the time zone and making a department private with the sign-in form, and not before", async () => {
    await unconfirm();
    expect((await withPaired("GET", "/api/account/time-zone")).status).toBe(200);
    expect((await withPaired("PATCH", "/api/departments/design", { private: true })).status).toBe(200);
    expect((await withPaired("PATCH", "/api/departments/design", { private: false, confirm: true })).status).toBe(200);
    await confirmNow();
    await wait();
    for (const reply of [await withPaired("PATCH", "/api/account/time-zone", { timeZone: "Europe/Paris" }), await withPaired("PATCH", "/api/departments/design", { private: true }), await withPaired("GET", "/api/boards/personal")]) {
      expect([reply.status, reply.body.code]).toEqual([403, "sign_in_required"]);
    }
  });

  it("a gateway whose accounts table cannot be read reads nothing personal either", async () => {
    const { requestPerson } = await import("../request-account.js");
    const broken = { getDb: () => { throw new Error("database is locked"); } };
    const person = requestPerson({ headers: { cookie: paired } } as never, h.home, broken as never);
    expect(person).toEqual({ kind: "none" });
    const { slotsOfPerson } = await import("../../calendar/privacy/request-person.js");
    expect(slotsOfPerson(h.db, person)).toEqual([]);
  });
});

describe("a script with the gateway's own token", () => {
  it("acts for the operator before and after, and a replay naming another account acts as it", async () => {
    for (const _ of [0, 1]) {
      expect((await h.operator("GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
      expect((await h.operator("GET", "/api/calendar?from=2027-01-03&to=2027-01-10")).status).toBe(200);
      await unconfirm();
      await confirmNow();
      await wait();
    }
    const { ACT_AS_HEADER } = await import("../../gateway/auth.js");
    const asOther = await h.request("GET", `/api/work-items/${s.opTodo}`, { bearer: true, headers: { [ACT_AS_HEADER]: s.other.slot } });
    expect(asOther.status).toBe(404);
    const asNone = await h.request("GET", `/api/work-items/${s.opTodo}`, { bearer: true, headers: { [ACT_AS_HEADER]: "none" } });
    expect(asNone.status).toBe(404);
    // Without the bearer the header names nobody.
    const forged = await h.request("GET", `/api/work-items/${s.opTodo}`, { cookie: paired, headers: { [ACT_AS_HEADER]: s.op.slot } });
    expect(forged.status).toBe(404);
  });
});

describe("a remote connector, a messaging connector and what the gateway runs by itself", () => {
  it("a connector whose email has no account acts for the operator before and for nobody after, and the chosen account's email keeps it", async () => {
    await unconfirm();
    const anchor = (): string => registry.createSession({ engine: "claude", source: "remote-mcp", sourceRef: `remote-mcp:${Math.random()}` } as never).id;
    const [stranger, mine] = [anchor(), anchor()];
    requesters.recordRemoteConnectorRequester(h.db, stranger, "stranger@example.test");
    expect(requesters.requesterOf(h.db, stranger)?.person).toBe("@operator");
    await confirmNow();
    await wait();
    requesters.recordRemoteConnectorRequester(h.db, stranger, "stranger@example.test");
    expect(requesters.requesterOf(h.db, stranger)).toBeUndefined();
    requesters.recordRemoteConnectorRequester(h.db, mine, s.op.email);
    expect(requesters.requesterOf(h.db, mine)?.person).toBe("@operator");
  });

  it("a messaging connector's chat acts for the operator before and after, and is listed with who it answers", async () => {
    await unconfirm();
    const id = chat();
    requesters.recordRequester(h.db, id, requesters.CONNECTOR_REQUESTER);
    await confirmNow();
    await wait();
    expect(requesters.requesterOf(h.db, id)).toMatchObject({ person: "@operator", source: "connector" });
    const { messagingConnectors } = await import("../../calendar/operator-closing.js");
    expect(messagingConnectors({ connectors: { telegram: { botToken: "x", allowFrom: [42] }, instances: [{ id: "slack-ops", type: "slack", allowFrom: ["U1"] }] } }))
      .toEqual([{ id: "telegram", type: "telegram", answers: "42" }, { id: "slack-ops", type: "slack", answers: "U1" }]);
  });

  it("a cron, hook or board-walk session, which records no requester, acts for nobody before and after", async () => {
    await unconfirm();
    const id = chat();
    expect(requesters.requesterOf(h.db, id)).toBeUndefined();
    await confirmNow();
    await wait();
    expect(requesters.requesterOf(h.db, id)).toBeUndefined();
  });

  it("a scheduler run and a session dispatched for the operator keep what they act for", async () => {
    await unconfirm();
    const run = chat();
    const dispatched = chat();
    requesters.recordRequester(h.db, run, { person: "@operator", source: "calendar_run", scopeBoard: null });
    requesters.recordRequester(h.db, dispatched, { person: "@operator", source: "dispatch", scopeBoard: s.opBoard });
    await confirmNow();
    await wait();
    expect(requesters.requesterOf(h.db, run)).toMatchObject({ person: "@operator", source: "calendar_run" });
    expect(requesters.requesterOf(h.db, dispatched)).toMatchObject({ person: "@operator", source: "dispatch", scopeBoard: s.opBoard });
  });
});

describe("a chat from a browser with no account, and what it hands out", () => {
  it("one it started before acts for nobody after, and one it starts after does too, while the token's keeps acting for the operator", async () => {
    await unconfirm();
    const started = await withPaired("POST", "/api/sessions", { employee: "alice", prompt: "before" });
    expect(started.status, started.text).toBeLessThan(300);
    const before = newest();
    expect(requesters.requesterOf(h.db, before)).toMatchObject({ person: "@operator", source: "started" });
    await confirmNow();
    await wait();
    expect(requesters.requesterOf(h.db, before)).toBeUndefined();
    const later = await withPaired("POST", "/api/sessions", { employee: "alice", prompt: "after" });
    expect(later.status, later.text).toBeLessThan(300);
    expect(requesters.requesterOf(h.db, newest())).toBeUndefined();
    const script = await h.operator("POST", "/api/sessions", { employee: "alice", prompt: "script" });
    expect(script.status, script.text).toBeLessThan(300);
    expect(requesters.requesterOf(h.db, newest())).toMatchObject({ person: "@operator", source: "started" });
  });

  it("what a messaging connector's chat handed out before loses the personal things, and what it hands out after does not", async () => {
    await unconfirm();
    const parent = chat();
    requesters.recordRequester(h.db, parent, requesters.CONNECTOR_REQUESTER);
    const early = chat();
    requesters.recordRequester(h.db, early, requesters.inheritedRequester(h.db, parent));
    expect(requesters.requesterOf(h.db, early)).toMatchObject({ person: "@operator", source: "inherited" });
    await confirmNow();
    await wait();
    expect(requesters.requesterOf(h.db, early)).toBeUndefined();
    const late = chat();
    requesters.recordRequester(h.db, late, requesters.inheritedRequester(h.db, parent));
    expect(requesters.requesterOf(h.db, late)).toMatchObject({ person: "@operator", source: "inherited" });
  });

  it("a child takes what its caller acts for, not what its named parent does", async () => {
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const caller = chat();
    requesters.recordRequester(h.db, caller, requesters.startedRequester(s.other.id));
    const child = requesters.requesterFromCaller(h.db, { kind: "session", callerId: caller } as never, () => ({ kind: "gateway" }));
    expect(child).toMatchObject({ person: s.other.slot, source: "inherited" });
    const read = new Visibility(h.db, { kind: "session", sessionId: caller, employee: "alice" });
    expect(read.canReadTodo(s.opTodo)).toBe(false);
  });
});

describe("what was set for later from a browser with no account", () => {
  it("a message goes as set to a chat that read nothing private, and is refused with a notice to one that did", async () => {
    await unconfirm();
    const { fireScheduledMessage } = await import("../../sessions/scheduled-message-fire.js");
    const sendAt = new Date(Date.now() + 3_600_000).toISOString();
    const set = async (target: string) => {
      const made = await withPaired("POST", `/api/sessions/${target}/scheduled-messages`, { message: "later", sendAt });
      expect(made.status, made.text).toBe(201);
      return made.body.scheduledMessage.id as string;
    };
    const toOpen = await set(s.openChat);
    const toPrivate = await set(s.opChat);
    expect(h.db.prepare("SELECT user_id FROM scheduled_messages WHERE id = ?").pluck().get(toOpen)).toBe("no-account");
    await confirmNow();
    await wait();
    const connection = () => ({ baseUrl: h.baseUrl, token: GATEWAY_TOKEN });
    expect((await fireScheduledMessage(toOpen, { connection }))?.sent).toBe(true);
    const refused = await fireScheduledMessage(toPrivate, { connection });
    expect(refused?.sent).toBe(false);
    expect(refused?.message.status).toBe("failed");
  });

  it("a name a sign-in proxy forwarded is no account: the request's own person is what is stored, and read back it is nobody's", async () => {
    const { recordedPerson, personRecorded, NO_ACCOUNT_MARK } = await import("../../calendar/privacy/request-person.js");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const slots = async (recorded: string | null) => {
      const { slotsOfPerson } = await import("../../calendar/privacy/request-person.js");
      return new Visibility(h.db, { kind: "person", slots: slotsOfPerson(h.db, personRecorded(h.db, recorded)), owner: true });
    };
    await confirmNow();
    // Stored: a request with no account is the mark whatever name came with it; an account is its id; the gateway's token keeps its name.
    expect(recordedPerson({ kind: "none" }, "alice@proxy.example")).toBe(NO_ACCOUNT_MARK);
    expect(recordedPerson({ kind: "none" }, undefined)).toBe(NO_ACCOUNT_MARK);
    expect(recordedPerson({ kind: "account", userId: s.op.id }, undefined)).toBe(s.op.id);
    expect(recordedPerson({ kind: "gateway" }, undefined)).toBeUndefined();
    // Read back, a name that is no account, from an older version or by hand, is nobody's and not the gateway's own.
    for (const recorded of ["alice@proxy.example", "someone", "usr_aaaaaaaaaaaa"]) {
      expect(personRecorded(h.db, recorded)).toEqual({ kind: "none" });
      expect((await slots(recorded)).canReadTodo(s.opTodo)).toBe(false);
    }
    expect(personRecorded(h.db, null)).toEqual({ kind: "gateway" });
  });

  it("a dispatch set for later is read as nobody's after: it starts on a shared board and is refused on the personal one", async () => {
    const { personRecorded, slotsOfPerson, NO_ACCOUNT_MARK } = await import("../../calendar/privacy/request-person.js");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const seen = (recorded: string | null) => new Visibility(h.db, { kind: "person", slots: slotsOfPerson(h.db, personRecorded(h.db, recorded)), owner: true });
    await confirmNow();
    for (const recorded of [NO_ACCOUNT_MARK, "usr_aaaaaaaaaaaa"]) {
      expect([seen(recorded).canReadTodo(s.sharedTodo), seen(recorded).canReadTodo(s.opTodo)]).toEqual([true, false]);
    }
    // No record is the gateway's own token, which stands for the operator, and an account is itself.
    expect(seen(null).canReadTodo(s.opTodo)).toBe(true);
    expect(seen(s.op.id).canReadTodo(s.opTodo)).toBe(true);
    expect(seen(s.other.id).canReadTodo(s.opTodo)).toBe(false);
    // Before the confirmation a record of no account was the operator's, as it was.
    await unconfirm();
    expect(seen(NO_ACCOUNT_MARK).canReadTodo(s.opTodo)).toBe(true);
  });
});

describe("the gateway's own work keeps `@operator` with no account, after the confirmation", () => {
  it("notices, warnings, recent changes, Google titles, decisions, board moves and a messaging chat's reads", async () => {
    await confirmNow();
    const { personSlots, Visibility, readerFor } = await import("../../calendar/privacy/readable.js");
    const { readsExternalEvents } = await import("../../calendar/privacy/readable.js");
    const { operatorMay } = await import("../../calendar/privacy/decision-access.js");
    const { boardMoveRefusal } = await import("../../calendar/privacy/board-move.js");
    expect(personSlots(h.db, undefined)).toEqual(["@operator"]);
    const gateway = new Visibility(h.db, { kind: "person", slots: personSlots(h.db, undefined) });
    expect(gateway.canReadTodo(s.opTodo)).toBe(true);
    expect(readsExternalEvents(h.db, { kind: "person", slots: personSlots(h.db, undefined) }, "@operator")).toBe(true);
    expect(operatorMay(h.db, (seen) => seen.canReadTodo(s.opTodo))).toBe(true);
    expect(boardMoveRefusal(h.db, { from: s.opBoard, to: null }, { slots: personSlots(h.db, undefined), confirmed: true, employeesIn: () => [] })).toBeUndefined();
    expect(readerFor(h.db, { kind: "operator" } as never, () => ({ kind: "gateway" }))).toMatchObject({ kind: "person", slots: ["@operator"] });
    const messaging = chat();
    requesters.recordRequester(h.db, messaging, requesters.CONNECTOR_REQUESTER);
    expect(new Visibility(h.db, { kind: "session", sessionId: messaging, employee: "alice" }).canReadTodo(s.opTodo)).toBe(true);
  });
});
