/**
 * No update makes a note that later work cannot do: one that cannot be encoded again, that a fresh process has no stack
 * for, that holds the gateway for seconds, or that slows every change after it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { findBreaks } from "../repair.js"
import { MAX_DEPTH, MAX_WRITERS, NEARLY_WORN } from "../live-bounds.js"
import { copyContent, createLiveNotes, type LiveNote, type LiveNotes } from "../live.js"
import { logger } from "../../../shared/logger.js"
import {
  addBlock, addNoteRow, AGENT, blocks, children, loaded, onDisk, Page, PERSON, plain, textOf, writeStart,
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

async function fresh(): Promise<{ id: string; note: LiveNote; page: Page }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, (doc) => ({ result: writeStart(doc) }), "made")
  return { id, note, page: new Page(note) }
}

/** Everything a page does in `edit`, as one update. */
const atOnce = (page: Page, edit: (doc: Y.Doc) => void): Uint8Array => Y.mergeUpdates(page.make(edit))

/** What the note is, to whoever opens it after the gateway has stopped. */
function reopened(id: string): Y.Doc {
  live.close()
  live = createLiveNotes(db)
  const doc = loaded(live.open(id))
  Y.encodeStateAsUpdate(doc)
  return doc
}

/** CPU time of this thread, in seconds: not what other work on the machine makes it wait. */
function seconds(work: () => void): number {
  const from = process.threadCpuUsage()
  work()
  const spent = process.threadCpuUsage(from)
  return (spent.user + spent.system) / 1e6
}

const uint = (value: number): number[] =>
  value < 128 ? [value] : [(value % 128) + 128, ...uint(Math.floor(value / 128))]

/** An update of bare filler: for each writer, `structs` of `length` that say nothing. */
const filler = (writers: number, structs: number, length: number, first = 1000): Uint8Array =>
  new Uint8Array([
    ...uint(writers),
    ...Array.from({ length: writers }, (_, i) => [
      ...uint(structs), ...uint(first + i), 0, ...Array.from({ length: structs }, () => [0, ...uint(length)]).flat(),
    ]).flat(),
    0,
  ])

const nested = (depth: number): unknown => (depth ? [nested(depth - 1)] : "end")

/** Maps in one another under a setting of the first paragraph, `depth` of them, as one update. */
const mapsInMaps = (page: Page, depth: number): Uint8Array =>
  atOnce(page, (doc) => {
    let at = blocks(doc).get("first")! as Y.Map<unknown>
    for (let i = 0; i < depth; i++) {
      const next = new Y.Map<unknown>()
      at.set("prop:deep", next)
      at = next
    }
  })

describe("an update past what a note may be made of", () => {
  it("is refused when its numbers are too large to be written again", async () => {
    const { id, note } = await fresh()
    for (const length of [2 ** 52, 2 ** 32]) {
      expect(note.apply(filler(1, 24, length), PERSON)).toEqual({ refused: "unreadable" })
    }
    expect(textOf(reopened(id), "first").length).toBe(0)
  })

  it.each([
    ["a setting", (doc: Y.Doc, value: unknown) => void blocks(doc).get("first")!.set("prop:deep", value)],
    ["a format", (doc: Y.Doc, value: unknown) => textOf(doc, "first").insert(0, "x", { deep: value })],
    ["an embed", (doc: Y.Doc, value: unknown) => textOf(doc, "first").insertEmbed(0, { deep: value })],
  ])("is refused when a plain value in %s goes too deep", async (_, put) => {
    const { id, note, page } = await fresh()
    // The embed is an object round the value, which is one level of its own.
    // Not much deeper: the test's own page could no longer encode it.
    for (const depth of [MAX_DEPTH + 1, 1_000]) {
      expect(note.apply(atOnce(page, (doc) => put(doc, nested(depth))), PERSON)).toEqual({ refused: "unreadable" })
      page.open(note)
    }
    expect(page.send(note, (doc) => put(doc, nested(MAX_DEPTH - 1)))[0]).toHaveProperty("seq")
    expect(blocks(reopened(id)).has("first")).toBe(true)
  })

  it("is refused when shared types go too deep in one another", async () => {
    const { id, note, page } = await fresh()
    for (const depth of [MAX_DEPTH, 2_000]) {
      expect(note.apply(mapsInMaps(page, depth), PERSON)).toEqual({ refused: "id" })
      page.open(note)
    }
    expect(page.send(note, (doc) => void blocks(doc).get("first")!.set("prop:deep", new Y.Map()))[0])
      .toHaveProperty("seq")
    expect(note.apply(mapsInMaps(page, MAX_DEPTH - 2), PERSON)).toHaveProperty("seq")
    expect(blocks(reopened(id)).has("first")).toBe(true)
  }, 60_000)

  it("counts what the list of deletions will add to the stored size", async () => {
    const { note, page } = await fresh()
    const update = filler(5_000, 1, 1)
    const room = 8 * 1024 * 1024 - update.length - 2_000
    const stored = (): number => note.diff().length
    for (const name of ["one", "two"]) {
      page.send(note, (doc) => void blocks(doc).get("first")!.set(`prop:${name}`, "x".repeat(3 * 1024 * 1024)))
    }
    page.send(note, (doc) => void blocks(doc).get("first")!.set("prop:three", "x".repeat(room - stored() - 30)))
    expect(stored()).toBeGreaterThan(room - 200)
    expect(note.apply(update, PERSON)).toEqual({ refused: "large" })
    expect(stored()).toBeLessThanOrEqual(8 * 1024 * 1024)
  }, 60_000)
})


