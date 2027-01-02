/** The history of a note through the live document: how typing becomes changes, undo, versions, restore and access. */
import { inflateRawSync } from "node:zlib"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { ChangeRecorder } from "../change-record.js"
import type { ChangeRecord, Step } from "../change-types.js"
import { endChange, sweepHistory, writeHistory } from "../history-store.js"
import { FROM_THE_START } from "../access.js"
import { compress, NoteHistory } from "../helper-history.js"
import { MOST_TOGETHER, thatCopied, together } from "../helper-undo.js"
import { drawnVersion } from "../helper-works.js"
import { GUARD } from "../live-guard.js"
import type { Author, LiveNote, LiveNotes, Undid, Unplaced } from "../live.js"
import { Unwritten } from "../live-unwritten.js"
import { partsOf } from "../record-codec.js"
import { MOST_RESTORED } from "../restore.js"
import { testNotes, writing, type Faults, type Running } from "./in-process.js"
import {
  addBlock, addNoteRow, addParagraph, elements, AGENT, blocks, children, loaded, Page, PERSON, textOf, writeStart, yes,
} from "./live-world.js"

/** Makes the helper fail at reading what a change took out unseen. */
const unseen = vi.hoisted(() => ({ fails: false }))
vi.mock("../taken-out.js", async (original) => {
  const real = await original<typeof import("../taken-out.js")>()
  const takenOut: typeof real.takenOut = (...args) => {
    if (unseen.fails) throw new Error("unseen words could not be read")
    return real.takenOut(...args)
  }
  return { ...real, takenOut }
})

const OTHER: Author = { person: "user:2" }
const MINUTE = 60_000
const LIMITS = { ...MOST_TOGETHER }

let db: ReturnType<typeof initDb>
let live: LiveNotes
let helpers: Running[]
let faults: Faults

beforeAll(() => {
  db = initDb()
})
beforeEach(() => {
  vi.useFakeTimers()
  helpers = []
  faults = {}
  live = testNotes(db, {
    dies: (message) => faults.dies?.(message),
    takes: (message) => faults.takes?.(message),
    sees: (message) => faults.sees?.(message),
    lasts: (message) => faults.lasts?.(message),
  }, helpers)
})
afterEach(async () => {
  vi.restoreAllMocks()
  unseen.fails = false
  Object.assign(MOST_TOGETHER, LIMITS)
  await live.close()
  vi.useRealTimers()
})
afterAll(() => __closeDbForTest())

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

async function fresh(): Promise<{ id: string; note: LiveNote; page: Page }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
  await pass(250)
  return { id, note, page: await Page.open(note) }
}

const type = (words: string, at?: number) => (doc: Y.Doc) => {
  const text = textOf(doc, "first")
  text.insert(at ?? text.length, words)
}
const erase = (from: number, length: number) => (doc: Y.Doc) => textOf(doc, "first").delete(from, length)

/** The next thing a recorder is given fails it. */
const brokenRecorder = () => vi.spyOn(ChangeRecorder.prototype, "add").mockImplementationOnce(() => {
  throw new Error("broken recorder")
})

/** The helper cannot load the note until it is let off, so the note is closed to everybody. */
async function close(note: LiveNote): Promise<void> {
  faults.dies = (message) => (message.kind === "load" ? { how: "slow" } : undefined)
  helpers.at(-1)!.end("crash")
  for (let i = 0; i < 3; i++) await note.stateVector(PERSON)
  expect(await note.stateVector(PERSON)).toEqual({ refused: "closed" })
  faults.dies = undefined
}

/** Two links set at once on the same words leave one that marks nothing, which Yjs keeps. */
async function hiddenLink(note: LiveNote, page: Page): Promise<void> {
  await page.send(note, type("public words here"))
  const pages = [await Page.open(note), await Page.open(note, OTHER)]
  const links = pages.map((one, i) => one.make((doc) => textOf(doc, "first").format(7, 5, { link: `http://SECRET${i}` })))
  for (const [i, updates] of links.entries()) for (const update of updates) await note.apply(update, pages[i].by)
  await say(note, await Page.open(note), (doc) => textOf(doc, "first").format(7, 5, { link: "http://fine" }))
  await pass(250)
  expect(await sentTo(note)).toMatch(/SECRET/)
}

const sentTo = async (note: LiveNote): Promise<string> => {
  const answer = await note.diff(OTHER, yes)
  if ("refused" in answer) throw new Error(answer.refused)
  return Buffer.from(answer.update).toString("latin1")
}

const words = async (note: LiveNote): Promise<string> => textOf(await loaded(note), "first").toString()

/** The changes but the one that made the note. */
const edits = (note: LiveNote, since = FROM_THE_START) => note.changes(yes, since)!.filter((change) => change.kind !== "made")

/** A page that listens as its author, and `leave` that ends what they were typing. */
function joined(note: LiveNote, page: Page): { leave(): Promise<void> } {
  const off = note.listen(page.connection = {}, page.by)
  return {
    leave: async () => {
      off()
      await note.stateVector(page.by)
    },
  }
}

async function say(note: LiveNote, page: Page, ...edit: ((doc: Y.Doc) => void)[]): Promise<void> {
  for (const one of edit) await page.send(note, one)
}

const undone = async (note: LiveNote, id: string, by: Author = PERSON): Promise<Undid> => {
  const answer = await note.undo(id, by, yes, FROM_THE_START)
  if (!answer || "refused" in answer) throw new Error(`Not undone: ${JSON.stringify(answer)}`)
  return answer
}

const records = (noteId: string): number =>
  db.prepare("SELECT count(*) FROM human_note_records WHERE note_id = ?").pluck().get(noteId) as number

const recordsOf = (changeId: string): number =>
  db.prepare("SELECT count(*) FROM human_note_records WHERE change_id = ?").pluck().get(changeId) as number

