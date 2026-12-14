import { describe, expect, it } from "vitest";
import type { Session } from "../../shared/types.js";
import {
  isOperatorChat, selectTodoArchiveSessions, totalTodoArchiveSelections,
  type TodoArchiveInput, type TodoArchiveRoot,
} from "../todo-archive-selection.js";

function session(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id, engine: "claude", engineSessionId: null, source: "web", sourceRef: `web:${id}`, connector: "web",
    sessionKey: `web:${id}`, replyContext: null, messageId: null, transportMeta: null, employee: "dev", model: null,
    title: null, parentSessionId: null, status: "idle", effortLevel: null, totalCost: 0, totalTurns: 0,
    lastContextTokens: null, fallbackMode: null, fallbackTarget: null, claudeConfigDir: null,
    createdAt: "2026-07-20T10:00:00.000Z", lastActivity: "2026-07-20T10:00:00.000Z", lastError: null,
    ...overrides,
  };
}

const ROOT = "TST-1";
const root = (over: Partial<TodoArchiveRoot> = {}): TodoArchiveRoot => ({
  rootId: ROOT, treeIds: [ROOT, "TST-2", "TST-3"], detachedSessionIds: new Set(), ...over,
});

function select(sessions: Session[], over: Partial<TodoArchiveInput> = {}, rootOver: Partial<TodoArchiveRoot> = {}) {
  return selectTodoArchiveSessions({
    roots: [root(rootOver)], sessions, extraLinks: new Map(), openTodoIds: new Set(), isBusy: () => false, ...over,
  })[0];
}

