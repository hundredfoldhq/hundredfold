import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AccessWorld, NoteOpts } from "./access-world.js";

/**
 * T013 (specs/025-notes-canvas, FR-009, FR-031 to FR-036): who may reach a note. One test for each cell of the table under
 * FR-031, named "<row> | <column>", then the cases the task names.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-access-"));

// Copying a chat forks the engine's transcript, which no test session has.
vi.mock("../../../sessions/fork.js", () => ({ forkEngineSession: vi.fn(async () => ({ engineSessionId: "forked-thread" })) }));

let w: AccessWorld;
let world: typeof import("./access-world.js");
let owners: typeof import("../../../accounts/__tests__/operator-world.js");
let access: typeof import("../access.js");
let registry: typeof import("../../../sessions/registry.js");
let identity: typeof import("../../../mcp/identity.js");
let store: typeof import("../../../work-items/store.js");
let comments: typeof import("../../../work-items/comments.js");
let commentAdd: typeof import("../../../work-items/comment-add.js");
let requesters: typeof import("../../../calendar/privacy/requesters.js");
let sessionPeople: typeof import("../../../calendar/privacy/session-people.js");
let writes: typeof import("../../../calendar/privacy/people-writes.js");
let runs: typeof import("../../../calendar/runs/store.js");

beforeAll(async () => {
  world = await import("./access-world.js");
  w = await world.startAccessWorld();
  owners = await import("../../../accounts/__tests__/operator-world.js");
  access = await import("../access.js");
  registry = await import("../../../sessions/registry.js");
  identity = await import("../../../mcp/identity.js");
  store = await import("../../../work-items/store.js");
  comments = await import("../../../work-items/comments.js");
  commentAdd = await import("../../../work-items/comment-add.js");
  requesters = await import("../../../calendar/privacy/requesters.js");
  sessionPeople = await import("../../../calendar/privacy/session-people.js");
  writes = await import("../../../calendar/privacy/people-writes.js");
  runs = await import("../../../calendar/runs/store.js");
  await world.ownAgent(w.h, "butler", "mo-desk", w.moSlot);
}, 120_000);
afterAll(async () => { await w?.h.close(); });

const OPERATOR = "@operator";
const note = (opts: NoteOpts = {}): string => world.makeNote(w.h, opts);
const behindOf = (...people: string[]) => sessionPeople.asNoteBehind(people);
/** A time that two writes are on the two sides of. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

interface ChatOpts {
  behind?: string[];
  actsFor?: string;
  source?: string;
  requester?: "started" | "connector" | "inherited" | "dispatch" | "calendar_run";
  board?: string;
  employee?: string;
  parent?: string;
  ref?: string;
}

/** A chat as the gateway records one: its row, who is behind it, and who it acts for. */
function chat(opts: ChatOpts = {}): string {
  const behind = opts.behind ?? (opts.actsFor ? [opts.actsFor] : ["nobody"]);
  const ref = opts.ref ?? `access:${Math.random()}`;
  const id = registry.createSession({
    engine: "claude", source: opts.source ?? "web", sourceRef: ref, sessionKey: ref, employee: opts.employee ?? "alice",
    people: behind, noteBehind: behindOf(...behind), ...(opts.parent ? { parentSessionId: opts.parent } : {}),
  } as Parameters<typeof registry.createSession>[0]).id;
  if (opts.actsFor) requesters.recordRequester(w.h.db, id, { person: opts.actsFor, source: opts.requester ?? "started", scopeBoard: opts.board ?? null });
  return id;
}

const can = (sessionId: string, noteId: string) => access.noteAccess(w.h.db, { kind: "session", sessionId, employee: null }, noteId);
const person = (slot: string, noteId: string) => access.noteAccess(w.h.db, { kind: "person", slots: slotsOf(slot) }, noteId);
/** The operator's account holds the operator's slot as well as its own. */
const slotsOf = (slot: string): string[] => (slot === OPERATOR ? [w.op.slot, OPERATOR] : [slot]);

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id)!,
});
async function ok(reply: Promise<{ status: number; text: string; body: any }>): Promise<any> {
  const settled = await reply;
  expect(settled.status, settled.text).toBeLessThan(300);
  return settled.body;
}
const agent = (sessionId: string, url: string, body: unknown) => ok(w.h.request("POST", url, { bearer: true, headers: asSession(sessionId), body }));
/** A chat the operator starts in the app, by the route. */
const started = async (who = w.op): Promise<string> => (await ok(owners.asOwner(w.h, who, "POST", "/api/sessions", { prompt: "hi", employee: "alice" }))).id as string;
/** By the tools' routes; `parentSessionId` names another chat as the parent, which only a call of its own making does. */
const spawned = async (from: string, employee = "alice", parentSessionId?: string): Promise<string> =>
  (await agent(from, "/api/sessions", { prompt: "x", employee, parentSessionId })).id as string;
const delegated = async (from: string, parentSessionId?: string): Promise<string> =>
  (await agent(from, "/api/delegations", { employee: "alice", task: "x", parentSessionId })).sessionId as string;
/** A copy, by the route, made by this owner. */
async function copyOf(source: string, by = w.op): Promise<string> {
  registry.updateSession(source, { engineSessionId: "thread" });
  return (await ok(owners.asOwner(w.h, by, "POST", `/api/sessions/${source}/duplicate`, {}))).id as string;
}

/** A scheduler run's chat on this calendar. */
function runChat(calendar: string, behind: string[] = ["nobody"]): string {
  const id = chat({ source: "calendar", behind, actsFor: calendar, requester: "calendar_run" });
  const run = runs.insertRun(w.h.db, { owner: calendar, trigger: "manual", status: "applied", fingerprint: "f", startedAt: world.AT } as never);
  runs.updateRun(w.h.db, run, { sessionId: id });
  return id;
}