describe("what a change is", () => {
  it("is what one person typed until 5 quiet minutes, with a record for each update until it ends", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("one "), type("two "))
    await pass(4 * MINUTE)
    await say(note, page, type("three "))
    await pass(250)
    const [change] = edits(note)
    expect(change).toMatchObject({ by: "user:1", kind: "edit", endedAt: null, blocks: ["first"], undoable: true })
    expect(recordsOf(change.id)).toBe(3)

    await pass(5 * MINUTE)
    expect(edits(note)).toEqual([expect.objectContaining({ id: change.id, endedAt: expect.any(String) })])
    expect(recordsOf(change.id)).toBe(1)

    await say(note, page, type("four"))
    expect(edits(note)).toHaveLength(2)
  })

  it("ends when its person leaves, and is another person's apart", async () => {
    const { note, page } = await fresh()
    const one = joined(note, page)
    await say(note, page, type("mine "))
    const theirs = await Page.open(note, OTHER)
    const other = joined(note, theirs)
    await say(note, theirs, type("theirs "))
    await one.leave()
    expect(edits(note).map((change) => [change.by, !!change.endedAt])).toEqual([["user:1", true], ["user:2", false]])
    await other.leave()
    expect(edits(note).every((change) => change.endedAt)).toBe(true)
  })

  it("is one for each save by code, whole at once", async () => {
    const { note } = await fresh()
    await note.write(AGENT, writing((doc) => ({ result: type("saved")(doc) })), yes)
    const [change] = edits(note)
    expect(change).toMatchObject({ by: "scribe", sessionId: "session-1", endedAt: expect.any(String) })
    expect(recordsOf(change.id)).toBe(1)
  })
  it("says so while the edit is still being typed, before its record is made whole", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("hello world"))
    await pass(6 * MINUTE)
    await say(note, page, erase(10, 1), erase(9, 1))
    await pass(250)
    expect(edits(note).at(-1)).toMatchObject({ endedAt: null, removedOnly: true })
    await say(note, page, type("d"))
    await pass(250)
    expect(edits(note).at(-1)!.removedOnly).toBeUndefined()
  })

  it("does not say so of an edit that typed before it took out, or part of which could not be recorded", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("hello world"))
    await pass(6 * MINUTE)
    await say(note, page, type("more"))
    await pass(250)
    await say(note, page, erase(0, 2))
    await pass(250)
    expect(edits(note).at(-1)!.removedOnly).toBeUndefined()
    await pass(6 * MINUTE)
    await say(note, page, erase(0, 2))
    await pass(250)
    expect(edits(note).at(-1)!.removedOnly).toBe(true)
    // What the second part did is not known.
    brokenRecorder()
    await say(note, page, erase(0, 2))
    await pass(250)
    expect(edits(note).at(-1)!.removedOnly).toBeUndefined()
  })

  it("says it of no undo, even one that only takes out", async () => {
    const { note, page } = await fresh()
    await say(note, page, (doc) => addParagraph(doc, "second", "another line"))
    await pass(6 * MINUTE)
    await undone(note, edits(note).at(-1)!.id)
    await pass(250)
    const undo = note.changes(yes, FROM_THE_START)!.find((change) => change.kind === "undo")
    expect(undo).toBeDefined()
    expect(undo!.removedOnly).toBeUndefined()
  })

  it("tells what is no line among a change's blocks, of what is gone as of what stands", async () => {
    const { id, note, page } = await fresh()
    const remove = (doc: Y.Doc, parent: string, ...ids: string[]) => doc.transact(() => {
      for (const one of ids) blocks(doc).delete(one)
      const list = children(doc, parent)
      list.delete(list.toArray().indexOf(ids[0]!), 1)
    })
    const card = (name: string, words: string) => (doc: Y.Doc) => doc.transact(() => {
      addBlock(doc, name, "affine:note", "page", { "prop:displayMode": "edgeless" })
      addBlock(doc, `${name}-line`, "affine:paragraph", name, { "prop:text": new Y.Text(words) })
    })
    const step = async (edit: (doc: Y.Doc) => void): Promise<string[] | undefined> => {
      await pass(6 * MINUTE)
      await say(note, page, edit)
      await pass(250)
      const { things } = edits(note).at(-1)!
      return things && [...things].sort()
    }
    // Still being typed, and then over.
    expect(await step((doc) => void addBlock(doc, "frame", "affine:frame", "surface"))).toEqual(["frame"])
    expect(await step((doc) => remove(doc, "surface", "frame"))).toEqual(["frame"])
    expect(await step((doc) => void addBlock(doc, "shot", "affine:image", "surface"))).toEqual(["shot"])
    expect(await step((doc) => blocks(doc).get("shot")!.set("prop:xywh", "[1,1,2,2]"))).toEqual(["shot"])
    expect(await step((doc) => remove(doc, "surface", "shot"))).toEqual(["shot"])
    // The same kind of block in the page's own text is a line.
    expect(await step((doc) => void addBlock(doc, "inside", "affine:image", "note"))).toEqual([])
    expect(await step((doc) => remove(doc, "note", "inside"))).toEqual([])
    expect(await step((doc) => void addParagraph(doc, "second", ""))).toEqual([])
    expect(await step((doc) => remove(doc, "note", "second"))).toEqual([])
    expect(await step(card("empty", ""))).toEqual(["empty", "empty-line"])
    expect(await step((doc) => remove(doc, "page", "empty", "empty-line"))).toEqual(["empty", "empty-line"])
    expect(await step(card("full", "on a card"))).toEqual(["full"])
    // The editor makes a card, and only then puts it on the canvas alone: the change says it once it is over.
    await pass(6 * MINUTE)
    await say(note, page, (doc) => doc.transact(() => {
      addBlock(doc, "late", "affine:note", "page", { "prop:displayMode": "both" })
      addBlock(doc, "late-line", "affine:paragraph", "late", { "prop:text": new Y.Text() })
    }), (doc) => blocks(doc).get("late")!.set("prop:displayMode", "edgeless"))
    await pass(6 * MINUTE)
    expect(edits(note).at(-1)).toMatchObject({ things: expect.arrayContaining(["late", "late-line"]), endedAt: expect.any(String) })
    // A line emptied on a card that stays is a line still.
    expect(await step((doc) => textOf(doc, "full-line").delete(0, 9))).toEqual([])
    expect(await step((doc) => textOf(doc, "full-line").insert(0, "on a card"))).toEqual([])
    expect(await step((doc) => remove(doc, "page", "full", "full-line"))).toEqual(["full"])
    expect(await step((doc) => void elements(doc).set("round", new Y.Map<unknown>([["type", "shape"], ["xywh", "[0,0,1,1]"]])))).toEqual(["surface"])
    await pass(6 * MINUTE)
    const told = edits(note).map((change) => change.things && [...change.things].sort())
    expect(edits(note).at(-1)!.endedAt).not.toBeNull()
    expect(told.slice(0, 2)).toEqual([["frame"], ["frame"]])
    // Each of these is a block of the change, and none is listed as anything else.
    for (const change of edits(note)) expect(change.blocks).toEqual(expect.arrayContaining(change.things!))
    for (const change of edits(note)) expect(change.blocks.every((block) => typeof block === "string")).toBe(true)
    // One recorded before they were told apart says nothing of it, which is not that all its blocks are lines.
    db.prepare("UPDATE human_note_changes SET blocks = ? WHERE note_id = ?").run(JSON.stringify(["frame"]), id)
    expect(edits(note).map((change) => [change.blocks, change.things])).toEqual(told.map(() => [["frame"], undefined]))
  })

  it("takes back, of a line on a card that gets words, that it was no line", async () => {
    const { note, page } = await fresh()
    const last = () => edits(note).at(-1)!
    const things = () => [...last().things!].sort()
    // As the editor has it: a card with its empty line, then typed into, with Enter between.
    await say(note, page, (doc) => doc.transact(() => {
      addBlock(doc, "card", "affine:note", "page", { "prop:displayMode": "edgeless" })
      addParagraph(doc, "one", "", "card")
    }))
    await pass(250)
    expect(things()).toEqual(["card", "one"])
    await say(note, page, (doc) => void textOf(doc, "one").insert(0, "first"), (doc) => addParagraph(doc, "two", "", "card"))
    await pass(250)
    // The second line is empty, but its card came before it.
    expect(things()).toEqual(["card"])
    await say(note, page, (doc) => void textOf(doc, "two").insert(0, "second"))
    await pass(6 * MINUTE)
    expect(last().endedAt).not.toBeNull()
    expect(last().blocks).toEqual(expect.arrayContaining(["card", "one", "two"]))
    expect(things()).toEqual(["card"])
    // Lines that come and go on a card that stays are lines, empty ones too.
    await say(note, page, (doc) => addParagraph(doc, "blank", "", "card"))
    await pass(250)
    expect(things()).toEqual([])
    await pass(6 * MINUTE)
    await say(note, page, (doc) => doc.transact(() => {
      blocks(doc).delete("blank")
      const list = children(doc, "card")
      list.delete(list.toArray().indexOf("blank"), 1)
    }))
    await pass(6 * MINUTE)
    expect(last().blocks).toContain("blank")
    expect(things()).toEqual([])
    // Words typed and rubbed out again, in the change that made the card: its line came empty with it.
    await say(note, page, (doc) => doc.transact(() => {
      addBlock(doc, "other", "affine:note", "page", { "prop:displayMode": "edgeless" })
      addParagraph(doc, "rubbed", "", "other")
    }), (doc) => void textOf(doc, "rubbed").insert(0, "no"), (doc) => textOf(doc, "rubbed").delete(0, 2))
    await pass(6 * MINUTE)
    expect(things()).toEqual(["other", "rubbed"])
  })

  it("says of an edit that all it did was take out, and of no other", async () => {
    const { id, note, page } = await fresh()
    const shape = () => new Y.Map<unknown>([["type", "shape"], ["xywh", "[0,0,1,1]"]])
    const edit: Array<[boolean, (doc: Y.Doc) => void]> = [
      [false, type("hello brave new world")],
      [true, erase(5, 6)],
      [false, (doc) => textOf(doc, "first").format(0, 5, { bold: true })],
      [false, (doc) => addParagraph(doc, "second", "another line")],
      [true, (doc) => doc.transact(() => {
        blocks(doc).delete("second")
        children(doc, "note").delete(1, 1)
      })],
      // What holds no text is taken out all the same: a divider, a picture, a shape, a table's row.
      [false, (doc) => void addBlock(doc, "line", "affine:divider", "note")],
      [true, (doc) => doc.transact(() => {
        blocks(doc).delete("line")
        children(doc, "note").delete(1, 1)
      })],
      [false, (doc) => void addBlock(doc, "shot", "affine:image", "note", { "prop:sourceId": "a-picture" })],
      [true, (doc) => doc.transact(() => {
        blocks(doc).delete("shot")
        children(doc, "note").delete(1, 1)
      })],
      [false, (doc) => void elements(doc).set("round", shape())],
      [true, (doc) => void elements(doc).delete("round")],
      [false, (doc) => void addBlock(doc, "grid", "affine:table", "note", { "prop:rows.a.order": "a0", "prop:columns.c.order": "a0" })],
      [true, (doc) => blocks(doc).get("grid")!.delete("prop:rows.a.order")],
      [false, (doc) => doc.transact(() => {
        textOf(doc, "first").delete(0, 2)
        textOf(doc, "first").insert(0, "and typed")
      })],
      // Taking out beside something that puts in nothing new to read: a box ticked, words made bold, a block moved.
      [false, (doc) => void addBlock(doc, "box", "affine:list", "note", { "prop:checked": false })],
      [false, (doc) => doc.transact(() => {
        textOf(doc, "first").delete(0, 1)
        blocks(doc).get("box")!.set("prop:checked", true)
      })],
      [false, (doc) => doc.transact(() => {
        textOf(doc, "first").delete(0, 1)
        textOf(doc, "first").format(0, 3, { italic: true })
      })],
      [false, (doc) => doc.transact(() => {
        textOf(doc, "first").delete(0, 1)
        const under = children(doc, "note")
        under.delete(under.toArray().indexOf("box"), 1)
        under.insert(0, ["box"])
      })],
    ]
    for (const [, one] of edit) {
      await say(note, page, one)
      await pass(6 * MINUTE)
    }
    expect(edits(note).map((change) => change.removedOnly ?? false)).toEqual(edit.map(([only]) => only))
    // Kept beside the change as it is made, so that listing unpacks no record.
    db.prepare("UPDATE human_note_records SET record = x'ff', trace = x'ff' WHERE note_id = ?").run(id)
    expect(edits(note).map((change) => change.removedOnly ?? false)).toEqual(edit.map(([only]) => only))
  })
})

