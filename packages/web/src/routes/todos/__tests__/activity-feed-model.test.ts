import { describe, expect, it } from "vitest"
import { buildActivity, commentThreads, filterActivity, stripCommentMarkers } from "../task-page/activity-feed"
import { whisperOf } from "../task-page/whisper"
import { comment, event, run } from "./fixtures/task-wire"

/* The pure models behind Todo detail's Activity and Comments tabs: the history
 * (field changes and runs, oldest first, nothing folded), the comment threads,
 * the whisper line each event reads as, and the pipeline-marker strip. The
 * rendered sections that sit on top of them live in task-sections.test.tsx. */

const buildHistory = (events: Parameters<typeof buildActivity>[0]["events"], runs: Parameters<typeof buildActivity>[0]["runs"]) =>
  filterActivity(buildActivity({ events, runs }), "all")

describe("the history model", () => {
  it("keeps every field change, oldest first, and drops the audit shadows of comments", () => {
    const entries = buildHistory(
      [
        event("e1", "created", "2026-07-20T08:00:00.000Z"),
        event("e2", "metadata_edited", "2026-07-20T09:00:00.000Z"),
        event("e3", "label_changed", "2026-07-20T10:00:00.000Z"),
        event("e4", "relation_added", "2026-07-20T11:00:00.000Z"),
        event("e5", "comment_added", "2026-07-21T10:00:00.000Z"), // hidden: the comment is its own item
      ],
      [],
    )
    expect(entries.map((entry) => (entry.kind === "field" ? entry.event.id : entry.kind))).toEqual(["e1", "e2", "e3", "e4"])
  })

  it("places a settled run where it settled and an open one where it started, one entry each", () => {
    const entries = buildHistory(
      [event("e1", "metadata_edited", "2026-07-22T08:20:00.000Z")],
      [
        run("wir_1", { startedAt: "2026-07-22T08:00:00.000Z", endedAt: "2026-07-22T08:40:00.000Z" }),
        run("wir_open", { startedAt: "2026-07-22T08:10:00.000Z", endedAt: null, outcome: null }),
      ],
    )
    expect(entries.map((entry) => (entry.kind === "run" ? entry.run.id : entry.kind))).toEqual(["wir_open", "field", "wir_1"])
  })
})

describe("the comment threads", () => {
  it("lists threads newest first, each thread at its top-level comment's own time", () => {
    const threads = commentThreads([
      comment("wic_old", "Older root", "2026-07-22T09:00:00.000Z"),
      comment("wic_root", "Starting", "2026-07-22T09:50:00.000Z"),
      comment("wic_new", "Newer root", "2026-07-22T10:00:00.000Z"),
      // A late reply does not lift its old thread above the newer roots.
      comment("wic_reply", "Late reply", "2026-07-22T10:20:00.000Z", { parentCommentId: "wic_old" }),
    ])
    expect(threads.map((node) => node.comment.id)).toEqual(["wic_new", "wic_root", "wic_old"])
  })

  it("keeps the top-level comment at the head of its thread, the replies newest first", () => {
    const threads = commentThreads([
      comment("wic_root", "Root", "2026-07-22T09:00:00.000Z"),
      comment("wic_r1", "First", "2026-07-22T09:10:00.000Z", { parentCommentId: "wic_root" }),
      comment("wic_r2", "Second", "2026-07-22T09:20:00.000Z", { parentCommentId: "wic_root" }),
      comment("wic_r3", "Third", "2026-07-22T09:30:00.000Z", { parentCommentId: "wic_root" }),
    ])
    expect(threads).toHaveLength(1)
    expect(threads[0].comment.id).toBe("wic_root")
    expect(threads[0].replies.map((reply) => reply.id)).toEqual(["wic_r3", "wic_r2", "wic_r1"])
  })

  it("orders by time whatever order the pages arrive in, and a parentless reply stands at its own time", () => {
    const threads = commentThreads([
      comment("wic_c", "Newest root", "2026-07-22T11:00:00.000Z"),
      comment("wic_orphan", "Reply to an unloaded parent", "2026-07-22T10:00:00.000Z", { parentCommentId: "wic_unloaded" }),
      comment("wic_a", "Oldest root", "2026-07-22T09:00:00.000Z"),
    ])
    expect(threads.map((node) => node.comment.id)).toEqual(["wic_c", "wic_orphan", "wic_a"])
  })
})