/** A copy of a run's chat, as one made before the route refused to copy them: the registry's copy, and what the route adds. */
function copyOfRun(source: string): string {
  registry.updateSession(source, { engineSessionId: "thread" });
  const id = registry.duplicateSession(source).session.id;
  writes.recordCopy(w.h.db, source, id, [OPERATOR], behindOf(OPERATOR));
  return id;
}

/** A chat working on this Todo. */
function onTodo(todoId: string, opts: ChatOpts = { actsFor: OPERATOR }): string {
  const id = chat(opts);
  store.linkSession(todoId, id, "operator", "execute");
  return id;
}
const todo = (department = "ops", writers = [OPERATOR]) =>
  store.createWorkItem({ title: `Todo ${Math.random()}`, department } as never, { writers: writers as [string] }).id;
const comment = (todoId: string, writer: string) =>
  commentAdd.addComment({ workItemId: todoId, author: writer, authorKind: "operator", body: "A word", writers: [writer] }).id;

describe("FR-031: a chat of each kind", () => {
  describe("started by a person in the app, its terminal or a connector", () => {
    it("started by a person | through its person", async () => {
      const closed = note();
      const moNote = note({ owner: w.moSlot });
      expect(can(await started(), closed)).toBe("edit");
      expect(can(chat({ source: "slack", actsFor: OPERATOR, requester: "connector" }), closed)).toBe("edit");
      const { ensureRemoteMcpAnchor } = await import("../../../gateway/remote-mcp/principal.js");
      expect(can(ensureRemoteMcpAnchor(w.op.email, "claude").id, closed)).toBe("edit");
      // What that person can, and no more.
      expect(can(chat({ actsFor: w.moSlot }), moNote)).toBe("edit");
      expect(can(chat({ actsFor: w.moSlot }), closed)).toBe("none");
      expect(can(chat({ actsFor: w.moSlot }), note({ read: [w.moSlot] }))).toBe("read");
      expect(can(await started(w.eve), closed)).toBe("none");
      // A note shared to the operator's account is the operator's to read, whichever way their chat came in.
      const toAccount = note({ owner: w.eve.slot, edit: [w.op.slot] });
      expect(can(chat({ source: "slack", actsFor: OPERATOR, requester: "connector" }), toAccount)).toBe("edit");
      // Nobody except that person is behind it.
      expect(can(chat({ actsFor: OPERATOR, behind: [OPERATOR, w.moSlot] }), closed)).toBe("none");
      expect(can(chat({ actsFor: OPERATOR, behind: ["unrecorded"] }), closed)).toBe("none");
    });

    it("started by a person | open notes", async () => {
      const eveOpen = note({ owner: w.eve.slot, open: true });
      expect(can(await started(w.eve), eveOpen)).toBe("edit");
      expect(can(await started(), eveOpen)).toBe("none");
      const open = note({ open: true });
      // A chat that acts for nobody, with only the owner behind it.
      expect(can(chat({ behind: [OPERATOR] }), open)).toBe("edit");
      expect(can(chat({ behind: [OPERATOR, w.eve.slot] }), open)).toBe("none");
    });
  });

  describe("spawned or delegated", () => {
    it("spawned or delegated | through its person", async () => {
      const closed = note();
      const parent = await started();
      expect(can(await spawned(parent), closed)).toBe("edit");
      expect(can(await delegated(parent), closed)).toBe("edit");
      // What its parent can: a parent that acts for nobody, or on one board only, hands on neither.
      expect(can(await spawned(chat({ source: "cron", behind: [OPERATOR] })), closed)).toBe("none");
      expect(can(await spawned(chat({ actsFor: OPERATOR, requester: "dispatch", board: "ops" })), closed)).toBe("none");
      // Its own record names the operator, and its parent cannot: still the parent's.
      expect(can(chat({ actsFor: OPERATOR, requester: "inherited", parent: chat({ source: "hook", behind: [OPERATOR] }) }), closed)).toBe("none");
      // A person's own agent starting one outside its department hands out nothing.
      const own = chat({ employee: "aide", behind: [OPERATOR] });
      expect(can(own, closed)).toBe("edit");
      expect(can(await spawned(own, "alice"), closed)).toBe("none");
      expect(can(await spawned(own, "aide"), closed)).toBe("edit");
    });

    it("spawned or delegated | open notes", async () => {
      const open = note({ open: true });
      expect(can(await spawned(chat({ source: "cron", behind: [OPERATOR] })), open)).toBe("edit");
      expect(can(await delegated(chat({ source: "cron", behind: [OPERATOR] })), open)).toBe("edit");
      expect(can(await spawned(chat({ source: "cron", behind: [w.eve.slot] })), open)).toBe("none");
    });
  });

  describe("a copy of a chat", () => {
    it("a copy | through its person", async () => {
      const closed = note();
      expect(can(await copyOf(await started()), closed)).toBe("edit");
      // What its source can, though the copy records the person who copied it.
      expect(can(await copyOf(chat({ source: "cron", behind: ["nobody"] })), closed)).toBe("none");
      const boardOnly = chat({ actsFor: OPERATOR, requester: "dispatch", board: "ops" });
      const copy = await copyOf(boardOnly);
      expect(can(copy, closed)).toBe("none");
      expect(can(await copyOf(copy), closed)).toBe("none");
      expect(can(await spawned(copy), closed)).toBe("none");
      // Somebody else's copy of the operator's chat has them behind it.
      expect(can(await copyOf(await started(), w.eve), closed)).toBe("none");
    });

    it("a copy | open notes", async () => {
      const open = note({ open: true });
      expect(can(copyOfRun(runChat(OPERATOR)), open)).toBe("edit");
      expect(can(copyOfRun(runChat(w.eve.slot)), open)).toBe("none");
      expect(can(await copyOf(chat({ source: "cron", behind: ["nobody"] })), open)).toBe("edit");
      expect(can(await copyOf(chat({ source: "cron", behind: ["nobody"] }), w.eve), open)).toBe("none");
      expect(can(await copyOf(chat({ source: "app", behind: ["nobody"] })), open)).toBe("none");
    });

    it("a copy made before copies were recorded reaches nothing through its person", async () => {
      const copy = await copyOf(await started());
      w.h.db.prepare("DELETE FROM session_note_copies WHERE session_id = ?").run(copy);
      expect(can(copy, note())).toBe("none");
      expect(can(await spawned(copy), note())).toBe("none");
      // Open notes still go by who is behind it.
      expect(can(copy, note({ open: true }))).toBe("edit");
      expect(can(copy, note({ open: true, owner: w.eve.slot }))).toBe("none");
    });

    it("a copy whose source is gone reaches nothing through its person", async () => {
      const source = await started();
      const copy = await copyOf(source);
      const copyOfCopy = await copyOf(copy);
      expect(registry.deleteSession(source)).toBe(true);
      for (const id of [copy, copyOfCopy]) {
        expect([can(id, note()), can(id, note({ open: true }))]).toEqual(["none", "edit"]);
      }
      expect(registry.deleteSession(copy)).toBe(true);
      expect([can(copyOfCopy, note()), can(copyOfCopy, note({ open: true }))]).toEqual(["none", "edit"]);
    });

    it("a copy whose source is gone is still of its source's kind, with its writers", async () => {
      const open = note({ open: true });
      const run = runChat(OPERATOR);
      const app = chat({ source: "app", behind: ["nobody"] });
      const theirs = chat({ behind: [w.moSlot], actsFor: OPERATOR });
      for (const [source, copy] of [[run, copyOfRun(run)], [app, await copyOf(app)], [theirs, await copyOf(theirs)]] as const) {
        registry.deleteSession(source);
        expect(can(copy, open)).toBe("none");
      }
    });

    it("a loop of copies reaches nothing", async () => {
      const first = await started();
      const second = await copyOf(first);
      sessionPeople.recordNoteCopy(w.h.db, second, first);
      for (const id of [first, second]) expect([can(id, note()), can(id, note({ open: true }))]).toEqual(["none", "none"]);
    });
  });

  describe("a person's own agent", () => {
    it("own agent | through its person", async () => {
      const closed = note();
      const moNote = note({ owner: w.moSlot });
      expect(can(chat({ employee: "aide", behind: [OPERATOR] }), closed)).toBe("edit");
      expect(can(chat({ employee: "butler", behind: [w.moSlot] }), moNote)).toBe("edit");
      expect(can(chat({ employee: "butler", behind: [w.moSlot] }), closed)).toBe("none");
      expect(can(chat({ employee: "aide", behind: [OPERATOR, w.moSlot] }), closed)).toBe("none");
    });

    /** As the gateway records one dispatched on a Todo: its key, and the Todo's person on that board only. */
    const dispatched = (behind = [OPERATOR]): ChatOpts =>
      ({ employee: "aide", behind, ref: `todo:aide:${Math.random()}`, actsFor: OPERATOR, requester: "dispatch", board: "olive-desk" });

    it("own agent | its row wins however the chat was started", () => {
      const closed = note();
      expect(can(onTodo(todo("olive-desk"), dispatched()), closed)).toBe("edit");
      expect(can(chat({ employee: "aide", behind: [OPERATOR], source: "cron" }), closed)).toBe("edit");
      expect(can(chat({ employee: "aide", behind: [OPERATOR], source: "hook" }), closed)).toBe("edit");
      expect(can(chat({ employee: "aide", behind: [OPERATOR], parent: chat({ source: "cron", behind: [OPERATOR] }) }), closed)).toBe("edit");
    });

    it("own agent | not once somebody else is behind the chat", () => {
      const closed = note();
      const todoId = todo("olive-desk");
      const id = onTodo(todoId, dispatched());
      comment(todoId, w.moSlot);
      expect(can(id, closed)).toBe("none");
      expect(can(onTodo(todo("olive-desk", [w.moSlot]), dispatched()), closed)).toBe("none");
      // Who dispatched it, and who wrote or set off its hook or job, are on the chat's own list.
      expect(can(onTodo(todo("olive-desk"), dispatched([OPERATOR, w.eve.slot])), closed)).toBe("none");
      expect(can(chat({ employee: "aide", behind: [w.moSlot], source: "hook" }), closed)).toBe("none");
      expect(can(chat({ employee: "aide", behind: [w.moSlot], source: "cron" }), closed)).toBe("none");
      expect(can(onTodo(todo("olive-desk"), dispatched(["unrecorded"])), closed)).toBe("none");
      expect(can(onTodo(todo("olive-desk", ["unrecorded"]), dispatched()), closed)).toBe("none");
    });

    it("own agent | nothing from a custom app, a scheduler run, or for what it starts outside its department", async () => {
      const closed = note();
      expect(can(chat({ employee: "aide", behind: [OPERATOR], source: "app" }), closed)).toBe("none");
      expect(can(chat({ employee: "aide", behind: [OPERATOR], parent: chat({ source: "app", behind: [OPERATOR] }) }), closed)).toBe("none");
      expect(can(chat({ employee: "aide", behind: [OPERATOR], parent: runChat(OPERATOR, [OPERATOR]) }), closed)).toBe("none");
      const outside = await spawned(chat({ employee: "aide", behind: [OPERATOR] }));
      expect(can(outside, closed)).toBe("none");
      // Open notes go by who is behind it, as the table says for what is spawned.
      expect(can(outside, note({ open: true }))).toBe("edit");
    });

    it("own agent | open notes", () => {
      const open = note({ open: true });
      expect(can(chat({ employee: "aide", behind: [OPERATOR], ref: "todo:ENG-1:aide:y" }), open)).toBe("edit");
      expect(can(chat({ employee: "butler", behind: [w.moSlot] }), open)).toBe("none");
    });

    it("a file left in a personal department reaches nothing", async () => {
      await world.writeEmployee("olive-desk", "leftover");
      const stray = chat({ employee: "leftover", behind: [OPERATOR], actsFor: OPERATOR });
      expect(can(stray, note())).toBe("none");
      expect(can(stray, note({ open: true }))).toBe("none");
    });
  });

  describe("dispatched on a Todo", () => {
    it("dispatched | through its person", () => {
      expect(can(chat({ actsFor: OPERATOR, requester: "dispatch", board: "ops" }), note())).toBe("none");
    });

    it("dispatched | open notes", () => {
      const open = note({ open: true });
      expect(can(chat({ actsFor: OPERATOR, requester: "dispatch", board: "ops" }), open)).toBe("edit");
      expect(can(chat({ actsFor: OPERATOR, requester: "dispatch", board: "ops", behind: [OPERATOR, w.moSlot] }), open)).toBe("none");
    });
  });

  describe("cron job, board hook, board walk", () => {
    const unattended: Array<[string, ChatOpts]> = [
      ["cron", { source: "cron" }],
      ["hook", { source: "hook" }],
      ["board walk", { source: "cron", ref: "board-walk:tick-1" }],
    ];

    it("unattended | through its person", () => {
      const closed = note();
      for (const [name, opts] of unattended) {
        expect(can(chat({ ...opts, behind: [OPERATOR] }), closed), name).toBe("none");
        // Not even with a person recorded as acted for.
        expect(can(chat({ ...opts, ref: undefined, actsFor: OPERATOR }), closed), name).toBe("none");
      }
    });

    it("unattended | open notes", () => {
      const open = note({ open: true });
      for (const [name, opts] of unattended) {
        const ref = opts.ref ? { ref: `${opts.ref}:${name}` } : {};
        expect(can(chat({ ...opts, ...ref, behind: ["nobody"] }), open), name).toBe("edit");
        expect(can(chat({ ...opts, ref: undefined, behind: ["unrecorded"] }), open), name).toBe("none");
      }
    });
  });

  describe("scheduler run", () => {
    it("run | through its person", async () => {
      const run = runChat(OPERATOR);
      expect(can(run, note())).toBe("none");
      expect(can(chat({ actsFor: OPERATOR, requester: "inherited", parent: run }), note())).toBe("none");
    });

    it("run | open notes", () => {
      const open = note({ open: true });
      const eveOpen = note({ owner: w.eve.slot, open: true });
      expect(can(runChat(OPERATOR), open)).toBe("edit");
      expect(can(runChat(OPERATOR), eveOpen)).toBe("none");
      expect(can(runChat(w.eve.slot), eveOpen)).toBe("edit");
      expect(can(runChat(w.eve.slot), open)).toBe("none");
      expect(can(chat({ parent: runChat(w.eve.slot) }), open)).toBe("none");
      expect(can(runChat(OPERATOR, [w.moSlot]), open)).toBe("none");
    });

    it("a calendar chat with no run behind it is of no listed kind", () => {
      expect(can(chat({ source: "calendar", behind: ["nobody"] }), note({ open: true }))).toBe("none");
    });
  });

  describe("heartbeat, scheduled message, a child's reply", () => {
    const beat = (into: string) => registry.claimSessionDelivery({
      targetSessionId: into, sourceKind: "heartbeat", sourceId: "beat", sourceAttempt: `fire-${Math.random()}`, sourceOutcome: "fired", sourceVersion: 1,
      deliveryKind: "heartbeat", behind: sessionPeople.NOBODY_BEHIND, noteBehind: sessionPeople.NOTE_NOBODY,
      payload: { message: "check", displayMessage: "check" },
    });
    const reply = (from: string, into: string) => registry.claimSessionDelivery({
      targetSessionId: into, sourceKind: "session", sourceId: from, sourceAttempt: "1", sourceOutcome: "succeeded", sourceVersion: 1,
      deliveryKind: "parent-completion", payload: { message: "done", displayMessage: "done" },
    });
    const judgedAgain = async (noteId: string, lands: ChatOpts, before: string) => {
      const into = chat(lands);
      beat(into);
      expect(can(into, noteId)).toBe(before);
      reply(chat({ actsFor: OPERATOR }), into);
      expect(can(into, noteId)).toBe(before);
      reply(chat({ behind: [w.moSlot] }), into);
      expect(can(into, noteId)).toBe("none");
    };

    it("delivery | through its person", async () => {
      await judgedAgain(note(), { actsFor: OPERATOR }, "edit");
      // A scheduled message has its sender's people when it is sent.
      const into = await started();
      writes.recordWriters(w.h.db, into, [w.moSlot], behindOf(w.moSlot));
      expect(can(into, note())).toBe("none");
    });

    it("delivery | open notes", async () => {
      await judgedAgain(note({ open: true }), { source: "cron", behind: ["nobody"] }, "edit");
    });
  });

  describe("a custom app and its chats, and any kind not listed", () => {
    const unlisted = ["app", "held-check", "something-new", "terminal", ""];

    it("unlisted | through its person", () => {
      const closed = note();
      for (const source of unlisted) expect(can(chat({ source, actsFor: OPERATOR }), closed), source).toBe("none");
      expect(can(chat({ actsFor: OPERATOR, parent: chat({ source: "app", actsFor: OPERATOR }) }), closed)).toBe("none");
    });

    it("unlisted | open notes", async () => {
      const open = note({ open: true });
      for (const source of unlisted) expect(can(chat({ source, behind: ["nobody"] }), open), source).toBe("none");
      const app = chat({ source: "app", behind: ["nobody"] });
      expect(can(await spawned(app), open)).toBe("none");
      expect(can(chat({ parent: "no-such-chat" }), open)).toBe("none");
      expect(can("no-such-chat", open)).toBe("none");
    });
  });
});