describe("taking a change back", () => {
  it("gives the note back exactly, keeps what others typed since, and can itself be taken back", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("kept "))
    await mine.leave()
    joined(note, page)
    await say(note, page, type("mistake "), erase(0, 2))
    const [, change] = edits(note)
    await note.write(AGENT, writing((doc) => ({ result: type("theirs")(doc) })), yes)

    // Still open: taking it back ends it first.
    const answer = await undone(note, change.id)
    expect(await words(note)).toBe("kept theirs")
    expect(edits(note).find((one) => one.id === change.id)?.undoneBy).toBe(answer.changeId)

    await undone(note, answer.changeId!)
    expect(await words(note)).toBe("pt mistake theirs")
  })

  it("is refused to whoever may no longer, and unknown to a reader who came after it", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("words"))
    const [change] = edits(note)
    expect(note.changes(() => false, FROM_THE_START)).toBeUndefined()
    expect(await note.undo(change.id, PERSON, () => false, FROM_THE_START)).toEqual({ refused: "denied" })
    expect(await words(note)).toBe("words")
    expect(await note.undo(change.id, PERSON, yes, "9999")).toBeUndefined()
    expect(await note.undo("nothing", PERSON, yes, FROM_THE_START)).toBeUndefined()
  })

  it("is not offered for a change part of which could not be recorded, which keeps the note as it was before", async () => {
    const { id, note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("one "))
    const held = note.versions(yes, FROM_THE_START)!.length
    brokenRecorder()
    await say(note, page, type("two "), type("three "))

    const [lost] = edits(note)
    expect(edits(note)).toHaveLength(1)
    expect(lost).toMatchObject({ undoable: false, endedAt: null, version: expect.any(String) })
    expect(note.versions(yes, FROM_THE_START)!.length).toBe(held + 1)
    expect(await note.undo(lost.id, PERSON, yes, FROM_THE_START)).toBeUndefined()
    // Ending it does not make a record of the part there is.
    expect(edits(note)[0]).toMatchObject({ endedAt: expect.any(String), undoable: false })
    // What the first update left, and one mark of what is missing however many updates that is.
    expect(recordsOf(lost.id)).toBe(2)
    expect(await words(note)).toBe("one two three ")

    await say(note, page, type("four"))
    const next = edits(note)[1]
    expect(next).toMatchObject({ undoable: true, version: null })
    await undone(note, next.id)
    expect(await words(note)).toBe("one two three ")

    await note.restore(lost.version!, PERSON, yes, FROM_THE_START)
    expect(await words(note)).toBe("one ")
    expect(db.prepare("SELECT count(*) FROM human_note_versions WHERE note_id = ? AND parts IS NOT NULL").pluck().get(id)).toBe(1)
  })

  it("is refused where a record made since is missing, with the version kept before that", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("mine "))
    await mine.leave()
    const theirs = await Page.open(note, OTHER)
    const other = joined(note, theirs)
    brokenRecorder()
    await say(note, theirs, type("lost "))
    joined(note, page)
    await say(note, page, type("during "))
    // Theirs is still being typed, and what they type now is missing too: it is after the start of the change here.
    await say(note, theirs, type("still"))
    const [first, lost, during] = edits(note)
    await other.leave()

    const refused = { refused: "unrecorded", version: lost.version }
    expect(await note.undo(first.id, PERSON, yes, FROM_THE_START)).toEqual(refused)
    expect(await note.undo(during.id, PERSON, yes, FROM_THE_START)).toEqual(refused)
    // A reader who came later is told of no version from before they did.
    expect(note.changes(yes, "9999")).toEqual([])
    // The two typed at once, so either may stand first.
    const held = await words(note)
    expect(held).toContain("during ")
    expect(held).toContain("still")

    await pass(10)
    await note.write(AGENT, writing((doc) => ({ result: type(" after")(doc) })), yes)
    await undone(note, edits(note).at(-1)!.id)
    expect(await words(note)).toBe(held)
  })

  it("is not offered for a save by code that could not be recorded, nor is anything before it", async () => {
    const { note } = await fresh()
    await note.write(AGENT, writing((doc) => ({ result: type("first ")(doc) })), yes)
    await pass(10)
    brokenRecorder()
    await note.write(AGENT, writing((doc) => ({ result: type("second")(doc) })), yes)
    const [first, lost] = edits(note)
    expect(lost).toMatchObject({ undoable: false, version: expect.any(String) })
    expect(await note.undo(first.id, PERSON, yes, FROM_THE_START)).toEqual({ refused: "unrecorded", version: lost.version })
    await note.restore(lost.version!, PERSON, yes, FROM_THE_START)
    expect(await words(note)).toBe("first ")
  })

  it("takes back words somebody else moved on while they were still being typed", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("hello world"))
    const theirs = await Page.open(note, OTHER)
    const other = joined(note, theirs)
    await say(note, theirs, (doc) => doc.transact(() => {
      addParagraph(doc, "second", " world")
      textOf(doc, "first").delete(5, 6)
    }))
    await other.leave()
    await say(note, page, type("!"))
    await mine.leave()

    await undone(note, edits(note)[0].id)
    const doc = await loaded(note)
    expect([...blocks(doc).keys()].map((block) => blocks(doc).get(block)!.get("prop:text")?.toString() ?? "").join("")).toBe("")
  })

  it("leaves nothing of a refused update", async () => {
    const { id, note, page } = await fresh()
    joined(note, page)
    const before = records(id)
    const [answer] = await page.send(note, (doc) => doc.transact(() => void addBlock(doc, "no id", "affine:paragraph", "note")))
    expect(answer).toEqual({ refused: "id" })
    await pass(250)
    expect(records(id)).toBe(before)
    expect(edits(note)).toEqual([])
  })

  it("still can, not exactly, after the helper was lost while it was being typed", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("first "), type("second"))
    await pass(250)
    helpers.at(-1)!.end("crash")
    await pass(0)
    await say(note, page, type(" after"))
    const [change, later] = edits(note)
    expect(change).toMatchObject({ endedAt: expect.any(String), undoable: true })
    expect(recordsOf(change.id)).toBe(2)
    expect(later.id).not.toBe(change.id)

    const answer = await undone(note, change.id)
    expect(answer.exact).toBe(false)
    expect(await words(note)).toBe(" after")
    await undone(note, answer.changeId!)
    expect(await words(note)).toBe("first second after")
  })

  it("is taken back as one where all it did was type, typos put right and all, after the helper was lost", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    let typed = ""
    for (let i = 0; i < 70; i++) {
      // Six keys, then the last one taken back.
      const typo = i % 7 === 6
      await say(note, page, typo ? erase(typed.length - 1, 1) : type("abcdef"[i % 7]))
      typed = typo ? typed.slice(0, -1) : typed + "abcdef"[i % 7]
    }
    await pass(250)
    const [change] = edits(note)
    expect(recordsOf(change.id)).toBe(70)
    helpers.at(-1)!.end("crash")
    await pass(0)

    const answer = await undone(note, change.id)
    expect(await words(note)).toBe("")
    expect(answer.left).toEqual([])
    expect(recordsOf(answer.changeId!)).toBe(1)
    await undone(note, answer.changeId!)
    expect(await words(note)).toBe(typed)
  })

  it.each([
    ["in a short note", 0, MOST_TOGETHER.records],
    // The more blocks there are to read for each, the fewer it may be.
    ["in a long note, which takes fewer", 1_000, Math.floor(MOST_TOGETHER.reads / 1_004)],
  ])("is refused as large, with a version to go to, where a stop left it as too much to take back, %s", async (_, more, most) => {
    const { note, page } = await fresh()
    await note.write(OTHER, writing((doc) => {
      for (let i = 0; i < more; i++) addParagraph(doc, `more${i}`, "")
      return { result: textOf(doc, "first").insert(0, "w".repeat(most)) }
    }), yes, "made")
    await pass(11 * MINUTE)
    await page.open(note)
    joined(note, page)
    // Records of a sort that is not put together.
    for (let i = 0; i <= most; i++) await say(note, page, i % 2 ? erase(0, 1) : type("k"))
    await pass(250)
    const before = await words(note)
    const [change] = edits(note).filter((one) => one.by === "user:1")
    helpers.at(-1)!.end("crash")
    await pass(0)

    const answer = await note.undo(change.id, PERSON, yes, FROM_THE_START)
    expect(answer).toEqual({ refused: "large", version: expect.any(String) })
    expect(await words(note)).toBe(before)
    await note.restore((answer as { version: string }).version, PERSON, yes, FROM_THE_START)
    expect(await words(note)).toBe("w".repeat(most))
  }, 120_000)

  it("takes out words typed and erased that another's restore brought back, after the helper was lost", async () => {
    const { note, page } = await fresh()
    const first = joined(note, page)
    await say(note, page, type("start "))
    await first.leave()
    await pass(11 * MINUTE)
    joined(note, page)
    for (const key of "abc") {
      await say(note, page, type(key))
      await pass(4 * MINUTE)
    }
    const theirs = await Page.open(note, OTHER)
    joined(note, theirs)
    await say(note, theirs, type("Z", 0))
    await pass(250)
    const held = note.versions(yes, FROM_THE_START)!.at(-1)!
    await page.open(note)
    await say(note, page, (doc) => textOf(doc, "first").delete(textOf(doc, "first").length - 1, 1))
    await note.restore(held.id, OTHER, yes, FROM_THE_START)
    expect(await words(note)).toBe("start abc")
    const change = edits(note).filter((one) => one.by === "user:1" && one.kind === "edit").at(-1)!
    helpers.at(-1)!.end("crash")
    await pass(0)

    await undone(note, change.id)
    expect(await words(note)).toBe("start ")
  })

  it("can be put again where an undo was accepted, though what it brought back makes the note longer", async () => {
    // Small enough that the note's blocks decide, with few of them.
    MOST_TOGETHER.reads = 200
    const { note, page } = await fresh()
    await note.write(OTHER, writing((doc) => {
      for (let i = 0; i < 20; i++) addParagraph(doc, `more${i}`, "w")
      return { result: 1 }
    }), yes, "made")
    await pass(11 * MINUTE)
    await page.open(note)
    joined(note, page)
    for (let i = 0; i < 15; i++) {
      await say(note, page, (doc) => doc.transact(() => {
        const list = children(doc, "note")
        list.delete(list.toArray().indexOf(`more${i}`), 1)
        blocks(doc).delete(`more${i}`)
      }))
    }
    await pass(250)
    const [change] = edits(note).filter((one) => one.by === "user:1")
    helpers.at(-1)!.end("crash")
    await pass(0)

    const answer = await undone(note, change.id)
    expect((await loaded(note)).getMap("blocks").size).toBeGreaterThan(20)
    await undone(note, answer.changeId!)
    expect((await loaded(note)).getMap("blocks").size).toBeLessThan(10)
  })

  /** A change a stop left as two records that are not put together: words typed, and words of before erased. */
  async function leftInTwo(): Promise<{ note: LiveNote; page: Page; id: string }> {
    const { note, page } = await fresh()
    await note.write(OTHER, writing((doc) => ({ result: textOf(doc, "first").insert(0, "old ") })), yes, "made")
    await pass(11 * MINUTE)
    await page.open(note)
    joined(note, page)
    for (const edit of [type("new"), erase(0, 1)]) await say(note, page, edit)
    await pass(250)
    const [change] = edits(note).filter((one) => one.by === "user:1")
    helpers.at(-1)!.end("crash")
    await pass(0)
    return { note, page, id: change.id }
  }

  it("gives up with the note untouched where it has had too long, and nothing half taken back", async () => {
    const { note, id } = await leftInTwo()
    MOST_TOGETHER.cpuMs = -1

    expect(await note.undo(id, PERSON, yes, FROM_THE_START)).toMatchObject({ refused: "large" })
    expect(await words(note)).toBe("ld new")
    expect(edits(note).filter((one) => one.kind === "undo")).toEqual([])
    // The same helper goes on, and takes it back whole when it has the time.
    const helper = helpers.length
    MOST_TOGETHER.cpuMs = LIMITS.cpuMs
    await undone(note, id)
    expect(await words(note)).toBe("old ")
    expect(helpers).toHaveLength(helper)
  })

  it("has a version to go back to where taking back what a stop left cannot itself be taken back", async () => {
    const { note, id } = await leftInTwo()
    const answer = await undone(note, id)
    expect(await words(note)).toBe("old ")
    MOST_TOGETHER.cpuMs = -1
    await pass(1_000)

    const again =await note.undo(answer.changeId!, PERSON, yes, FROM_THE_START)
    expect(again).toEqual({ refused: "large", version: expect.any(String) })
    await note.restore((again as { version: string }).version, PERSON, yes, FROM_THE_START)
    expect(await words(note)).toBe("ld new")
  })

  it("keeps one version however often it is asked to take back what is refused", async () => {
    const { note, id } = await leftInTwo()
    MOST_TOGETHER.cpuMs = -1
    const versions = () => note.versions(yes, FROM_THE_START)!.length
    const held = versions()
    for (let press = 0; press < 3; press++) {
      await pass(1_000)
      expect(await note.undo(id, PERSON, yes, FROM_THE_START)).toMatchObject({ refused: "large" })
      expect(versions()).toBe(held + 1)
    }
  })

  it("is refused as large where it takes more than the helper has", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("words"))
    const [change] = edits(note)
    faults.dies = (message) => (message.kind === "undo" ? { how: "cpu" } : undefined)
    const answer = await note.undo(change.id, PERSON, yes, FROM_THE_START)
    expect(answer).toEqual({ refused: "large", version: expect.any(String) })
    faults.dies = undefined
    expect(await words(note)).toBe("words")
  })

  it("is refused where the recorder gives up on the taking back, with the note untouched and a version to go to", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("words"))
    const [change] = edits(note)
    brokenRecorder()
    const answer = await note.undo(change.id, PERSON, yes, FROM_THE_START) as { refused: string; version: string }
    expect(answer).toEqual({ refused: "large", version: expect.any(String) })
    expect(await words(note)).toBe("words")
    expect(edits(note)).toEqual([expect.objectContaining({ id: change.id, undoneBy: null })])
    await note.restore(answer.version, PERSON, yes, FROM_THE_START)
    expect(await words(note)).toBe("")
  })

  it("is not offered for a record of a shape this gateway does not know, and the note loads all the same", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("from a newer gateway"))
    await mine.leave()
    const [change] = edits(note)
    db.prepare("UPDATE human_note_records SET record = x'09', trace = x'09' WHERE change_id = ?").run(change.id)
    helpers.at(-1)!.end("crash")
    expect(edits(note)).toEqual([expect.objectContaining({ id: change.id, undoable: false })])
    expect(await words(note)).toBe("from a newer gateway")
    expect(await note.undo(change.id, PERSON, yes, FROM_THE_START)).toBeUndefined()
  })

  it("never lists or takes back the gateway's own repairs", async () => {
    const { id, note, page } = await fresh()
    joined(note, page)
    await say(note, page, (doc) => children(doc, "note").push(["gone"]))
    await pass(2_500)
    expect(db.prepare("SELECT count(*) FROM human_note_changes WHERE note_id = ? AND kind = 'repair'").pluck().get(id)).toBe(1)
    expect(edits(note).map((change) => change.kind)).toEqual(["edit"])
  })
})

