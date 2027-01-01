/** The live document: written in time, folded, let go, its tree kept sound, and what a listener is told. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import * as Y from "yjs"
import { isDeepStrictEqual } from "node:util"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { findBreaks } from "../repair.js"
import {
  type Aftermath, type AfterUpdate, type Arrived, type Author, type Listener, type LiveNote, type LiveNotes,
} from "../live.js"
import { testNotes, writing } from "./in-process.js"
import {
  addBlock, addNoteRow, addParagraph, AGENT, blocks, children, loaded, onDisk, Page, PERSON, plain, read, textOf, writeStart, yes, diff, stateVector,
} from "./live-world.js"
import { ChangeRecorder } from "../change-record.js"
import { takenOut } from "../taken-out.js"

vi.mock("../taken-out.js", async (original) => ({
  ...(await original<typeof import("../taken-out.js")>()),
  takenOut: vi.fn(() => ({ late: [], unseen: new Set() })),
}))

vi.mock("../repair.js", async (original) => {
  const repair = await original<typeof import("../repair.js")>()
  return { ...repair, findBreaks: vi.fn(repair.findBreaks) }
})
const realRepair = await vi.importActual<typeof import("../repair.js")>("../repair.js")

let db: ReturnType<typeof initDb>
let live: LiveNotes

beforeAll(() => {
  db = initDb()
})
beforeEach(() => {
  vi.useFakeTimers()
  live = testNotes(db)
})
afterEach(async () => {
  await live.close()
  vi.useRealTimers()
})
afterAll(() => __closeDbForTest())

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

async function fresh(title = "A note"): Promise<{ id: string; note: LiveNote; page: Page }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, writing((doc) => ({ result: writeStart(doc, title) })), yes, "made")
  await pass(250)
  return { id, note, page: await Page.open(note) }
}

const logRows = (id: string): number =>
  db.prepare("SELECT count(*) FROM human_note_updates WHERE note_id = ?").pluck().get(id) as number
const row = (id: string) =>
  db.prepare("SELECT num, title, updated_by AS updatedBy FROM human_notes WHERE id = ?").get(id) as
    { num: number; title: string; updatedBy: string }
const found = (word: string): number[] =>
  db.prepare("SELECT rowid FROM human_notes_fts WHERE human_notes_fts MATCH ?").pluck().all(word) as number[]

const type = (words: string, at = 0) => (doc: Y.Doc) => textOf(doc, "first").insert(at, words)

describe("writing to the database", () => {
  it("has a change on disk within a quarter of a second, and only then says so", async () => {
    const { id, note, page } = await fresh()
    const saved: number[] = []
    note.listen({ saved: (seq) => saved.push(seq) })
    const [answer] = await page.send(note, type("hello"))
    const { seq } = answer as { seq: number }
    await pass(150)
    // Typing goes on, which does not put the write off.
    const [next] = await page.send(note, type("oh "))
    expect(saved).toEqual([])
    await pass(100)
    expect(saved).toEqual([(next as { seq: number }).seq])
    expect(saved[0]).toBeGreaterThan(seq)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("oh hello")
  })

  it("puts the title and the words in the search table with the document", async () => {
    const { id, note, page } = await fresh("Planning")
    await page.send(note, (doc) => doc.transact(() => {
      textOf(doc, "first").insert(0, "aardvark")
      const card = new Y.Map<unknown>([["id", "e1"], ["text", new Y.Text("pangolin")]])
      const box = blocks(doc).get("surface")!.get("prop:elements") as Y.Map<unknown>
      ;(box.get("value") as Y.Map<unknown>).set("e1", card)
    }))
    // Words are read once a note has been quiet a second.
    await pass(1_250)
    const { num } = row(id)
    expect(found("aardvark")).toContain(num)
    expect(found("pangolin")).toContain(num)
    expect(found("title:planning")).toContain(num)
    await page.send(note, (doc) => (blocks(doc).get("page")!.get("prop:title") as Y.Text).insert(0, "Holiday "))
    await pass(1_250)
    expect(row(id)).toMatchObject({ title: "Holiday Planning", updatedBy: "user:1" })
    expect(found("title:holiday")).toContain(num)
    expect(found("aardvark")).toContain(num)
  })

  it("gives search the words while somebody is still typing", async () => {
    const { id, note, page } = await fresh()
    // Two changes at a time: whatever words are read for the first, the second lands before they are written.
    const two = async (first: string): Promise<void> => {
      await page.send(note, type(first))
      await page.send(note, type("on "))
    }
    await two("early ")
    for (let at = 0; at < 40; at++) {
      await pass(70)
      await two("on ")
    }
    expect(found("early")).toEqual([row(id).num])
    expect(db.prepare("SELECT words_behind FROM human_notes WHERE id = ?").pluck().get(id)).toBe(1)
    await pass(3000)
    expect(db.prepare("SELECT words_behind FROM human_notes WHERE id = ?").pluck().get(id)).toBe(0)
  })

  it("says who wrote by what the caller says", async () => {
    const { id, note } = await fresh()
    await note.write(AGENT, writing((doc) => ({ result: textOf(doc, "first").insert(0, "by an agent") })), yes)
    await pass(250)
    expect(row(id).updatedBy).toBe("scribe")
    note.release()
  })

  it("keeps what it could not write, says nothing of it, and writes it later", async () => {
    const { id, note, page } = await fresh()
    const saved: number[] = []
    note.listen({ saved: (seq) => saved.push(seq) })
    db.exec("CREATE TRIGGER full BEFORE INSERT ON human_note_updates BEGIN SELECT RAISE(ABORT, 'full'); END")
    await page.send(note, type("kept"))
    await pass(1500)
    expect(saved).toEqual([])
    db.exec("DROP TRIGGER full")
    await pass(1000)
    expect(saved).toHaveLength(1)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("kept")
  })

  it("has code's write on disk before anybody hears of it", async () => {
    const { id, note } = await fresh()
    const onDiskWhenTold: string[] = []
    note.listen({ changed: () => onDiskWhenTold.push(textOf(onDisk(db, id), "first").toString()) })
    await note.write(AGENT, writing((doc) => ({ result: textOf(doc, "first").insert(0, "saved") })), yes)
    expect(onDiskWhenTold).toEqual(["saved"])
  })

  it("has a repair on disk before anybody hears of it", async () => {
    const { id, note, page } = await fresh()
    await page.send(note, (doc) => children(doc, "note").push(["first"]))
    await pass(250)
    const broken: number[] = []
    note.listen({ changed: () => broken.push(findBreaks(onDisk(db, id)).length) })
    await pass(2_100)
    expect(broken).toEqual([0])
  })

  it("takes back a write by code that the database would not take, and tells nobody", async () => {
    const { id, note, page } = await fresh()
    await page.send(note, type("typed "))
    const heard: unknown[] = []
    note.listen({ changed: (update) => heard.push(update) })
    db.exec("CREATE TRIGGER full BEFORE INSERT ON human_note_updates BEGIN SELECT RAISE(ABORT, 'full'); END")
    await expect(note.write(AGENT, writing((doc) => ({ result: textOf(doc, "first").insert(0, "agent ") })), yes))
      .resolves.toEqual({ refused: "busy" })
    db.exec("DROP TRIGGER full")
    expect(heard).toEqual([])
    expect(textOf(await loaded(note), "first").toString()).toBe("typed ")
    await pass(1_100)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("typed ")
  })

  it("writes what is waiting when it is closed", async () => {
    const { id, note, page } = await fresh()
    await page.send(note, type("late"))
    await live.close()
    expect(textOf(onDisk(db, id), "first").toString()).toBe("late")
    expect(logRows(id)).toBe(0)
    await expect(stateVector(note)).rejects.toThrow(/let go/)
  })

  it("says a discarded note is gone, to its listeners and to whoever holds it", async () => {
    const { id, note, page } = await fresh()
    let gone = 0
    note.listen({ gone: () => gone++ })
    const [update] = page.make(type("late"))
    live.discard(id)
    expect(gone).toBe(1)
    expect(await note.apply(update, PERSON)).toEqual({ refused: "gone" })
    await expect(note.write(AGENT, writing(() => ({ result: 1 })), yes)).resolves.toEqual({ refused: "gone" })
    await pass(250)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("")
  })

  it("writes nothing more of a purged note", async () => {
    const { id, note, page } = await fresh()
    let gone = 0
    note.listen({ gone: () => gone++ })
    db.prepare("UPDATE human_notes SET purged_at = ? WHERE id = ?").run(new Date().toISOString(), id)
    await page.send(note, type("gone"))
    await pass(250)
    expect(gone).toBe(1)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("")
    expect(() => live.open(id)).toThrow(/no note/)
  })
})

describe("letting go and loading", () => {
  it("lets a note go after a quiet minute with nobody holding it, folded, with no deleted text", async () => {
    const { id, note, page } = await fresh()
    const second = live.open(id)
    await page.send(note, type("secret words"))
    await page.send(note, (doc) => textOf(doc, "first").delete(0, 7))
    await pass(250)
    note.release()
    await pass(120_000)
    // Somebody still holds it.
    expect(logRows(id)).toBeGreaterThan(0)
    second.release()
    await pass(59_000)
    const third = live.open(id)
    third.release()
    await pass(59_000)
    expect(logRows(id)).toBeGreaterThan(0)
    await pass(2_000)
    expect(logRows(id)).toBe(0)
    const state = db.prepare("SELECT state FROM human_note_docs WHERE note_id = ?").pluck().get(id) as Buffer
    expect(state.includes("words")).toBe(true)
    expect(state.includes("secret")).toBe(false)
    const again = live.open(id)
    expect(textOf(await loaded(again), "first").toString()).toBe("words")
  })

  it("loads what a killed gateway left in the log", async () => {
    const { id, note, page } = await fresh()
    await page.send(note, type("one "))
    await pass(250)
    await page.send(note, type("two ", 4))
    await pass(250)
    // As a process that stops without closing: a second gateway reads only the database.
    const other = testNotes(db)
    expect(textOf(await loaded(await other.open(id)), "first").toString()).toBe("one two ")
    await other.close()
  })

  it("does nothing until a note is opened", async () => {
    const timers = vi.getTimerCount()
    await await testNotes(db).close()
    expect(vi.getTimerCount()).toBe(timers)
  })
})

describe("what a page sends", () => {
  it("tells every listener at once, with whose it was", async () => {
    const { note, page } = await fresh()
    const other = await Page.open(note)
    const heard: unknown[] = []
    note.listen({ changed: (update, from) => {
      heard.push(from)
      other.receive(update)
    } })
    await page.send(note, type("shared"))
    expect(heard).toEqual([page.connection])
    expect(plain(other.doc)).toEqual(plain(page.doc))
  })

  it("waits for what it needs, and is then applied by itself", async () => {
    const { id, note, page } = await fresh()
    const [first] = page.make(type("a"))
    const [second] = page.make(type("b", 1))
    const [third] = page.make(type("c", 2))
    const heard: { from: Listener | undefined; update: Uint8Array }[] = []
    note.listen({ changed: (update, from) => heard.push({ from, update }) })
    const results: unknown[] = []
    const names = new Map<Listener, string>([[{}, "first"], [{}, "second"], [{}, "third"]])
    const [one, two, three] = names.keys()
    for (const [update, from] of [[third, three], [second, two]] as const) {
      expect(await note.apply(update, PERSON, { from, applied: (result) => results.push([names.get(from), result]) }))
        .toEqual({ waiting: true })
    }
    await pass(250)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("")
    expect(heard).toEqual([])
    expect(textOf(await loaded(note), "first").toString()).toBe("")
    await note.apply(first, PERSON, { from: one })
    expect(textOf(await loaded(note), "first").toString()).toBe("abc")
    expect(heard.map(({ from }) => names.get(from!))).toEqual(["first", "second", "third"])
    expect(results.map((result) => (result as [string])[0])).toEqual(["second", "third"])
    // Each was told as one change of its own.
    expect(heard.map((one) => Y.decodeUpdate(one.update).structs.length)).toEqual([1, 1, 1])
  })

  it("never gives anybody words removed since, when their update is sent again", async () => {
    const { note, page } = await fresh()
    // A's words are applied, and the confirmation is lost.
    const [words] = page.make(type("secretive"))
    await note.apply(words, PERSON)
    const owner = await Page.open(note)
    await owner.send(note, (doc) => textOf(doc, "first").delete(0, textOf(doc, "first").length))
    // B is given access, and A sends the same again.
    const b = await Page.open(note)
    const sentToB: Uint8Array[] = []
    note.listen({ changed: (update) => sentToB.push(update) })
    await note.apply(words, PERSON)
    await note.apply(Y.mergeUpdates([words, ...page.make(type("!", 0))]), PERSON)
    sentToB.push(await diff(note), await diff(note, Y.encodeStateVector(b.doc)))
    expect(sentToB.length).toBeGreaterThan(2)
    for (const update of sentToB) expect(Buffer.from(update).includes("secretive")).toBe(false)
  })

  it("never gives anybody words put into a block that had been removed", async () => {
    const { note, page } = await fresh()
    await page.send(note, (doc) => addParagraph(doc, "short", ""))
    const late = await Page.open(note)
    await page.send(note, (doc) => doc.transact(() => {
      children(doc, "note").delete(children(doc, "note").toArray().indexOf("short"), 1)
      blocks(doc).delete("short")
    }))
    const sent: Uint8Array[] = []
    note.listen({ changed: (update) => sent.push(update) })
    await late.send(note, (doc) => textOf(doc, "short").insert(0, "secretive"))
    sent.push(await diff(note))
    for (const update of sent) expect(Buffer.from(update).includes("secretive")).toBe(false)
  })

  it("holds an update whose deletions name what is missing", async () => {
    const { note, page } = await fresh()
    const [types] = page.make(type("abc"))
    const [erases] = page.make((doc) => textOf(doc, "first").delete(0, 1))
    expect(await note.apply(erases, PERSON)).toEqual({ waiting: true })
    await note.apply(types, PERSON)
    expect(textOf(await loaded(note), "first").toString()).toBe("bc")
  })

  it("drops what waits from a listener that goes, and what may no longer be applied", async () => {
    const { note, page } = await fresh()
    const [first] = page.make(type("a"))
    const [second] = page.make(type("b", 1))
    const leaving: Listener = {}
    const off = note.listen(leaving)
    await note.apply(second, PERSON, { from: leaving })
    off()
    await note.apply(first, PERSON)
    expect(textOf(await loaded(note), "first").toString()).toBe("a")

    const [third] = page.make(type("c", 2))
    const applied: unknown[] = []
    await note.apply(third, PERSON, { may: () => false, applied: (result) => applied.push(result) })
    await note.apply(second, PERSON)
    expect(textOf(await loaded(note), "first").toString()).toBe("ab")
    expect(applied).toEqual([{ refused: "denied" }])
  })

  it("applies an update sent twice while it waits only once", async () => {
    const { note, page } = await fresh()
    const [first] = page.make(type("a"))
    const [second] = page.make(type("b", 1))
    const connection: Listener = {}
    let applied = 0
    for (let i = 0; i < 2; i++) await note.apply(second, PERSON, { from: connection, applied: () => applied++ })
    await note.apply(first, PERSON)
    expect(applied).toBe(1)
  })

  it("holds only so many bytes of one connection", async () => {
    const { note, page } = await fresh()
    // Settings, not words, of 1.5 MB each, in a block the note has not had yet.
    const [makes] = page.make((doc) => void addBlock(doc, "late", "affine:paragraph"))
    const settings = ["one", "two", "three"].map((name) =>
      page.make((doc) => void blocks(doc).get("late")!.set(`prop:${name}`, "x".repeat(1.5 * 1024 * 1024)))[0])
    const connection: Listener = {}
    let applied = 0
    for (const update of settings) {
      expect(await note.apply(update, PERSON, { from: connection, applied: () => applied++ })).toEqual({ waiting: true })
    }
    await note.apply(makes, PERSON)
    expect(applied).toBe(2)
    expect(blocks(await loaded(note)).get("late")!.has("prop:three")).toBe(false)
  })

  it("holds the same update once, and only so much of each connection", async () => {
    const { note, page } = await fresh()
    const [first] = page.make(type("a"))
    const later = Array.from({ length: 300 }, (_, i) => page.make(type("b", i + 1))[0])
    const [one, two]: Listener[] = [{}, {}]
    const applied: Listener[] = []
    for (const update of [later[0], later[0], ...later]) {
      expect(await note.apply(update, PERSON, { from: one, applied: () => applied.push(one) })).toEqual({ waiting: true })
    }
    const last = later.at(-1)!
    // Another connection's is held however much the first has waiting.
    await note.apply(last, PERSON, { from: two, applied: () => applied.push(two) })
    await note.apply(first, PERSON)
    expect(applied.filter((from) => from === one)).toHaveLength(256)
    // What was not held comes with the page's sync, and then the other connection's fits.
    await note.apply(Y.encodeStateAsUpdate(page.doc, await stateVector(note)), PERSON)
    expect(applied.filter((from) => from === two)).toHaveLength(1)
    expect(textOf(await loaded(note), "first").toString()).toBe(`a${"b".repeat(300)}`)
  })

  it("takes an update sent again as applied, and says it is saved again", async () => {
    const { note, page } = await fresh()
    const [update] = page.make(type("once"))
    const first = await note.apply(update, PERSON)
    await pass(250)
    // The confirmation was lost, and the page sends it again on a new connection.
    const saved: number[] = []
    note.listen({ saved: (seq) => saved.push(seq) })
    expect(await note.apply(update, PERSON)).toEqual(first)
    expect(textOf(await loaded(note), "first").toString()).toBe("once")
    await pass(250)
    expect(saved).toEqual([(first as { seq: number }).seq])
  })

  /** For what is about size alone: the step for late words has each update recorded, which takes seconds for megabytes. */
  const withoutTheStep = async (): Promise<void> => {
    await live.close()
    live = testNotes(db, { afterUpdate: undefined })
  }

  it("is refused when it takes the words past 2 MB, and taken when it makes them fewer", async () => {
    await withoutTheStep()
    const { note, page } = await fresh()
    const big = "x".repeat(1024 * 1024)
    expect((await page.send(note, type(big)))[0]).toHaveProperty("seq")
    expect((await page.send(note, type(big)))[0]).toEqual({ refused: "large" })
    expect(textOf(await loaded(note), "first").length).toBe(big.length)
    await page.open(note)
    expect((await page.send(note, (doc) => textOf(doc, "first").delete(0, 512 * 1024)))[0]).toHaveProperty("seq")
    expect((await page.send(note, type("more")))[0]).toHaveProperty("seq")
    await expect(note.write(AGENT, writing((doc) => ({ result: textOf(doc, "first").insert(0, big + big) })), yes))
      .resolves.toEqual({ refused: "large" })
  })

  it("is refused when it takes the stored note past 8 MB with settings", async () => {
    const { note, page } = await fresh()
    const filled = (name: string) => (doc: Y.Doc) => void blocks(doc).get("first")!.set(name, "x".repeat(3 * 1024 * 1024))
    expect((await page.send(note, filled("prop:one")))[0]).toHaveProperty("seq")
    expect((await page.send(note, filled("prop:two")))[0]).toHaveProperty("seq")
    expect((await page.send(note, filled("prop:three")))[0]).toEqual({ refused: "large" })
    await page.open(note)
    // A note that large still takes what makes it smaller, and what only removes.
    expect((await page.send(note, (doc) => void blocks(doc).get("first")!.set("prop:one", "")))[0]).toHaveProperty("seq")
    expect((await page.send(note, (doc) => void blocks(doc).get("first")!.delete("prop:two")))[0]).toHaveProperty("seq")
    expect((await page.send(note, filled("prop:three")))[0]).toHaveProperty("seq")
  })

  it("lets a note past its size be mended and made smaller, and no bigger", async () => {
    const { id, note } = await fresh()
    note.release()
    await live.close()
    // As an undo leaves one: more words than a page may send.
    const doc = onDisk(db, id)
    const vector = Y.encodeStateVector(doc)
    textOf(doc, "first").insert(0, "x".repeat(3 * 1024 * 1024))
    children(doc, "note").push(["first"])
    db.prepare("INSERT INTO human_note_updates (note_id, seq, data) VALUES (?, 1000, ?)")
      .run(id, Buffer.from(Y.encodeStateAsUpdate(doc, vector)))
    // About size alone too, so without the step, which records each update and takes seconds for megabytes.
    live = testNotes(db, { afterUpdate: undefined })
    const again = live.open(id)
    const page = await Page.open(again)
    expect((await page.send(again, type("more")))[0]).toEqual({ refused: "large" })
    await page.open(again)
    await pass(2_100)
    expect(findBreaks(await loaded(again))).toEqual([])
    expect((await page.send(again, (copy) => textOf(copy, "first").delete(0, 1000)))[0]).toHaveProperty("seq")
  })

  it("takes nothing more from a connection it has refused", async () => {
    const { note, page } = await fresh()
    await page.send(note, type("kept"))
    expect((await page.send(note, (doc) => void addBlock(doc, "not plain", "affine:paragraph")))[0]).toEqual({ refused: "id" })
    // The cut after the refused paste only deletes, so it would fit.
    expect((await page.send(note, (doc) => textOf(doc, "first").delete(0, 4)))[0]).toEqual({ refused: "id" })
    expect(textOf(await loaded(note), "first").toString()).toBe("kept")
    await page.open(note)
    expect((await page.send(note, type("again ")))[0]).toHaveProperty("seq")
  })

  it("does not take a listener's failure for its own", async () => {
    const { note, page } = await fresh()
    note.listen({ changed: () => { throw new Error("broken") } })
    expect((await page.send(note, type("still")))[0]).toHaveProperty("seq")
  })
})