describe("a chat recorded under another than the one that started it", () => {
  /** What the chat that starts it gets, and what its child gets when it names a chat of the operator's own as the parent. */
  const both = async (from: string, noteId: string) =>
    [can(from, noteId), can(await spawned(from, "alice", await started()), noteId), can(await delegated(from, await started()), noteId)];

  it("can no more than the chat that started it: a run, a copy of a job's chat, an orphan, a custom app's", async () => {
    const closed = note();
    const open = note({ open: true });
    const eves = note({ open: true, owner: w.eve.slot });
    const run = runChat(OPERATOR);
    expect(await both(run, closed)).toEqual(["none", "none", "none"]);
    expect(await both(run, eves)).toEqual(["none", "none", "none"]);
    expect(await both(await copyOf(chat({ source: "cron", behind: ["nobody"] })), closed)).toEqual(["none", "none", "none"]);
    const gone = chat({ actsFor: OPERATOR });
    const orphan = chat({ actsFor: OPERATOR, parent: gone });
    registry.deleteSession(gone);
    expect(await both(orphan, closed)).toEqual(["none", "none", "none"]);
    expect(await both(chat({ source: "app", behind: [OPERATOR] }), open)).toEqual(["none", "none", "none"]);
  });

  it("nor a removed own agent's chat, nor one of an agent somebody stopped", async () => {
    await world.ownAgent(w.h, "temp", "olive-temp", OPERATOR);
    await world.writeEmployee("ops", "bobby");
    const closed = note();
    const stray = chat({ actsFor: OPERATOR, employee: "temp" });
    expect(can(stray, closed)).toBe("edit");
    w.h.db.prepare("DELETE FROM personal_employees WHERE employee = 'temp'").run();
    expect(await both(stray, closed)).toEqual(["none", "none", "none"]);
    const stopped = note();
    w.h.db.prepare("INSERT INTO human_note_stops (note_id, employee, by, at) VALUES (?, 'alice', '@operator', ?)").run(stopped, world.AT);
    const theirs = chat({ actsFor: OPERATOR, employee: "bobby" });
    expect(can(theirs, stopped)).toBe("edit");
    expect(can(await spawned(await started(), "bobby", theirs), stopped)).toBe("read");
  });

  it("can no more than the parent either, and nothing once the chat that started it is gone", async () => {
    const closed = note();
    const from = await started();
    const child = await spawned(from, "alice", await started());
    expect(can(child, closed)).toBe("edit");
    expect(can(await spawned(from, "alice", chat({ source: "cron", behind: ["nobody"] })), closed)).toBe("none");
    expect(registry.deleteSession(from)).toBe(true);
    expect([can(child, closed), can(child, note({ open: true }))]).toEqual(["none", "none"]);
  });
});

