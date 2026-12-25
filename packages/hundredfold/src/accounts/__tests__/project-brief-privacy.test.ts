import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Caller, SweepWorld } from "./project-sweep-world.js";

/**
 * specs/018-todo-projects, FR-014 and SC-004, and specs/013-todo-calendar, FR-078: a brief that names a private board's
 * project marks the chat given it, so the chat stays that board's after the Todo has left it.
 */

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

type World = typeof import("./project-sweep-world.js");

let world: World;
let w: SweepWorld;

const PROJECT = "Zebrafish wedding";
const DESCRIPTION = "Quokka marmalade itinerary";

beforeAll(async () => {
  world = await import("./project-sweep-world.js");
  const personal = await import("./personal-world.js");
  w = await world.startSweepWorld();
  await personal.makePersonalEmployee(w.h, w.s.opBoard, "@operator", "ops-own");
  await personal.reloadOrg(w.h);
}, 300_000);
afterAll(async () => {
  (await import("../../board-hooks/index.js")).stopBoardHooks();
  await w?.h.close();
});

const op = (): Caller => world.ownerCaller(w.h, "op", w.s.op);

async function projectOn(board: string): Promise<string> {
  const listed = await world.expectOk(op().send("GET", `/api/projects?department=${board}`), "projects");
  const found = (listed.projects as Array<{ ref: string }>)[0];
  return found?.ref ?? (await world.makeProject(w, board, PROJECT, DESCRIPTION)).ref;
}

async function todo(department: string, title: string): Promise<string> {
  return (await world.expectOk(op().send("POST", "/api/work-items", { title, department }), title)).workItem.id;
}

const dispatch = async (todoId: string): Promise<string> =>
  (await world.expectOk(op().send("POST", `/api/work-items/${todoId}/dispatch`, {}), "dispatch")).sessionId;

const delegate = async (todoId: string, task = "take this"): Promise<string> => (await world.expectOk(
  op().send("POST", "/api/delegations", { task, employee: "insider", workItemId: todoId }), "delegate")).sessionId;

const marksOf = (sessionId: string): string[] =>
  w.h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(sessionId) as string[];

/** Whether a brief sent to the chat names the project: among its messages, or in a delivery still on its way to it. */
const briefNamed = (sessionId: string): boolean => [
  ...w.h.db.prepare("SELECT content FROM messages WHERE session_id = ?").pluck().all(sessionId),
  ...w.h.db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ?").pluck().all(sessionId),
].some((words) => String(words).includes(PROJECT));

interface Given { todoId: string; sessionId: string }

/** A Todo filed in the project and then handed on, by one of the ways that writes it a brief. */
async function filedAndGiven(ref: string, title: string, give: (todoId: string) => Promise<string>): Promise<Given> {
  const todoId = await todo(ref, title);
  return { todoId, sessionId: await give(todoId) };
}

/** The first brief names no project; the second lands in the same chat, and does. */
async function delegatedAgain(ref: string, title: string): Promise<Given> {
  const todoId = await todo(w.vault, title);
  const sessionId = await delegate(todoId);
  expect(marksOf(sessionId)).toEqual([]);
  const { workItem } = await world.expectOk(op().send("GET", `/api/work-items/${todoId}`), "version");
  await world.expectOk(op().send("PATCH", `/api/work-items/${todoId}`, { department: ref, expectedVersion: workItem?.version }), "put it in the project");
  // Another task, or it would be taken for the first one sent again.
  expect(await delegate(todoId, "and this")).toBe(sessionId);
  return { todoId, sessionId };
}

const GIVEN: Array<{ how: string; board: () => string; give: (ref: string, title: string) => Promise<Given> }> = [
  { how: "dispatched to the Dispatcher", board: () => w.vault, give: (ref, title) => filedAndGiven(ref, title, dispatch) },
  { how: "delegated into a new chat", board: () => w.vault, give: (ref, title) => filedAndGiven(ref, title, delegate) },
  { how: "delegated into the chat already working it", board: () => w.vault, give: delegatedAgain },
  {
    how: "dispatched to a person's own employee",
    board: () => w.s.opBoard,
    give: (ref, title) => filedAndGiven(ref, title, async (todoId) => {
      await world.expectOk(op().send("POST", `/api/work-items/${todoId}/assign`, { assignee: "ops-own" }), "assign");
      return dispatch(todoId);
    }),
  },
];