/** What a step for late words answers with when it has something to write. */
const append = (words: string, by: Author = PERSON): Aftermath => ({
  writes: [{ by, write: (doc) => {
    textOf(doc, "first").insert(textOf(doc, "first").length, words)
    return { copies: [], replaced: [] }
  } }],
  unplaced: [],
})

describe("the step for words that arrive late", () => {
  it("is told what arrived, and what it writes goes to disk with it", async () => {
    const seen: { added: number; by: unknown }[] = []
    const after: AfterUpdate = ({ added, by }) => {
      seen.push({ added: added.reduce((sum, [, , length]) => sum + length, 0), by })
      return append("!")
    }
    await live.close()
    live = testNotes(db, { afterUpdate: after })
    const { id, note, page } = await fresh()
    const heard: unknown[] = []
    note.listen({ changed: (_update, from) => heard.push(from) })
    const rows = logRows(id)
    await page.send(note, type("hey"))
    expect(seen).toEqual([{ added: 3, by: PERSON }])
    expect(heard).toEqual([page.connection, undefined])
    await pass(200)
    // One write, so a gateway that stops has both or neither.
    expect(logRows(id)).toBe(rows + 1)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("hey!")
  })

  it("writes each thing under its own writer, and gives what it could not place with whose it was", async () => {
    const unplaced = [{ by: PERSON, block: "gone", text: "lost words" }]
    await live.close()
    live = testNotes(db, { afterUpdate: () => ({ ...append(" beside", AGENT), unplaced }) })
    const { id, note, page } = await fresh()
    const heard: unknown[] = []
    const others: unknown[] = []
    note.listen({ unplaced: (items) => heard.push(...items) }, PERSON)
    note.listen({ unplaced: (items) => others.push(...items) }, { person: "user:2" })
    note.listen({ unplaced: (items) => others.push(...items) })
    await page.send(note, type("typed"))
    expect(heard).toEqual(unplaced.map((one) => ({ ...one, id: expect.any(String) })))
    expect(others).toEqual([])
    // Code wrote it, so it was on the disk, with the typing, before anybody heard of it.
    expect(textOf(onDisk(db, id), "first").toString()).toBe("typed beside")
    await pass(250)
    expect(row(id).updatedBy).toBe("scribe")
  })

  it("is given what was new and the record of it, with the text it took out", async () => {
    const seen: { words: string[]; cut: unknown[] }[] = []
    const after = ({ update, records, by }: Arrived): undefined => {
      // The last is the change this update is part of: here, this update alone.
      const current = records().at(-1)!
      expect(current.by).toEqual(by)
      const words = Y.decodeUpdate(update).structs
        .flatMap((struct) => (struct instanceof Y.Item && struct.content instanceof Y.ContentString ? [struct.content.str] : []))
      const cut = current.record.steps.flatMap((step) => step.cuts)
        .flatMap((one) => one.runs.map((run) => run[2]))
      seen.push({ words, cut })
    }
    await live.close()
    live = testNotes(db, { afterUpdate: after })
    const { note, page } = await fresh()
    // Leaving ends what somebody was typing, so that what follows is a change of its own.
    const leave = async (): Promise<void> => {
      note.listen({}, PERSON)()
      await note.stateVector(PERSON)
    }
    await leave()
    await page.send(note, type("abcdef"))
    await leave()
    await page.send(note, (doc) => doc.transact(() => {
      textOf(doc, "first").delete(1, 3)
      textOf(doc, "first").insert(1, "Z")
    }))
    await leave()
    // A whole state sent again with one word more, of which only the word is new.
    textOf(page.doc, "first").insert(0, "new ")
    await note.apply(Y.encodeStateAsUpdate(page.doc), PERSON)
    expect(seen).toEqual([{ words: ["abcdef"], cut: [] }, { words: ["Z"], cut: ["bcd"] }, { words: ["new "], cut: [] }])
  })

  it("asks what a page's update took out before recording it, and passes both halves of the answer on", async () => {
    const answer = { late: ["a word"], unseen: new Set(["1,2"]) }
    const given: unknown[] = []
    await live.close()
    live = testNotes(db, { afterUpdate: ({ taken }) => void given.push(taken) })
    const { note, page } = await fresh()
    const add = vi.spyOn(ChangeRecorder.prototype, "add")
    vi.mocked(takenOut).mockClear().mockReturnValueOnce(answer)
    await page.send(note, type("typed"))
    expect(takenOut).toHaveBeenCalledTimes(1)
    expect(vi.mocked(takenOut).mock.invocationCallOrder[0]).toBeLessThan(add.mock.invocationCallOrder[0])
    expect(add.mock.calls[0][1]).toMatchObject({ unseen: answer.unseen })
    expect(given).toEqual([answer])
    add.mockRestore()
  })

  it("is run for an update that only deletes or names deletions, and not for one sent again that does neither", async () => {
    let runs = 0
    await live.close()
    live = testNotes(db, { afterUpdate: () => void runs++ })
    const { note, page } = await fresh()
    const [typed] = page.make(type("typed"))
    await note.apply(typed, PERSON)
    await note.apply(typed, PERSON)
    expect(runs).toBe(1)
    await page.send(note, (doc) => textOf(doc, "first").delete(0, 2))
    expect(runs).toBe(2)
    await note.apply(Y.encodeStateAsUpdate(page.doc), PERSON)
    expect(runs).toBe(3)
  })

  it("tells whose words went in a block that somebody who had not seen them deleted", async () => {
    const OTHER: Author = { person: "user:2" }
    // Whose units the list of deletions names, in the update the step is given.
    const named: number[][] = []
    // What the module for late words asks: the words this update took out that its list of deletions does not name.
    const notNamed = (tr: Y.Transaction, update: Uint8Array): string => {
      const named = Y.decodeUpdate(update).ds
      let words = ""
      Y.iterateDeletedStructs(tr, tr.deleteSet, (item) => {
        if (!(item instanceof Y.Item) || !(item.content instanceof Y.ContentString)) return
        const { client, clock } = item.id
        words += [...item.content.str].filter((_, i) => !Y.isDeleted(named, Y.createID(client, clock + i))).join("")
      })
      return words
    }
    await live.close()
    live = testNotes(db, {
      afterUpdate: ({ update, added, taken, by }) => {
        if (added.length || !isDeepStrictEqual(by, PERSON)) return
        named.push([...Y.decodeUpdate(update).ds.clients.keys()])
        return { writes: [], unplaced: (taken.late as string[]).map((text) => ({ by: OTHER, block: "first", text })) }
      },
    })
    const { note, page } = await fresh()
    await page.send(note, type("seen. "))
    const gone = await Page.open(note)
    const theirs = await Page.open(note)
    for (const update of theirs.make((doc) => textOf(doc, "first").insert(6, "unseen"))) await note.apply(update, OTHER)
    const heard: unknown[] = []
    note.listen({ unplaced: (items) => heard.push(...items) }, OTHER)
    vi.mocked(takenOut).mockImplementationOnce((tr, update) => ({ late: [notNamed(tr, update)], unseen: new Set() }))
    // Deletions and nothing else.
    await gone.send(note, (doc) => {
      doc.transact(() => {
        blocks(doc).delete("first")
        children(doc, "note").delete(0, children(doc, "note").length)
      })
    })
    expect(heard).toEqual([{ id: expect.any(String), by: OTHER, block: "first", text: "unseen" }])
    expect(named).toHaveLength(1)
    expect(named[0]).not.toContain(theirs.doc.clientID)
  })

  it("does not lose the update when what it took out cannot be asked", async () => {
    let runs = 0
    await live.close()
    live = testNotes(db, { afterUpdate: () => void runs++ })
    const { id, note, page } = await fresh()
    vi.mocked(takenOut).mockImplementationOnce(() => {
      throw new Error("broken")
    })
    expect((await page.send(note, type("safe")))[0]).toHaveProperty("seq")
    await pass(250)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("safe")
    expect(runs).toBe(0)
  })

  it("makes the other writes and tells what it could not place when one write fails", async () => {
    const broken = { by: PERSON, write: (): never => { throw new Error("broken") } }
    const refused = { by: PERSON, write: (doc: Y.Doc) => {
      addBlock(doc, "not plain", "affine:paragraph")
      return { copies: [], replaced: [] }
    } }
    const unplaced = [{ by: PERSON, block: null, text: "lost words" }]
    const writes = [broken, refused, ...append(" beside").writes]
    await live.close()
    live = testNotes(db, { afterUpdate: () => ({ writes, unplaced }) })
    const { note, page } = await fresh()
    const heard: unknown[] = []
    note.listen({ unplaced: (items) => heard.push(...items) }, PERSON)
    expect((await page.send(note, type("typed")))[0]).toHaveProperty("seq")
    expect(textOf(await loaded(note), "first").toString()).toBe("typed beside")
    expect(heard).toEqual(unplaced.map((one) => ({ ...one, id: expect.any(String) })))
  })

  it("does not lose the update when it fails", async () => {
    await live.close()
    live = testNotes(db, { afterUpdate: () => { throw new Error("broken") } })
    const { note, page } = await fresh()
    expect((await page.send(note, type("safe")))[0]).toHaveProperty("seq")
    expect(textOf(await loaded(note), "first").toString()).toBe("safe")
  })
})