describe("FR-011: a chat of a closed department", () => {
  const sealer = (behind: string[] = [OPERATOR]) => chat({ employee: "sealer", actsFor: OPERATOR, behind });

  it("needs the note opened to that department as well, never instead", () => {
    expect(can(sealer(), note())).toBe("none");
    expect(can(sealer(), note({ open: true }))).toBe("none");
    expect(can(sealer(), note({ departments: ["sealed"] }))).toBe("edit");
    expect(can(sealer(), note({ departments: ["elsewhere"], open: true }))).toBe("none");
    expect(can(sealer([OPERATOR, w.moSlot]), note({ departments: ["sealed"], open: true }))).toBe("none");
    expect(can(chat({ employee: "sealer", behind: [OPERATOR] }), note({ departments: ["sealed"] }))).toBe("none");
  });

  it("counts for what is spawned under it, and only an instance owner's grant counts", () => {
    expect(can(chat({ actsFor: OPERATOR, parent: sealer() }), note())).toBe("none");
    const moNote = note({ owner: w.moSlot, departments: ["sealed"] });
    expect(can(chat({ employee: "sealer", actsFor: w.moSlot }), moNote)).toBe("none");
  });
});

describe("people", () => {
  it("are the owner, shared to read, shared to edit, or nobody", () => {
    const mine = note({ owner: w.moSlot, read: [w.eve.slot] });
    expect(person(w.moSlot, mine)).toBe("owner");
    expect(person(w.eve.slot, mine)).toBe("read");
    expect(person(w.eve.slot, note({ owner: w.moSlot, edit: [w.eve.slot] }))).toBe("edit");
    expect(person(OPERATOR, mine)).toBe("none");
    expect(access.noteAccess(w.h.db, { kind: "nobody" }, mine)).toBe("none");
    expect(person(w.moSlot, "no-such-note")).toBe("none");
  });

  it("another instance owner reads the operator's notes only until the operator's account is confirmed", async () => {
    const { slotsOfPerson } = await import("../../../calendar/privacy/request-person.js");
    const mine = note();
    const eves = () => access.noteAccess(w.h.db, { kind: "person", slots: slotsOfPerson(w.h.db, w.eve.id) }, mine);
    expect(eves()).toBe("none");
    owners.forgetChoice(w.h);
    try {
      expect(eves()).toBe("owner");
    } finally {
      expect((await owners.confirm(w.h, w.op)).status).toBe(200);
    }
    expect(eves()).toBe("none");
  });

  it("an unrecorded writer is the operator before the account is confirmed, and somebody else after", async () => {
    const open = note({ open: true });
    const closed = note();
    const unknown = chat({ source: "cron", behind: ["unrecorded"] });
    expect(can(unknown, open)).toBe("none");
    owners.forgetChoice(w.h);
    try {
      expect(can(unknown, open)).toBe("edit");
      expect(can(chat({ actsFor: OPERATOR, behind: ["unrecorded"] }), closed)).toBe("edit");
      // A chat with nothing recorded is not one that nobody is behind.
      const old = registry.createSession({ engine: "claude", source: "cron", sourceRef: `old:${Math.random()}` } as never).id;
      expect(can(old, open)).toBe("edit");
    } finally {
      expect((await owners.confirm(w.h, w.op)).status).toBe(200);
    }
    expect(can(unknown, open)).toBe("none");
  });

  it("a disabled account reaches nothing, its open notes close, and whoever it shared with keeps their access", async () => {
    const { updateUser } = await import("../../../accounts/users.js");
    const eves = note({ owner: w.eve.slot, open: true, edit: [w.moSlot] });
    const eveChat = chat({ actsFor: w.eve.slot });
    const unattended = chat({ source: "cron", behind: ["nobody"] });
    expect([can(eveChat, eves), can(unattended, eves)]).toEqual(["edit", "edit"]);
    updateUser(w.h.db, w.eve.id, { status: "disabled" });
    try {
      const { personSlots } = await import("../../../calendar/privacy/readable.js");
      expect(access.noteAccess(w.h.db, { kind: "person", slots: personSlots(w.h.db, w.eve.id) }, eves)).toBe("none");
      expect([can(eveChat, eves), can(unattended, eves)]).toEqual(["none", "none"]);
      expect(person(w.moSlot, eves)).toBe("edit");
      expect(can(chat({ actsFor: w.moSlot }), eves)).toBe("edit");
    } finally {
      updateUser(w.h.db, w.eve.id, { status: "active" });
    }
  });

  it("an owner made a board member keeps their notes, and their open ones close to agents", async () => {
    const { updateUser } = await import("../../../accounts/users.js");
    const eves = note({ owner: w.eve.slot, open: true, departments: ["sealed"] });
    const unattended = chat({ source: "cron", behind: ["nobody"] });
    expect(can(unattended, eves)).toBe("edit");
    updateUser(w.h.db, w.eve.id, { instanceRole: "member" });
    try {
      expect(person(w.eve.slot, eves)).toBe("owner");
      expect(can(unattended, eves)).toBe("none");
      expect(can(chat({ actsFor: w.eve.slot }), eves)).toBe("edit");
      expect(can(chat({ employee: "sealer", actsFor: w.eve.slot }), eves)).toBe("none");
    } finally {
      updateUser(w.h.db, w.eve.id, { instanceRole: "owner" });
    }
  });

  it("a note whose owner's account was removed stays with its people and is open to nobody", () => {
    const orphan = note({ owner: null, open: true, read: [w.moSlot] });
    expect(person(w.moSlot, orphan)).toBe("read");
    expect(person(OPERATOR, orphan)).toBe("none");
    expect(can(chat({ source: "cron", behind: ["nobody"] }), orphan)).toBe("none");
  });
});