describe("records taken back together", () => {
  const record = (did: Partial<Step>, more: Partial<ChangeRecord> = {}): ChangeRecord => ({
    version: 1,
    steps: [{ oneAction: true, removed: [], added: [], moves: [], values: [], cuts: [], puts: [], elements: [], marks: [], ...did }],
    copies: [], replaced: [], returned: { ids: [], was: [] }, ...more,
  })
  const put = (from: number, length = 1): ChangeRecord => record({ puts: [[1, from, length]] })
  const cut = (from: number, letters = "x"): ChangeRecord =>
    record({ cuts: [{ path: ["a", "prop:text"], kind: "text", runs: [[1, from, letters]] }] })
  /** What each one given back put in, the newest first, as they are given. */
  const puts = (...records: ChangeRecord[]) => together(records).map((one) => one.steps.flatMap((step) => step.puts))
  /** And how much: a step for each record that did not only type, and one for neighbours that did. */
  const steps = (...records: ChangeRecord[]) => together(records).map((one) => one.steps.length)

  it("are the neighbours that only put in, or only took out, in the order they were made", () => {
    // What was only typed is one step, looked up in its text once.
    expect(steps(put(2), put(1), put(0))).toEqual([1])
    expect(puts(put(2), put(1), put(0))).toEqual([[[1, 0, 3]]])
    expect(steps(cut(91), cut(90))).toEqual([2])
    expect(steps(put(3), cut(91), cut(90), put(1), put(0))).toEqual([1, 2, 1])
    expect(puts(put(9), put(0))).toEqual([[[1, 0, 1], [1, 9, 1]]])
  })

  it("leave out what was typed and erased again among them", () => {
    expect(puts(put(5), cut(2), put(0, 3))).toEqual([[[1, 0, 2], [1, 5, 1]]])
    expect(puts(cut(1), put(0, 3))).toEqual([[[1, 0, 1], [1, 2, 1]]])
    // With nothing left of what was typed there is nothing to take back.
    expect(puts(cut(0), cut(1), put(0, 2))).toEqual([])
    // Only what these typed: a character from before, alone or with one of theirs, is taken back as any other.
    expect(steps(cut(9), put(0, 3))).toEqual([1, 1])
    expect(steps(cut(2, "xx"), put(0, 3))).toEqual([1, 1])
  })

  it("leave in what a block was added with, though it is erased again", () => {
    const added = record({
      added: [{ id: "b", snap: { kind: "map", entries: [["prop:text", { kind: "text", runs: [[1, 0, "ab"]] }]] } }],
      puts: [[1, 0, 2]],
    } as unknown as Partial<Step>)
    expect(steps(cut(1), added)).toEqual([1, 1])
  })

  it("keep what was typed and erased where a copy was taken of it, by the change or by another", () => {
    const copy = record({}, { copies: [[1, 1, 2, 0, 1]] })
    const carried = record({}, { carried: [[1, 1, 2, 0, 1]] })
    for (const other of [copy, carried]) {
      expect(together([cut(1), put(0, 3)], [other]).map((one) => one.steps.length)).toEqual([1, 1])
    }
  })

  it("leave what others did unread for a change of one record", () => {
    const unread = { get copies(): never { throw new Error("read") } }
    expect(together([put(1)], [unread])).toEqual([put(1)])
  })

  it("are not those that did anything else, or more than one thing", () => {
    const some = [{}] as never
    const did = (["removed", "moves", "values", "marks"] as const).map((key) => record({ puts: [[1, 9, 1]], [key]: some }))
    const said = ([
      { copies: [[1, 0, 1, 9, 1]] }, { replaced: [["a", "b"]] }, { returned: { ids: [], was: [[1, 0, 1]] } },
      { gone: some }, { carried: [[1, 0, 1, 9, 1]] }, { stated: true },
    ] as Partial<ChangeRecord>[]).map((more) => record({ puts: [[1, 9, 1]] }, more))
    const both = record({ puts: [[1, 9, 1]], cuts: cut(90).steps[0].cuts })
    for (const other of [...did, ...said, both]) expect(steps(put(1), other, other, put(0))).toEqual([1, 1, 1, 1])
  })

  it("read of the records made before only those that say words were copied, by the change or after it", () => {
    const nothing = record({ puts: [[1, 0, 1]] })
    const copied = record({}, { copies: [[1, 0, 1, 9, 1]] })
    const carried = record({}, { carried: [[1, 0, 1, 9, 1]] })
    expect(thatCopied([nothing, copied, nothing, carried])).toEqual([copied, carried])
  })

  it("are no more than can be taken back at once", () => {
    expect(puts(put(3_000, 1_500), put(1_500, 1_500), put(0, 500))).toEqual([[[1, 3_000, 1_500]], [[1, 0, 500], [1, 1_500, 1_500]]])
    const many = Array.from({ length: 501 }, (_, i) => cut(i))
    expect(steps(...many)).toEqual([1, 500])
    // It is the characters taken out that count, not how many times.
    expect(steps(cut(300, "x".repeat(300)), cut(0, "x".repeat(300)))).toEqual([1, 1])
  })
})

describe("versions", () => {
  it("keeps one before the first change of a sitting, and restoring it is a change that can be taken back", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("morning "))
    await mine.leave()
    await pass(11 * MINUTE)
    joined(note, page)
    await say(note, page, type("evening"))
    const versions = note.versions(yes, FROM_THE_START)!
    const version = versions.at(-1)!

    const answer = await note.restore(version.id, PERSON, yes, FROM_THE_START) as Undid
    expect(await words(note)).toBe("morning ")
    expect(edits(note).at(-1)).toMatchObject({ id: answer.changeId, kind: "restore", undoable: true })
    // What was there is a version too.
    expect(note.versions(yes, FROM_THE_START)!.length).toBe(versions.length + 1)

    await undone(note, answer.changeId!)
    expect(await words(note)).toBe("morning evening")
  })

  it("points a restore that could not be recorded at the version it kept of what was there, and keeps no other", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("morning "))
    await mine.leave()
    await pass(11 * MINUTE)
    joined(note, page)
    await say(note, page, type("evening"))
    const versions = note.versions(yes, FROM_THE_START)!
    brokenRecorder()

    await note.restore(versions.at(-1)!.id, PERSON, yes, FROM_THE_START)

    const after = note.versions(yes, FROM_THE_START)!
    expect(after).toHaveLength(versions.length + 1)
    expect(edits(note).at(-1)).toMatchObject({ kind: "restore", undoable: false, version: after.at(-1)!.id })
  })

  it("names the agent, and not its chat, as the last to change a note it restored", async () => {
    const { id, note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("morning "))
    await mine.leave()
    await pass(11 * MINUTE)
    joined(note, page)
    await say(note, page, type("evening"))
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!

    await note.restore(version.id, AGENT, yes, FROM_THE_START)

    expect(db.prepare("SELECT updated_by FROM human_notes WHERE id = ?").pluck().get(id)).toBe("scribe")
  })

  it("does not restore one from before the reader came, or for whoever may no longer", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("words"))
    const [version] = note.versions(yes, FROM_THE_START)!
    expect(note.versions(yes, "9999")).toEqual([])
    expect(await note.restore(version.id, PERSON, yes, "9999")).toBeUndefined()
    expect(await note.restore(version.id, PERSON, () => false, FROM_THE_START)).toEqual({ refused: "denied" })
    expect(await words(note)).toBe("words")
  })

  it("puts one in place of a note that cannot be opened, and keeps what was there aside", async () => {
    const { id, note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("good"))
    await mine.leave()
    await pass(11 * MINUTE)
    joined(note, page)
    await say(note, page, type(" bad"))
    await pass(250)
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!
    helpers.at(-1)!.end("crash")
    faults.dies = (message) => (message.kind === "load" ? { how: "slow" } : undefined)
    for (let i = 0; i < 3; i++) await note.stateVector(PERSON)
    expect(await note.stateVector(PERSON)).toEqual({ refused: "closed" })
    expect(note.document).toBe(0)
    faults.dies = undefined

    const answer = await note.restore(version.id, PERSON, yes, FROM_THE_START) as Undid
    expect(note.document).toBe(1)
    expect(await words(note)).toBe("good")
    expect(edits(note).at(-1)).toMatchObject({ id: answer.changeId, kind: "restore", undoable: false })
    // Nothing of what was there can be read, so nothing from before this is taken back.
    expect(await note.undo(edits(note)[0].id, PERSON, yes, FROM_THE_START)).toEqual({ refused: "unrecorded", version: null })
    const aside = db.prepare("SELECT data FROM human_note_replaced WHERE note_id = ? ORDER BY part").pluck().all(id) as Buffer[]
    const replaced = new Y.Doc()
    for (const part of aside) Y.applyUpdate(replaced, part)
    expect(textOf(replaced, "first").toString()).toBe("good bad")
  })
})

