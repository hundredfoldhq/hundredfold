/**
 * No update makes a note that later work cannot do: one that cannot be encoded again, that a fresh process has no stack
 * for, that holds the gateway for seconds, or that slows every change after it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { findBreaks } from "../repair.js"
import {
  MAX_DEPTH, MAX_JOINED_PIECES, MAX_NEW_WRITERS, MAX_UPDATE_BYTES, MAX_WRITERS, NEARLY_WORN,
} from "../live-bounds.js"
import { copyContent, type LiveNote, type LiveNotes } from "../live.js"
import { logger } from "../../../shared/logger.js"
import { testNotes, writing } from "./in-process.js"
import {
  addBlock, addNoteRow, AGENT, blocks, children, loaded, onDisk, Page, PERSON, plain, textOf, writeStart, yes, diff, stateVector,
} from "./live-world.js"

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

async function fresh(): Promise<{ id: string; note: LiveNote; page: Page }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
  return { id, note, page: await Page.open(note) }
}

/** Everything a page does in `edit`, as one update. */
const atOnce = (page: Page, edit: (doc: Y.Doc) => void): Uint8Array => Y.mergeUpdates(page.make(edit))

/** What the note is, to whoever opens it after the gateway has stopped. */
async function reopened(id: string): Promise<Y.Doc> {
  await live.close()
  live = testNotes(db)
  const doc = await loaded(live.open(id))
  Y.encodeStateAsUpdate(doc)
  return doc
}

/** CPU time of this thread, in seconds: not what other work on the machine makes it wait. The helper is run in it. */
async function seconds(work: () => unknown): Promise<number> {
  const from = process.threadCpuUsage()
  await work()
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

/** Gives the note `writers` more, each load of a page bringing as many as it may. */
async function crowd(note: LiveNote, writers: number, first = 1000): Promise<void> {
  for (let from = 0; from < writers; from += MAX_NEW_WRITERS) {
    // Each batch from somebody else: one person may bring a note only so many.
    const by = { person: `user:${first + from}` }
    const answer = await note.apply(filler(Math.min(MAX_NEW_WRITERS, writers - from), 1, 1, first + from), by)
    expect(answer).toHaveProperty("seq")
  }
}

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
      expect(await note.apply(filler(1, 24, length), PERSON)).toEqual({ refused: "unreadable" })
    }
    expect(textOf((await reopened(id)), "first").length).toBe(0)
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
      expect(await note.apply(atOnce(page, (doc) => put(doc, nested(depth))), PERSON)).toEqual({ refused: "unreadable" })
      await page.open(note)
    }
    expect((await page.send(note, (doc) => put(doc, nested(MAX_DEPTH - 1))))[0]).toHaveProperty("seq")
    expect(blocks((await reopened(id))).has("first")).toBe(true)
  })

  it("is refused when shared types go too deep in one another", async () => {
    const { id, note, page } = await fresh()
    for (const depth of [MAX_DEPTH, 2_000]) {
      expect(await note.apply(mapsInMaps(page, depth), PERSON)).toEqual({ refused: "id" })
      await page.open(note)
    }
    expect((await page.send(note, (doc) => void blocks(doc).get("first")!.set("prop:deep", new Y.Map())))[0])
      .toHaveProperty("seq")
    expect(await note.apply(mapsInMaps(page, MAX_DEPTH - 2), PERSON)).toHaveProperty("seq")
    expect(blocks((await reopened(id))).has("first")).toBe(true)
  }, 60_000)

  it("counts what splitting text by deletions will add to the stored size", async () => {
    const { note, page } = await fresh()
    const words = 100_000
    await page.send(note, (doc) => textOf(doc, "first").insert(0, "w".repeat(words)))
    const stored = async (): Promise<number> => (await diff(note)).length
    for (const name of ["one", "two"]) {
      await page.send(note, (doc) => void blocks(doc).get("first")!.set(`prop:${name}`, "x".repeat(3 * 1024 * 1024)))
    }
    const before = await stored()
    const room = 8 * 1024 * 1024 - 400_000
    await page.send(note, (doc) => void blocks(doc).get("first")!.set("prop:three", "x".repeat(room - before)))
    // Every other character goes and one is added: far fewer bytes in the update than in what it makes of the note.
    const update = atOnce(page, (doc) => doc.transact(() => {
      for (let i = words - 1; i > 0; i -= 2) textOf(doc, "first").delete(i, 1)
      textOf(doc, "first").insert(0, "n")
    }))
    expect(update.length).toBeLessThan(300_000)
    expect(await note.apply(update, PERSON)).toEqual({ refused: "large" })
    expect(await stored()).toBeLessThanOrEqual(8 * 1024 * 1024)
  }, 120_000)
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
    const had = Y.decodeStateVector(await stateVector(note)).size
    const said = (): number => warn.mock.calls.filter(([line]) => String(line).includes("writers")).length
    await crowd(note, NEARLY_WORN - had - 1)
    expect(said()).toBe(0)
    await crowd(note, 1, 9_000_000)
    await page.send(note, (doc) => textOf(doc, "first").insert(0, "more"))
    expect(said()).toBe(1)
  }, 60_000)

  it("takes no new one, still reads and is written by the gateway, and can be copied into one that does", async () => {
    const { note, page } = await fresh()
    await page.send(note, (doc) => {
      textOf(doc, "first").insert(0, "bold and plain, a line\n")
      textOf(doc, "first").format(0, 4, { bold: true })
      addBlock(doc, "frame", "affine:frame", "note", { "prop:childElementIds": new Y.Map([["first", true]]) })
    })
    const had = Y.decodeStateVector(await stateVector(note)).size
    await crowd(note, MAX_WRITERS - had)
    const late = await Page.open(note)
    expect((await late.send(note, (doc) => textOf(doc, "first").insert(0, "new")))[0]).toEqual({ refused: "worn" })
    // Who has written already still does, and so does the gateway's own side, after being loaded afresh.
    expect((await page.send(note, (doc) => textOf(doc, "first").insert(0, "still ")))[0]).toHaveProperty("seq")
    note.release()
    await live.close()
    live = testNotes(db)
    const again = live.open(note.id)
    await expect(again.write(AGENT, writing((doc) => ({ result: textOf(doc, "first").insert(0, "agent ") })), yes))
      .resolves.toHaveProperty("seq")
    const source = await loaded(again)

    const copy = live.open(addNoteRow(db))
    await expect(copy.write(PERSON, writing((doc) => ({ result: copyContent(source, doc) })), yes)).resolves.toHaveProperty("seq")
    const made = await reopened(copy.id)
    expect(plain(made)).toEqual(plain(source))
    expect(formatted(made)).toEqual(formatted(source))
    const opened = live.open(copy.id)
    expect(Y.decodeStateVector(await stateVector(opened)).size).toBe(1)
    expect((await (await Page.open(opened)).send(opened, (doc) => textOf(doc, "first").insert(0, "mine ")))[0]).toHaveProperty("seq")
  }, 120_000)
})