describe("FR-009 and FR-021: a locked note, and a stopped agent", () => {
  it("is read by agents and changed by none, while people still edit it", () => {
    const locked = note({ locked: true, open: true, edit: [w.moSlot] });
    expect(can(chat({ actsFor: OPERATOR }), locked)).toBe("read");
    expect(can(chat({ source: "cron", behind: ["nobody"] }), locked)).toBe("read");
    expect([person(OPERATOR, locked), person(w.moSlot, locked)]).toEqual(["owner", "edit"]);
  });

  it("holds an agent somebody stopped to reading, and what it starts with it", () => {
    const open = note({ open: true });
    w.h.db.prepare('INSERT INTO human_note_stops (note_id, employee, "by", at) VALUES (?, \'alice\', ?, ?)').run(open, OPERATOR, world.AT);
    const stopped = chat({ actsFor: OPERATOR });
    expect(can(stopped, open)).toBe("read");
    expect(can(chat({ employee: "bob", actsFor: OPERATOR, parent: stopped }), open)).toBe("read");
    expect(can(chat({ employee: "bob", actsFor: OPERATOR }), open)).toBe("edit");
  });
});

describe("a deleted and a purged note", () => {
  const reads = (sessionId: string, noteId: string) => access.mayReadMarked(w.h.db, { kind: "session", sessionId, employee: null }, noteId);
  const readsAs = (slot: string, noteId: string) => access.mayReadMarked(w.h.db, { kind: "person", slots: slotsOf(slot) }, noteId);

  it("a deleted one is its owner's alone to open, and a chat that read it stays with those who could", () => {
    const gone = note({ deleted: true, open: true, read: [w.moSlot] });
    expect([person(OPERATOR, gone), person(w.moSlot, gone)]).toEqual(["owner", "none"]);
    expect(can(chat({ actsFor: OPERATOR }), gone)).toBe("none");
    expect([readsAs(OPERATOR, gone), readsAs(w.moSlot, gone), readsAs(w.eve.slot, gone)]).toEqual([true, true, false]);
    expect(reads(chat({ actsFor: w.moSlot }), gone)).toBe(true);
    expect(reads(chat({ source: "cron", behind: ["nobody"] }), gone)).toBe(false);
  });

  it("a purged one is opened by nobody, and still answers for the chats that read it", () => {
    const gone = note({ purged: true, read: [w.moSlot] });
    expect([person(OPERATOR, gone), person(w.moSlot, gone), can(chat({ actsFor: OPERATOR }), gone)]).toEqual(["none", "none", "none"]);
    expect([readsAs(OPERATOR, gone), readsAs(w.moSlot, gone), readsAs(w.eve.slot, gone)]).toEqual([true, true, false]);
  });

  it("a chat of a live open note is read by the chats that may read the note", () => {
    const open = note({ open: true });
    expect(reads(chat({ source: "cron", behind: ["nobody"] }), open)).toBe(true);
    expect(reads(chat({ source: "cron", behind: [w.moSlot] }), open)).toBe(false);
    expect(readsAs(w.eve.slot, open)).toBe(false);
  });
});

