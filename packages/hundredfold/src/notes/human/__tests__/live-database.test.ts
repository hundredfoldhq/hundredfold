/**
 * A database that fails for a moment costs a note nothing: it is not taken for a note that is not there, what has not
 * been written is kept and written, and nothing is served that should not be.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { type LiveNote, type LiveNotes } from "../live.js"
import { testNotes, writing } from "./in-process.js"
import {
  addBlock, addNoteRow, AGENT, blocks, loaded, onDisk, Page, PERSON, textOf, writeStart, yes, read, diff, stateVector,
} from "./live-world.js"

let db: ReturnType<typeof initDb>
let live: LiveNotes
/** The database as it is when nothing fails, for the test to look at. */
let sound: Parameters<typeof onDisk>[0]

beforeAll(() => {
  db = initDb()
  sound = { prepare: db.prepare.bind(db) } as typeof sound
})
beforeEach(() => {
  vi.useFakeTimers()
  live = testNotes(db)
})
afterEach(async () => {
  vi.restoreAllMocks()
  await live.close()
  vi.useRealTimers()
})
afterAll(() => __closeDbForTest())

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

/** Statements, by what they begin to do. */
const READ_STATE = /SELECT state FROM human_note_docs/
const FIND_NOTE = /SELECT 1 FROM human_notes/
const ADD_TO_LOG = /INSERT INTO human_note_updates/
const FOLD = /INSERT OR REPLACE INTO human_note_docs/
const INDEX = /INSERT INTO human_notes_fts/

/** The next `times` statements like `sql` fail. Answers with what stops that. */
function failing(sql: RegExp, times = Infinity): () => void {
  const prepare = db.prepare.bind(db)
  let left = times
  const spy = vi.spyOn(db, "prepare").mockImplementation(((source: string) => {
    if (left > 0 && sql.test(source)) {
      left--
      throw new Error("disk I/O error")
    }
    return prepare(source)
  }) as typeof db.prepare)
  return () => spy.mockRestore()
}

interface World {
  id: string
  note: LiveNote
  page: Page
  heard: { gone: number; saved: number[] }
}

async function fresh(): Promise<World> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
  const heard = { gone: 0, saved: [] as number[] }
  note.listen({ gone: () => heard.gone++, saved: (seq) => heard.saved.push(seq) })
  return { id, note, page: await Page.open(note), heard }
}

const type = (words: string) => (doc: Y.Doc) => textOf(doc, "first").insert(0, words)
const words = (doc: Y.Doc): string => textOf(doc, "first").toString()
const found = (word: string): number =>
  (db.prepare("SELECT count(*) FROM human_notes_fts WHERE human_notes_fts MATCH ?").pluck().get(word) as number)

/** An update that is refused, so that the note has to be loaded again. */
async function sendRefused({ note }: World): Promise<void> {
  const other = await Page.open(note)
  const [answer] = await other.send(note, (doc) => void addBlock(doc, "not an id", "affine:paragraph", "note"))
  expect(answer).toEqual({ refused: "id" })
}