/** Lists `id` a second time, as two people who move one block at once do. */
const listTwice = (id: string) => (doc: Y.Doc) => children(doc, "note").push([id])
const count = async (note: LiveNote, id: string): Promise<number> =>
  children(await loaded(note), "note").toArray().filter((child) => child === id).length

describe("a note whose tree cannot be read or mended", () => {
  afterEach(() => vi.mocked(findBreaks).mockReset().mockImplementation(realRepair.findBreaks))

  it("does not stop the other notes being written at shutdown", async () => {
    // Opened first, so let go of first: it is the one whose tree cannot be read.
    await fresh()
    const two = await fresh()
    await two.page.send(two.note, type("unwritten"))
    vi.mocked(findBreaks).mockImplementationOnce(() => {
      throw new Error("broken")
    })
    await live.close()
    expect(textOf(onDisk(db, two.id), "first").toString()).toBe("unwritten")
  })

  it("is written and opened when its words cannot be read for search", async () => {
    const { id, note, page } = await fresh()
    const unreadable = vi.spyOn(Y.Text.prototype as { toString(): string }, "toString").mockImplementation(() => {
      throw new Error("broken")
    })
    onTestFinished(() => unreadable.mockRestore())
    await page.send(note, type("kept"))
    await pass(250)
    note.release()
    await live.close()
    live = testNotes(db)
    const again = live.open(id)
    unreadable.mockRestore()
    expect(textOf(onDisk(db, id), "first").toString()).toBe("kept")
    expect(textOf(await loaded(again), "first").toString()).toBe("kept")
  })

  it("lets nothing out of the repair timer", async () => {
    const { note, page } = await fresh()
    await page.send(note, listTwice("first"))
    vi.mocked(findBreaks).mockImplementation(() => {
      throw new Error("broken")
    })
    await pass(2_100)
    expect((await page.send(note, type("still")))[0]).toHaveProperty("seq")
  })

  it.each(["note", "page"])("is mended when the %s block's list of children has been deleted", async (which) => {
    const { id, note, page } = await fresh()
    const lost = [...blocks(await loaded(note)).entries()]
      .find(([, block]) => block.get("sys:flavour") === `affine:${which}`)![0]
    expect((await page.send(note, (doc) => void blocks(doc).get(lost)!.delete("sys:children")))[0]).toHaveProperty("seq")
    const copied = await Promise.all([read(note, (copy) => findBreaks(copy)), pass(2_100)])
    expect(copied[0]).toEqual([])
    expect(findBreaks(await loaded(note))).toEqual([])
    await expect(note.write(AGENT, writing((copy) => ({ result: textOf(copy, "first").insert(0, "after") })), yes))
      .resolves.toHaveProperty("seq")
    note.release()
    await pass(61_000)
    expect(findBreaks(onDisk(db, id))).toEqual([])
    expect(logRows(id)).toBe(0)
  })
})