describe("the Todo a chat works on is judged as it is now", () => {
  it("closes when another person comments after the chat started", () => {
    const closed = note();
    const open = note({ open: true });
    const todoId = todo();
    const id = onTodo(todoId);
    expect([can(id, closed), can(id, open)]).toEqual(["edit", "edit"]);
    comment(todoId, w.moSlot);
    expect([can(id, closed), can(id, open)]).toEqual(["none", "none"]);
  });

  it("counts a deleted comment for a chat that could have read it, and for no other", async () => {
    const closed = note();
    const todoId = todo();
    const before = onTodo(todoId);
    const theirs = comment(todoId, w.moSlot);
    await tick();
    comments.tombstoneComment(theirs, { author: OPERATOR, authorKind: "operator", operator: true });
    await tick();
    expect(can(before, closed)).toBe("none");
    expect(can(onTodo(todoId), closed)).toBe("edit");
  });
});

describe("why it is closed (FR-035)", () => {
  const operator = () => ({ kind: "person" as const, slots: slotsOf(OPERATOR) });
  const why = (sessionId: string, noteId?: string) => access.whyClosed(w.h.db, operator(), { sessionId }, noteId);
  const todoWhy = (writers: string[], noteId?: string) => access.whyClosed(w.h.db, operator(),
    { todoId: store.createWorkItem({ title: `Todo ${Math.random()}`, department: "ops" } as never, { writers }).id }, noteId);

  it("says which of the two, for a chat and for a Todo", () => {
    const open = note({ open: true });
    const other = chat({ source: "cron", behind: [w.moSlot, "unrecorded"] });
    const unknown = chat({ source: "cron", behind: ["unrecorded"] });
    expect([why(other, open), why(unknown, open), why(other), why(unknown)]).toEqual(["somebody_else", "not_recorded", "somebody_else", "not_recorded"]);
    expect([todoWhy([w.moSlot], open), todoWhy(["unrecorded"], open), todoWhy([w.moSlot]), todoWhy([OPERATOR], open)])
      .toEqual(["somebody_else", "not_recorded", "somebody_else", undefined]);
  });

  it("says it of the person's way in too, for a closed note", () => {
    const id = chat({ actsFor: OPERATOR });
    const todoId = store.createWorkItem({ title: `Todo ${Math.random()}`, department: "ops" } as never, { writers: [w.moSlot] }).id;
    store.linkSession(todoId, id, "operator", "execute");
    expect([can(id, note()), why(id, note())]).toEqual(["none", "somebody_else"]);
  });

  it("says nothing of a note a dedicated department's Todo is shut out of, which writers are not why", async () => {
    fs.mkdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "vault"), { recursive: true });
    fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "vault", "department.yaml"), "name: vault\nscope: dedicated\n");
    await world.writeEmployee("vault", "keeper");
    const todoId = todo("vault", [w.moSlot]);
    const asker = { kind: "person" as const, slots: slotsOf(OPERATOR) };
    const why = (noteId?: string) => access.whyClosed(w.h.db, asker, { todoId }, noteId);
    expect(why(note({ open: true }))).toBeUndefined();
    expect(why(note({ open: true, departments: ["vault"] }))).toBe("somebody_else");
    expect(why()).toBe("somebody_else");
  });

  it("says nothing where writers are not why", () => {
    const open = note({ open: true });
    expect(why(chat({ actsFor: OPERATOR }), open)).toBeUndefined();
    expect(why(chat({ source: "cron", behind: ["nobody"] }), note())).toBeUndefined();
    expect(why(chat({ source: "app", behind: [w.moSlot] }), open)).toBeUndefined();
    expect(why(chat({ employee: "sealer", behind: [w.moSlot] }), open)).toBeUndefined();
    expect(todoWhy([w.moSlot], note())).toBeUndefined();
    expect(access.whyClosed(w.h.db, operator(), { todoId: "OPS-999999" }, open)).toBeUndefined();
  });

  it("tells nobody but the note's owner", () => {
    const shared = note({ open: true, edit: [w.moSlot] });
    const other = chat({ source: "cron", behind: [w.moSlot] });
    for (const reader of [{ kind: "person" as const, slots: [w.moSlot] }, { kind: "person" as const, slots: [w.eve.slot] },
      { kind: "session" as const, sessionId: chat({ actsFor: OPERATOR }), employee: null }, { kind: "nobody" as const }]) {
      expect(access.whyClosed(w.h.db, reader, { sessionId: other }, shared)).toBeUndefined();
    }
  });
});