describe("which sessions a done top-level Todo archives", () => {
  it("takes the sessions linked to the Todo and to its sub-Todos, and their delegates", () => {
    const result = select([
      session("a", { workItemId: ROOT }),
      session("b", { workItemId: "TST-3" }),
      session("a-child", { parentSessionId: "a" }),
      session("a-grandchild", { parentSessionId: "a-child" }),
      session("unrelated", { workItemId: "TST-99" }),
      session("unrelated-child", { parentSessionId: "unrelated" }),
    ]);
    expect(result.archive.sort()).toEqual(["a", "a-child", "a-grandchild", "b"]);
    expect(result.deferred).toEqual([]);
  });

  it("leaves the operator's own chat alone, linked or as a parent, and does not descend into it", () => {
    const result = select([
      session("chat", { employee: null, workItemId: ROOT }),
      session("chat-child", { parentSessionId: "chat" }),
      session("chat-two", { employee: undefined }),
      session("worker", { workItemId: ROOT }),
      session("worker-child", { parentSessionId: "worker" }),
    ]);
    expect(result.archive.sort()).toEqual(["worker", "worker-child"]);
    expect(result.skipped.operatorChat).toBe(1);
    expect(isOperatorChat(session("c", { employee: null }))).toBe(true);
    expect(isOperatorChat(session("c", { employee: null, parentSessionId: "p" }))).toBe(false);
    expect(isOperatorChat(session("c"))).toBe(false);
  });

  it("never reaches a terminal opened from a session it walks: the terminal's parent is no delegator", () => {
    const result = select([
      session("worker", { workItemId: ROOT }),
      session("console", { employee: null, parentSessionId: "worker", source: "terminal", engine: "terminal" }),
      session("console-by-source", { employee: null, parentSessionId: "worker", source: "terminal", engine: "claude" }),
      session("console-by-engine", { employee: null, parentSessionId: "worker", source: "web", engine: "terminal" }),
      session("worker-child", { parentSessionId: "worker" }),
    ]);
    expect(result.archive.sort()).toEqual(["worker", "worker-child"]);
    expect(result.deferred).toEqual([]);
  });

  it("skips a session the operator detached from the tree, with everything under it", () => {
    const result = select([
      session("kept", { workItemId: ROOT }),
      session("detached-parent", { parentSessionId: "kept" }),
      session("under-detached", { parentSessionId: "detached-parent" }),
      session("also-detached-root", { workItemId: "TST-2" }),
    ], {}, { detachedSessionIds: new Set(["detached-parent", "also-detached-root"]) });
    expect(result.archive).toEqual(["kept"]);
    expect(result.skipped.detached).toBe(1);
  });

  describe("a session another Todo still holds", () => {
    const open = new Set(["TST-50"]);

    it("is kept by its own link to an open Todo outside the tree, with nothing below it archived and the session it reports to kept", () => {
      const result = select([
        session("shared", { workItemId: "TST-50", parentSessionId: "anchor" }),
        session("anchor", { workItemId: ROOT }),
        session("under-shared", { parentSessionId: "shared" }),
        session("free", { workItemId: ROOT }),
      ], { openTodoIds: open });
      expect(result.archive).toEqual(["free"]);
      expect(result.skipped.held).toBe(2);
    });

    it("is kept by an employee-session record or by any run on an open Todo outside the tree", () => {
      const sessions = [
        session("by-record", { workItemId: ROOT }),
        session("by-run", { workItemId: ROOT }),
        session("free", { workItemId: ROOT }),
      ];
      const extraLinks = new Map([["by-record", new Set(["TST-50"])], ["by-run", new Set(["TST-50", ROOT])]]);
      const result = select(sessions, { openTodoIds: open, extraLinks });
      expect(result.archive).toEqual(["free"]);
      expect(result.skipped.held).toBe(2);
    });

    it("is archived when the other Todo is closed, or is inside the tree", () => {
      const sessions = [session("a", { workItemId: ROOT }), session("b", { workItemId: ROOT })];
      const extraLinks = new Map([["a", new Set(["TST-50"])], ["b", new Set(["TST-2"])]]);
      expect(select(sessions, { openTodoIds: new Set(["TST-2"]), extraLinks }).archive.sort()).toEqual(["a", "b"]);
    });
  });

  it("keeps every session above an idle child another open Todo holds, since it reports up each turn it runs", () => {
    const result = select([
      session("top", { workItemId: ROOT }),
      session("middle", { parentSessionId: "top" }),
      session("held-leaf", { parentSessionId: "middle", workItemId: "OTH-1" }),
      session("beside", { parentSessionId: "top" }),
    ], { openTodoIds: new Set(["OTH-1"]) });
    expect(result.archive).toEqual(["beside"]);
    expect(result.deferred).toEqual([]);
    expect(result.skipped.held).toBe(3);
  });

  it("does not count a session that is already archived, but archives what hangs under it", () => {
    const result = select([
      session("old", { workItemId: ROOT, archivedAt: "2026-07-21T10:00:00.000Z" }),
      session("old-child", { parentSessionId: "old" }),
    ]);
    expect(result.archive).toEqual(["old-child"]);
    expect(result.skipped.alreadyArchived).toBe(1);
  });

  it("defers a busy session, and still judges what hangs under it", () => {
    const busy = new Set(["running", "queued"]);
    const result = select([
      session("running", { workItemId: ROOT, status: "running" }),
      session("queued", { workItemId: ROOT }),
      session("idle-under-running", { parentSessionId: "running" }),
      session("waiting", { workItemId: ROOT, status: "waiting" }),
    ], { isBusy: (s) => busy.has(s.id) || s.status === "waiting" });
    expect(result.archive).toEqual(["idle-under-running"]);
    expect(result.deferred.sort()).toEqual(["queued", "running", "waiting"]);
  });

  it("defers a session with a busy one anywhere beneath it, but not one beside it", () => {
    const result = select([
      session("top", { workItemId: ROOT }),
      session("middle", { parentSessionId: "top" }),
      session("busy-leaf", { parentSessionId: "middle", status: "running" }),
      session("sibling-leaf", { parentSessionId: "top" }),
      session("other", { workItemId: ROOT }),
    ], { isBusy: (s) => s.id === "busy-leaf" });
    expect(result.deferred.sort()).toEqual(["busy-leaf", "middle", "top"]);
    expect(result.archive.sort()).toEqual(["other", "sibling-leaf"]);
  });

  it("carries a busy session's weight through an already archived parent", () => {
    const result = select([
      session("top", { workItemId: ROOT }),
      session("archived-middle", { parentSessionId: "top", archivedAt: "2026-07-21T10:00:00.000Z" }),
      session("busy-leaf", { parentSessionId: "archived-middle" }),
    ], { isBusy: (s) => s.id === "busy-leaf" });
    expect(result.deferred.sort()).toEqual(["busy-leaf", "top"]);
    expect(result.archive).toEqual([]);
  });

  describe("whatever order the walk reaches a busy session and the sessions above it", () => {
    /** Every ordering of the given sessions. */
    const orders = <T,>(items: T[]): T[][] => items.length <= 1 ? [items]
      : items.flatMap((item, i) => orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));

    it("defers a parent whose busy child is linked to a sub-Todo, child listed first or last", () => {
      const parent = session("parent", { workItemId: ROOT });
      const child = session("child", { workItemId: "TST-2", parentSessionId: "parent", status: "running" });
      for (const sessions of [[parent, child], [child, parent]]) {
        const result = select(sessions, { isBusy: (s) => s.id === "child" });
        expect(result.deferred.sort(), sessions.map((s) => s.id).join(",")).toEqual(["child", "parent"]);
        expect(result.archive).toEqual([]);
      }
    });

    it("defers a whole chain of linked sessions above a busy leaf in every order", () => {
      const chain = [
        session("top", { workItemId: ROOT }),
        session("middle", { workItemId: "TST-2", parentSessionId: "top" }),
        session("leaf", { workItemId: "TST-3", parentSessionId: "middle" }),
        session("beside", { workItemId: "TST-3", parentSessionId: "top" }),
      ];
      for (const sessions of orders(chain)) {
        const result = select(sessions, { isBusy: (s) => s.id === "leaf" });
        const order = sessions.map((s) => s.id).join(",");
        expect(result.deferred.sort(), order).toEqual(["leaf", "middle", "top"]);
        expect(result.archive, order).toEqual(["beside"]);
      }
    });

    it("holds back a parent whose busy child is held by another open Todo or already archived", () => {
      const parent = session("g", { workItemId: ROOT });
      const cases: Array<[string, Session, "held" | "deferred"]> = [
        ["held", session("h", { parentSessionId: "g", workItemId: "OTH-1" }), "held"],
        ["archived", session("h", { parentSessionId: "g", archivedAt: "2026-07-21T10:00:00.000Z" }), "deferred"],
      ];
      for (const [label, child, expected] of cases) {
        for (const sessions of [[parent, child], [child, parent]]) {
          const result = select(sessions, { isBusy: (s) => s.id === "h", openTodoIds: new Set(["OTH-1"]) });
          expect(result.archive, label).toEqual([]);
          if (expected === "deferred") expect(result.deferred, label).toEqual(["g"]);
          else expect(result.skipped.held, label).toBe(2);
        }
      }
    });

    it("defers a parent over a busy session the operator detached", () => {
      const result = select([
        session("g", { workItemId: ROOT }),
        session("d", { parentSessionId: "g", workItemId: ROOT }),
      ], { isBusy: (s) => s.id === "d" }, { detachedSessionIds: new Set(["d"]) });
      expect(result.deferred).toEqual(["g"]);
      expect(result.archive).toEqual([]);
    });

    it("ends on a parent cycle with a busy session in it, deferring each session once", () => {
      const result = select([
        session("x", { workItemId: ROOT, parentSessionId: "y" }),
        session("y", { parentSessionId: "z" }),
        session("z", { parentSessionId: "x" }),
      ], { isBusy: (s) => s.id === "y" });
      expect(result.deferred.sort()).toEqual(["x", "y", "z"]);
      expect(result.archive).toEqual([]);
    });
  });

  it("ends on a parent cycle, counting each session once", () => {
    const result = select([
      session("x", { workItemId: ROOT, parentSessionId: "y" }),
      session("y", { parentSessionId: "z" }),
      session("z", { parentSessionId: "x" }),
    ]);
    expect(result.archive.sort()).toEqual(["x", "y", "z"]);
  });

  it("walks many roots from one set of sessions, and counts a session both reach once", () => {
    const roots: TodoArchiveRoot[] = [
      { rootId: "TST-1", treeIds: ["TST-1"], detachedSessionIds: new Set() },
      { rootId: "TST-7", treeIds: ["TST-7"], detachedSessionIds: new Set() },
    ];
    const sessions = [
      session("only-one", { workItemId: "TST-1" }),
      session("only-seven", { workItemId: "TST-7" }),
      session("shared-child", { parentSessionId: "only-one" }),
      session("busy", { workItemId: "TST-7", status: "running" }),
    ];
    // A session linked to both trees through a run is reached from each.
    const extraLinks = new Map([["only-seven", new Set(["TST-1"])]]);
    const selections = selectTodoArchiveSessions({
      roots, sessions, extraLinks, openTodoIds: new Set(), isBusy: (s) => s.status === "running",
    });
    expect(selections.map((s) => s.rootId)).toEqual(["TST-1", "TST-7"]);
    // Neither tree's Todo is open, so the cross link holds nothing.
    const totals = totalTodoArchiveSelections(selections);
    expect(totals.archive.sort()).toEqual(["only-one", "only-seven", "shared-child"]);
    expect(totals.deferred).toEqual([{ sessionId: "busy", rootId: "TST-7" }]);
  });
});
