import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness, Member } from "../../../accounts/__tests__/board-harness.js";

/**
 * specs/025-notes-canvas, T012 (plan.md P7): who is behind a chat. The list a chat keeps, the writers joined to it from its Todo,
 * and what is kept when the chat lets the Todo go, one case for each row of the table under FR-031 that says who is behind.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-chat-people-"));

let h: BoardHarness;
let ana: Member;
let ben: Member;
let registry: typeof import("../../../sessions/registry.js");
let store: typeof import("../../../work-items/store.js");
let people: typeof import("../chat-people.js");
let authors: typeof import("../authors.js");
let sessionPeople: typeof import("../../../calendar/privacy/session-people.js");
let writes: typeof import("../../../calendar/privacy/people-writes.js");
let comments: typeof import("../../../work-items/comments.js");
let commentAdd: typeof import("../../../work-items/comment-add.js");

beforeAll(async () => {
  const { startBoardHarness } = await import("../../../accounts/__tests__/board-harness.js");
  h = await startBoardHarness({ sessions: true, calendar: { enabled: true } });
  ana = await h.join("ana@example.test", "owner");
  ben = await h.join("ben@example.test", "collaborator");
  registry = await import("../../../sessions/registry.js");
  store = await import("../../../work-items/store.js");
  people = await import("../chat-people.js");
  authors = await import("../authors.js");
  sessionPeople = await import("../../../calendar/privacy/session-people.js");
  writes = await import("../../../calendar/privacy/people-writes.js");
  comments = await import("../../../work-items/comments.js");
  commentAdd = await import("../../../work-items/comment-add.js");
}, 60_000);
afterAll(async () => { await h?.close(); });

const slot = (member: Member) => `user:${member.userId}`;
const note = (...writers: string[]) => sessionPeople.asNoteBehind(writers);
const behind = (sessionId: string, now?: number): string[] => [...people.peopleBehindChat(h.db, sessionId, now)].sort();
const both = (...slots: string[]) => [...slots].sort();

/** A chat started by these people; none leaves it as a chat from before the list. */
function chat(writers: readonly string[] | "none", over: Record<string, unknown> = {}): string {
  const key = `chat-people:${Math.random()}`;
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: key, sessionKey: key, employee: "alice",
    ...(writers === "none" ? {} : { people: writers, noteBehind: note(...writers) }),
    ...over,
  } as Parameters<typeof registry.createSession>[0]).id;
}

const todo = (writers: readonly string[], input: Record<string, unknown> = {}) =>
  store.createWorkItem({ title: `Todo ${Math.random()}`, department: "ops", ...input } as never, { writers }).id;
const link = (todoId: string, sessionId: string) => store.linkSession(todoId, sessionId, "operator", "execute");
const commentBy = (todoId: string, writer: string, body = "A word") =>
  commentAdd.addComment({ workItemId: todoId, author: writer, authorKind: "operator", body, writers: [writer] }).id;