describe("FR-036: what only a person may do", () => {
  const ACTIONS = ["share", "lock", "unlock", "delete", "restore", "open", "close"] as const;
  const TOKEN = async () => (await import("../../../accounts/__tests__/accounts-harness.js")).GATEWAY_TOKEN;

  async function may(headers: Record<string, string>, noteId: string, over: { signInRequired?: boolean; sameOriginBrowser?: boolean } = {}) {
    const from = {
      req: { headers, socket: {} } as never, home: w.h.home, gatewayAuthToken: await TOKEN(), accounts: w.h.rt,
      signInRequired: true, sameOriginBrowser: false, ...over,
    };
    const answers = ACTIONS.map((action) => access.mayActOnNote(w.h.db, from, noteId, action));
    expect(new Set(answers).size, "every action alike").toBe(1);
    return answers[0];
  }

  it("is for the owner at their own signed-in app", async () => {
    const mine = note();
    expect(await may({ cookie: w.op.cookie }, mine)).toBe(true);
    expect(await may({ cookie: w.eve.cookie }, mine)).toBe(false);
    expect(await may({ cookie: w.mo.cookie }, mine)).toBe(false);
    expect(await may({ cookie: w.eve.cookie }, note({ owner: w.eve.slot }))).toBe(true);
    expect(await may({ cookie: w.eve.cookie }, note({ edit: [w.eve.slot] }))).toBe(false);
    expect(await may({ cookie: w.op.cookie }, note({ purged: true }))).toBe(false);
    expect(await may({ cookie: w.op.cookie }, "no-such-note")).toBe(false);
    expect(await may({}, mine)).toBe(false);
  });

  it("is refused to every agent: by its session's headers, or the gateway's token", async () => {
    const mine = note();
    const mineChat = chat({ actsFor: OPERATOR });
    expect(await may(asSession(mineChat), mine)).toBe(false);
    expect(await may({ ...asSession(mineChat), cookie: w.op.cookie }, mine)).toBe(false);
    for (const [name, value] of Object.entries(asSession(mineChat))) expect(await may({ [name]: value, cookie: w.op.cookie }, mine), name).toBe(false);
    expect(await may({ authorization: `Bearer ${await TOKEN()}` }, mine)).toBe(false);
    expect(await may({ authorization: `Bearer ${await TOKEN()}`, cookie: w.op.cookie }, mine)).toBe(false);
    const { wireHeader } = await import("../../../shared/wire-names.js");
    for (const header of ["session-id", "act-as"]) expect(await may({ [wireHeader(header)]: "x", cookie: w.op.cookie }, mine), header).toBe(false);
  });

  it("is a board member's on their own note, which they cannot open to agents", async () => {
    const moNote = note({ owner: w.moSlot });
    const from = { req: { headers: { cookie: w.mo.cookie }, socket: {} } as never, home: w.h.home, gatewayAuthToken: await TOKEN(), accounts: w.h.rt, signInRequired: true, sameOriginBrowser: false };
    expect(ACTIONS.map((action) => access.mayActOnNote(w.h.db, from, moNote, action))).toEqual(ACTIONS.map((action) => action !== "open"));
  });

  it("is refused to a page of another origin, which the owner's cookie rides along from", async () => {
    const mine = note();
    const cookie = w.op.cookie;
    const host = "127.0.0.1:7001";
    const from = (headers: Record<string, string>) => may({ cookie, host, ...headers }, mine);
    expect(await from({})).toBe(true);
    expect(await from({ "sec-fetch-site": "same-origin", origin: `http://${host}` })).toBe(true);
    // The development proxy rewrites the host: the browser's own word is what counts.
    expect(await from({ "sec-fetch-site": "same-origin", origin: "http://localhost:5173" })).toBe(true);
    for (const site of ["same-site", "cross-site", "none"]) expect(await from({ "sec-fetch-site": site, origin: `http://${host}` }), site).toBe(false);
    // A browser that says nothing of the site: the origin has to be the address asked.
    expect(await from({ origin: `http://${host}` })).toBe(true);
    for (const origin of ["http://127.0.0.1:3999", "http://localhost:7001", "null"]) expect(await from({ origin }), origin).toBe(false);
  });

  it("takes a paired browser for the operator's app until the operator's account is confirmed, and not after", async () => {
    const cookie = await owners.pairBrowser(w.h);
    const mine = note();
    expect(await may({ cookie }, mine)).toBe(false);
    owners.forgetChoice(w.h);
    try {
      expect(await may({ cookie }, mine)).toBe(true);
      expect(await may({ cookie }, note({ owner: w.moSlot }))).toBe(false);
      expect(await may({ ...asSession(chat({ actsFor: OPERATOR })), cookie }, mine)).toBe(false);
      expect(await may({ authorization: `Bearer ${await TOKEN()}`, cookie }, mine)).toBe(false);
      expect(await may({ authorization: `Bearer ${await TOKEN()}` }, mine)).toBe(false);
      expect(await may({}, mine)).toBe(false);
    } finally {
      expect((await owners.confirm(w.h, w.op)).status).toBe(200);
    }
    expect(await may({ cookie }, mine)).toBe(false);
  });

  it("with sign-in off is the operator's same-origin browser, until the operator is someone's account", async () => {
    const mine = note();
    const off = { signInRequired: false, sameOriginBrowser: true };
    expect(await may({}, mine, off)).toBe(false);
    owners.forgetChoice(w.h);
    try {
      expect(await may({}, mine, off)).toBe(true);
      expect(await may({}, mine, { signInRequired: false, sameOriginBrowser: false })).toBe(false);
      expect(await may({}, note({ owner: w.moSlot }), off)).toBe(false);
      expect(await may(asSession(chat({ actsFor: OPERATOR })), mine, off)).toBe(false);
    } finally {
      expect((await owners.confirm(w.h, w.op)).status).toBe(200);
    }
  });
});