/** `placeholder` in an update's bytes, a name or a mark of the same length, replaced by what no page can write. */
function sentAs(update: Uint8Array, placeholder: number[] | string, bytes: number[] | string): Uint8Array {
  const sent = Buffer.from(update)
  const at = sent.lastIndexOf(Buffer.from(placeholder as string))
  expect(at).toBeGreaterThan(-1)
  Buffer.from(bytes as string).copy(sent, at)
  return sent
}

describe("whatever is taken can be written again", () => {
  type Put = (doc: Y.Doc, value: never) => unknown
  const first = (doc: Y.Doc) => blocks(doc).get("first")!
  const places: [string, Put][] = [
    ["a setting", (doc, value) => first(doc).set("prop:odd", value)],
    ["an entry of a list", (doc, value) => first(doc).set("prop:odd", Y.Array.from([value]))],
    ["a map in a map", (doc, value) => first(doc).set("prop:odd", new Y.Map([["in", value]]))],
    ["inside a plain value", (doc, value) => first(doc).set("prop:odd", { in: [value] })],
  ]
  const values: [string, unknown][] = [
    ["null", null], ["a word", "w"], ["a number", -0], ["not a number", NaN], ["an infinity", Infinity],
    ["a choice", false], ["a list", [undefined]], ["a map", { a: undefined, b: null }],
  ]

  it.each(places)("copies every kind of value the editor can put as %s", async (_, put) => {
    for (const [name, value] of values) {
      const { note, page } = await fresh()
      expect((await page.send(note, (doc) => void put(doc, value as never)))[0], name).toHaveProperty("seq")
      await copiesAlike(note, name)
    }
  }, 120_000)

  async function copiesAlike(note: LiveNote, name: string): Promise<void> {
    const source = await loaded(note)
    const copy = live.open(addNoteRow(db))
    await expect(copy.write(PERSON, writing((doc) => ({ result: copyContent(source, doc) })), yes), name).resolves.toHaveProperty("seq")
    expect(plain(await loaded(copy)), name).toStrictEqual(plain(source))
  }

  it("copies a list longer than one call takes", async () => {
    const { note, page } = await fresh()
    await page.send(note, (doc) => {
      const list = new Y.Array<number>()
      first(doc).set("prop:long", list)
      for (let i = 0; i < 4; i++) list.push(Array.from({ length: 50_000 }, () => i))
    })
    await copiesAlike(note, "long")
  }, 120_000)

  // Each of these is bytes no page can write, and each was once taken and then stopped a copy, or was lost by one.
  it.each([
    ["no value, as an entry of a list", (doc: Y.Doc) => void first(doc).set("prop:odd", Y.Array.from([null])),
      [1, 126], [1, 127]],
    ["a map with a constructor of its own", (doc: Y.Doc) => void first(doc).set("prop:odd", { _onstructor: 1 }),
      "_onstructor", "constructor"],
    ["an embed that is nothing", (doc: Y.Doc) => void textOf(doc, "first").insertEmbed(0, { a: 1 }),
      '\x07{"a":1}', "\x07   null"],
  ])("is refused: %s", async (_, put, placeholder, bytes) => {
    const { note, page } = await fresh()
    const [update] = page.make(put)
    expect(await note.apply(sentAs(update, placeholder, bytes), PERSON)).toEqual({ refused: "id" })
  })

  it.each([
    ["a shared type as something said of a text", (doc: Y.Doc) => void textOf(doc, "first").setAttribute("a", new Y.Map())],
    ["a plain value among a text's characters", (doc: Y.Doc) => {
      const text = textOf(doc, "first") as unknown as Y.Array<number>
      Y.Array.prototype.insert.call(text, 0, [1])
    }],
  ])("is refused: %s", async (_, put) => {
    const { note, page } = await fresh()
    expect((await page.send(note, put))[0]).toEqual({ refused: "id" })
  })
})

