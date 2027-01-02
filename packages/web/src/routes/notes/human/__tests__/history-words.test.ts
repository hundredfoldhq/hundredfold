import { describe, expect, it } from "vitest"
import type { NoteChange } from "../api"
import { byDay, historyItems, whatWasDone, whenWas, who, type Words } from "../history-words"

const change = (id: string, more: Partial<NoteChange> = {}): NoteChange => ({
  id, by: "Ada Fox", agent: false, startedAt: "2026-03-02T10:00:00.000Z", endedAt: null, kind: "edit",
  blocks: [], undoneBy: null, undoable: true, version: null, ...more,
})

const words: Words = { name: (one) => (one.agent ? "Release agent" : one.by), edited: () => "changed 1 line", lines: () => [] }

describe("a note's history as one line of time", () => {
  it("is newest first, with a version under the change it was kept before", () => {
    const changes = [change("first", { startedAt: "2026-03-01T09:00:00.000Z" }), change("second")]
    const versions = [{ id: "v1", at: "2026-03-02T10:00:00.000Z" }]
    expect(historyItems(changes, versions).map((item) => item.id)).toEqual(["second", "v1", "first"])
  })

  it("puts the later listed of two changes at one moment first", () => {
    expect(historyItems([change("one", { by: "Kit Reed" }), change("two")], []).map((item) => item.id)).toEqual(["two", "one"])
  })

  it("is cut into days", () => {
    const items = historyItems([change("old", { startedAt: "2026-02-27T12:00:00.000Z" }), change("new")], [])
    const days = byDay(items, new Date("2026-03-02T12:00:00.000Z"))
    expect(days.map((day) => [day.label, day.items.length])).toEqual([["Today", 1], [expect.stringContaining("27"), 1]])
  })
})

/** Made at this minute of one morning. */
const at = (id: string, minute: number, more: Partial<NoteChange> = {}): NoteChange => {
  const when = new Date(Date.UTC(2026, 2, 2, 10, minute)).toISOString()
  return change(id, { startedAt: when, endedAt: when, ...more })
}
const rows = (changes: NoteChange[], versions: Array<{ id: string; at: string }> = []) =>
  historyItems(changes, versions).map((item) => (item.kind === "version" ? item.id : item.changes.map((one) => one.id).join("+")))

describe("changes in a row", () => {
  it("are one row where one author made them a few minutes apart, named by the oldest", () => {
    const changes = [at("a", 0), at("b", 4), at("c", 9)]
    expect(rows(changes)).toEqual(["a+b+c"])
    expect(historyItems(changes, [])[0]).toMatchObject({ id: "a", at: changes[2]!.startedAt })
    expect(rows([at("a", 0), at("b", 6)])).toEqual(["b", "a"])
  })

  it("are kept apart by another author, a restore, a made note and a saved version", () => {
    expect(rows([at("a", 0), at("b", 1, { agent: true, by: "release-agent" }), at("c", 2)])).toEqual(["c", "b", "a"])
    expect(rows([at("m", 0, { kind: "made" }), at("a", 1), at("r", 2, { kind: "restore" }), at("b", 3)])).toEqual(["b", "r", "a", "m"])
    expect(rows([at("a", 0), at("b", 2)], [{ id: "v1", at: at("b", 2).startedAt }])).toEqual(["b", "v1", "a"])
  })

  it("cover half an hour at most, counted from the oldest, and keep their members as more arrive", () => {
    // One every four minutes: no gap ever ends the run.
    const run = (count: number) => Array.from({ length: count }, (_, index) => at(`c${index}`, index * 4))
    const members = (count: number) => rows(run(count)).map((row) => row.split("+"))
    expect(members(20).map((row) => [row[0], row.at(-1)])).toEqual([["c16", "c19"], ["c8", "c15"], ["c0", "c7"]])
    for (let count = 2; count <= 20; count++) {
      // Every row but the newest was whole already, and the newest only grows.
      const [newest, ...older] = members(count - 1)
      const now = members(count)
      expect(now.slice(now.length - older.length)).toEqual(older)
      expect(now.flat()).toEqual(expect.arrayContaining(newest!))
      expect(now[now.length - older.length - 1]!.slice(0, newest!.length)).toEqual(newest)
    }
    expect(rows([at("a", 0), at("b", 5), at("c", 10), at("d", 15), at("e", 20), at("f", 25), at("g", 30), at("h", 31)]))
      .toEqual(["h", "a+b+c+d+e+f+g"])
  })

  it("keep what has been taken back apart from what stands", () => {
    expect(rows([at("a", 0), at("b", 1, { undoneBy: "u" }), at("c", 2, { undoneBy: "u" })])).toEqual(["b+c", "a"])
  })

  it("tell undos of several changes as one", () => {
    const originals = ["x", "y", "z"].map((id, index) => at(id, index, { agent: true, by: "release-agent", undoneBy: `u${id}` }))
    const undos = ["ux", "uy", "uz"].map((id, index) => at(id, 10 + index, { kind: "undo", you: true }))
    expect(rows([...originals, ...undos])).toEqual(["ux+uy+uz", "x+y+z"])
    expect(whatWasDone(undos, [...originals, ...undos], words)).toBe("took back 3 of Release agent’s changes")
  })
})

describe("when a version is from", () => {
  const now = new Date(2026, 2, 12, 15, 0)
  const said = (day: number) => whenWas(new Date(2026, 2, day, 9, 30).toISOString(), now).split(" at ")[0]

  it("is said by its day for a week, and then by its date", () => {
    expect([said(12), said(11), said(10), said(6), said(5)]).toEqual(["Today", "Yesterday", "Tuesday", "Friday", "5 Mar"])
  })
})

describe("what a change is said to be", () => {
  it("calls the reader You", () => {
    expect(who(change("a", { you: true }), words)).toBe("You")
    expect(who(change("a"), words)).toBe("Ada Fox")
    expect(who(change("a", { agent: true, by: "release-agent" }), words)).toBe("Release agent")
  })

  it("says whose change an undo took back", () => {
    const undo = change("u", { kind: "undo", you: true, by: "Kit Reed" })
    const taken = (more: Partial<NoteChange>) => whatWasDone([undo], [change("x", { undoneBy: "u", ...more }), undo], words)
    expect(taken({})).toBe("took back Ada Fox’s change")
    expect(taken({ by: "Kit Reed", you: true })).toBe("took back your own change")
    expect(taken({ kind: "restore", agent: true, by: "release-agent" })).toBe("took back Release agent’s restore")
    // The undo has itself been taken back since: nothing says what it took.
    expect(whatWasDone([undo], [undo], words)).toBe("took back a change")
  })

  it("names a restore, a new note and an edit", () => {
    const of = (kind: NoteChange["kind"]) => whatWasDone([change("a", { kind })], [], words)
    expect([of("restore"), of("made"), of("edit")]).toEqual(["restored an earlier version", "made the note", "changed 1 line"])
  })
})