describe("looking at a version", () => {
  /** A note with words, and a version of them. */
  async function kept(): Promise<{ note: LiveNote; version: string }> {
    const { note, page } = await fresh()
    await say(note, page, type("kept words"))
    await pass(11 * MINUTE)
    await page.open(note)
    await say(note, page, type(" and more"))
    await pass(250)
    return { note, version: note.versions(yes, FROM_THE_START)!.at(-1)!.id }
  }
  const look = (note: LiveNote, version: string) => note.look(version, OTHER, yes, FROM_THE_START)
  const drawings = (): { count: number } => {
    const seen = { count: 0 }
    faults.sees = (message) => void (message.kind === "draw" && seen.count++)
    return seen
  }

  it("draws those asked at once one at a time, and stops at what one person may have of the helper", async () => {
    const { note, version } = await kept()
    const seen = drawings()
    faults.takes = (message) => (message.kind === "draw" ? GUARD.budgetMs / 2 + 1 : undefined)
    const answers = await Promise.all(Array.from({ length: 5 }, () => look(note, version)))
    expect(answers.map((answer) => (answer!.markdown === null ? answer!.problem : answer!.markdown)))
      .toEqual(["kept words", "kept words", "spent", "spent", "spent"])
    expect(seen.count).toBe(2)
  })

  it("never closes the note, however the helper ends at it and whatever ends it besides", async () => {
    const { note, version } = await kept()
    faults.dies = (message) => (message.kind === "draw" ? { how: "cpu" } : undefined)
    expect(await look(note, version)).toMatchObject({ markdown: null, problem: "unreadable" })
    // Two loads short of what closes a note.
    helpers.at(-1)!.end("crash")
    let loads = 0
    faults.dies = (message) => (message.kind === "load" && loads++ === 0 ? { how: "crash" } : undefined)
    await note.stateVector(PERSON)
    expect(await note.stateVector(PERSON)).toHaveProperty("stateVector")
  })

  it("counts the restart against whoever looked, who is turned away once their time is spent", async () => {
    const { note, version } = await kept()
    faults.dies = (message) => (message.kind === "draw" ? { how: "killed" } : undefined)
    for (let i = 0; i <= GUARD.budgetMs / GUARD.restartMs; i++) {
      expect(await look(note, version)).toMatchObject({ markdown: null, problem: "busy" })
    }
    expect(await look(note, version)).toMatchObject({ markdown: null, problem: "spent" })
  })

  it("says busy, and draws it the next time, where the helper was killed or ran out of patience", async () => {
    const { note, version } = await kept()
    for (const how of ["slow", "killed"] as const) {
      faults.dies = (message) => (message.kind === "draw" ? { how } : undefined)
      expect(await look(note, version)).toMatchObject({ markdown: null, problem: "busy" })
      faults.dies = undefined
      expect(await look(note, version)).toMatchObject({ markdown: "kept words" })
    }
  })

  it("draws it again where the helper ended at another's doing", async () => {
    const { note, version } = await kept()
    const other = await fresh()
    const seen = drawings()
    faults.lasts = (message) => (message.note === other.id ? 1_000 : undefined)
    const held = other.note.diff(PERSON, yes).catch(() => {})
    await pass(0)
    const looked = look(note, version)
    await pass(0)
    faults.lasts = undefined
    helpers.at(-1)!.end("crash")
    expect(await looked).toMatchObject({ markdown: "kept words" })
    await pass(1_000)
    await held
    // The helper that ended never took it.
    expect(seen.count).toBe(1)
  })

  it("mends in what it draws a tree that was kept broken", async () => {
    const { note, version } = await kept()
    const doc = new Y.Doc()
    writeStart(doc)
    addParagraph(doc, "twice", "listed twice")
    children(doc, "note").push(["twice"])
    db.prepare("UPDATE human_note_versions SET state = ?, parts = NULL WHERE id = ?")
      .run(compress(Y.encodeStateAsUpdate(doc)), version)
    expect(await look(note, version)).toMatchObject({ markdown: "listed twice" })
  })

  it("says what of a version its text leaves out, wherever in the note that is", () => {
    const of = (put: (doc: Y.Doc) => void): [boolean, boolean] => {
      const doc = new Y.Doc()
      writeStart(doc)
      put(doc)
      const { canvas, omitted } = drawnVersion(doc, "n")
      return [canvas, omitted]
    }
    const onCanvas = (flavour: string, props: Record<string, unknown> = {}) => (doc: Y.Doc) => void addBlock(doc, "put", flavour, "surface", props)
    const card = (inside: string) => (doc: Y.Doc) => {
      addBlock(doc, "card", "affine:note", "page", { "prop:displayMode": "edgeless" })
      addBlock(doc, "put", inside, "card", { "prop:text": new Y.Text("on a card") })
    }
    expect({
      nothing: of(() => {}),
      element: of((doc) => void elements(doc).set("shape", new Y.Map<unknown>([["type", "shape"], ["xywh", "[0,0,1,1]"]]))),
      frame: of(onCanvas("affine:frame", { "prop:title": new Y.Text("A frame") })),
      app: of(onCanvas("affine:embed-app", { "prop:app": "meal-prep" })),
      picture: of(onCanvas("affine:image", { "prop:sourceId": "a-picture" })),
      bookmark: of(onCanvas("affine:bookmark")),
      nested: of((doc) => void addBlock(doc, "put", "affine:bookmark", "first")),
      onCard: of(card("affine:paragraph")),
      oddOnCard: of(card("affine:bookmark")),
    }).toEqual({
      nothing: [false, false], element: [true, false], frame: [true, false], app: [true, false], picture: [true, true],
      bookmark: [true, true], nested: [false, true], onCard: [true, false], oddOnCard: [true, true],
    })
  })
})

describe("a version that ends the helper as it is made ready for a closed note", () => {
  it.each(["killed", "slow"] as const)("is counted against who restores it, where the helper is %s", async (how) => {
    const { note, page } = await fresh()
    joined(note, page)
    await pass(11 * MINUTE)
    await say(note, page, type("good"))
    await pass(250)
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!
    await close(note)
    // A connection of theirs to another note, which they are turned away from once it counts for enough.
    const stopped: string[] = []
    ;(await fresh()).note.listen({ stopped: (why) => stopped.push(why) }, PERSON)
    const started = helpers.length
    faults.dies = (message) => (message.kind === "clean" ? { how } : undefined)
    const answers: unknown[] = []
    for (let i = 0; i < 6; i++) answers.push(await note.restore(version.id, PERSON, yes, FROM_THE_START))
    faults.dies = undefined
    expect(answers).toEqual([{ refused: "busy" }, ...Array(5).fill({ refused: "spent" })])
    expect(stopped).toEqual(["spent"])
    expect(helpers.length - started).toBeLessThan(3)
    // Somebody else may still try, and the note is not lost to all.
    await expect(note.restore(version.id, OTHER, yes, FROM_THE_START)).resolves.toMatchObject({ exact: true })
  })
})

/** Everything somebody given access can ask for, as text: the document, versions, changes, late words. */
async function everything(note: LiveNote, since: string): Promise<string> {
  const answer = await note.diff(OTHER, yes)
  if ("refused" in answer) throw new Error(answer.refused)
  const versions = note.versions(yes, since)!.map(({ id }) =>
    inflateRawSync(db.prepare("SELECT state FROM human_note_versions WHERE id = ?").pluck().get(id) as Buffer).toString("latin1"))
  return [
    Buffer.from(answer.update).toString("latin1"), ...versions, JSON.stringify(note.changes(yes, since)),
    JSON.stringify(note.unplaced(OTHER, yes, FROM_THE_START)),
  ].join()
}

describe("giving somebody access", () => {
  async function written() {
    const world = await fresh()
    const mine = joined(world.note, world.page)
    await say(world.note, world.page, type("public SECRETWORD and a link here"))
    await say(world.note, world.page, (doc) => textOf(doc, "first").format(29, 4, { link: "http://SECRETLINK" }))
    await say(world.note, world.page, (doc) => textOf(doc, "first").format(29, 4, { link: "http://other" }))
    await say(world.note, world.page, erase(7, 11))
    await say(world.note, world.page, (doc) => doc.transact(() => {
      addBlock(doc, "second", "affine:paragraph", "note", { "prop:text": new Y.Text("SECRETBLOCK") })
    }))
    await say(world.note, world.page, (doc) => doc.transact(() => {
      blocks(doc).delete("second")
      children(doc, "note").delete(1, 1)
    }))
    return { ...world, mine }
  }

  it("hands a new reader nothing that was removed before", async () => {
    const { note, page } = await written()
    const open = edits(note)[0]
    let since = ""
    expect(await note.cut(PERSON, (given) => void (since = given))).toEqual({ since })
    expect(since > open.startedAt).toBe(true)
    expect(edits(note)[0].endedAt).not.toBeNull()
    expect(edits(note, since)).toEqual([])
    expect(note.versions(yes, since)).toEqual([{ id: expect.any(String), at: since }])

    const seen = await everything(note, since)
    expect(seen).toContain("public")
    expect(seen).not.toMatch(/SECRET/)
    expect(await note.undo(open.id, OTHER, yes, since)).toBeUndefined()

    // The control: a document that keeps what is deleted holds all of it, so the search would find it.
    const kept = new Y.Doc({ gc: false })
    Y.applyUpdate(kept, Y.encodeStateAsUpdate(page.doc))
    const unclean = new Y.Doc({ gc: false })
    textOf(page.doc, "first").insert(0, "SECRETWORD")
    Y.applyUpdate(unclean, Y.encodeStateAsUpdate(page.doc))
    textOf(unclean, "first").delete(0, 10)
    expect(Buffer.from(Y.encodeStateAsUpdate(unclean)).toString("latin1")).toContain("SECRETWORD")
  })

  it("has a version kept of the stored bytes show nothing that was removed before either", async () => {
    const { note, page } = await written()
    let since = ""
    await note.cut(PERSON, (given) => void (since = given))
    await pass(10)
    joined(note, page)
    brokenRecorder()
    await say(note, page, type(" later"))
    const { version } = edits(note, since)[0]
    const row = db.prepare("SELECT state, parts FROM human_note_versions WHERE id = ?").get(version) as
      { state: Buffer; parts: string }
    // What is given of it is the document it makes, which the helper reads it into.
    const read = new Y.Doc()
    for (const part of partsOf(row.state, JSON.parse(row.parts) as number[])) Y.applyUpdate(read, part)
    expect(Buffer.from(Y.encodeStateAsUpdate(read)).toString("latin1")).not.toMatch(/SECRET/)
    await note.restore(version!, OTHER, yes, since)
    expect(Buffer.from(((await note.diff(OTHER, yes)) as { update: Uint8Array }).update).toString("latin1")).not.toMatch(/SECRET/)
  })

  it("shows the new reader what changes afterwards", async () => {
    const { note, page } = await written()
    let since = ""
    await note.cut(PERSON, (given) => void (since = given))
    await pass(10)
    await say(note, page, type(" later"))
    expect(edits(note, since)).toHaveLength(1)
  })

  it("is refused while the helper fails, and while the note cannot be opened, until it opens again", async () => {
    const { note } = await written()
    const give = vi.fn()
    faults.dies = (message) => (message.kind === "tidy" ? { how: "crash" } : undefined)
    expect(await note.cut(PERSON, give)).toEqual({ refused: "busy" })
    expect(give).not.toHaveBeenCalled()

    // Long enough that neither the deaths nor the time count any more.
    faults.dies = undefined
    await pass(11 * MINUTE)
    await close(note)
    expect(await note.cut(PERSON, give)).toEqual({ refused: "closed" })
    expect(give).not.toHaveBeenCalled()

    await pass(11 * MINUTE)
    expect(await note.cut(PERSON, give)).toEqual({ since: expect.any(String) })
    expect(give).toHaveBeenCalledOnce()
  })

  it("has nothing that marks nothing left for the new reader, cut as the note opens again or restored over", async () => {
    const { note, page } = await fresh()
    await hiddenLink(note, page)
    await pass(11 * MINUTE)
    await say(note, page, type("x"))
    // Kept before that change, with the marks in it.
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!
    await close(note)

    expect(await note.restore(version.id, PERSON, yes, FROM_THE_START)).toHaveProperty("changeId")
    expect(await sentTo(note)).not.toMatch(/SECRET/)
  })

  it("is later than every version, and every change, whatever the clock says", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("SECRET "))
    await pass(11 * MINUTE)
    await say(note, page, erase(0, 7))
    await pass(250)
    vi.setSystemTime(Date.now() - 60 * MINUTE)
    let since = ""
    await note.cut(PERSON, (given) => void (since = given))
    expect(note.versions(yes, since)).toEqual([{ id: expect.any(String), at: since }])
    expect(edits(note, since)).toEqual([])
  })

  it("has the note's words and list of files recorded up to this moment, not up to when they were last read", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("one "))
    // Within a second of the last, so taken with nothing of it read, and not written yet.
    await say(note, page, type("two"))

    expect(await note.recordFiles(PERSON)).toEqual({ recorded: true })
    expect(db.prepare("SELECT words_behind FROM human_notes WHERE id = ?").pluck().get(id)).toBe(0)
  })

  it.each([["cannot be opened", true], ["is open", false]])("has the canvas mark as the version put back has it, on a note that %s", async (_name, closed) => {
    const { id, note, page } = await fresh()
    const marked = () => db.prepare("SELECT has_canvas FROM human_notes WHERE id = ?").pluck().get(id)
    await say(note, page, (doc) => elements(doc).set("shape", new Y.Map<unknown>([["type", "shape"]])))
    await pass(11 * MINUTE)
    await say(note, page, (doc) => elements(doc).delete("shape"))
    await pass(5_000)
    expect(marked()).toBe(0)
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!
    if (closed) await close(note)

    expect(await note.restore(version.id, PERSON, yes, FROM_THE_START)).toHaveProperty("changeId")

    expect(marked()).toBe(1)
  })

  it("is later than a version kept while the last change was going on", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("SECRET "))
    for (let i = 0; i < 4; i++) {
      await pass(4 * MINUTE)
      await say(note, page, type("."))
    }
    await pass(250)
    const newest = note.versions(yes, FROM_THE_START)!.at(-1)!
    expect(newest.at > edits(note).at(-1)!.startedAt).toBe(true)
    vi.setSystemTime(Date.now() - 60 * MINUTE)
    let since = ""
    await note.cut(PERSON, (given) => void (since = given))
    expect(since > newest.at).toBe(true)
  })

  it("is given only with the note's list of files up to date", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("one "))
    // Within a second of the last, so nothing has been read of it for search or for the list.
    await say(note, page, type("two"))
    await pass(250)
    const behind = () => db.prepare("SELECT words_behind FROM human_notes WHERE id = ?").pluck().get(id)
    expect(behind()).toBe(1)
    let given: unknown
    await note.cut(PERSON, () => void (given = behind()))
    expect(given).toBe(0)
  })

  it("is given only once every change is over, one whose write failed the first time included", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("words"))
    await pass(250)
    await say(note, page, type(" more"))
    vi.spyOn(Unwritten.prototype, "write").mockImplementationOnce(() => {
      throw new Error("disk")
    })
    const open: (string | null)[] = []
    expect(await note.cut(PERSON, () => void open.push(...edits(note).map((change) => change.endedAt)))).toHaveProperty("since")
    expect(open).toEqual([expect.any(String)])
  })

  it("is refused to somebody past their time", async () => {
    const { note, page } = await written()
    faults.takes = (message) => (message.kind === "apply" ? GUARD.budgetMs + 1 : undefined)
    await say(note, page, type("x"))
    const give = vi.fn()
    expect(await note.cut(PERSON, give)).toEqual({ refused: "spent" })
    expect(give).not.toHaveBeenCalled()
  })

  it("throws what giving throws, having given nothing", async () => {
    const { note } = await written()
    await expect(note.cut(PERSON, () => { throw new Error("no such account") })).rejects.toThrow("no such account")
  })
})