describe("a tree broken on a large scale", () => {
  // What is timed is the mending. The record that late words need costs far more than it in an edit this large.
  beforeEach(async () => {
    await live.close()
    live = testNotes(db, { afterUpdate: undefined })
  })

  const paragraph = (doc: Y.Doc, id: string): void => {
    addBlock(doc, id, "affine:paragraph")
  }

  async function mended(broken: (doc: Y.Doc) => void): Promise<{ spent: number; doc: Y.Doc }> {
    const { note, page } = await fresh()
    expect(await note.apply(atOnce(page, (doc) => doc.transact(() => broken(doc))), PERSON)).toHaveProperty("seq")
    const spent = await seconds(() => vi.advanceTimersByTimeAsync(2_100))
    const doc = await loaded(note)
    expect(findBreaks(doc)).toEqual([])
    return { spent, doc }
  }

  // Each of these took over twenty seconds when the time grew with the square of the number.
  it.each([
    ["one block and every other listed in turn", (doc: Y.Doc) => {
      for (let i = 0; i < 20_000; i++) paragraph(doc, `b${i}`)
      children(doc, "note").push(Array.from({ length: 80_000 }, (_, i) => (i % 2 ? "b0" : `b${i >> 2}`)))
    }],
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

// A list is split at each thing deleted in it, which `live-apply.ts` does first.
describe("every other entry of a very long list taken out by a page", () => {
  it("is applied quickly, and loaded quickly again", async () => {
    const { id, note, page } = await fresh()
    const length = 100_000
    await page.send(note, (doc) => void children(doc, "note").push(Array.from({ length }, () => "first")))
    // Built by hand, which is quicker than having the page's copy delete them one by one.
    const writer = page.doc.clientID
    const from = Y.decodeStateVector(Y.encodeStateVector(page.doc)).get(writer)! - length
    const update = new Uint8Array([
      0, 1, ...uint(writer), ...uint(length / 2),
      ...Array.from({ length: length / 2 }, (_, i) => [...uint(from + 2 * i), 1]).flat(),
    ])
    let answer: unknown
    expect(await seconds(async () => (answer = await note.apply(update, PERSON)))).toBeLessThan(8)
    expect(answer).toHaveProperty("seq")
    let left = 0
    expect(await seconds(async () => (left = children(await reopened(id), "note").length))).toBeLessThan(8)
    expect(left).toBeLessThanOrEqual(length / 2 + 1)
  }, 120_000)
})

describe("a reference written many times over in one update", () => {
  it("is read once", async () => {
    const { note, page } = await fresh()
    await page.send(note, (doc) => void addBlock(doc, "frame", "affine:frame", "note"))
    const ids = Object.fromEntries(Array.from({ length: 16_000 }, (_, i) => [`e${i}`, true]))
    const update = atOnce(page, (doc) => {
      for (let i = 0; i < 4_000; i++) blocks(doc).get("frame")!.set("prop:childElementIds", null)
      blocks(doc).get("frame")!.set("prop:childElementIds", ids)
    })
    let answer: unknown
    expect(await seconds(async () => (answer = await note.apply(update, PERSON)))).toBeLessThan(8)
    expect(answer).toHaveProperty("seq")
    expect(onDisk(db, note.id)).toBeDefined()
  }, 120_000)
})

/** An update of one struct of one writer: a letter of the root, linked as `links` says. */
const struct = (client: number, links: { origin?: [number, number]; right?: [number, number]; parent?: [number, number] }, ds: number[] = [0]) =>
  new Uint8Array([
    1, 1, ...uint(client), 0,
    4 | (links.origin ? 128 : 0) | (links.right ? 64 : 0),
    ...(links.origin ?? []).flatMap(uint), ...(links.right ?? []).flatMap(uint),
    ...(links.origin || links.right ? [] : links.parent ? [0, ...links.parent.flatMap(uint)] : [1, 1, 120]),
    1, 120, ...ds,
  ])

/** `count` appends to the note's list of children, each a piece of its own. */
const appends = (page: Page, count: number): Uint8Array =>
  atOnce(page, (doc) => {
    for (let i = 0; i < count; i++) children(doc, "note").push([`gone${i}`])
  })

describe("the bounds on one update", () => {
  const huge = 2 ** 56 + 2 ** 53 - 1

  it.each([
    ["its writer", struct(huge, {})],
    ["what it follows", struct(1, { origin: [huge, 0] })],
    ["what it goes before", struct(1, { right: [huge, 0] })],
    ["what it is in", struct(1, { parent: [huge, 0] })],
    ["what it deletes", struct(1, {}, [1, ...uint(huge), 1, 0, 1])],
    ["a writer just past 32 bits", struct(2 ** 32 + 1, {})],
  ])("is refused: a number too large to be written again, as %s", async (_, update) => {
    const { id, note } = await fresh()
    expect(await note.apply(update, PERSON)).toEqual({ refused: "unreadable" })
    expect(blocks((await reopened(id))).has("first")).toBe(true)
  })

  it("is refused: more pieces of lists than one may bring", async () => {
    const { id, note, page } = await fresh()
    expect(await note.apply(appends(page, MAX_JOINED_PIECES + 2), PERSON)).toEqual({ refused: "unreadable" })
    await page.open(note)
    expect(await note.apply(appends(page, MAX_JOINED_PIECES), PERSON)).toHaveProperty("seq")
    expect(blocks((await reopened(id))).has("first")).toBe(true)
  }, 60_000)

  // Its appends to one list have the rest of each block written between them, and so are never joined.
  it("takes a paste of far more blocks than that", async () => {
    const { id, note, page } = await fresh()
    const update = atOnce(page, (doc) => doc.transact(() => {
      for (let i = 0; i < 2 * MAX_JOINED_PIECES; i++) addBlock(doc, `b${i}`, "affine:paragraph", "note")
    }))
    expect(await note.apply(update, PERSON)).toHaveProperty("seq")
    expect(blocks((await reopened(id))).size).toBeGreaterThan(2 * MAX_JOINED_PIECES)
  }, 120_000)

  // Each entry goes back beside what it stood beside before, not beside the one put back before it.
  it("takes the undo of moving a list far longer than that", async () => {
    const { note, page } = await fresh()
    const ids = Array.from({ length: MAX_JOINED_PIECES + 1_000 }, (_, i) => `b${i}`)
    expect(await note.apply(atOnce(page, (doc) => {
      for (const id of ids) addBlock(doc, id, "affine:paragraph", "note")
      addBlock(doc, "other", "affine:note", "page")
    }), PERSON)).toHaveProperty("seq")
    const history = new Y.UndoManager(blocks(page.doc))
    const move = atOnce(page, (doc) => doc.transact(() => {
      children(doc, "note").delete(1, ids.length)
      children(doc, "other").push(ids)
    }))
    expect(await note.apply(move, PERSON)).toHaveProperty("seq")
    history.stopCapturing()
    expect(await note.apply(atOnce(page, () => void history.undo()), PERSON)).toHaveProperty("seq")
    expect(children(await loaded(note), "note").toArray()).toEqual(["first", ...ids])
  }, 120_000)

  it("counts no entry of a map that is set again as a piece of a list", async () => {
    const { note, page } = await fresh()
    const each = (doc: Y.Doc, value: number): void => doc.transact(() => {
      const first = blocks(doc).get("first")!
      for (let i = 0; i <= MAX_JOINED_PIECES; i++) first.set(`prop:n${i}`, value)
    })
    await page.send(note, (doc) => each(doc, 1))
    expect((await page.send(note, (doc) => each(doc, 2)))[0]).toHaveProperty("seq")
  }, 60_000)

  it("stores what came piece by piece in rows that each keep to the bound", async () => {
    const { id, note, page } = await fresh()
    await vi.advanceTimersByTimeAsync(1_000)
    db.prepare("DELETE FROM human_note_updates WHERE note_id = ? AND seq < 0").run(id)
    const before = rowsOf(id).length
    // All within the time one write waits.
    for (let i = 0; i < 6; i++) expect(await note.apply(appends(page, 4_000), PERSON)).toHaveProperty("seq")
    await vi.advanceTimersByTimeAsync(300)
    const written = rowsOf(id).slice(before)
    expect(written.length).toBe(6)
    for (const row of written) expect(Y.decodeUpdate(row).structs.length).toBeLessThanOrEqual(MAX_JOINED_PIECES)
  }, 60_000)

  it("takes only so many new writers from one connection", async () => {
    const { note } = await fresh()
    const [one, other] = [{}, {}]
    const had = async (): Promise<number> => Y.decodeStateVector(await stateVector(note)).size
    const from = await had()
    expect(await note.apply(filler(MAX_NEW_WRITERS - 1, 1, 1), PERSON, { from: one })).toHaveProperty("seq")
    expect(await note.apply(filler(1, 1, 1, 5_000), PERSON, { from: one })).toHaveProperty("seq")
    expect(await note.apply(filler(1, 1, 1, 6_000), PERSON, { from: one })).toEqual({ refused: "unreadable" })
    expect(await note.apply(filler(MAX_NEW_WRITERS + 1, 1, 1, 7_000), PERSON, { from: other })).toEqual({ refused: "unreadable" })
    expect(await had() - from).toBe(MAX_NEW_WRITERS)
    expect(await note.apply(filler(1, 1, 1, 8_000), PERSON, { from: {} })).toHaveProperty("seq")
  })

  it("takes an update as large as a note may be, and none larger", async () => {
    const { note, page } = await fresh()
    const set = (size: number): Uint8Array =>
      atOnce(page, (doc) => void blocks(doc).get("first")!.set("prop:big", "x".repeat(size)))
    expect(await note.apply(set(MAX_UPDATE_BYTES), PERSON)).toEqual({ refused: "large" })
    await page.open(note)
    expect(await note.apply(set(MAX_UPDATE_BYTES - 64 * 1024), PERSON)).toHaveProperty("seq")
  }, 60_000)

  it("is refused: a map in a plain value with a prototype of its own", async () => {
    const { note, page } = await fresh()
    // The only way a page can send one: an entry named `__proto__`, which reading takes for the prototype.
    const update = atOnce(page, (doc) => void blocks(doc).get("first")!.set("prop:odd", { ["_Zproto__"]: { a: 1 } }))
    const sent = Buffer.from(update)
    sent.write("__proto__", sent.indexOf("_Zproto__"))
    expect(await note.apply(sent, PERSON)).toEqual({ refused: "id" })
  })

  // The deletions are applied after the structs, so where they begin has to be known from their bytes.
  it("is refused: a list of deletions not written as Yjs writes one", async () => {
    const { id, note, page } = await fresh()
    await page.send(note, (doc) => textOf(doc, "first").insert(0, "kept"))
    // The first character of one writer is deleted, with where it starts padded out by bytes that add nothing: just
    // so many that what is left of the update, cut where the padding makes it seem to end, still reads.
    const writer = uint(page.doc.clientID)
    const nothing = [...Array.from({ length: writer.length + 1 }, () => 128), 0]
    expect(await note.apply(new Uint8Array([0, 1, ...writer, 1, ...nothing, 1]), PERSON)).toEqual({ refused: "unreadable" })
    expect(textOf((await reopened(id)), "first").toString()).toBe("kept")
  })

  it("holds no update that lacks what very many writers wrote", async () => {
    const { note } = await fresh()
    const lacking = (writers: number): Uint8Array => new Uint8Array([
      0, writers % 128 + 128, ...uint(Math.floor(writers / 128)),
      ...Array.from({ length: writers }, (_, i) => [...uint(2_000 + i), 1, 0, 1]).flat(),
    ])
    let applied = 0
    const how = { applied: () => applied++ }
    expect(await note.apply(lacking(300), PERSON, how)).toEqual({ waiting: true })
    await crowd(note, 300, 2_000)
    expect(applied).toBe(0)
  })
})

const rowsOf = (id: string): Uint8Array[] =>
  db.prepare("SELECT data FROM human_note_updates WHERE note_id = ? ORDER BY seq").pluck().all(id) as Uint8Array[]