async function outsiders(): Promise<Caller[]> {
  return [
    world.ownerCaller(w.h, "another owner", w.s.other),
    await world.agentCaller(w.h, "open agent", await world.startAgent(w.h, "alice", w.s.other.slot)),
    await world.agentCaller(w.h, "scoped agent", await world.startAgent(w.h, "scout")),
  ];
}

describe("a chat given a private board's project in its brief", () => {
  it.each(GIVEN)("stays that board's after the Todo has moved to an open one: $how", async ({ how, board, give }) => {
    const { todoId, sessionId } = await give(await projectOn(board()), how);
    expect(marksOf(sessionId)).toEqual([board()]);
    // Where a chat's words are read: its messages, and the queue, where a brief sent to a busy chat waits.
    const reads = [`/api/sessions/${sessionId}`, `/api/sessions/${sessionId}/messages`, `/api/sessions/${sessionId}/queue`];
    const heard = async (who: Caller): Promise<string> => (await Promise.all(reads.map(async (url) => (await who.send("GET", url)).text))).join("\n");
    // The brief did name the project, or there would be nothing to keep.
    expect(briefNamed(sessionId)).toBe(true);
    const insider = await world.agentCaller(w.h, "agent on the board", await world.startAgent(w.h, "insider"));
    const insiderBefore = (await insider.send("GET", reads[1]!)).status;

    await world.expectOk(op().send("POST", `/api/work-items/${todoId}/department`, { department: "ops", confirm: true }), "move");

    for (const outsider of await outsiders()) {
      const said = await heard(outsider);
      expect(said, `${outsider.name} reads the chat`).not.toContain(PROJECT);
      expect(said, `${outsider.name} reads the chat`).not.toContain(DESCRIPTION);
      // Search answers for every chat there is, so it is judged on whether this one is among them.
      for (const word of ["quokka", "zebrafish"]) {
        const found = (await outsider.send("GET", `/api/search/messages?q=${word}`)).text;
        expect(found, `${outsider.name} searches for ${word}`).not.toContain(sessionId);
      }
    }
    // Whoever is on the board it came from still reads it: the mark closes it to nobody the board did not.
    expect((await op().send("GET", reads[1]!)).status).toBe(200);
    expect((await insider.send("GET", reads[1]!)).status).toBe(insiderBefore);
  });
});

describe("a chat whose brief says nothing private of a project", () => {
  it.each([
    { what: "a private board's Todo in no project", department: async () => w.vault },
    { what: "a Todo in an open department's project", department: () => projectOn("ops") },
  ])("is not marked: $what", async ({ what, department }) => {
    for (const give of [dispatch, delegate]) {
      const { sessionId } = await filedAndGiven(await department(), `${what}, ${give.name}`, give);
      expect(marksOf(sessionId), give.name).toEqual([]);
    }
  });
});

