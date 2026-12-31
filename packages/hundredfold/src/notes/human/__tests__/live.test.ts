/** The live document: written in time, folded, let go, its tree kept sound, and what a listener is told. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { findBreaks } from "../repair.js"
import { createLiveNotes, type AfterUpdate, type LiveNote, type LiveNotes } from "../live.js"
import {
  addBlock, addNoteRow, addParagraph, AGENT, blocks, children, loaded, onDisk, Page, PERSON, plain, textOf, writeStart,
} from "./live-world.js"

let db: ReturnType<typeof initDb>
let live: LiveNotes

beforeAll(() => {
  db = initDb()
})
beforeEach(() => {
  vi.useFakeTimers()
  live = createLiveNotes(db)
})
afterEach(() => {
  live.close()
  vi.useRealTimers()
})
afterAll(() => __closeDbForTest())

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)

async function fresh(title = "A note"): Promise<{ id: string; note: LiveNote; page: Page }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, (doc) => ({ result: writeStart(doc, title) }), "made")
  await pass(250)
  return { id, note, page: new Page(note) }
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
    const [answer] = page.send(note, type("hello"))
    const { seq } = answer as { seq: number }
    await pass(150)
    // Typing goes on, which does not put the write off.
    const [next] = page.send(note, type("oh "))
    expect(saved).toEqual([])
    await pass(100)
    expect(saved).toEqual([(next as { seq: number }).seq])
    expect(saved[0]).toBeGreaterThan(seq)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("oh hello")
  })

  it("puts the title and the words in the search table with the document", async () => {
    const { id, note, page } = await fresh("Planning")
    page.send(note, (doc) => doc.transact(() => {
      textOf(doc, "first").insert(0, "aardvark")
      const card = new Y.Map<unknown>([["id", "e1"], ["text", new Y.Text("pangolin")]])
      const box = blocks(doc).get("surface")!.get("prop:elements") as Y.Map<unknown>
      ;(box.get("value") as Y.Map<unknown>).set("e1", card)
    }))
    await pass(250)
    const { num } = row(id)
    expect(found("aardvark")).toContain(num)
    expect(found("pangolin")).toContain(num)
    expect(found("title:planning")).toContain(num)
    page.send(note, (doc) => (blocks(doc).get("page")!.get("prop:title") as Y.Text).insert(0, "Holiday "))
    await pass(250)
    expect(row(id)).toMatchObject({ title: "Holiday Planning", updatedBy: "user:1" })
    expect(found("title:holiday")).toContain(num)
    expect(found("aardvark")).toContain(num)
  })

  it("says who wrote by what the caller says", async () => {
    const { id, note } = await fresh()
    await note.write(AGENT, (doc) => ({ result: textOf(doc, "first").insert(0, "by an agent") }))
    await pass(250)
    expect(row(id).updatedBy).toBe("scribe")
    note.release()
  })

  it("keeps what it could not write, says nothing of it, and writes it later", async () => {
    const { id, note, page } = await fresh()
    const saved: number[] = []
    note.listen({ saved: (seq) => saved.push(seq) })
    db.exec("CREATE TRIGGER full BEFORE INSERT ON human_note_updates BEGIN SELECT RAISE(ABORT, 'full'); END")
    page.send(note, type("kept"))
    await pass(1500)
    expect(saved).toEqual([])
    db.exec("DROP TRIGGER full")
    await pass(1000)
    expect(saved).toHaveLength(1)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("kept")
  })

  it("writes what is waiting when it is closed", async () => {
    const { id, note, page } = await fresh()
    page.send(note, type("late"))
    live.close()
    expect(textOf(onDisk(db, id), "first").toString()).toBe("late")
    expect(logRows(id)).toBe(0)
    expect(() => note.stateVector()).toThrow(/let go/)
  })

  it("writes nothing more of a purged note", async () => {
    const { id, note, page } = await fresh()
    db.prepare("UPDATE human_notes SET purged_at = ? WHERE id = ?").run(new Date().toISOString(), id)
    page.send(note, type("gone"))
    await pass(250)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("")
    expect(() => live.open(id)).toThrow(/no note/)
  })
})

describe("letting go and loading", () => {
  it("lets a note go after a quiet minute with nobody holding it, folded, with no deleted text", async () => {
    const { id, note, page } = await fresh()
    const second = live.open(id)
    page.send(note, type("secret words"))
    page.send(note, (doc) => textOf(doc, "first").delete(0, 7))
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
    expect(textOf(loaded(again), "first").toString()).toBe("words")
  })

  it("loads what a killed gateway left in the log", async () => {
    const { id, note, page } = await fresh()
    page.send(note, type("one "))
    await pass(250)
    page.send(note, type("two ", 4))
    await pass(250)
    // As a process that stops without closing: a second gateway reads only the database.
    const other = createLiveNotes(db)
    expect(textOf(loaded(other.open(id)), "first").toString()).toBe("one two ")
    other.close()
  })

  it("does nothing until a note is opened", () => {
    const timers = vi.getTimerCount()
    createLiveNotes(db).close()
    expect(vi.getTimerCount()).toBe(timers)
  })
})

describe("what a page sends", () => {
  it("tells every listener at once, with whose it was", async () => {
    const { note, page } = await fresh()
    const other = new Page(note)
    const heard: unknown[] = []
    note.listen({ changed: (update, from) => {
      heard.push(from)
      other.receive(update)
    } })
    page.send(note, type("shared"))
    expect(heard).toEqual([page])
    expect(plain(other.doc)).toEqual(plain(page.doc))
  })

  it("waits for what it needs, and is then applied by itself", async () => {
    const { id, note, page } = await fresh()
    const [first] = page.make(type("a"))
    const [second] = page.make(type("b", 1))
    const [third] = page.make(type("c", 2))
    const heard: { from: unknown; update: Uint8Array }[] = []
    note.listen({ changed: (update, from) => heard.push({ from, update }) })
    const results: unknown[] = []
    for (const [update, name] of [[third, "third"], [second, "second"]] as const) {
      expect(note.apply(update, PERSON, { from: name, applied: (result) => results.push([name, result]) }))
        .toEqual({ waiting: true })
    }
    await pass(250)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("")
    expect(heard).toEqual([])
    expect(textOf(loaded(note), "first").toString()).toBe("")
    note.apply(first, PERSON, { from: "first" })
    expect(textOf(loaded(note), "first").toString()).toBe("abc")
    expect(heard.map((one) => one.from)).toEqual(["first", "second", "third"])
    expect(results.map((result) => (result as [string])[0])).toEqual(["second", "third"])
    // Each was told as one change of its own.
    expect(heard.map((one) => Y.decodeUpdate(one.update).structs.length)).toEqual([1, 1, 1])
  })

  it("keeps only so much that waits, and drops the oldest", async () => {
    const { note, page } = await fresh()
    const [first] = page.make(type("a"))
    const later = Array.from({ length: 300 }, (_, i) => page.make(type("b", i + 1))[0])
    const applied: number[] = []
    later.forEach((update, i) => note.apply(update, PERSON, { applied: () => applied.push(i) }))
    note.apply(first, PERSON)
    // The oldest are gone, so what needs them still waits for the page's sync.
    expect(applied).toEqual([])
    note.apply(Y.encodeStateAsUpdate(page.doc, note.stateVector()), PERSON)
    expect(applied).toHaveLength(256)
    expect(textOf(loaded(note), "first").toString()).toBe(`a${"b".repeat(300)}`)
  })

  it("takes an update sent again as applied", async () => {
    const { note, page } = await fresh()
    const [update] = page.make(type("once"))
    const first = note.apply(update, PERSON)
    expect(note.apply(update, PERSON)).toEqual(first)
    expect(textOf(loaded(note), "first").toString()).toBe("once")
  })

  it("is refused when it takes the words past 2 MB", async () => {
    const { note, page } = await fresh()
    const big = "x".repeat(1024 * 1024)
    expect(page.send(note, type(big))[0]).toHaveProperty("seq")
    expect(page.send(note, type(big))[0]).toEqual({ refused: "large" })
    expect(textOf(loaded(note), "first").length).toBe(big.length)
    // What makes it smaller is still taken, and then there is room.
    page.open(note)
    expect(page.send(note, (doc) => textOf(doc, "first").delete(0, 512 * 1024))[0]).toHaveProperty("seq")
    expect(page.send(note, type("more"))[0]).toHaveProperty("seq")
  })

  it("does not take a listener's failure for its own", async () => {
    const { note, page } = await fresh()
    note.listen({ changed: () => { throw new Error("broken") } })
    expect(page.send(note, type("still"))[0]).toHaveProperty("seq")
  })
})

describe("the step for words that arrive late", () => {
  it("is told what arrived, and what it writes goes to disk with it", async () => {
    const seen: { added: number; by: unknown }[] = []
    const after: AfterUpdate = ({ added, by }) => {
      seen.push({ added: added.reduce((sum, [, , length]) => sum + length, 0), by })
      return (doc) => {
        textOf(doc, "first").insert(textOf(doc, "first").length, "!")
        return { copies: [], replaced: [] }
      }
    }
    live.close()
    live = createLiveNotes(db, { afterUpdate: after })
    const { id, note, page } = await fresh()
    const heard: unknown[] = []
    note.listen({ changed: (_update, from) => heard.push(from) })
    const rows = logRows(id)
    page.send(note, type("hey"))
    expect(seen).toEqual([{ added: 3, by: PERSON }])
    expect(heard).toEqual([page, undefined])
    await pass(200)
    // One write, so a gateway that stops has both or neither.
    expect(logRows(id)).toBe(rows + 1)
    expect(textOf(onDisk(db, id), "first").toString()).toBe("hey!")
  })

  it("does not lose the update when it fails", async () => {
    live.close()
    live = createLiveNotes(db, { afterUpdate: () => () => { throw new Error("broken") } })
    const { note, page } = await fresh()
    expect(page.send(note, type("safe"))[0]).toHaveProperty("seq")
    expect(textOf(loaded(note), "first").toString()).toBe("safe")
  })
})

/** Lists `id` a second time, as two people who move one block at once do. */
const listTwice = (id: string) => (doc: Y.Doc) => children(doc, "note").push([id])
const count = (note: LiveNote, id: string): number =>
  children(loaded(note), "note").toArray().filter((child) => child === id).length