/** Two writes in the same millisecond are neither before nor after each other. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("the chat's own list", () => {
  it("is not recorded, and never nobody, for a chat from before it", () => {
    const old = chat("none");
    expect(behind(old)).toEqual(["unrecorded"]);
    writes.recordWriters(h.db, old, ["@operator"], note("@operator"));
    expect(behind(old)).toEqual(["@operator", "unrecorded"]);
  });

  it("says nobody only when nothing but the gateway is behind it", () => {
    const own = chat(["nobody"]);
    expect(behind(own)).toEqual(["nobody"]);
    writes.recordWriters(h.db, own, ["@operator"], note("@operator"));
    expect(behind(own)).toEqual(["@operator"]);
  });

  it("is added to by a write, and by nothing else that writes session_people", () => {
    const mine = chat(["@operator"]);
    sessionPeople.addPeople(h.db, mine, [slot(ben)], note(slot(ana)));
    expect(behind(mine)).toEqual(both("@operator", slot(ana)));
    expect(sessionPeople.peopleOf(h.db, mine).sort()).toEqual(both("@operator", slot(ben)));
  });

  it("keeps a writer to a personal agent's chat, which session_people leaves out, and has that agent's person behind it", async () => {
    const own = chat(["nobody"]);
    h.db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'ana-planner', 'ops', ?, ?)")
      .run(own, slot(ana), new Date().toISOString());
    expect(behind(own)).toEqual([slot(ana)]);
    h.db.prepare("INSERT INTO personal_employees (employee, department, person, fingerprint, created_at) VALUES ('ana-planner', 'ops', ?, 'x', ?)")
      .run(slot(ana), new Date().toISOString());
    const planner = chat(["@operator"], { employee: "ana-planner" });
    h.db.prepare("INSERT OR IGNORE INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'ana-planner', 'ops', ?, ?)")
      .run(planner, slot(ana), new Date().toISOString());
    // A reply that carries a member's words: session_people keeps a personal agent's chat as it was made.
    writes.recordWriters(h.db, planner, [slot(ben)], note(slot(ben)));
    expect(sessionPeople.peopleOf(h.db, planner)).toEqual(["@operator"]);
    expect(behind(planner)).toEqual(both("@operator", slot(ana), slot(ben)));
  });

  it("goes to a copy with whoever copied it, the Todo's writers among them", () => {
    const source = chat(["@operator"]);
    link(todo([slot(ben)]), source);
    const copy = chat("none");
    writes.recordCopy(h.db, source, copy, [slot(ana)], note(slot(ana)));
    expect(behind(copy)).toEqual(both("@operator", slot(ana), slot(ben)));
  });

  it("goes with what a chat sends, and with what it spawns", async () => {
    const sender = chat([slot(ben)]);
    const target = chat(["@operator"]);
    registry.claimSessionDelivery({
      targetSessionId: target, sourceKind: "session", sourceId: sender, sourceAttempt: "1", sourceOutcome: "succeeded", sourceVersion: 1,
      deliveryKind: "parent-completion", payload: { message: "done", displayMessage: "done" },
    });
    expect(behind(target)).toEqual(both("@operator", slot(ben)));
  });

  it("is the chat's own for a heartbeat, which is its own words", () => {
    const own = chat(["@operator"]);
    registry.claimSessionDelivery({
      targetSessionId: own, sourceKind: "heartbeat", sourceId: "beat", sourceAttempt: "fire-1", sourceOutcome: "fired", sourceVersion: 1,
      deliveryKind: "heartbeat", behind: sessionPeople.NOBODY_BEHIND, noteBehind: sessionPeople.NOTE_NOBODY,
      payload: { message: "check", displayMessage: "check" },
    });
    expect(behind(own)).toEqual(["@operator"]);
  });

  it("has nobody to name for what a custom app sends", async () => {
    const { messageSession } = await import("../../../apps/app-message.js");
    const target = chat(["@operator"]);
    await messageSession({ id: "app", name: "App" } as never, target, "hello").catch(() => {});
    expect(behind(target)).toEqual(["@operator", "unrecorded"]);
  });

  it("counts anybody but its person for an hour on the remote connector's one chat", () => {
    const anchor = chat("none", { source: "remote-mcp", employee: null });
    sessionPeople.startPeople(h.db, anchor, [`email:${ana.email}`], note(`email:${ana.email}`));
    writes.recordWriters(h.db, anchor, [slot(ben)], note(slot(ben)));
    expect(behind(anchor)).toEqual(both(slot(ana), slot(ben)));
    const later = Date.now() + 61 * 60_000;
    expect(behind(anchor, later)).toEqual([slot(ana)]);
    // Added again, the hour starts again.
    h.db.prepare("UPDATE session_note_people SET at = ? WHERE session_id = ? AND person = ?").run(new Date(0).toISOString(), anchor, slot(ben));
    expect(behind(anchor)).toEqual([slot(ana)]);
    writes.recordWriters(h.db, anchor, [slot(ben)], note(slot(ben)));
    expect(behind(anchor)).toEqual(both(slot(ana), slot(ben)));
  });
});

describe("the writers of the chat's Todo", () => {
  it("are looked up each time: the title, the body, every comment and the project", async () => {
    const projects = await import("../../../work-items/projects.js");
    const project = projects.createProject({ department: "ops", name: `Paper ${Math.random()}`, createdBy: "operator", writers: [slot(ana)] });
    const item = todo(["@operator"], { projectId: project.id });
    const mine = chat(["@operator"]);
    link(item, mine);
    expect(behind(mine)).toEqual(both("@operator", slot(ana)));
    commentBy(item, slot(ben));
    expect(behind(mine)).toEqual(both("@operator", slot(ana), slot(ben)));
  });

  it("count a deleted comment for a chat that started before it was deleted, and for no other", async () => {
    const item = todo(["@operator"]);
    const before = chat(["@operator"]);
    link(item, before);
    const comment = commentBy(item, slot(ben));
    await tick();
    comments.tombstoneComment(comment, { author: "operator", authorKind: "operator", operator: true });
    await tick();
    const after = chat(["@operator"]);
    link(item, after);
    expect(behind(before)).toEqual(both("@operator", slot(ben)));
    expect(behind(after)).toEqual(["@operator"]);
  });

  it("include one that somebody has since taken on, for a chat from before", async () => {
    const item = todo(["unrecorded"]);
    const before = chat(["@operator"]);
    link(item, before);
    await tick();
    h.db.prepare("UPDATE text_authors SET until = ? WHERE kind = 'todo' AND ref = ?").run(new Date().toISOString(), item);
    h.db.prepare("INSERT INTO text_authors (kind, ref, person, at, fingerprint) SELECT kind, ref, '@operator', at, fingerprint FROM text_authors WHERE kind = 'todo' AND ref = ?").run(item);
    await tick();
    const after = chat(["@operator"]);
    link(item, after);
    expect(behind(before)).toEqual(["@operator", "unrecorded"]);
    expect(behind(after)).toEqual(["@operator"]);
  });

  it("stay with a chat that lets the Todo go, however it does", async () => {
    const detachments = await import("../../../work-items/todo-detachments.js");
    const relinked = chat(["@operator"]);
    const first = todo([slot(ben)]);
    link(first, relinked);
    link(todo(["@operator"]), relinked);
    expect(behind(relinked)).toEqual(both("@operator", slot(ben)));

    const released = chat(["@operator"]);
    const given = todo([slot(ben)], { assignee: "alice" });
    store.linkSession(given, released, "session:x", "execute", { selfStarted: true });
    store.updateWorkItem(given, { assignee: "bob" }, "operator");
    expect(registry.getSession(released)!.workItemId).toBeNull();
    expect(behind(released)).toEqual(both("@operator", slot(ben)));

    const detached = chat(["@operator"]);
    const left = todo([slot(ben)]);
    link(left, detached);
    detachments.detachSessionFromTodo({ todoId: left, sessionId: detached, by: "operator" } as never);
    expect(registry.getSession(detached)!.workItemId).toBeNull();
    expect(behind(detached)).toEqual(both("@operator", slot(ben)));
  });

  it("stay with a chat on a Todo, or one below it, that leaves its project", async () => {
    const projects = await import("../../../work-items/projects.js");
    const membership = await import("../../../work-items/project-membership.js");
    const project = projects.createProject({ department: "ops", name: `Ink ${Math.random()}`, createdBy: "operator", writers: [slot(ben)] });
    const root = todo(["@operator"], { projectId: project.id });
    const child = todo(["@operator"], { parentId: root });
    const onRoot = chat(["@operator"]);
    const onChild = chat(["@operator"]);
    link(root, onRoot);
    link(child, onChild);
    membership.setWorkItemProject(root, null, "operator");
    expect(behind(onRoot)).toEqual(both("@operator", slot(ben)));
    expect(behind(onChild)).toEqual(both("@operator", slot(ben)));
  });
});

describe("the boot repair of a project's Todos", () => {
  it("leaves the project's writers with the chats on a Todo it takes out", async () => {
    const projects = await import("../../../work-items/projects.js");
    const membership = await import("../../../work-items/project-membership.js");
    const project = projects.createProject({ department: "ops", name: `Card ${Math.random()}`, createdBy: "operator", writers: [slot(ben)] });
    const item = todo(["@operator"], { projectId: project.id });
    const on = chat(["@operator"]);
    link(item, on);
    // An older build moves a Todo knowing nothing of its project.
    h.db.prepare("UPDATE work_items SET department = 'elsewhere' WHERE id = ?").run(item);
    expect(membership.reconcileProjectMemberships(h.db)).toBe(1);
    expect(behind(on)).toEqual(both("@operator", slot(ben)));
  });
});

describe("what a chat writes and what the gateway writes", () => {
  it("is by everybody behind the chat, and by nobody where only the gateway is", () => {
    expect(authors.writersOfSession(h.db, chat(["nobody"]))).toEqual(["nobody"]);
    expect(authors.writersOfSession(h.db, chat([slot(ben), "nobody"]))).toEqual([slot(ben)]);
    expect(authors.writersOfSession(h.db, chat("none"))).toEqual(["unrecorded"]);
  });

  it("is nobody's only when the writer says so: an empty list is not recorded", () => {
    const recorded = (writers: readonly string[]) => {
      const item = todo(writers);
      return h.db.prepare("SELECT person FROM text_authors WHERE kind = 'todo' AND ref = ?").pluck().all(item);
    };
    expect(recorded(authors.NOBODY_WRITERS)).toEqual(["nobody"]);
    expect(recorded([])).toEqual(["unrecorded"]);
    expect(recorded([slot(ana), "nobody"])).toEqual([slot(ana)]);
  });
});
