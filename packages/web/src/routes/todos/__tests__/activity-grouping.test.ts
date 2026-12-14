import { describe, expect, it } from "vitest"
import type { LinkedSessionWire } from "@/lib/api"
import { buildActivity, dayLabel, filterActivity, groupByDay, groupRows, type ActivityItem, type ActivityRow } from "../task-page/activity-feed"
import { fieldWords } from "../task-page/whisper"
import { comment, event, run } from "./fixtures/task-wire"

/* The pure grouping and filtering behind the Activity tab. Times are built in
 * local time, so day boundaries hold in any time zone. */

const at = (day: number, hour: number, minute = 0) => new Date(2026, 6, day, hour, minute).toISOString()
const NOW = new Date(2026, 6, 22, 12, 0)

const field = (id: string, when: string) => event(id, "label_changed", when)
const linked = (id: string, sessionId: string, when: string) => event(id, "session_linked", when, { detail: { sessionId } })

const shape = (rows: ActivityRow[]) => rows.map((row) => (row.kind === "group" ? `${row.group}×${row.items.length}` : row.item.kind))
const ids = (items: ActivityItem[]) => items.map((item) => item.id)

describe("day headings", () => {
  it("names today, yesterday, then dates, with the year only when it is not this one", () => {
    expect(dayLabel(at(22, 0), NOW)).toBe("Today")
    expect(dayLabel(at(21, 23, 59), NOW)).toBe("Yesterday")
    expect(dayLabel(at(20, 12), NOW)).toBe("Mon 20 Jul")
    expect(dayLabel(new Date(2025, 11, 31, 12).toISOString(), NOW)).toContain("2025")
  })

  it("cuts the feed at midnight, and a fold never crosses it", () => {
    const days = groupByDay(buildActivity({
      events: [field("e1", at(21, 23, 58)), field("e2", at(21, 23, 59)), field("e3", at(22, 0)), field("e4", at(22, 0, 1))],
      runs: [],
    }), NOW)
    expect(days.map((day) => [day.label, shape(day.rows)])).toEqual([["Yesterday", ["field×2"]], ["Today", ["field×2"]]])
  })
})

describe("grouping", () => {
  const rowsOf = (input: Parameters<typeof buildActivity>[0]) => shape(groupRows(buildActivity(input)))

  it("folds consecutive field changes and leaves a lone one as its own row", () => {
    expect(rowsOf({ events: [field("e1", at(22, 1)), field("e2", at(22, 2)), field("e3", at(22, 3))], runs: [] })).toEqual(["field×3"])
    expect(rowsOf({ events: [field("e1", at(22, 1))], runs: [] })).toEqual(["field"])
  })

  it("ends a group at a run, a session link or a comment", () => {
    expect(rowsOf({
      events: [field("e1", at(22, 1)), field("e2", at(22, 2)), field("e3", at(22, 4)), linked("e4", "s1", at(22, 5)), field("e5", at(22, 6))],
      runs: [run("r1", { endedAt: at(22, 3) })],
    })).toEqual(["field×2", "run", "field", "link", "field"])
    expect(rowsOf({ events: [field("e1", at(22, 1)), field("e2", at(22, 3))], runs: [], comments: [comment("c1", "Hi", at(22, 2))] })).toEqual(["field", "comment", "field"])
  })

  it("folds consecutive comments, replies included, and never folds runs", () => {
    expect(rowsOf({
      events: [],
      runs: [run("r1", { endedAt: at(22, 4) }), run("r2", { endedAt: at(22, 5) })],
      comments: [comment("c1", "One", at(22, 1)), comment("c2", "Two", at(22, 2), { parentCommentId: "c1" }), comment("gone", "", at(22, 3), { deletedAt: at(22, 3) })],
    })).toEqual(["comment×2", "run", "run"])
  })

  it("keeps an escalation, a held dispatch and other non-field events on their own lines", () => {
    const kinds = ["status_change", "escalated", "respawn_guard_held", "recovery_started", "delegation_landed", "label_changed", "sprint_changed"]
    expect(rowsOf({ events: kinds.map((kind, i) => event(`e${i}`, kind, at(22, 1, i))), runs: [] }))
      .toEqual(["field", "field", "field", "field", "field", "field×2"])
  })

  it("names what each kind of change touched", () => {
    expect(fieldWords(event("e", "metadata_edited", "t", { detail: { updatedFields: ["priority", "dueAt"] } }))).toEqual(["priority", "due date"])
    expect(fieldWords(event("e", "note", "t", { detail: { assignee: null } }))).toEqual(["assignee"])
    expect(fieldWords(event("e", "sprint_changed", "t"))).toEqual(["sprint"])
  })
})

describe("the filters", () => {
  const items = buildActivity({
    events: [field("e1", at(22, 1)), linked("e2", "s1", at(22, 2)), linked("e3", "s1", at(22, 3)), linked("e4", "gone", at(22, 4))],
    runs: [run("r1", { endedAt: at(22, 5) })],
    comments: [comment("c1", "Hi", at(22, 6))],
    sessions: [{ id: "s1" }, { id: "s2", createdAt: at(22, 7) }] as unknown as LinkedSessionWire[],
  })

  it("All shows everything, a linked session no event names included", () => {
    expect(ids(filterActivity(items, "all"))).toEqual(["e1", "e2", "e3", "e4", "r1", "c1", "session-s2"])
  })

  it("History shows field changes and links", () => {
    expect(ids(filterActivity(items, "history"))).toEqual(["e1", "e2", "e3", "e4", "session-s2"])
  })

  it("Runs shows runs", () => {
    expect(ids(filterActivity(items, "runs"))).toEqual(["r1"])
  })

  it("Sessions lists each session linked now once, and not one since detached", () => {
    expect(ids(filterActivity(items, "sessions"))).toEqual(["e3", "session-s2"])
  })

  it("Sessions reads the events alone until the session list has loaded", () => {
    const unloaded = buildActivity({ events: [linked("e2", "s1", at(22, 2)), linked("e3", "s1", at(22, 3))], runs: [] })
    expect(ids(filterActivity(unloaded, "sessions"))).toEqual(["e3"])
  })
})
