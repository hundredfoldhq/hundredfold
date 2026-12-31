import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "../../../accounts/__tests__/board-harness.js";

/**
 * specs/025-notes-canvas, T012: who the sentences the gateway writes on a Todo are by. Fixed words are nobody's, in as many
 * words; one that quotes a title, a note or a comment is by whoever wrote that; one that carries an error's words is not recorded.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-gateway-sentences-"));

let h: BoardHarness;
let store: typeof import("../../../work-items/store.js");
let registry: typeof import("../../../sessions/registry.js");
let stopRouting: () => void;

const ANA = "user:usr_ana";
const BEN = "user:usr_ben";

beforeAll(async () => {
  const { startBoardHarness } = await import("../../../accounts/__tests__/board-harness.js");
  h = await startBoardHarness({ sessions: true });
  store = await import("../../../work-items/store.js");
  registry = await import("../../../sessions/registry.js");
  stopRouting = (await import("../../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 60_000);
afterAll(async () => { stopRouting?.(); await h?.close(); });

/** Who the gateway's own comments on a Todo are recorded as. */
const gatewayWriters = (todoId: string): string[] => h.db.prepare(
  `SELECT DISTINCT a.person FROM work_item_comments c JOIN text_authors a ON a.kind = 'comment' AND a.ref = c.id
    WHERE c.work_item_id = ? AND c.author_kind = 'system' ORDER BY a.person`,
).pluck().all(todoId) as string[];

const todo = (writers: readonly string[], input: Record<string, unknown> = {}) =>
  store.createWorkItem({ title: `Todo ${Math.random()}`, department: "ops", ...input } as never, { writers }).id;

/** A parent whose one child, written by Ben, has just settled. */
async function settledParent(status: "executing" | "blocked"): Promise<string> {
  const parent = todo([ANA], { status, assignee: "alice" });
  const child = todo([BEN], { parentId: parent, status: "in_review" });
  const { transition } = await import("../../../work-items/transitions.js");
  transition(child, "done", "operator", { manual: true, human: true });
  return parent;
}

async function flush(parent: string, result: { unavailable: string; gatewayWords?: true }): Promise<void> {
  const { flushChildSettles } = await import("../../../work-items/child-settle-wake.js");
  flushChildSettles(parent, { isEmployee: (name) => name === "alice", redispatch: () => result });
}

describe("a sentence that lists settled children", () => {
  it("is by whoever wrote the titles it quotes", async () => {
    const parent = await settledParent("blocked");
    await flush(parent, { unavailable: "unused" });
    expect(gatewayWriters(parent)).toEqual([ANA, BEN]);
  });

  it("is by the same where the reason nothing started is the gateway's own words", async () => {
    const parent = await settledParent("executing");
    await flush(parent, { unavailable: "it is held", gatewayWords: true });
    expect(gatewayWriters(parent)).toEqual([ANA, BEN]);
  });

  it("is not recorded as well where nobody says the reason is the gateway's own", async () => {
    const parent = await settledParent("executing");
    await flush(parent, { unavailable: "could not link: disk full" });
    expect(gatewayWriters(parent)).toEqual(["unrecorded", ANA, BEN]);
  });
});

describe("a comment about a fixed time Google removed", () => {
  it("is nobody's, being the gateway's own words", async () => {
    const id = todo([BEN]);
    const { flagTodo } = await import("../../../calendar/google/context.js");
    flagTodo({ owner: "@operator", tell: () => {} } as never, id, "Its event was deleted in Google Calendar");
    expect(gatewayWriters(id)).toEqual(["nobody"]);
  });
});

describe("a child closed for the operator by a chat", () => {
  it("has that chat's people behind the sentence that quotes its reason", async () => {
    const { asNoteBehind } = await import("../../../calendar/privacy/session-people.js");
    const coordinator = registry.createSession({
      engine: "claude", source: "web", sourceRef: "coordinator", sessionKey: "coordinator",
      people: ["user:usr_cleo"], noteBehind: asNoteBehind(["user:usr_cleo"]),
    }).id;
    const parent = todo([ANA], { status: "blocked", assignee: "alice" });
    const child = todo([BEN], { parentId: parent, status: "in_review" });
    const { transition } = await import("../../../work-items/transitions.js");
    transition(child, "done", "operator", { manual: true, human: true, detail: { note: "Good", asOperator: `session:${coordinator}` } });
    await flush(parent, { unavailable: "unused" });
    expect(gatewayWriters(parent)).toEqual([ANA, BEN, "user:usr_cleo"]);
  });
});