describe("a chat told of a project while its board was open, on a Todo still there when the board went private", () => {
  let made = 0;

  /** A new open department. */
  async function openBoard(): Promise<string> {
    const board = `harbour-${++made}`;
    (await import("../../work-items/store.js")).ensureDepartmentRegistered(board);
    return board;
  }

  const makePrivate = (board: string) =>
    world.expectOk(op().send("PATCH", `/api/departments/${board}`, { private: true, confirm: true }), "make private");
  const move = (todoId: string, department = "ops") =>
    world.expectOk(op().send("POST", `/api/work-items/${todoId}/department`, { department, confirm: true }), "move");
  const underTodo = async (parentId: string, department: string, title: string): Promise<string> =>
    (await world.expectOk(op().send("POST", "/api/work-items", { title, department, parentId }), title)).workItem.id;

  const putUnder = (todoId: string, parentId: string | null) =>
    world.expectOk(op().send("PUT", `/api/work-items/${todoId}/parent`, { parentId, confirm: true }), "reparent");
  /** Dispatched as a sub-Todo, and made top-level while the board is open: it stays in the project, and no event says so. */
  const madeTopLevel = async (ref: string, board: string): Promise<Given> => {
    const sub = await underTodo(await todo(ref, "its old top"), board, "the one made top-level");
    const sessionId = await dispatch(sub);
    await putUnder(sub, null);
    return { todoId: sub, sessionId };
  };

  const LEFT: Array<{ how: string; given: (ref: string, board: string) => Promise<Given>; leave: (todoId: string, board: string) => Promise<unknown> }> = [
    { how: "moved", given: (ref) => filedAndGiven(ref, "moved", dispatch), leave: (todoId) => move(todoId) },
    {
      how: "taken out of the project, then moved",
      given: (ref) => filedAndGiven(ref, "taken out", dispatch),
      leave: async (todoId, board) => {
        await move(todoId, `${board}:-`);
        await move(todoId);
      },
    },
    {
      how: "a sub-Todo whose top-level Todo is moved",
      given: async (ref, board) => {
        const sub = await underTodo(await todo(ref, "the top"), board, "the sub-Todo");
        return { todoId: sub, sessionId: await delegate(sub) };
      },
      leave: async (todoId) => move((await world.expectOk(op().send("GET", `/api/work-items/${todoId}`), "sub-Todo")).workItem.rootId),
    },
    {
      how: "a sub-Todo put under a Todo of another board",
      given: async (ref, board) => {
        const sub = await underTodo(await todo(ref, "the old top"), board, "the one put elsewhere");
        return { todoId: sub, sessionId: await delegate(sub) };
      },
      leave: async (todoId) => putUnder(todoId, await todo("ops", "the new top")),
    },
    {
      how: "a sub-Todo made top-level, then moved",
      given: madeTopLevel,
      leave: (todoId) => move(todoId),
    },
    {
      how: "a sub-Todo made top-level, then put under a Todo of another board",
      given: madeTopLevel,
      leave: async (todoId) => putUnder(todoId, await todo("ops", "another new top")),
    },
    {
      how: "a Todo two levels down, whose parent had left the project",
      given: async (ref, board) => {
        const middle = await underTodo(await todo(ref, "the project's top"), board, "the middle");
        // Made there, not moved there: a move would leave an event of its own.
        const lowest = await underTodo(middle, board, "the lowest");
        const sessionId = await dispatch(lowest);
        await putUnder(middle, await todo(board, "a top in no project"));
        return { todoId: lowest, sessionId };
      },
      leave: async (todoId) => putUnder(todoId, await todo("ops", "yet another top")),
    },
  ];

  it.each(LEFT)("stays closed to whoever is off the board: $how", async ({ given, leave }) => {
    const board = await openBoard();
    const { ref } = await world.makeProject(w, board, PROJECT, DESCRIPTION);
    const { todoId, sessionId } = await given(ref, board);
    const reads = `/api/sessions/${sessionId}/messages`;
    const outsider = world.ownerCaller(w.h, "another owner", w.s.other);
    expect(briefNamed(sessionId)).toBe(true);
    expect((await outsider.send("GET", reads)).status).toBe(200);

    await makePrivate(board);
    expect((await outsider.send("GET", reads)).status).toBe(404);

    await leave(todoId, board);
    expect((await outsider.send("GET", reads)).status).toBe(404);
    expect(marksOf(sessionId)).toEqual([board]);
    expect((await op().send("GET", reads)).status).toBe(200);
  });

  it("goes with the Todo off a board that has no projects, as before there were any", async () => {
    const board = await openBoard();
    const { todoId, sessionId } = await filedAndGiven(board, "in none", dispatch);
    await makePrivate(board);
    await move(todoId);
    expect(marksOf(sessionId)).toEqual([]);
    expect((await world.ownerCaller(w.h, "another owner", w.s.other).send("GET", `/api/sessions/${sessionId}/messages`)).status).toBe(200);
  });
});
