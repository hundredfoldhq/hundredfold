import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeNote, markNote, notesOf } from "../../calendar/__tests__/note-marks-fixture.js";
import type { Caller, SweepWorld } from "./project-sweep-world.js";

/**
 * specs/025-notes-canvas, P8 and FR-032, beside started-chat-marks.test.ts: a chat started or woken by a session that
 * carries a note's mark carries it too, in the write that stores the words, and where it cannot be written nothing is stored.
 */

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

type World = typeof import("./project-sweep-world.js");

let world: World;
let w: SweepWorld;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let stopRouting: () => void;
let note: string;

beforeAll(async () => {
  world = await import("./project-sweep-world.js");
  const personal = await import("./personal-world.js");
  w = await world.startSweepWorld();
  await personal.makePersonalEmployee(w.h, w.s.opBoard, "@operator", "ops-own");
  await personal.reloadOrg(w.h);
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  (await import("../../board-hooks/index.js")).stopBoardHooks();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(w.h.context);
  note = makeNote(w.h.db);
}, 300_000);
afterAll(async () => {
  stopRouting?.();
  await w?.h.close();
});

const op = (): Caller => world.ownerCaller(w.h, "op", w.s.op);
const ok = (caller: Caller, method: string, url: string, body?: unknown) => world.expectOk(caller.send(method, url, body), `${method} ${url}`);
const todo = async (department: string, title: string, by: Caller = op()): Promise<string> =>
  (await ok(by, "POST", "/api/work-items", { title, department })).workItem.id;
const assign = (id: string, assignee: string) => ok(op(), "POST", `/api/work-items/${id}/assign`, { assignee });

interface Agent { id: string; caller: Caller }

/** An agent whose chat has read the note. */
async function readerAgent(employee: string): Promise<Agent> {
  const id = await world.startAgent(w.h, employee);
  markNote(w.h.db, id, note);
  return { id, caller: await world.agentCaller(w.h, employee, id) };
}

/** The same agent calling with the gateway's token and naming its session, as its shell would. */
const byToken = (sessionId: string): Caller => ({
  name: "a session's shell",
  send: async (method, url, body) => world.replyOf(await w.h.request(method, url, {
    bearer: true, headers: { [identity.NAMED_SESSION_HEADER]: sessionId }, ...(body === undefined ? {} : { body }),
  })),
});

/** How much is kept in the places a session is handed words. */
const kept = (): number[] => ["sessions", "messages", "queue_items", "callback_deliveries"]
  .map((table) => w.h.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number);
/** `act`, while no session can be marked with a note. */
async function withNoNoteMarks<T>(act: () => Promise<T> | T): Promise<T> {
  w.h.db.exec("CREATE TRIGGER test_no_note_marks BEFORE INSERT ON session_note_marks BEGIN SELECT RAISE(ABORT, 'no marks'); END");
  try {
    return await act();
  } finally {
    w.h.db.exec("DROP TRIGGER test_no_note_marks");
  }
}
const sessionsOn = (todoId: string): string[] =>
  w.h.db.prepare("SELECT id FROM sessions WHERE work_item_id = ? ORDER BY created_at").pluck().all(todoId) as string[];
const chatOf = (todoId: string, employee: string): string | undefined =>
  sessionsOn(todoId).find((id) => registry.getSession(id)?.employee === employee);
const writersOf = (sessionId: string): string[] =>
  w.h.db.prepare("SELECT person FROM session_note_people WHERE session_id = ? ORDER BY 1").pluck().all(sessionId) as string[];
const comment = (by: Caller, todoId: string, body: string, parentCommentId?: string) =>
  ok(by, "POST", `/api/work-items/${todoId}/comments`, { body, ...(parentCommentId ? { parentCommentId } : {}) });
const inTwoDays = (): string => new Date(Date.now() + 2 * 86_400_000).toISOString();

/** Fire what is due three days from now, with the clock there. */
async function fireDue() {
  const { fireDispatchSchedules } = await import("../../gateway/dispatch-schedule-fire.js");
  const { listDueDispatchSchedules } = await import("../../work-items/dispatch-schedule.js");
  const later = new Date(Date.now() + 3 * 86_400_000);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(later);
    return fireDispatchSchedules(listDueDispatchSchedules(w.h.db, later), w.h.context, { now: later });
  } finally {
    vi.useRealTimers();
  }
}

const STARTS: Array<{ how: string; make: () => Promise<() => ReturnType<Caller["send"]>> }> = [
  {
    how: "dispatched to the Dispatcher",
    make: async () => {
      const agent = await readerAgent("insider");
      const id = await todo("ops", "a reader's errand", agent.caller);
      return () => agent.caller.send("POST", `/api/work-items/${id}/dispatch`, {});
    },
  },
  {
    how: "dispatched to a person's own employee",
    make: async () => {
      const agent = await readerAgent("ops-own");
      const id = await todo(w.s.opBoard, "a reader's own errand");
      await assign(id, "ops-own");
      return () => agent.caller.send("POST", `/api/work-items/${id}/dispatch`, {});
    },
  },
  {
    how: "dispatched by a session's shell with the gateway's token",
    make: async () => {
      const agent = await readerAgent("insider");
      const id = await todo("ops", "a reader's errand from a shell");
      return () => byToken(agent.id).send("POST", `/api/work-items/${id}/dispatch`, {});
    },
  },
];

