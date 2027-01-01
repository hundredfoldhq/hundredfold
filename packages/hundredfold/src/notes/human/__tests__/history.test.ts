/** The history of a note through the live document: how typing becomes changes, undo, versions, restore and access. */
import { inflateRawSync } from "node:zlib"
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { ChangeRecorder } from "../change-record.js"
import { sweepHistory } from "../history-store.js"
import type { Author, LiveNote, LiveNotes, Undid } from "../live.js"
import { partsOf } from "../record-codec.js"
import { testNotes, writing, type Faults, type Running } from "./in-process.js"
import {
  addBlock, addNoteRow, addParagraph, AGENT, blocks, children, loaded, Page, PERSON, textOf, writeStart, yes,
} from "./live-world.js"

const OTHER: Author = { person: "user:2" }
const MINUTE = 60_000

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
  }, helpers)
})
afterEach(async () => {
  vi.restoreAllMocks()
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

const words = async (note: LiveNote): Promise<string> => textOf(await loaded(note), "first").toString()

/** The changes but the one that made the note. */
const edits = (note: LiveNote, since?: string) => note.changes(yes, since)!.filter((change) => change.kind !== "made")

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
  const answer = await note.undo(id, by, yes)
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

    await undone(note, answer.changeId)
    expect(await words(note)).toBe("pt mistake theirs")
  })

  it("is refused to whoever may no longer, and unknown to a reader who came after it", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("words"))
    const [change] = edits(note)
    expect(note.changes(() => false)).toBeUndefined()
    expect(await note.undo(change.id, PERSON, () => false)).toEqual({ refused: "denied" })
    expect(await words(note)).toBe("words")
    expect(await note.undo(change.id, PERSON, yes, "9999")).toBeUndefined()
    expect(await note.undo("nothing", PERSON, yes)).toBeUndefined()
  })

  it("is not offered for a change part of which could not be recorded, which keeps the note as it was before", async () => {
    const { id, note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("one "))
    const held = note.versions(yes)!.length
    brokenRecorder()
    await say(note, page, type("two "), type("three "))

    const [lost] = edits(note)
    expect(edits(note)).toHaveLength(1)
    expect(lost).toMatchObject({ undoable: false, endedAt: null, version: expect.any(String) })
    expect(note.versions(yes)!.length).toBe(held + 1)
    expect(await note.undo(lost.id, PERSON, yes)).toBeUndefined()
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

    await note.restore(lost.version!, PERSON, yes)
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
    expect(await note.undo(first.id, PERSON, yes)).toEqual(refused)
    expect(await note.undo(during.id, PERSON, yes)).toEqual(refused)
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
    expect(await note.undo(first.id, PERSON, yes)).toEqual({ refused: "unrecorded", version: lost.version })
    await note.restore(lost.version!, PERSON, yes)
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
    await undone(note, answer.changeId)
    expect(await words(note)).toBe("first second after")
  })

  it("is refused as large where it takes more than the helper has", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("words"))
    const [change] = edits(note)
    faults.dies = (message) => (message.kind === "undo" ? { how: "slow" } : undefined)
    const answer = await note.undo(change.id, PERSON, yes)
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
    const answer = await note.undo(change.id, PERSON, yes) as { refused: string; version: string }
    expect(answer).toEqual({ refused: "large", version: expect.any(String) })
    expect(await words(note)).toBe("words")
    expect(edits(note)).toEqual([expect.objectContaining({ id: change.id, undoneBy: null })])
    await note.restore(answer.version, PERSON, yes)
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
    expect(await note.undo(change.id, PERSON, yes)).toBeUndefined()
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