describe("a broken tree", () => {
  async function twoBlocks() {
    const made = await fresh()
    await made.page.send(made.note, (doc) => {
      addParagraph(doc, "one", "1")
      addParagraph(doc, "two", "2")
    })
    return made
  }

  it("is mended after 2 seconds, and only what was broken both times", async () => {
    const { id, note, page } = await twoBlocks()
    await page.send(note, listTwice("one"))
    await pass(1_500)
    await page.send(note, listTwice("two"))
    await pass(600)
    expect([await count(note, "one"), await count(note, "two")]).toEqual([1, 2])
    await pass(1_500)
    expect(await count(note, "two")).toBe(2)
    await pass(600)
    expect(await count(note, "two")).toBe(1)
    await pass(250)
    expect(findBreaks(onDisk(db, id))).toEqual([])
  })

  it("is left alone when the second half of an action comes late", async () => {
    const { note, page } = await twoBlocks()
    // A change of kind in two updates: the block is out of its list in between.
    await page.send(note, (doc) => children(doc, "note").delete(children(doc, "note").toArray().indexOf("one"), 1))
    await pass(1_900)
    await page.send(note, listTwice("one"))
    await pass(10_000)
    expect(await count(note, "one")).toBe(1)
    expect(children(await loaded(note), "note").toArray()).toEqual(["first", "two", "one"])
  })

  it("is mended when the second half never comes", async () => {
    const { note, page } = await twoBlocks()
    await page.send(note, (doc) => children(doc, "note").delete(children(doc, "note").toArray().indexOf("one"), 1))
    await pass(2_100)
    expect(await count(note, "one")).toBe(1)
  })

  it("is found again when the note is loaded", async () => {
    const { id, note, page } = await twoBlocks()
    await page.send(note, listTwice("one"))
    await live.close()
    live = testNotes(db)
    const again = live.open(id)
    expect(await count(again, "one")).toBe(2)
    await pass(2_100)
    expect(await count(again, "one")).toBe(1)
  })

  it("holds back a save until it is sound, so that the save is made to the mended note", async () => {
    const { note, page } = await twoBlocks()
    await page.send(note, listTwice("one"))
    let seen: number | undefined
    const saving = note.write(AGENT, writing((doc) => ({ result: (seen = findBreaks(doc).length) })), yes)
    await pass(1_000)
    expect(seen).toBeUndefined()
    await pass(1_100)
    await expect(saving).resolves.toHaveProperty("seq")
    expect(seen).toBe(0)
  })

  it("goes on with a save as soon as the other half arrives", async () => {
    const { note, page } = await twoBlocks()
    await page.send(note, (doc) => children(doc, "note").delete(children(doc, "note").toArray().indexOf("one"), 1))
    const saving = note.write(AGENT, writing((doc) => ({ result: children(doc, "note").toArray() })), yes)
    await pass(100)
    await page.send(note, listTwice("one"))
    await expect(saving).resolves.toMatchObject({ result: ["first", "two", "one"] })
  })

  it("gives a reader a mended copy and turns a save away, if it is still broken after 2 seconds", async () => {
    const { note, page } = await twoBlocks()
    await page.send(note, listTwice("one"))
    await pass(1_000)
    const reading = read(note, (copy) => findBreaks(copy).length)
    let ran = false
    const saving = note.write(AGENT, writing(() => ({ result: (ran = true) })), yes)
    await pass(900)
    await page.send(note, listTwice("two"))
    await pass(1_200)
    await expect(reading).resolves.toBe(0)
    await expect(saving).resolves.toEqual({ refused: "busy" })
    expect(ran).toBe(false)
    // The note is left to mend itself, a break at a time.
    expect(await count(note, "two")).toBe(2)
    await pass(2_000)
    expect(await count(note, "two")).toBe(1)
  })

  it("is not let go of while something waits on it", async () => {
    const { note, page } = await twoBlocks()
    await page.send(note, listTwice("one"))
    const reading = read(note, (copy) => plain(copy))
    note.release()
    await pass(61_000)
    await expect(reading).resolves.toBeDefined()
  })

  it("is not written by a repair when it is sound", async () => {
    const { id, note, page } = await twoBlocks()
    await page.send(note, (doc) => void addBlock(doc, "three", "affine:paragraph", "note"))
    await pass(250)
    const rows = logRows(id)
    await pass(10_000)
    expect(logRows(id)).toBe(rows)
  })
})