describe("a repeating Todo the calendar closed with a note", () => {
  it("has whoever set the series behind the sentence that quotes it", async () => {
    const { noteSeriesCause } = await import("../../../calendar/causes.js");
    h.db.prepare(
      `INSERT INTO calendar_series (id, owner, board, template, rule, kind, starts_on, owed_from, created_by, created_at, updated_at)
       VALUES ('ser_daily', '@operator', 'general', '{}', '{}', 'must_do', '2030-01-07', '2030-01-07', 'x', 'x', 'x')`,
    ).run();
    noteSeriesCause(h.db, "ser_daily", "@operator", { raw: "user:usr_daily", kind: "member", member: "usr_daily" });
    const parent = todo([ANA], { status: "blocked", assignee: "alice" });
    const child = todo([BEN], { parentId: parent, status: "in_review", source: "connector", sourceRef: "calendar-series:ser_daily:2030-01-07" });
    const { transition } = await import("../../../work-items/transitions.js");
    transition(child, "done", "calendar", { detail: { note: "Skipped" } });
    await flush(parent, { unavailable: "unused" });
    expect(gatewayWriters(parent)).toEqual([ANA, BEN, "user:usr_daily"]);
  });
});

describe("what the board walk writes about a Todo", () => {
  it("is by whoever wrote the Todo, though the walk's chat read it with its own tools", async () => {
    const id = todo([BEN], { status: "backlog" });
    const { applyTodo } = await import("../../../board-walk/apply.js");
    const { NOTE_NOBODY } = await import("../../../calendar/privacy/session-people.js");
    const deps = { settings: { actions: { comment: true, flagStuck: true } }, state: { stuckFlags: {} }, people: () => NOTE_NOBODY };
    await applyTodo(deps as never, { id, action: "flag", reason: "nobody has touched it" } as never);
    expect(gatewayWriters(id)).toEqual([BEN]);
  });
});

describe("a wake that quotes a child", () => {
  it("adds the child's writers to the chat it goes into, linked to the child or not", async () => {
    const parent = todo([ANA], { status: "executing", assignee: "alice" });
    const { asNoteBehind } = await import("../../../calendar/privacy/session-people.js");
    const owner = registry.createSession({
      engine: "claude", source: "web", sourceRef: `owner:${Math.random()}`, employee: "alice", people: ["@operator"], noteBehind: asNoteBehind(["@operator"]),
    }).id;
    store.linkSession(parent, owner, "operator", "execute");
    const child = todo([BEN], { parentId: parent, status: "in_review" });
    const { transition } = await import("../../../work-items/transitions.js");
    transition(child, "done", "operator", { manual: true, human: true });
    await flush(parent, { unavailable: "unused" });
    const { noteRowsOf } = await import("../../../calendar/privacy/session-people.js");
    expect(noteRowsOf(h.db, owner).map((row) => row.person)).toContain(BEN);
  });
});

describe("a sentence of fixed words", () => {
  it("about a restart is nobody's", async () => {
    const id = todo([ANA], { assignee: "alice" });
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `cut:${Math.random()}`, employee: "alice" }).id;
    store.linkSession(id, session, "operator", "execute");
    registry.updateSession(session, { status: "interrupted", attemptOutcome: "interrupted", lastError: "Interrupted: gateway shutting down" });
    const { noteRestartBlock } = await import("../../../work-items/restart-block-note.js");
    noteRestartBlock(id);
    expect(gatewayWriters(id)).toEqual(["nobody"]);
  });

  it("that a comment's own words go into is by whoever wrote the comment", async () => {
    const id = todo([ANA]);
    const reply = await h.operator("POST", `/api/work-items/${id}/comments`, { body: "@nobody-here please" });
    expect(reply.status, reply.text).toBeLessThan(300);
    expect(gatewayWriters(id)).toEqual(["@operator"]);
  });
});