describe("a broken tree", () => {
  async function twoBlocks() {
    const made = await fresh()
    made.page.send(made.note, (doc) => {
      addParagraph(doc, "one", "1")
      addParagraph(doc, "two", "2")
    })
    return made
  }

  it("is mended after 2 seconds, and only what was broken both times", async () => {
    const { id, note, page } = await twoBlocks()
    page.send(note, listTwice("one"))
    await pass(1_500)
    page.send(note, listTwice("two"))
    await pass(600)
    expect([count(note, "one"), count(note, "two")]).toEqual([1, 2])
    await pass(1_500)
    expect(count(note, "two")).toBe(2)
    await pass(600)
    expect(count(note, "two")).toBe(1)
    await pass(250)
    expect(findBreaks(onDisk(db, id))).toEqual([])
  })

  it("is left alone when the second half of an action comes late", async () => {
    const { note, page } = await twoBlocks()
    // A change of kind in two updates: the block is out of its list in between.
    page.send(note, (doc) => children(doc, "note").delete(children(doc, "note").toArray().indexOf("one"), 1))
    await pass(1_900)
    page.send(note, listTwice("one"))
    await pass(10_000)
    expect(count(note, "one")).toBe(1)
    expect(children(loaded(note), "note").toArray()).toEqual(["first", "two", "one"])
  })

  it("is mended when the second half never comes", async () => {
    const { note, page } = await twoBlocks()
    page.send(note, (doc) => children(doc, "note").delete(children(doc, "note").toArray().indexOf("one"), 1))
    await pass(2_100)
    expect(count(note, "one")).toBe(1)
  })

  it("is found again when the note is loaded", async () => {
    const { id, note, page } = await twoBlocks()
    page.send(note, listTwice("one"))
    live.close()
    live = createLiveNotes(db)
    const again = live.open(id)
    expect(count(again, "one")).toBe(2)
    await pass(2_100)
    expect(count(again, "one")).toBe(1)
  })

  it("holds back a save until it is sound, so that the save is made to the mended note", async () => {
    const { note, page } = await twoBlocks()
    page.send(note, listTwice("one"))
    let seen: number | undefined
    const saving = note.write(AGENT, (doc) => ({ result: (seen = findBreaks(doc).length) }))
    await pass(1_000)
    expect(seen).toBeUndefined()
    await pass(1_100)
    await expect(saving).resolves.toHaveProperty("seq")
    expect(seen).toBe(0)
  })

  it("goes on with a save as soon as the other half arrives", async () => {
    const { note, page } = await twoBlocks()
    page.send(note, (doc) => children(doc, "note").delete(children(doc, "note").toArray().indexOf("one"), 1))
    const saving = note.write(AGENT, (doc) => ({ result: children(doc, "note").toArray() }))
    await pass(100)
    page.send(note, listTwice("one"))
    await expect(saving).resolves.toMatchObject({ result: ["first", "two", "one"] })
  })

  it("gives nobody a half-done note after 2 seconds, however it goes on breaking", async () => {
    const { note, page } = await twoBlocks()
    page.send(note, listTwice("one"))
    await pass(1_000)
    const reading = note.read((copy) => findBreaks(copy).length)
    const saving = note.write(AGENT, (doc) => ({ result: findBreaks(doc).length }))
    await pass(900)
    page.send(note, listTwice("two"))
    await pass(1_200)
    await expect(reading).resolves.toBe(0)
    await expect(saving).resolves.toMatchObject({ result: 0 })
  })

  it("is not let go of while something waits on it", async () => {
    const { note, page } = await twoBlocks()
    page.send(note, listTwice("one"))
    const reading = note.read((copy) => plain(copy))
    note.release()
    await pass(61_000)
    await expect(reading).resolves.toBeDefined()
  })

  it("is not written by a repair when it is sound", async () => {
    const { id, note, page } = await twoBlocks()
    page.send(note, (doc) => void addBlock(doc, "three", "affine:paragraph", "note"))
    await pass(250)
    const rows = logRows(id)
    await pass(10_000)
    expect(logRows(id)).toBe(rows)
  })
})

describe("code", () => {
  it("changes nothing by writing to what it reads", async () => {
    const { note } = await fresh()
    await note.read((copy) => textOf(copy, "first").insert(0, "not kept"))
    expect(textOf(loaded(note), "first").toString()).toBe("")
  })

  it("changes nothing when it fails part way", async () => {
    const { note } = await fresh()
    await expect(note.write(AGENT, (doc) => {
      textOf(doc, "first").insert(0, "half")
      throw new Error("no")
    })).rejects.toThrow("no")
    expect(textOf(loaded(note), "first").toString()).toBe("")
  })

  it("writes under one writer, however often", async () => {
    const { note } = await fresh()
    for (let i = 0; i < 5; i++) await note.write(AGENT, (doc) => ({ result: textOf(doc, "first").insert(0, "x") }))
    expect(Y.decodeStateVector(note.stateVector()).size).toBe(1)
  })
})
