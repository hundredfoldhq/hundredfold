import { describe, expect, it } from "vitest"
import type { WorkItemCommentWire } from "@/lib/api"
import { buildCommentTree, threadReplies, type CommentThreadNode } from "../comment-thread"
import { commentThreads, threadRootIds } from "../task-page/activity-feed"

/* The pure tree builder behind the Comments tab. The gateway stores every reply against its thread
 * root (`parentCommentId`) and keeps the comment it answered in `repliedToId`; the depth is rebuilt
 * from the second. The rendered bubbles are in comment-card.test.tsx. */

function comment(overrides: Partial<WorkItemCommentWire>): WorkItemCommentWire {
  return {
    id: "wic_000000000001",
    workItemId: "JIN-7",
    parentCommentId: null,
    authorKind: "operator",
    author: "operator",
    body: "hello",
    createdAt: "2026-07-23T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    ...overrides,
  }
}

const at = (minute: number) => `2026-07-23T10:${String(minute).padStart(2, "0")}:00.000Z`
/** A reply as the gateway stores it: flattened to the root, the comment it answered kept aside. */
const reply = (id: string, root: string, answered: string | undefined, minute: number, extra: Partial<WorkItemCommentWire> = {}) =>
  comment({ id, parentCommentId: root, repliedToId: answered, createdAt: at(minute), ...extra })
const ids = (nodes: CommentThreadNode[]) => nodes.map((node) => node.comment.id)
const treeOf = (nodes: CommentThreadNode[]): unknown => nodes.map((node) => [node.comment.id, treeOf(node.replies)])