describe("versions", () => {
  it("keeps one before the first change of a sitting, and restoring it is a change that can be taken back", async () => {
    const { note, page } = await fresh()
    const mine = joined(note, page)
    await say(note, page, type("morning "))
    await mine.leave()
    await pass(11 * MINUTE)
    joined(note, page)
    await say(note, page, type("evening"))
    const versions = note.versions(yes)!
    const version = versions.at(-1)!

    const answer = await note.restore(version.id, PERSON, yes) as Undid
    expect(await words(note)).toBe("morning ")
    expect(edits(note).at(-1)).toMatchObject({ id: answer.changeId, kind: "restore", undoable: true })
    // What was there is a version too.
    expect(note.versions(yes)!.length).toBe(versions.length + 1)

    await undone(note, answer.changeId)
    expect(await words(note)).toBe("morning evening")
  })

  it("does not restore one from before the reader came, or for whoever may no longer", async () => {
    const { note, page } = await fresh()
    joined(note, page)
    await say(note, page, type("words"))
    const [version] = note.versions(yes)!
    expect(note.versions(yes, "9999")).toEqual([])
    expect(await note.restore(version.id, PERSON, yes, "9999")).toBeUndefined()
    expect(await note.restore(version.id, PERSON, () => false)).toEqual({ refused: "denied" })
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
    const version = note.versions(yes)!.at(-1)!
    helpers.at(-1)!.end("crash")
    faults.dies = (message) => (message.kind === "load" ? { how: "slow" } : undefined)
    for (let i = 0; i < 3; i++) await note.stateVector(PERSON)
    expect(await note.stateVector(PERSON)).toEqual({ refused: "closed" })
    expect(note.document).toBe(0)
    faults.dies = undefined

    const answer = await note.restore(version.id, PERSON, yes) as Undid
    expect(note.document).toBe(1)
    expect(await words(note)).toBe("good")
    expect(edits(note).at(-1)).toMatchObject({ id: answer.changeId, kind: "restore", undoable: false })
    // Nothing of what was there can be read, so nothing from before this is taken back.
    expect(await note.undo(edits(note)[0].id, PERSON, yes)).toEqual({ refused: "unrecorded", version: null })
    const aside = db.prepare("SELECT data FROM human_note_replaced WHERE note_id = ? ORDER BY part").pluck().all(id) as Buffer[]
    const replaced = new Y.Doc()
    for (const part of aside) Y.applyUpdate(replaced, part)
    expect(textOf(replaced, "first").toString()).toBe("good bad")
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
    JSON.stringify(note.unplaced(OTHER, yes)),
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

  it("is refused while the helper fails, and given where the note cannot be opened at all", async () => {
    const { note } = await written()
    const give = vi.fn()
    faults.dies = (message) => (message.kind === "tidy" ? { how: "crash" } : undefined)
    expect(await note.cut(PERSON, give)).toEqual({ refused: "busy" })
    expect(give).not.toHaveBeenCalled()

    // Long enough that neither the deaths nor the time count any more.
    faults.dies = undefined
    await pass(11 * MINUTE)
    faults.dies = (message) => (message.kind === "load" ? { how: "slow" } : undefined)
    helpers.at(-1)!.end("crash")
    for (let i = 0; i < 3; i++) await note.stateVector(PERSON)
    expect(await note.stateVector(PERSON)).toEqual({ refused: "closed" })
    const answer = await note.cut(PERSON, give)
    expect(answer).toEqual({ since: expect.any(String) })
    expect(give).toHaveBeenCalledOnce()
    expect(edits(note).every((change) => change.endedAt)).toBe(true)
    // Nothing from before is offered, and the document cannot be had.
    const { since } = answer as { since: string }
    expect([note.changes(yes, since), note.versions(yes, since)]).toEqual([[], []])
    expect(await note.diff(OTHER, yes)).toEqual({ refused: "closed" })
  })

  it("is refused to somebody past their time", async () => {
    const { note, page } = await written()
    faults.takes = (message) => (message.kind === "apply" ? 11_000 : undefined)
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

    const mine = note.unplaced(PERSON, yes)!
    expect(mine).toEqual([expect.objectContaining({ text: " lost", id: expect.any(String) })])
    expect(note.unplaced(OTHER, yes)).toEqual([])
    expect(note.unplaced(PERSON, () => false)).toBeUndefined()
    expect(note.dismiss(mine[0].id, OTHER, yes)).toBe(false)
    expect(note.dismiss(mine[0].id, PERSON, yes)).toBe(true)
    expect(note.unplaced(PERSON, yes)).toEqual([])
    live.discard(id)
    expect(records(id)).toBe(0)
  })
})

describe("what is past its time", () => {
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