describe("late words with nowhere to go", () => {
  it("are there from their since on only, where nothing says they typed them", async () => {
    const { id, note } = await fresh()
    const later = "9999-01-01T00:00:00.000Z"
    db.prepare(`INSERT INTO human_note_unplaced (id, note_id, person, block, text, typist_known, at)
      VALUES ('put-down', ?, ?, NULL, 'whose', 0, ?)`).run(id, (PERSON as { person: string }).person, new Date().toISOString())
    const seen = (since: string): string[] => note.unplaced(PERSON, yes, since)!.map((item) => item.text)
    expect(seen(FROM_THE_START)).toEqual(["whose"])
    expect(seen(later)).toEqual([])
    expect(note.dismiss("put-down", PERSON, yes, later)).toBe(false)
    // Their own are theirs whenever they were typed.
    db.prepare("UPDATE human_note_unplaced SET typist_known = 1 WHERE id = 'put-down'").run()
    expect(seen(later)).toEqual(["whose"])
    expect(note.dismiss("put-down", PERSON, yes, later)).toBe(true)
  })

  it("are kept for whoever typed them until they dismiss them", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("words"))
    const held = page.make(type(" lost"))
    await note.write(AGENT, writing((doc) => ({ result: doc.transact(() => {
      blocks(doc).delete("first")
      children(doc, "note").delete(0, 1)
    }) })), yes)
    for (const update of held) await note.apply(update, PERSON)
    await pass(250)

    const mine = note.unplaced(PERSON, yes, FROM_THE_START)!
    expect(mine).toEqual([expect.objectContaining({ text: " lost", id: expect.any(String) })])
    expect(note.unplaced(OTHER, yes, FROM_THE_START)).toEqual([])
    expect(note.unplaced(PERSON, () => false, FROM_THE_START)).toBeUndefined()
    expect(note.dismiss(mine[0].id, OTHER, yes, FROM_THE_START)).toBe(false)
    expect(note.dismiss(mine[0].id, PERSON, yes, FROM_THE_START)).toBe(true)
    expect(note.unplaced(PERSON, yes, FROM_THE_START)).toEqual([])
    live.discard(id)
    expect(records(id)).toBe(0)
  })
})

describe("what is past its time", () => {
  it("leaves an undo of a newer change every record made since it began", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("hello world"))
    await note.write(AGENT, writing((doc) => ({ result: erase(5, 6)(doc) })), yes)
    await pass(4 * MINUTE)
    await say(note, page, type("!"))
    await pass(4 * MINUTE)
    await say(note, page, type("?"))
    await mine.leave()
    const [long, saved] = edits(note)
    const had = recordsOf(saved.id)
    expect(had).toBeGreaterThan(0)
    // The save is past its time, and the long change is not yet.
    sweepHistory(db, Date.parse(saved.startedAt) + 90 * 24 * 60 * MINUTE + 5 * MINUTE)
    expect(recordsOf(saved.id)).toBe(had)
    expect(edits(note).map((change) => change.id)).toEqual([long.id])
    expect(await note.undo(saved.id, AGENT, yes, FROM_THE_START)).toBeUndefined()
    expect(await undone(note, long.id)).toMatchObject({ changeId: expect.any(String) })
    expect(await words(note)).toBe("")
  })

  it("goes after 90 days, but for each note's newest 50 versions", async () => {
    const id = addNoteRow(db)
    const long = new Date(Date.now() - 100 * 24 * 60 * MINUTE).toISOString()
    db.prepare("INSERT INTO human_note_changes (id, note_id, \"by\", started_at, ended_at, kind, blocks, shown) VALUES ('old', ?, 'user:1', ?, ?, 'edit', '[]', 1)").run(id, long, long)
    db.prepare("INSERT INTO human_note_records (note_id, change_id, size, trace, record) VALUES (?, 'old', 1, x'01', x'01')").run(id)
    const version = db.prepare("INSERT INTO human_note_versions (id, note_id, at, state) VALUES (?, ?, ?, x'00')")
    for (let i = 0; i < 60; i++) version.run(`v${i}-${id}`, id, long.slice(0, -5) + String(i).padStart(2, "0") + "Z")
    sweepHistory(db)
    expect(records(id)).toBe(0)
    expect(db.prepare("SELECT count(*) FROM human_note_changes WHERE note_id = ?").pluck().get(id)).toBe(0)
    expect(db.prepare("SELECT count(*) FROM human_note_versions WHERE note_id = ?").pluck().get(id)).toBe(50)
  })
})

describe("an undo that has been done", () => {
  it("is not done again, and what it took back is listed with it only while that stands", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("words"))
    const change = edits(note)[0]
    const [one, two] = await Promise.all([note.undo(change.id, PERSON, yes, FROM_THE_START), note.undo(change.id, OTHER, yes, FROM_THE_START)]) as Undid[]
    expect(two).toEqual({ changeId: one.changeId, left: [], exact: true })
    expect(edits(note)).toHaveLength(2)
    const takenBy = () => edits(note).slice(0, 2).map((each) => each.undoneBy)
    expect(takenBy()).toEqual([one.changeId, null])

    const redo = await undone(note, one.changeId!)
    expect(await words(note)).toBe("words")
    expect(takenBy()).toEqual([null, redo.changeId])
    await undone(note, redo.changeId!)
    expect(await words(note)).toBe("")
    expect(takenBy()).toEqual([one.changeId, null])
  })

  it("leaves no change where there was nothing left to take back", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("words"))
    await pass(6 * MINUTE)
    await note.write(AGENT, writing((doc) => ({ result: erase(0, 5)(doc) })), yes)
    const [typed, erased] = edits(note)
    expect(await note.undo(typed.id, PERSON, yes, FROM_THE_START)).toMatchObject({ changeId: null })
    expect(edits(note).map((each) => [each.id, each.undoneBy])).toEqual([[typed.id, null], [erased.id, null]])
  })

  it("brings nothing back that is in the note again, as the same version restored twice leaves it", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("one two"))
    await mine.leave()
    await pass(11 * MINUTE)
    const second = joined(note, page)
    await say(note, page, erase(3, 4))
    await second.leave()
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!
    await note.restore(version.id, PERSON, yes, FROM_THE_START)
    // These words have the ids the first restore gave them, which only that restore's record says are the old ones.
    const back = await Page.open(note)
    const leaving = joined(note, back)
    await say(note, back, erase(3, 4))
    await leaving.leave()
    const again = edits(note).at(-1)!
    expect(again.kind).toBe("edit")
    await note.restore(version.id, PERSON, yes, FROM_THE_START)
    expect(await words(note)).toBe("one two")

    expect(await note.undo(again.id, PERSON, yes, FROM_THE_START)).toMatchObject({ changeId: null, left: [] })
    expect(await words(note)).toBe("one two")
  })
})