describe("buildCommentTree", () => {
  it("nests replies to a reply, four levels deep and more, under the comment each answered", () => {
    const tree = buildCommentTree([
      comment({ id: "root", createdAt: at(0) }),
      reply("d1", "root", "root", 1),
      reply("d2", "root", "d1", 2),
      reply("d3", "root", "d2", 3),
      reply("d4", "root", "d3", 4),
      reply("d5", "root", "d4", 5),
    ])
    expect(treeOf(tree)).toEqual([["root", [["d1", [["d2", [["d3", [["d4", [["d5", []]]]]]]]]]]]])
  })

  it("keeps input order for roots and for siblings", () => {
    const tree = buildCommentTree([
      comment({ id: "b", createdAt: at(2) }),
      comment({ id: "a", createdAt: at(1) }),
      reply("b2", "b", "b", 4),
      reply("b1", "b", "b", 3),
    ])
    expect(ids(tree)).toEqual(["b", "a"])
    expect(ids(tree[0].replies)).toEqual(["b2", "b1"])
  })

  it("falls back to the thread root when a reply has no repliedToId (a reply from before it was recorded)", () => {
    const tree = buildCommentTree([comment({ id: "root" }), reply("old", "root", undefined, 1), reply("older", "root", undefined, 2), reply("kid", "root", "old", 3)])
    expect(treeOf(tree)).toEqual([["root", [["old", [["kid", []]]], ["older", []]]]])
  })

  it("falls back to the thread root when the comment answered is not loaded", () => {
    const tree = buildCommentTree([comment({ id: "root" }), reply("r1", "root", "wic_unloaded", 1)])
    expect(treeOf(tree)).toEqual([["root", [["r1", []]]]])
  })

  it("stands a reply as a top-level comment when neither the comment it answered nor its root is loaded", () => {
    const tree = buildCommentTree([reply("orphan", "wic_gone", "wic_also_gone", 1), reply("kid", "wic_gone", "orphan", 2)])
    expect(treeOf(tree)).toEqual([["orphan", [["kid", []]]]])
  })

  it("leaves a deleted parent in place, so its replies stay under it", () => {
    const tree = buildCommentTree([
      comment({ id: "root" }),
      reply("gone", "root", "root", 1, { deletedAt: at(9), body: "" }),
      reply("kid", "root", "gone", 2),
    ])
    expect(treeOf(tree)).toEqual([["root", [["gone", [["kid", []]]]]]])
    expect(tree[0].replies[0].comment.deletedAt).not.toBeNull()
  })

  it("does not hang or drop a comment on a self-reference", () => {
    const tree = buildCommentTree([comment({ id: "root" }), reply("self", "root", "self", 1)])
    expect(treeOf(tree)).toEqual([["root", [["self", []]]]])
    const alone = buildCommentTree([comment({ id: "me", repliedToId: "me", parentCommentId: "me" })])
    expect(treeOf(alone)).toEqual([["me", []]])
  })

  it("does not hang or drop a comment on a cycle, and lifts the earliest member out of it", () => {
    const tree = buildCommentTree([
      comment({ id: "root", createdAt: at(0) }),
      reply("a", "root", "b", 1),
      reply("b", "root", "a", 2),
      reply("under-b", "root", "b", 3),
    ])
    const all = new Set<string>()
    const walk = (nodes: CommentThreadNode[]) => nodes.forEach((node) => { all.add(node.comment.id); walk(node.replies) })
    walk(tree)
    expect([...all].sort()).toEqual(["a", "b", "root", "under-b"])
    // a is the earliest of the cycle: it goes back under its thread root, and b answers it.
    expect(treeOf(tree)).toEqual([["root", [["a", [["b", [["under-b", []]]]]]]]])
  })

  it("breaks a cycle of three with nothing loaded above it, and a second cycle beside it", () => {
    const tree = buildCommentTree([
      reply("x", "gone", "z", 1),
      reply("y", "gone", "x", 2),
      reply("z", "gone", "y", 3),
      reply("p", "gone", "q", 4),
      reply("q", "gone", "p", 5),
    ])
    const flat = threadReplies({ comment: comment({ id: "·" }), replies: tree }).map((entry) => entry.comment.id)
    expect(flat.sort()).toEqual(["p", "q", "x", "y", "z"])
    expect(ids(tree).sort()).toEqual(["p", "x"])
  })

  it("repeats nothing when a page lists a comment twice", () => {
    const tree = buildCommentTree([comment({ id: "root" }), reply("r", "root", "root", 1), reply("r", "root", "root", 1)])
    expect(treeOf(tree)).toEqual([["root", [["r", []]]]])
  })

  it("takes a chain of thousands of replies without overflowing the stack", () => {
    const chain = [comment({ id: "c0", createdAt: at(0) })]
    for (let i = 1; i <= 5000; i += 1) chain.push(reply(`c${i}`, "c0", `c${i - 1}`, 1, { createdAt: `2026-07-23T11:00:00.${String(i).padStart(3, "0")}Z` }))
    const roots = commentThreads(chain)
    expect(roots).toHaveLength(1)
    const replies = threadReplies(roots[0])
    expect(replies).toHaveLength(5000)
    expect(replies[4999].depth).toBe(5000)
  })
})

describe("threadReplies", () => {
  it("lists a reply's own replies directly under it, before its next sibling, with depth and the comment answered", () => {
    const [root] = commentThreads([
      comment({ id: "root", createdAt: at(0) }),
      reply("a", "root", "root", 1),
      reply("b", "root", "root", 2),
      reply("a1", "root", "a", 3),
      reply("a2", "root", "a", 4),
      reply("a1x", "root", "a1", 5),
    ])
    // Newest first among siblings: b before a, and a2 before a1.
    const rows = threadReplies(root)
    expect(rows.map((row) => row.comment.id)).toEqual(["b", "a", "a2", "a1", "a1x"])
    expect(rows.map((row) => row.depth)).toEqual([1, 1, 2, 2, 3])
    expect(rows.map((row) => row.parent.id)).toEqual(["root", "root", "a", "a", "a1"])
  })
})

describe("commentThreads", () => {
  it("sorts every level newest first, and finds each comment's top-level comment", () => {
    const threads = commentThreads([
      comment({ id: "old", createdAt: at(0) }),
      comment({ id: "new", createdAt: at(30) }),
      reply("o1", "old", "old", 1),
      reply("o2", "old", "o1", 40),
    ])
    expect(ids(threads)).toEqual(["new", "old"])
    expect([...threadRootIds(threads)]).toEqual([["new", "new"], ["old", "old"], ["o1", "old"], ["o2", "old"]])
  })
})