describe("field changes read old → new", () => {
  it("names both statuses, both sprints, and the fields an edit touched", () => {
    expect(whisperOf(event("e", "status_change", "t", { fromStatus: "executing", toStatus: "in_review" })).text).toBe("changed status In progress → In review")
    expect(whisperOf(event("e", "sprint_changed", "t", { detail: { sprint: "Sprint 5", from: "Sprint 4" } })).text).toBe("changed sprint Sprint 4 → Sprint 5")
    expect(whisperOf(event("e", "metadata_edited", "t", { detail: { updatedFields: ["priority"] } })).text).toBe("changed the priority")
    expect(whisperOf(event("e", "metadata_edited", "t", { detail: { updatedFields: ["priority", "dueAt", "title"] } })).text).toBe("changed the priority, due date and title")
    // A field with no word (a reorder), or no list at all, keeps the general line.
    expect(whisperOf(event("e", "metadata_edited", "t", { detail: { updatedFields: ["rank"] } })).text).toBe("edited the details")
    expect(whisperOf(event("e", "metadata_edited", "t")).text).toBe("edited the details")
  })
})

describe("whisper lines", () => {
  it("whispers read as actor + verb (bounce carries its round)", () => {
    expect(whisperOf(event("e", "status_change", "t", { toStatus: "in_review" })).text).toBe("moved it to In review")
    // History written before the retired statuses were migrated still names them.
    expect(whisperOf(event("e", "status_change", "t", { toStatus: "escalated" as never })).text).toBe("moved it to Escalated")
    expect(whisperOf(event("e", "note", "t", { detail: { assignee: "@operator" } })).text).toBe("assigned it to the operator")
    expect(whisperOf(event("e", "sprint_changed", "t", { detail: { sprint: "Sprint 4", from: null, reason: "default" } })).text).toBe("added it to the active sprint, Sprint 4")
    expect(whisperOf(event("e", "sprint_changed", "t", { detail: { sprint: "Sprint 4", from: null } })).text).toBe("moved it to Sprint 4")
    expect(whisperOf(event("e", "person_changed" as never, "t", { detail: { from: "user:a", to: "user:b" } })).text).toBe("changed the person")
    expect(whisperOf(event("e", "person_changed" as never, "t", { detail: { from: "user:a", to: "user:b", assigneeCleared: true } })).text).toBe("handed it on to another person")
    expect(whisperOf(event("e", "person_changed" as never, "t", { detail: { from: "@operator", to: null, assigneeCleared: true } })).text).toBe("cleared the person")
    expect(whisperOf(event("e", "person_changed" as never, "t", { detail: { from: "user:a", to: null, reason: "person_removed" } })).text).toBe("removed the person's account")
    expect(whisperOf(event("e", "note", "t", { detail: { assignee: null } })).text).toBe("unassigned it")
    expect(whisperOf(event("e", "note", "t", { detail: { updatedFields: ["x"] } })).text).toBe("added a note")
    expect(
      whisperOf(event("e", "status_change", "t", { fromStatus: "in_review", toStatus: "executing", detail: { bounce: true, rounds: 2 } })).text,
    ).toBe("sent it back · round 2")
    expect(whisperOf(event("e", "escalated", "t", { detail: { reason: "max-rounds-exhausted" } })).text).toContain("rounds exhausted")
    // Approval rows written before the approval flow was removed stay in history
    // as plain lines; they carry no decision and render without one.
    expect(whisperOf(event("e", "approval_requested", "t", { detail: { request: "ship it?" } })).text).toBe("approval requested")
    expect(whisperOf(event("e", "approval_decided", "t", { detail: { decision: "approve" } })).text).toBe("approval decided")
    // A brief that landed in a session already linked to the Todo reads neutrally, not as the raw kind.
    expect(whisperOf(event("e", "delegation_landed" as never, "t", { detail: { sessionId: "s1", via: "delegation" } })).text).toBe("delivered a brief to a session")
    // A suppressed dispatch has to name the guard, or the operator re-arms blind.
    expect(whisperOf(event("e", "respawn_guard_held", "t", { detail: { guard: "active_pr" } })).text).toContain("active_pr")
    // A clock-driven resume has to read as the wait ending, not as the raw kind
    // falling through the table as "availability resumed".
    expect(whisperOf(event("e", "availability_resumed", "t", { detail: { engine: "claude", source: "stated" } })).text)
      .toBe("claude window reopened, stated")
  })

  it("leaves inline HTML comments and fenced examples intact", () => {
    expect(stripCommentMarkers(
      "Before\n<!-- pipeline-status -->\nInline <!-- keep --> text\n<!-- keep --> visible <!-- too -->\n```\n<!-- code -->\n```\n<!-- /pipeline-status -->\nAfter",
    )).toBe("Before\nInline <!-- keep --> text\n<!-- keep --> visible <!-- too -->\n```\n<!-- code -->\n```\nAfter")
  })

})