describe("code", () => {
  it("changes nothing by writing to what it reads", async () => {
    const { note } = await fresh()
    await read(note, (copy) => textOf(copy, "first").insert(0, "not kept"))
    expect(textOf(await loaded(note), "first").toString()).toBe("")
  })

  it("changes nothing when it fails part way", async () => {
    const { note } = await fresh()
    await expect(note.write(AGENT, writing((doc) => {
      textOf(doc, "first").insert(0, "half")
      throw new Error("no")
    }), yes)).rejects.toThrow("no")
    expect(textOf(await loaded(note), "first").toString()).toBe("")
  })

  it("writes under one writer, however often", async () => {
    const { note } = await fresh()
    for (let i = 0; i < 5; i++) await note.write(AGENT, writing((doc) => ({ result: textOf(doc, "first").insert(0, "x") })), yes)
    expect(Y.decodeStateVector(await stateVector(note)).size).toBe(1)
  })

  it("writes under a new writer after the note is loaded again, so that no number is used twice", async () => {
    const { id, note } = await fresh()
    note.release()
    await live.close()
    live = testNotes(db)
    const again = live.open(id)
    await again.write(AGENT, writing((doc) => ({ result: textOf(doc, "first").insert(0, "x") })), yes)
    expect(Y.decodeStateVector(await stateVector(again)).size).toBe(2)
  })
})
