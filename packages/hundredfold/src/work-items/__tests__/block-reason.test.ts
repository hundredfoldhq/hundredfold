import { describe, expect, it } from "vitest";
import { blockReasonOf, moveBlockerText } from "../block-reason.js";
import type { WorkItemComment } from "../comments.js";
import type { WorkItemEvent } from "../store.js";

let n = 0;
function event(over: Partial<WorkItemEvent>): WorkItemEvent {
  n += 1;
  return {
    id: `wie_${String(n).padStart(12, "0")}`, workItemId: "TST-1", kind: "status_change", fromStatus: "executing", toStatus: "blocked",
    actor: "session:abc", detail: null, createdAt: `2026-01-01T00:00:${String(n).padStart(2, "0")}.000Z`, ...over,
  };
}

function comment(over: Partial<WorkItemComment> = {}): WorkItemComment {
  return {
    id: "wic_0123456789ab", workItemId: "TST-1", parentCommentId: null, authorKind: "employee", author: "dev", body: "Need the vendor key from ops.",
    createdAt: "2026-01-01T00:00:00.500Z", editedAt: null, deletedAt: null, ...over,
  };
}

const blocked = { id: "TST-1", status: "blocked" } as const;
const finder = (...known: WorkItemComment[]) => (id: string) => known.find((c) => c.id === id);

describe("blockReasonOf", () => {
  it("is null while the Todo is not blocked, whatever its history says", () => {
    const events = [
      event({ detail: { note: "old reason" } }),
      event({ fromStatus: "blocked", toStatus: "executing", detail: { note: "send-back reason" } }),
    ];
    expect(blockReasonOf({ id: "TST-1", status: "executing" }, events, finder())).toBeNull();
  });

  it("reads the note a move into blocked carried, as a stored reason from before blocking took a comment", () => {
    const move = event({ detail: { note: "  waiting on the vendor  " } });
    expect(blockReasonOf(blocked, [move], finder())).toEqual({ text: "waiting on the vendor", source: "note", actor: "session:abc", at: move.createdAt });
  });

  it("reads the blocker comment the move names", () => {
    const blocker = comment();
    const move = event({ detail: { blockerCommentId: blocker.id } });
    expect(blockReasonOf(blocked, [move], finder(blocker))).toEqual({
      text: blocker.body, source: "comment", commentId: blocker.id, actor: "dev", at: blocker.createdAt,
    });
  });

  it("reads the operator's comment written after a move from the web, ahead of the comment the move linked", () => {
    const linked = comment({ id: "wic_00000000aaaa", authorKind: "operator", author: "operator", body: "looks good, go ahead" });
    const after = comment({ id: "wic_00000000bbbb", authorKind: "operator", author: "operator", body: "Waiting on the vendor key." });
    const move = event({ detail: { blockerCommentId: linked.id, blockerFollows: true } });
    const seen: string[] = [];
    const reason = blockReasonOf(blocked, [move], finder(linked), (id, at) => { seen.push(`${id}@${at}`); return after; });
    expect(seen).toEqual([`TST-1@${move.createdAt}`]);
    expect(reason).toMatchObject({ text: after.body, source: "comment", commentId: after.id });
    expect(blockReasonOf(blocked, [move], finder(linked), () => undefined)).toMatchObject({ commentId: linked.id });
  });

  it("does not look for a later comment when the move did not ask for one", () => {
    const blocker = comment();
    const move = event({ detail: { blockerCommentId: blocker.id } });
    expect(blockReasonOf(blocked, [move], finder(blocker), () => { throw new Error("not asked"); })).toMatchObject({ commentId: blocker.id });
  });

  it("prefers a legacy note over a comment id on the same move", () => {
    const blocker = comment();
    const move = event({ detail: { note: "the note", blockerCommentId: blocker.id } });
    expect(blockReasonOf(blocked, [move], finder(blocker))).toMatchObject({ text: "the note", source: "note" });
  });

  it.each([
    ["a deleted comment", comment({ deletedAt: "2026-01-02T00:00:00.000Z" })],
    ["a comment on another Todo", comment({ workItemId: "TST-2" })],
  ])("is null when the named comment is %s", (_label, blocker) => {
    const move = event({ detail: { blockerCommentId: blocker.id } });
    expect(blockReasonOf(blocked, [move], finder(blocker))).toBeNull();
  });

  it("is null for a plain move with neither a note nor a comment", () => {
    expect(blockReasonOf(blocked, [event({})], finder())).toBeNull();
  });

  it("reads the newest move into blocked, not an earlier stop's reason", () => {
    const events = [
      event({ detail: { note: "first stop" } }),
      event({ fromStatus: "blocked", toStatus: "executing" }),
      event({ detail: { blockerCommentId: "wic_0123456789ab" } }),
    ];
    expect(blockReasonOf(blocked, events, finder(comment()))).toMatchObject({ source: "comment" });
  });

  it("lets a later same-status note event override the move, as the banner's reason once did", () => {
    const events = [
      event({ detail: { blockerCommentId: "wic_0123456789ab" } }),
      event({ kind: "note", fromStatus: null, detail: { note: "updated reason" }, actor: "operator" }),
    ];
    expect(blockReasonOf(blocked, events, finder(comment()))).toMatchObject({ text: "updated reason", source: "note", actor: "operator" });
  });

  it("skips a same-status restatement that carries no note and reads the move beneath it", () => {
    const events = [
      event({ detail: { blockerCommentId: "wic_0123456789ab" } }),
      event({ kind: "note", fromStatus: null, detail: { parkedUntil: "2026-02-01T00:00:00.000Z" } }),
    ];
    expect(blockReasonOf(blocked, events, finder(comment()))).toMatchObject({ source: "comment" });
  });

  it("reads through a boot migration out of a retired status to the move that really entered it", () => {
    // `escalated` is no longer a status the type knows; old rows still carry it.
    const retired = "escalated" as unknown as WorkItemEvent["toStatus"];
    const events = [
      event({ kind: "escalated", fromStatus: "executing", toStatus: retired, detail: { note: "escalated with a reason" } }),
      event({ fromStatus: retired, toStatus: "blocked", actor: "migration", detail: { reason: "retired-status" } }),
    ];
    expect(blockReasonOf(blocked, events, finder())).toMatchObject({ text: "escalated with a reason", source: "note" });
  });
});

describe("moveBlockerText", () => {
  it("is the note, else the live comment the move names, else nothing", () => {
    const blocker = comment();
    expect(moveBlockerText("TST-1", { note: " n " }, finder(blocker))).toBe("n");
    expect(moveBlockerText("TST-1", { blockerCommentId: blocker.id }, finder(blocker))).toBe(blocker.body);
    expect(moveBlockerText("TST-1", { blockerCommentId: blocker.id }, finder(comment({ deletedAt: "x", body: "" })))).toBeUndefined();
    expect(moveBlockerText("TST-1", null, finder())).toBeUndefined();
  });
});