describe("the person lines", () => {
  const ids = (events: ReturnType<typeof event>[]) => buildHistory(events, []).flatMap((entry) => (entry.kind === "field" ? [entry.event] : [])).map((e) => e.id)
  const person = (id: string, at: string, detail: Record<string, unknown>) => event(id, "person_changed" as never, at, { detail })

  it("leave the feed when the gateway marks them as the assignment's own (withAgent): one action, one line", () => {
    expect(ids([
      event("a1", "note", "2026-07-20T08:00:00.000Z", { detail: { assignee: "@operator" } }),
      person("a2", "2026-07-20T08:00:00.100Z", { from: null, to: "@operator", withAgent: true }),
      event("u1", "metadata_edited", "2026-07-20T09:00:00.000Z", { detail: { updatedFields: ["assignee"] } }),
      person("u2", "2026-07-20T09:00:00.100Z", { from: "@operator", to: null, personCleared: true, withAgent: true }),
    ])).toEqual(["a1", "u1"])
  })

  it("keep their own line whenever the person slot made the change, however close to an assignment", () => {
    expect(ids([
      person("p1", "2026-07-20T08:00:00.000Z", { from: null, to: "@operator" }),
      event("n1", "note", "2026-07-20T09:00:00.000Z", { detail: { assignee: "@operator" } }),
      person("p2", "2026-07-20T09:00:00.000Z", { from: "@operator", to: "user:ada1", assigneeCleared: true }),
      person("p3", "2026-07-20T10:00:00.000Z", { from: "user:ada1", to: null, reason: "person_removed" }),
    ])).toEqual(["p1", "n1", "p2", "p3"])
  })
})

describe("a reason stored on a move into Blocked", () => {
  const move = (id: string, detail: Record<string, unknown> | null, extra = {}) =>
    event(id, "status_change", "2026-07-20T09:00:00.000Z", { fromStatus: "executing", toStatus: "blocked", actor: "mason", detail, ...extra })

  it("is one comment-shaped entry ahead of the move's own whisper, at the move's time", () => {
    const blocks = buildHistory([move("m1", { note: "Waiting on keys" })], [])
    expect(blocks.map((b) => b.kind)).toEqual(["blocked-note", "field"])
    expect(blocks[0]).toMatchObject({ at: "2026-07-20T09:00:00.000Z", note: "Waiting on keys" })
  })

  it("covers a same-status annotate note, and nothing for a blank or absent note", () => {
    const annotate = event("a1", "note", "2026-07-21T09:00:00.000Z", { fromStatus: "blocked", toStatus: "blocked", detail: { note: " Chased " } })
    const kinds = (events: ReturnType<typeof event>[]) => buildHistory(events, []).map((b) => b.kind)
    expect(buildHistory([annotate], [])[0]).toMatchObject({ kind: "blocked-note", note: "Chased" })
    expect(kinds([move("m2", { note: "   " })])).toEqual(["field"])
    expect(kinds([move("m3", null)])).toEqual(["field"])
    expect(kinds([event("m4", "status_change", "2026-07-20T09:00:00.000Z", { fromStatus: "executing", toStatus: "in_review", detail: { note: "Ready" } })])).toEqual(["field"])
  })

  it("covers a stop recorded as an escalation, and a move into the retired escalated status a boot migration later moved on", () => {
    const loop = event("e1", "escalated", "2026-07-20T09:00:00.000Z", { fromStatus: "executing", toStatus: "blocked", detail: { reason: "block_loop_detected", note: "Need the vendor key" } })
    const retired = event("e2", "status_change", "2026-07-19T09:00:00.000Z", { fromStatus: "executing", toStatus: "escalated" as never, detail: { note: "Needs a decision on pricing" } })
    const migrated = event("e3", "status_change", "2026-07-22T09:00:00.000Z", { fromStatus: "escalated" as never, toStatus: "blocked", detail: { reason: "retired-status" } })
    const notes = buildHistory([retired, loop, migrated], []).flatMap((b) => (b.kind === "blocked-note" ? [b.note] : []))
    expect(notes).toEqual(["Needs a decision on pricing", "Need the vendor key"])
  })

  it("adds nothing when the move names its blocker comment", () => {
    const blocks = buildHistory([move("m5", { blockerCommentId: "wic_aaaaaaaaaaaa", note: "Waiting on keys" })], [])
    expect(blocks.map((b) => b.kind)).toEqual(["field"])
  })
})
