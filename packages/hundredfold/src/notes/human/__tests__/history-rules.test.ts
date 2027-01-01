/**
 * Rules of the history that the tests through the note as a whole do not meet, each asked of the part that holds it.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { doublesOf, type Since, type Stretch } from "../change-family.js"
import type { Copy } from "../change-types.js"
import { GUARD, Guard } from "../live-guard.js"
import { Unwritten } from "../live-unwritten.js"
import { addNoteRow } from "./live-world.js"

/** A note's text with `held` typed by one writer, whose characters are then ids 0 onwards. */
function typed(held: string): { doc: Y.Doc; writer: number } {
  const doc = new Y.Doc()
  doc.getText("t").insert(0, held)
  return { doc, writer: doc.clientID }
}

/** The first `length` characters, which a change took out. */
const taken = (writer: number, length: number): Stretch[] => [{ client: writer, clock: 0, length }]

/** What `doublesOf` says stands, as the ids it was taken out as to the ids that hold the same now. */
const standing = (stretches: Stretch[], since: Partial<Since> & Pick<Since, "doc">): Array<[string, string]> =>
  [...doublesOf(stretches, { record: { copies: [] }, later: [], earlier: [], there: () => true, ...since }).standing]
    .map(([mine, theirs]): [string, string] => [mine, theirs.join(":")])

/** Ids of one writer that the note holds: what copies were made into. The text is the copies. */
function copied(length: number): { doc: Y.Doc; writer: number } {
  return typed("x".repeat(length))
}

const ORIGINAL = 7
const MIDDLE = 8

describe("which copies of what a change took out stand in the note", () => {
  it("counts one only where the note shows it", () => {
    const { doc, writer } = copied(3)
    const later = [{ copies: [[ORIGINAL, 0, writer, 0, 3] as Copy] }]
    expect(standing(taken(ORIGINAL, 3), { doc, later })).toHaveLength(3)
    // It is in the document, and in no block that is part of the page.
    expect(standing(taken(ORIGINAL, 3), { doc, later, there: () => false })).toEqual([])
  })

  it("counts a copy as made since the change when any copy on the way to it was", () => {
    const { doc, writer } = copied(3)
    // Into the middle since the change, and from there by a copy recorded as made before it.
    const later = [{ copies: [[ORIGINAL, 0, MIDDLE, 0, 3] as Copy] }]
    const earlier = [{ copies: [[MIDDLE, 0, writer, 0, 3] as Copy] }]
    expect(standing(taken(ORIGINAL, 3), { doc, later, earlier })).toEqual([
      [`${ORIGINAL}:0`, `${writer}:0`], [`${ORIGINAL}:1`, `${writer}:1`], [`${ORIGINAL}:2`, `${writer}:2`],
    ])
  })

  it("knows which character is which where part of a copy is already known of", () => {
    const { doc, writer } = copied(6)
    // The first copy is of three characters, and a later one of all six into the same place.
    const later = [
      { copies: [[ORIGINAL, 0, writer, 0, 3] as Copy] },
      { copies: [[ORIGINAL, 0, writer, 0, 6] as Copy] },
    ]
    expect(standing(taken(ORIGINAL, 6), { doc, later })).toEqual(
      [0, 1, 2, 3, 4, 5].map((clock) => [`${ORIGINAL}:${clock}`, `${writer}:${clock}`]),
    )
  })

  it("is answered for a record whose copies go round in a circle", () => {
    const { doc, writer } = copied(1)
    const later = [{ copies: [[ORIGINAL, 0, MIDDLE, 0, 1] as Copy, [MIDDLE, 0, ORIGINAL, 0, 1] as Copy] }]
    expect(standing(taken(writer, 1), { doc, later })).toEqual([])
    expect(standing(taken(ORIGINAL, 1), { doc, later })).toEqual([])
  })
})

describe("a helper that ends at a note which is closed already", () => {
  afterEach(() => void vi.useRealTimers())

  it("is counted against who asked, and does not close the note for longer", () => {
    vi.useFakeTimers()
    const guard = new Guard(() => {})
    guard.close("note")
    vi.advanceTimersByTime(GUARD.closedMs - 1_000)
    const verdicts = Array.from({ length: GUARD.deaths }, () => guard.died("person", "note", false, true))
    expect(verdicts).not.toContain("closed")
    expect(verdicts.at(-1)).toBe("barred")
    vi.advanceTimersByTime(2_000)
    expect(guard.refusal(undefined, "note")).toBeUndefined()
  })
})

describe("words read before the newest change was written", () => {
  beforeAll(() => () => __closeDbForTest())

  it("leave the note marked as behind", () => {
    const db = initDb()
    const noteId = addNoteRow(db)
    const unwritten = new Unwritten(db, noteId)
    const behind = (): unknown => db.prepare("SELECT words_behind FROM human_notes WHERE id = ?").pluck().get(noteId)
    unwritten.read({ body: "the first words", files: [], canvas: false }, 1)
    unwritten.add({ made: [Y.encodeStateAsUpdate(typed("more").doc)], seq: 2 })
    unwritten.write(2)
    expect([unwritten.behind, behind()]).toEqual([true, 1])
    // And not once they are read of everything there is.
    unwritten.read({ body: "the first words and more", files: [], canvas: false }, 2)
    unwritten.write(2)
    expect([unwritten.behind, behind()]).toEqual([false, 0])
  })
})