describe("ending a change", () => {
  it("remembers where its first record stood, however often it is ended", async () => {
    const { id } = await fresh()
    const row = { record: Uint8Array.of(1), trace: Uint8Array.of(1), size: 1, blocks: [], shown: true, effect: 0 }
    const change = { id: "twice", by: PERSON, kind: "edit" as const, startedAt: new Date().toISOString() }
    const more = () => writeHistory(db, id, [{ change, ...row }], [])
    const held = () => db.prepare("SELECT num, since FROM human_note_records WHERE change_id = 'twice'").all()
    more()
    const [{ num: first }] = held() as [{ num: number }]
    writeHistory(db, id, [{ change: { ...change, id: "between" }, ...row }], [])
    for (let i = 0; i < 2; i++) {
      more()
      endChange(db, "twice", new Date().toISOString(), row)
    }
    expect(held()).toEqual([{ num: expect.any(Number), since: first }])
  })
})

describe("when something fails", () => {
  it("keeps the whole record of a change whose end could not be written, and writes it later", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("first half "))
    await pass(250)
    db.exec(`CREATE TRIGGER stop BEFORE UPDATE OF ended_at ON human_note_changes WHEN NEW.note_id = '${id}'
      BEGIN SELECT RAISE(ABORT, 'no'); END`)
    await pass(5 * MINUTE)
    db.exec("DROP TRIGGER stop")
    await say(note, page, type("second half"))
    await pass(6 * MINUTE)
    const [first, second] = edits(note)
    expect(second).toMatchObject({ endedAt: expect.any(String), undoable: true })
    expect(first).toMatchObject({ endedAt: expect.any(String), undoable: true })
    await undone(note, first.id)
    expect(await words(note)).toBe("second half")
  })

  it("shuts down though a change cannot be ended", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("words"))
    await pass(250)
    db.exec(`CREATE TRIGGER stop BEFORE UPDATE OF ended_at ON human_note_changes WHEN NEW.note_id = '${id}'
      BEGIN SELECT RAISE(ABORT, 'no'); END`)
    await expect(live.close()).resolves.toBeUndefined()
    db.exec("DROP TRIGGER stop")
  })

  it("ends a change left open by a stop when the note is next opened", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("words"))
    await live.close()
    db.prepare("UPDATE human_note_changes SET ended_at = NULL WHERE note_id = ?").run(id)
    live = testNotes(db, {}, helpers)
    expect(edits(live.open(id)).map((change) => change.endedAt)).toEqual([expect.any(String)])
  })

  it("does not end a change while the tree is broken", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("words"))
    await say(note, page, (doc) => void children(doc, "note").push(["first"]))
    await mine.leave()
    expect(edits(note)[0].endedAt).toBeNull()
    await pass(10_000)
    expect(edits(note)[0].endedAt).not.toBeNull()
  })

  it("marks an update whose unseen words could not be read as not recorded", async () => {
    const { note, page } = await fresh()
    await say(note, page, (doc) => addParagraph(doc, "second", "x"))
    const stale = await Page.open(note, OTHER)
    await say(note, page, (doc) => textOf(doc, "second").insert(1, "abcdefghij"))
    await pass(6 * MINUTE)
    const before = edits(note).length
    unseen.fails = true
    await say(note, stale, (doc) => doc.transact(() => {
      blocks(doc).delete("second")
      children(doc, "note").delete(1, 1)
    }))
    await pass(300)
    expect(edits(note)).toHaveLength(before + 1)
    expect(edits(note).at(-1)).toMatchObject({ undoable: false, version: expect.any(String) })
  })

  it("refuses an undo past a later record that cannot be read, and one of a record it cannot read itself", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("hello world"))
    await pass(6 * MINUTE)
    await say(note, page, erase(0, 6))
    await pass(6 * MINUTE)
    await note.write(AGENT, writing((doc) => ({ result: type("!")(doc) })), yes)
    const [typed, erased, saved] = edits(note)
    // Its first byte is a shape this gateway knows, and the rest is not one.
    const spoil = db.prepare("UPDATE human_note_records SET record = x'01ffffff' WHERE change_id = ?")
    spoil.run(saved.id)
    expect(await note.undo(erased.id, PERSON, yes, FROM_THE_START)).toEqual({ refused: "unrecorded", version: expect.any(String) })
    expect(await note.undo(saved.id, PERSON, yes, FROM_THE_START)).toBeUndefined()
    expect(await words(note)).toBe("world!")
    expect(typed.undoable).toBe(true)
  })

  it("refuses an undo that has too much to read", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("words"))
    await pass(6 * MINUTE)
    const [change] = edits(note)
    db.prepare("UPDATE human_note_records SET size = ? WHERE change_id = ?").run(65 * 1024 * 1024, change.id)
    const asked = vi.fn()
    faults.takes = (message) => void (message.kind === "undo" && asked())
    expect(await note.undo(change.id, PERSON, yes, FROM_THE_START)).toEqual({ refused: "large", version: expect.any(String) })
    expect(asked).not.toHaveBeenCalled()
  })

  it("names the version kept before a restore that could not be recorded", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("morning "))
    await pass(11 * MINUTE)
    await say(note, page, type("evening"))
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!
    brokenRecorder()
    await note.restore(version.id, PERSON, yes, FROM_THE_START)
    const restored = edits(note).at(-1)!
    expect(restored).toMatchObject({ kind: "restore", undoable: false, version: expect.any(String) })
    await note.restore(restored.version!, PERSON, yes, FROM_THE_START)
    expect(await words(note)).toBe("morning evening")
  })

  it("names no version from before a reader came, by any of the three that name one", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("one "))
    await pass(11 * MINUTE)
    brokenRecorder()
    await say(note, page, type("two "))
    await pass(6 * MINUTE)
    const [typed, lost] = edits(note)
    // As a clock set back would leave them: older than the changes a reader from here on is listed.
    db.prepare("UPDATE human_note_versions SET at = '2000-01-01T00:00:00.000Z'").run()
    const since = "2001"
    expect(edits(note, since).map((change) => change.version)).toEqual([null, null])
    expect(await note.undo(typed.id, PERSON, yes, since)).toEqual({ refused: "unrecorded", version: null })
    expect(await note.undo(typed.id, PERSON, yes, FROM_THE_START)).toEqual({ refused: "unrecorded", version: lost.version })
    db.prepare("UPDATE human_note_records SET size = ?").run(65 * 1024 * 1024)
    db.prepare("DELETE FROM human_note_records WHERE change_id = ?").run(lost.id)
    expect(await note.undo(typed.id, PERSON, yes, since)).toEqual({ refused: "large", version: null })
  })

  it("keeps no version of a note purged while it was being made", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("PRIVATE"))
    await pass(250)
    faults.takes = (message) => {
      if (message.kind !== "version") return undefined
      db.prepare("UPDATE human_notes SET purged_at = ? WHERE id = ?").run(new Date().toISOString(), id)
      live.discard(id)
      return undefined
    }
    await note.cut(PERSON, () => {})
    expect(db.prepare("SELECT count(*) FROM human_note_versions WHERE note_id = ?").pluck().get(id)).toBe(0)
  })
})

// Embeds are no writing of the editor's, but a page may send them, and what is removed has to come back whole.
describe("embeds in something removed", () => {
  it("all come back when the removal is undone", async () => {
    const { note, page } = await fresh()
    await say(note, page, (doc) => doc.transact(() => {
      addParagraph(doc, "embedded", "xy")
      textOf(doc, "embedded").insertEmbed(1, { n: 1 })
      textOf(doc, "embedded").insertEmbed(2, { n: 2 })
    }))
    await pass(11 * MINUTE)
    const held = async () => textOf(await loaded(note), "embedded")?.toDelta()
    const had = await held()
    await say(note, page, (doc) => doc.transact(() => {
      const list = children(doc, "note")
      list.delete(list.toArray().indexOf("embedded"), 1)
      blocks(doc).delete("embedded")
    }))
    await pass(6 * MINUTE)
    const removal = edits(note).at(-1)!

    expect(await note.undo(removal.id, PERSON, yes, FROM_THE_START)).toMatchObject({ exact: true, left: [] })
    expect(await held()).toEqual(had)
  })
})

describe("a change too large", () => {
  const LINE = "Some ordinary words of a paragraph in a note, about a hundred characters long, as people write them."
  const paste = (count: number, words = LINE) => (doc: Y.Doc) => doc.transact(() => {
    for (let i = 0; i < count; i++) addParagraph(doc, `pasted${i}`, words)
  })
  const state = async (note: LiveNote): Promise<unknown> => blocks(await loaded(note)).toJSON()

  /** A note with words typed a sitting ago, so that a version is kept before what comes next. */
  async function typedBefore() {
    // However busy the machine, nobody's minute is used up by what is done here.
    faults.takes = () => 1
    const made = await fresh()
    await say(made.note, made.page, type("before "))
    await pass(11 * MINUTE)
    return made
  }

  it("is not recorded, names the version from just before it, and stops an earlier one being undone", { timeout: 120_000 }, async () => {
    const { note, page } = await typedBefore()
    const before = await state(note)
    // Enough blocks to be past what is recorded, with few enough words for the note to hold them.
    await say(note, page, paste(30_000, "x"))
    await pass(6 * MINUTE)
    const [typed, pasted] = edits(note)
    expect(pasted).toMatchObject({ undoable: false, version: expect.any(String) })
    const after = await state(note)
    // There is nothing of it to take back, and what came before cannot be worked out past it.
    expect(await note.undo(pasted.id, PERSON, yes, FROM_THE_START)).toBeUndefined()
    const gap = { refused: "unrecorded", version: pasted.version }
    expect(await note.undo(typed.id, PERSON, yes, FROM_THE_START)).toEqual(gap)
    expect(await state(note)).toEqual(after)
    await note.restore(pasted.version!, PERSON, yes, FROM_THE_START)
    expect(await state(note)).toEqual(before)
  })

  it("is not taken back, where that is too much: the note stays and so does the helper", { timeout: 120_000 }, async () => {
    const { note, page } = await typedBefore()
    await say(note, page, paste(4_000))
    await pass(6 * MINUTE)
    // Somebody else has written in it since, so it cannot simply be put back.
    const other = await Page.open(note, OTHER)
    await say(note, other, (doc) => textOf(doc, "pasted7").insert(0, "since "))
    await pass(6 * MINUTE)
    const pasted = edits(note)[1]
    expect(pasted.undoable).toBe(true)
    const before = await state(note)
    const running = helpers.length
    const answer = await note.undo(pasted.id, PERSON, yes, FROM_THE_START)
    expect(answer).toEqual({ refused: "large", version: expect.any(String) })
    expect(await state(note)).toEqual(before)
    expect(helpers).toHaveLength(running)
    await say(note, page, type("and on"))
    expect(await words(note)).toBe("before and on")
  })
})