/** Every text of a note with its formatting, which the plain data of a document leaves out. */
const formatted = (doc: Y.Doc): unknown[] =>
  [...blocks(doc).keys()].sort().map((id) => {
    const text = blocks(doc).get(id)!.get("prop:text")
    return text instanceof Y.Text ? text.toDelta() : null
  })

describe("a note with all the writers it may have", () => {
  it("warns in the log as it nears them", async () => {
    const warn = vi.spyOn(logger, "warn")
    onTestFinished(() => warn.mockRestore())
    const { note, page } = await fresh()
    const had = Y.decodeStateVector(note.stateVector()).size
    const said = (): number => warn.mock.calls.filter(([line]) => String(line).includes("writers")).length
    note.apply(filler(NEARLY_WORN - had - 1, 1, 1), PERSON)
    expect(said()).toBe(0)
    note.apply(filler(1, 1, 1, 9_000_000), PERSON)
    page.send(note, (doc) => textOf(doc, "first").insert(0, "more"))
    expect(said()).toBe(1)
  }, 60_000)

  it("takes no new one, still reads and is written by the gateway, and can be copied into one that does", async () => {
    const { note, page } = await fresh()
    page.send(note, (doc) => {
      textOf(doc, "first").insert(0, "bold and plain, a line\n")
      textOf(doc, "first").format(0, 4, { bold: true })
      addBlock(doc, "frame", "affine:frame", "note", { "prop:childElementIds": new Y.Map([["first", true]]) })
    })
    const had = Y.decodeStateVector(note.stateVector()).size
    expect(note.apply(filler(MAX_WRITERS - had, 1, 1), PERSON)).toHaveProperty("seq")
    const late = new Page(note)
    expect(late.send(note, (doc) => textOf(doc, "first").insert(0, "new"))[0]).toEqual({ refused: "worn" })
    // Who has written already still does, and so does the gateway's own side, after being loaded afresh.
    expect(page.send(note, (doc) => textOf(doc, "first").insert(0, "still "))[0]).toHaveProperty("seq")
    note.release()
    live.close()
    live = createLiveNotes(db)
    const again = live.open(note.id)
    await expect(again.write(AGENT, (doc) => ({ result: textOf(doc, "first").insert(0, "agent ") })))
      .resolves.toHaveProperty("seq")
    const source = await again.read((doc) => doc)

    const copy = live.open(addNoteRow(db))
    await expect(copy.write(PERSON, (doc) => ({ result: copyContent(source, doc) }))).resolves.toHaveProperty("seq")
    const made = reopened(copy.id)
    expect(plain(made)).toEqual(plain(source))
    expect(formatted(made)).toEqual(formatted(source))
    const opened = live.open(copy.id)
    expect(Y.decodeStateVector(opened.stateVector()).size).toBe(1)
    expect(new Page(opened).send(opened, (doc) => textOf(doc, "first").insert(0, "mine "))[0]).toHaveProperty("seq")
  }, 120_000)
})

describe("a tree broken on a large scale", () => {
  const paragraph = (doc: Y.Doc, id: string): void => {
    addBlock(doc, id, "affine:paragraph")
  }

  async function mended(broken: (doc: Y.Doc) => void): Promise<{ spent: number; doc: Y.Doc }> {
    const { note, page } = await fresh()
    expect(note.apply(atOnce(page, (doc) => doc.transact(() => broken(doc))), PERSON)).toHaveProperty("seq")
    const spent = seconds(() => vi.advanceTimersByTime(2_100))
    const doc = loaded(note)
    expect(findBreaks(doc)).toEqual([])
    return { spent, doc }
  }

  // Each of these took over twenty seconds when the time grew with the square of the number.
  it.each([
    ["blocks listed nowhere", (doc: Y.Doc) => {
      for (let i = 0; i < 6_000; i++) paragraph(doc, `b${i}`)
    }],
    ["one block listed over and over", (doc: Y.Doc) => {
      children(doc, "note").push(Array.from({ length: 40_000 }, () => "first"))
    }],
    ["many blocks listed twice, each beside itself", (doc: Y.Doc) => {
      for (let i = 0; i < 6_000; i++) paragraph(doc, `b${i}`)
      children(doc, "note").push(Array.from({ length: 12_000 }, (_, i) => `b${i >> 1}`))
    }],
    ["blocks in loops cut off from the page", (doc: Y.Doc) => {
      for (let i = 0; i < 6_000; i++) paragraph(doc, `b${i}`)
      for (let i = 0; i < 6_000; i++) children(doc, `b${i}`).push([`b${i ^ 1}`])
    }],
  ])("is mended quickly: %s", async (_, broken) => {
    const { spent } = await mended(broken)
    expect(spent).toBeLessThan(8)
  }, 120_000)
})

describe("a reference written many times over in one update", () => {
  it("is read once", async () => {
    const { note, page } = await fresh()
    page.send(note, (doc) => void addBlock(doc, "frame", "affine:frame", "note"))
    const ids = Object.fromEntries(Array.from({ length: 8_000 }, (_, i) => [`e${i}`, true]))
    const update = atOnce(page, (doc) => {
      for (let i = 0; i < 8_000; i++) blocks(doc).get("frame")!.set("prop:childElementIds", null)
      blocks(doc).get("frame")!.set("prop:childElementIds", ids)
    })
    let answer: unknown
    expect(seconds(() => (answer = note.apply(update, PERSON)))).toBeLessThan(8)
    expect(answer).toHaveProperty("seq")
    expect(onDisk(db, note.id)).toBeDefined()
  }, 120_000)
})