describe("a database that fails while a note is loaded again", () => {
  it("keeps what is not written yet and whoever listens, and writes it", async () => {
    const world = await fresh()
    const { id, note, page, heard } = world
    expect((await page.send(note, type("hello")))[0]).toHaveProperty("seq")
    const mend = failing(READ_STATE)
    await sendRefused(world)
    await pass(250)
    // Written and told, though the helper no longer holds the note and cannot be given it.
    expect(words(onDisk(sound, id))).toBe("hello")
    expect(heard.gone).toBe(0)
    expect(heard.saved.length).toBeGreaterThan(0)
    mend()
    expect(words(await loaded(note))).toBe("hello")
    expect(blocks(await loaded(note)).has("not an id")).toBe(false)
    // Loading it again reads the words that search had yet to be given.
    await pass(250)
    expect(found("hello")).toBe(1)
  })

  it("keeps the same when what failed is an agent's write as well", async () => {
    const { id, note, page, heard } = await fresh()
    await page.send(note, type("hello"))
    failing(new RegExp(`${ADD_TO_LOG.source}|${READ_STATE.source}`), 2)
    const answer = await note.write(AGENT, writing((doc) => ({ result: textOf(doc, "first").insert(0, "agent ") })), yes)
    expect(answer).toEqual({ refused: "busy" })
    await pass(2_500)
    expect(heard.gone).toBe(0)
    expect(heard.saved.length).toBeGreaterThan(0)
    expect(words(onDisk(sound, id))).toBe("hello")
    expect(words(await loaded(note))).toBe("hello")
  })

  it("answers busy until it can be read, and serves nothing meanwhile", async () => {
    const world = await fresh()
    const { id, note, page, heard } = world
    await page.send(note, type("hello"))
    const mend = failing(READ_STATE)
    await sendRefused(world)
    expect(await page.send(note, type("more "))).toEqual([{ refused: "busy" }])
    await expect(stateVector(note)).rejects.toThrow("busy")
    await expect(diff(note)).rejects.toThrow("busy")
    await expect(read(note, () => 1)).rejects.toThrow("busy")
    await expect(note.write(AGENT, writing(() => ({ result: 1 })), yes)).resolves.toEqual({ refused: "busy" })
    await pass(10_000)
    expect(heard.gone).toBe(0)
    expect(words(onDisk(sound, id))).toBe("hello")

    mend()
    // Its connection is turned away like any refused one. The page keeps its document and sends what the note lacks.
    expect(await page.send(note, type("still "))).toEqual([{ refused: "busy" }])
    const lacking = Y.encodeStateAsUpdate(page.doc, await stateVector(note))
    expect(await note.apply(lacking, PERSON, { from: {} })).toHaveProperty("seq")
    expect(words(await loaded(note))).toBe("still more hello")
  })

  it("writes and lets go of a note nobody holds, without folding what it has not loaded", async () => {
    const world = await fresh()
    const { id, note, page } = world
    await page.send(note, type("hello"))
    const mend = failing(READ_STATE)
    await sendRefused(world)
    note.release()
    await pass(61_000)
    expect(words(onDisk(sound, id))).toBe("hello")
    await expect(loaded(live.open(id))).rejects.toThrow("busy")
    mend()
    expect(words(await loaded(live.open(id)))).toBe("hello")
  })

  it("discards a note that turns out to be purged, and only then", async () => {
    const world = await fresh()
    const { id, note, page, heard } = world
    const mend = failing(READ_STATE)
    await sendRefused(world)
    mend()
    db.prepare("UPDATE human_notes SET purged_at = ? WHERE id = ?").run(new Date().toISOString(), id)
    expect(await page.send(note, type("late"))).toEqual([{ refused: "gone" }])
    expect(heard.gone).toBe(1)
  })
})

describe("a database that fails once elsewhere", () => {
  it("does not stand for a note that is not there when one is opened", async () => {
    const { id, page, note } = await fresh()
    await page.send(note, type("hello"))
    await live.close()
    live = testNotes(db)
    failing(FIND_NOTE, 1)
    expect(() => live.open(id)).toThrow("disk I/O error")
    expect(words(await loaded(live.open(id)))).toBe("hello")
  })

  it("does not stand for a purged note when one is written", async () => {
    const { id, note, page, heard } = await fresh()
    await page.send(note, type("hello"))
    failing(FIND_NOTE, 1)
    await pass(1_500)
    expect(heard.gone).toBe(0)
    expect(words(onDisk(sound, id))).toBe("hello")
  })

  it("loses nothing when the note is being folded", async () => {
    const { id, note, page } = await fresh()
    await page.send(note, type("hello"))
    failing(FOLD, 1)
    await live.close()
    live = testNotes(db)
    expect(words(await loaded(live.open(id)))).toBe("hello")
    expect(note.id).toBe(id)
  })

  it("writes the words and what search has of them together, or neither", async () => {
    const { id, note, page, heard } = await fresh()
    // Long enough after the last time that the words are read with the update, and written in its transaction.
    await pass(1_000)
    await page.send(note, type("zebra "))
    failing(INDEX, 1)
    await pass(250)
    expect(words(onDisk(sound, id))).toBe("")
    expect(found("zebra")).toBe(0)
    await pass(1_200)
    expect(heard.gone).toBe(0)
    expect(words(onDisk(sound, id))).toBe("zebra ")
    expect(found("zebra")).toBe(1)
  })
})