describe("what waits to be written", () => {
  it("ends the changes that are waiting too, and keeps late words when what came with them is taken out", async () => {
    const id = addNoteRow(db)
    const waiting = new Unwritten(db, id)
    const write = { change: { id: "c", by: PERSON, kind: "edit" as const, startedAt: "2000" }, blocks: [], shown: true }
    waiting.add({ made: [], seq: 1, history: [write] })
    waiting.end(["c"], "2001")
    waiting.write(1)
    expect(db.prepare("SELECT ended_at FROM human_note_changes WHERE note_id = ?").pluck().get(id)).toBe("2001")

    waiting.add({ made: [Uint8Array.of(0, 0)], seq: 2, by: "user:1", unplaced: [{ by: PERSON, block: null, text: "lost" }] })
    expect(waiting.trim(1, "user:1")).toBe(false)
    expect(waiting.length).toBe(1)
    // A report to be taken back is kept as one to be made is.
    waiting.add({ made: [Uint8Array.of(0, 0)], seq: 3, by: "user:1", retracted: [{ id: "r", person: "user:1", text: "", units: [] }] })
    expect(waiting.trim(1, "user:1")).toBe(false)
    expect(waiting.length).toBe(2)
  })
})

/**
 * A page makes a paragraph anew without having seen what another typed in it: applying `remade` writes the other's words
 * into the new one, and records that apart, as theirs.
 */
async function remadeUnseen() {
  const { id, note, page } = await fresh()
  await say(note, page, type("hello world"))
  const stale = await Page.open(note)
  await say(note, await Page.open(note, OTHER), type("XX", 8))
  await pass(300)
  // The paragraph made anew without seeing what the other typed in it: their words are written into the new one, and
  // recorded apart, as theirs.
  const remade = stale.make((doc) => doc.transact(() => {
    const text = new Y.Text(textOf(doc, "first").toString())
    addBlock(doc, "second", "affine:list", undefined, { "prop:type": "todo", "prop:text": text })
    children(doc, "note").insert(0, ["second"])
    children(doc, "note").delete(1, 1)
    blocks(doc).delete("first")
  }))
  return { id, note, remade }
}

describe("what is left behind", () => {
  it("has no recorder for an update that was refused, waits or said nothing new", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("abc"))
    await pass(6 * MINUTE)
    const whole = Y.encodeStateAsUpdate(page.doc)
    const closed = vi.spyOn(ChangeRecorder.prototype, "close")
    for (let i = 0; i < 20; i++) await note.apply(whole, OTHER)
    // A recorder listens to the document until it is closed.
    expect(closed).toHaveBeenCalledTimes(20)
    const made = vi.spyOn(ChangeRecorder.prototype, "record")
    const late = page.make(type(" lost"))
    await note.write(AGENT, writing((doc) => ({ result: doc.transact(() => {
      blocks(doc).delete("first")
      children(doc, "note").delete(0, 1)
    }) })), yes)
    made.mockClear()
    for (const update of late) await note.apply(update, PERSON)
    // Late words read every recorder still open: its own, the update's and no others.
    expect(made.mock.calls.length).toBeLessThan(6)
  })

  it("does not let somebody who had not seen them moved delete the words an undo has since brought back", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("hello world"))
    const away = await Page.open(note, OTHER)
    await pass(6 * MINUTE)
    // Enter after "hello", which moves the rest to a paragraph of its own, and then that taken back.
    await say(note, page, (doc) => doc.transact(() => {
      textOf(doc, "first").delete(5, 6)
      addParagraph(doc, "second", " world")
    }))
    const parted = edits(note).at(-1)!
    await undone(note, parted.id)
    expect(await words(note)).toBe("hello world")

    // Part of what moved, which is how a page that saw nothing move is told from one that did.
    for (const update of away.make(erase(5, 4))) await note.apply(update, OTHER)

    expect(await words(note)).toBe("hello world")
  })

  it("lets a late word be dismissed by the id the page was told", async () => {
    const { note, page } = await fresh()
    const told: Unplaced[] = []
    note.listen({ unplaced: (items) => void told.push(...items) }, PERSON)
    await say(note, page, type("words"))
    const held = page.make(type(" lost"))
    await note.write(AGENT, writing((doc) => ({ result: doc.transact(() => {
      blocks(doc).delete("first")
      children(doc, "note").delete(0, 1)
    }) })), yes)
    for (const update of held) await note.apply(update, PERSON)
    expect(told).toHaveLength(1)
    expect(note.dismiss(told[0].id!, PERSON, yes, FROM_THE_START)).toBe(true)
    expect(note.unplaced(PERSON, yes, FROM_THE_START)).toEqual([])
  })

  it("has words that arrive late follow what an undo brought back", async () => {
    const { note, page } = await fresh()
    await say(note, page, type("hello world"))
    const stale = await Page.open(note, OTHER)
    await pass(6 * MINUTE)
    await say(note, page, erase(5, 6))
    await undone(note, edits(note).at(-1)!.id)
    await say(note, stale, type("big ", 6))
    expect(await words(note)).toBe("hello big world")
  })

  it("tells nothing of late writes that could not be written, and undoes what stayed", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("hello world"))
    const stale = await Page.open(note, OTHER)
    await say(note, page, (doc) => doc.transact(() => {
      addParagraph(doc, "second", " world")
      textOf(doc, "first").delete(5, 6)
    }))
    await pass(300)
    const updates = stale.make(erase(8, 2))
    db.exec(`CREATE TRIGGER stop BEFORE INSERT ON human_note_updates WHEN NEW.note_id = '${id}'
      BEGIN SELECT RAISE(ABORT, 'no'); END`)
    for (const update of updates) await note.apply(update, OTHER)
    db.exec("DROP TRIGGER stop")
    await pass(1500)
    expect(db.prepare("SELECT count(*) FROM human_note_changes WHERE note_id = ? AND kind = 'late'").pluck().get(id)).toBe(0)
    const theirs = edits(note).find((change) => change.by === "user:2")
    if (theirs) await note.undo(theirs.id, OTHER, yes, FROM_THE_START)
    const doc = await loaded(note)
    expect(textOf(doc, "second").toString()).toBe(" world")
  })

  it("keeps no record of late words that were moved to where they belong, where that could not be written", async () => {
    const { id, note, remade } = await remadeUnseen()
    const lates = () => db.prepare("SELECT count(*) FROM human_note_changes WHERE note_id = ? AND kind = 'late'").pluck().get(id)
    db.exec(`CREATE TRIGGER stop BEFORE INSERT ON human_note_updates WHEN NEW.note_id = '${id}'
      BEGIN SELECT RAISE(ABORT, 'no'); END`)
    for (const update of remade) await note.apply(update, PERSON, { oneAction: true })
    db.exec("DROP TRIGGER stop")
    await pass(1500)

    expect(lates()).toBe(0)
    expect(textOf(await loaded(note), "second").toString()).toBe("hello world")
  })

  it("marks an update as not recorded where moving its late words stopped part way", async () => {
    const { note, remade } = await remadeUnseen()
    const stopped = vi.fn(() => {
      throw new Error("stopped")
    })
    const real = NoteHistory.prototype.recording
    vi.spyOn(NoteHistory.prototype, "recording").mockImplementation(function (this: NoteHistory, id, by) {
      const recording = real.call(this, id, by)
      // The last thing before the words are written.
      recording.of.beforeLate = stopped
      return recording
    })
    for (const update of remade) await note.apply(update, PERSON, { oneAction: true })
    expect(stopped).toHaveBeenCalled()
    await pass(1500)
    const mine = edits(note).filter((change) => change.by === "user:1").at(-1)!
    expect(mine).toMatchObject({ undoable: false, version: expect.any(String) })
  })

  it("restores a version that holds a very long list", async () => {
    const { note, page } = await fresh()
    await note.write(AGENT, writing((doc) => ({ result: void doc.transact(() => {
      addParagraph(doc, "second", "x")
      const list = new Y.Array<string>()
      blocks(doc).get("second")!.set("prop:list", list)
      for (let i = 0; i < 13; i++) list.push(Array<string>(10_000).fill("a"))
    }) })), yes)
    faults.takes = () => 1
    await pass(11 * MINUTE)
    await page.open(note)
    await say(note, page, (doc) => doc.transact(() => {
      blocks(doc).delete("second")
      children(doc, "note").delete(1, 1)
    }))
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!
    expect(await note.restore(version.id, PERSON, yes, FROM_THE_START)).toHaveProperty("changeId")
    const list = blocks(await loaded(note)).get("second")!.get("prop:list") as Y.Array<string>
    expect(list.length).toBe(130_000)
  })

  it("says who restored a note that could not be opened", async () => {
    const { id, note, page } = await fresh()
    await say(note, page, type("good"))
    await pass(11 * MINUTE)
    await say(note, page, type(" bad"))
    await pass(250)
    const version = note.versions(yes, FROM_THE_START)!.at(-1)!
    await close(note)
    await note.restore(version.id, OTHER, yes, FROM_THE_START)
    expect(db.prepare("SELECT updated_by FROM human_notes WHERE id = ?").pluck().get(id)).toBe("user:2")
  })
})

describe("a version that is not put back", () => {
  const MOST = { ...MOST_RESTORED }
  afterEach(() => void Object.assign(MOST_RESTORED, MOST))

  /** A note, and a version of it from before its last words. */
  async function withVersion() {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("one "))
    brokenRecorder()
    await say(note, page, type("two "), type("three "))
    return { note, page, version: edits(note)[0].version! }
  }

  /** Asked for three times over, then written in by whoever asked and by somebody else. */
  async function triedThrice(refused: "large" | "oversize", apart: number, prepare: () => void): Promise<void> {
    const { note, version } = await withVersion()
    const had = await words(note)
    const versions = note.versions(yes, FROM_THE_START)
    prepare()
    for (let press = 0; press < 3; press++) {
      expect(await note.restore(version, PERSON, yes, FROM_THE_START)).toEqual({ refused })
      expect(await words(note)).toBe(had)
      await pass(apart)
    }
    expect(note.versions(yes, FROM_THE_START)).toEqual(versions)
    for (const by of [PERSON, OTHER]) {
      expect(await note.write(by, writing((doc) => ({ result: type("x")(doc) })), yes)).not.toHaveProperty("refused")
    }
    expect(await words(note)).toBe(`${had}xx`)
  }

  it("is refused with nothing changed where it is too much, and counted against nobody", async () => {
    await triedThrice("oversize", 1_000, () => void (MOST_RESTORED.marks = -1))
    // Nothing was ended to find it out.
    expect(helpers).toHaveLength(1)
  })

  it("counts against nobody, and closes nothing, where it comes to nothing", async () => {
    await triedThrice("large", MINUTE + 1_000, () => {
      faults.dies = (message) => (message.kind === "restore" ? { how: "cpu" } : undefined)
    })
  })

  it("holds somebody who asks over and over to what one person may have, and nobody else", async () => {
    const { note, version } = await withVersion()
    let reached = 0
    faults.dies = (message) => {
      if (message.kind !== "restore") return undefined
      reached++
      return { how: "cpu" }
    }
    for (let press = 0; press < 30; press++) {
      await note.restore(version, PERSON, yes, FROM_THE_START)
      await pass(20_000)
    }
    expect(reached).toBeLessThanOrEqual(6)
    expect(await note.write(OTHER, writing((doc) => ({ result: type("x")(doc) })), yes)).not.toHaveProperty("refused")
  })
})