describe("a chat a note-marked session starts by dispatching", () => {
  it.each(STARTS)("carries the note's mark, or is not started: $how", async ({ make }) => {
    const send = await make();
    const before = kept();
    const refused = await withNoNoteMarks(send);
    expect(refused.status, refused.text).toBe(500);
    expect(kept()).toEqual(before);

    const sent = await send();
    expect(sent.status, sent.text).toBeLessThan(300);
    expect(notesOf(w.h.db, sent.body.sessionId)).toContain(note);
  });

  it.each([
    { how: "as itself", as: (agent: Agent) => agent.caller },
    { how: "with the gateway's token", as: (agent: Agent) => byToken(agent.id) },
  ])("carries the mark of the session that armed the dispatch for later, $how", async ({ how, as }) => {
    const agent = await readerAgent("insider");
    const id = await todo("ops", `a reader's errand for later ${how}`, agent.caller);
    await ok(as(agent), "POST", `/api/work-items/${id}/dispatch`, { at: inTwoDays() });
    expect(await fireDue()).toMatchObject({ fired: 1 });
    expect(notesOf(w.h.db, sessionsOn(id)[0]!)).toContain(note);
  });

  it("is by nobody who can be named where a token naming a session armed it, as where that token presses now", async () => {
    const agent = await readerAgent("insider");
    const pressed = await todo("ops", "pressed from a shell");
    const now = await ok(byToken(agent.id), "POST", `/api/work-items/${pressed}/dispatch`, {});
    const armed = await todo("ops", "armed from a shell");
    await ok(byToken(agent.id), "POST", `/api/work-items/${armed}/dispatch`, { at: inTwoDays() });
    expect(await fireDue()).toMatchObject({ fired: 1 });
    // Beside the Todo's own writer, somebody who cannot be named.
    expect(writersOf(now.sessionId)).toContain("unrecorded");
    expect(writersOf(sessionsOn(armed)[0]!)).toEqual(writersOf(now.sessionId));
  });
});

describe("who is behind a Dispatcher", () => {
  it("is the one who wrote the Todo as well as the one who pressed", async () => {
    // Written with the gateway's token, pressed by a signed-in owner.
    const id = await todo("ops", "one writes, another presses", {
      name: "the token",
      send: async (method, url, body) => world.replyOf(await w.h.request(method, url, { bearer: true, body })),
    });
    const sent = await ok(op(), "POST", `/api/work-items/${id}/dispatch`, {});
    expect(writersOf(sent.sessionId)).toEqual(["@operator", expect.stringMatching(/^user:/)]);
  });
});

describe("a chat a note-marked session's comment wakes", () => {
  it.each([
    { how: "as itself", as: (agent: Agent) => agent.caller },
    { how: "with the gateway's token", as: (agent: Agent) => byToken(agent.id) },
  ])("carries the mark, or is not started, $how", async ({ how, as }) => {
    const agent = await readerAgent("insider");
    const id = await todo("ops", `mentioning somebody new ${how}`);
    const before = kept();
    await withNoNoteMarks(() => comment(as(agent), id, "@alice unmarked words"));
    expect(kept()).toEqual(before);
    await comment(as(agent), id, "@alice what do you make of it?");
    expect(notesOf(w.h.db, chatOf(id, "alice")!)).toContain(note);
  });

  it("carries the mark to a chat tagged", async () => {
    const agent = await readerAgent("insider");
    const tagged = await world.startAgent(w.h, "alice");
    const id = await todo("ops", "tagging from a reader's shell");
    await comment(byToken(agent.id), id, `~${tagged.slice(0, 8)} see this`);
    expect(notesOf(w.h.db, tagged)).toContain(note);
  });

  it("says on the thread that a reply was not delivered where the mark cannot be written", async () => {
    const agent = await readerAgent("insider");
    const id = await todo("ops", "answering with no note marks");
    const theirs = await world.startAgent(w.h, "alice");
    const asked = await comment(await world.agentCaller(w.h, "alice", theirs), id, "a question");
    const before = kept();
    await withNoNoteMarks(() => comment(agent.caller, id, "unmarked answer", asked.comment.id));
    expect(kept()).toEqual(before);
    expect(w.h.db.prepare("SELECT COUNT(*) FROM work_item_comments WHERE work_item_id = ? AND body LIKE '**Reply not delivered.**%'").pluck().get(id)).toBe(1);
  });
});
