/**
 * A block that holds a custom app (specs/025-notes-canvas: FR-047, T043). A page's update that says anything but a plain
 * app, path, part or size is refused, however it is split. What code writes, and what a stored note holds, is not asked:
 * one bad block keeps no note shut and no restore from running.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { type Applied, type LiveNote, type LiveNotes } from "../live.js"
import { testNotes, writing } from "./in-process.js"
import {
  addBlock, addNoteRow, AGENT, blocks, loaded, Page, PERSON, textOf, writeStart, yes, type YBlock,
} from "./live-world.js"

let db: ReturnType<typeof initDb>
let live: LiveNotes

beforeAll(() => {
  db = initDb()
  live = testNotes(db)
})
afterAll(async () => {
  await live.close()
  __closeDbForTest()
})

async function fresh(): Promise<{ id: string; note: LiveNote; page: Page }> {
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
  return { id, note, page: await Page.open(note) }
}

const GOOD: Record<string, unknown> = {
  "prop:app": "meal-prep", "prop:path": "/", "prop:part": "page", "prop:width": 0, "prop:height": 360,
}

const app = (doc: Y.Doc, props: Record<string, unknown> = {}, id = "app"): YBlock =>
  addBlock(doc, id, "affine:embed-app", "note", { ...GOOD, ...props })

const block = (doc: Y.Doc, id: string): YBlock => blocks(doc).get(id)!

const outcome = (answers: Applied[]): unknown[] => answers.map((answer) => ("refused" in answer ? answer.refused : "taken"))

/** What `edit` writes, as the one update a page would send of it. */
const send = (page: Page, note: LiveNote, edit: (doc: Y.Doc) => void): Promise<Applied[]> =>
  page.send(note, (doc) => doc.transact(() => edit(doc)))

const taken = async (page: Page, note: LiveNote, edit: (doc: Y.Doc) => void): Promise<void> =>
  expect(outcome(await send(page, note, edit))).toEqual(["taken"])

const refused = async (page: Page, note: LiveNote, edit: (doc: Y.Doc) => void): Promise<void> =>
  expect(outcome(await send(page, note, edit))).toEqual(["id"])

/** Made afresh for each document: a shared type goes into one only. */
const BAD: Array<[key: string, said: string, value: () => unknown]> = [
  ...([
    ["app", "a", "Meal", "-meal", "meal prep", "meal/prep", "..", "", "a".repeat(40), 7, null],
    ["path", "", "freezer", "/freezer/", "//", "/..", "/a/../b", "/.env", "/a?b", "/a#b", "/a%2e", "https://example.test/", `/${"a".repeat(200)}`, 7, null],
    ["part", "", "Page", "widget", 1, null],
    ["width", -1, 10_001, NaN, Infinity, "360", null],
    ["height", -1, 10_001, NaN, -Infinity, "360", null],
  ] as const).flatMap(([name, ...values]) => values.map((value): [string, string, () => unknown] =>
    [`prop:${name}`, String(value === "" ? "nothing" : value), () => value])),
  ["prop:app", "a text", () => new Y.Text("meal-prep")],
  ["prop:path", "a map", () => new Y.Map()],
  ["prop:part", "a list", () => Y.Array.from(["page"])],
  ["prop:width", "a map of a number", () => ({ px: 360 })],
]

describe("a page's update", () => {
  it("puts in an app that is plain, at either end of every bound", async () => {
    const { note, page } = await fresh()
    await taken(page, note, (doc) => void app(doc))
    await taken(page, note, (doc) => {
      const held = block(doc, "app")
      held.set("prop:app", "ab")
      held.set("prop:path", `/${"a".repeat(199)}`)
      held.set("prop:part", "panel")
      held.set("prop:width", 10_000)
      held.set("prop:height", 0)
    })
    // A block with no path is at `/`, and one with no part is the page.
    await taken(page, note, (doc) => void addBlock(doc, "bare", "affine:embed-app", "note", { "prop:app": "meal-prep" }))
    await taken(page, note, (doc) => block(doc, "app").delete("prop:path"))
  })

  it("is refused for each thing the rule leaves out, in a new block and in one that is there", async () => {
    const { note } = await fresh()
    const first = await Page.open(note)
    await taken(first, note, (doc) => void app(doc))
    for (const [key, said, value] of BAD) {
      const name = `${key} ${said}`
      expect(outcome(await send(await Page.open(note), note, (doc) => void app(doc, { [key]: value() }, "new"))), `new: ${name}`).toEqual(["id"])
      expect(outcome(await send(await Page.open(note), note, (doc) => void block(doc, "app").set(key, value()))), `set: ${name}`).toEqual(["id"])
    }
    const doc = await loaded(note)
    expect([...blocks(doc).keys()].sort()).toEqual(["app", "first", "note", "page", "surface"])
    expect(Object.fromEntries([...block(doc, "app")].filter(([key]) => key in GOOD))).toEqual(GOOD)
  })

  it("asks an app, a path and a part of any block, and a size of an app's alone", async () => {
    const { note, page } = await fresh()
    await refused(page, note, (doc) => void block(doc, "first").set("prop:app", "Not plain"))
    const other = await Page.open(note)
    await refused(other, note, (doc) => void block(doc, "first").set("prop:path", "/.."))
    const third = await Page.open(note)
    await taken(third, note, (doc) => {
      block(doc, "first").set("prop:width", 20_000)
      block(doc, "first").set("prop:height", "tall")
    })
  })

  it("cannot bring in a bad size or kind in two updates, either way round", async () => {
    const sizeFirst = await fresh()
    await taken(sizeFirst.page, sizeFirst.note, (doc) => void block(doc, "first").set("prop:width", 20_000))
    await refused(sizeFirst.page, sizeFirst.note, (doc) => void block(doc, "first").set("sys:flavour", "affine:embed-app"))

    const kindFirst = await fresh()
    await taken(kindFirst.page, kindFirst.note, (doc) => void block(doc, "first").set("sys:flavour", "affine:embed-app"))
    await refused(kindFirst.page, kindFirst.note, (doc) => void block(doc, "first").set("prop:width", 20_000))
    expect(block(await loaded(kindFirst.note), "first").has("prop:width")).toBe(false)
  })

  it("cannot do it from two pages that have not heard of each other", async () => {
    for (const order of [["kind", "size"], ["size", "kind"]] as const) {
      const { note, page } = await fresh()
      const other = await Page.open(note)
      const edits = {
        kind: (doc: Y.Doc) => void block(doc, "first").set("sys:flavour", "affine:embed-app"),
        size: (doc: Y.Doc) => void block(doc, "first").set("prop:width", 20_000),
      }
      await taken(page, note, edits[order[0]])
      // Which of two writes to one key stands goes by the writers' numbers, and these write two keys.
      await refused(other, note, edits[order[1]])
    }
  })
})

describe("a bad block that is in a note already", () => {
  /** Written by code, which is not asked; then read back from the database by a gateway that has not seen it. */
  async function stored(props: Record<string, unknown>): Promise<{ note: LiveNote; page: Page }> {
    const { id, note } = await fresh()
    const written = await note.write(AGENT, writing((doc) => ({ result: void app(doc, props) })), yes)
    expect(written).toHaveProperty("seq")
    note.release()
    await live.close()
    live = testNotes(db)
    const again = live.open(id)
    return { note: again, page: await Page.open(again) }
  }

  it("does not keep the note from opening, and is left as it is while the rest is typed in", async () => {
    const { note, page } = await stored({ "prop:path": "/..", "prop:width": -5 })
    expect(block(page.doc, "app").get("prop:path")).toBe("/..")
    await taken(page, note, (doc) => void textOf(doc, "first").insert(0, "typed"))
    const doc = await loaded(note)
    expect([block(doc, "app").get("prop:path"), block(doc, "app").get("prop:width")]).toEqual(["/..", -5])
    expect(textOf(doc, "first").toString()).toBe("typed")
  })

  it("is each thing the rule leaves out, saved by code and then found in the stored note", async () => {
    const { id, note } = await fresh()
    const written = await note.write(AGENT, writing((doc) => ({
      result: void BAD.forEach(([key, , value], n) => app(doc, { [key]: value() }, `app${n}`)),
    })), yes)
    expect(written).toHaveProperty("seq")
    note.release()
    await live.close()
    live = testNotes(db)
    const again = live.open(id)
    const page = await Page.open(again)
    await taken(page, again, (doc) => void textOf(doc, "first").insert(0, "typed"))
    expect([...blocks(page.doc).keys()].filter((key) => key.startsWith("app"))).toHaveLength(BAD.length)
  })

  it("is changed by a page only into a plain one, and can be taken out", async () => {
    const half = await stored({ "prop:path": "/..", "prop:width": -5 })
    await refused(half.page, half.note, (doc) => void block(doc, "app").set("prop:width", 360))

    const whole = await stored({ "prop:path": "/..", "prop:width": -5 })
    await taken(whole.page, whole.note, (doc) => {
      block(doc, "app").set("prop:width", 360)
      block(doc, "app").set("prop:path", "/")
    })

    const gone = await stored({ "prop:app": "Not plain" })
    await taken(gone.page, gone.note, (doc) => {
      const list = block(doc, "note").get("sys:children") as Y.Array<string>
      list.delete(list.toArray().indexOf("app"))
      blocks(doc).delete("app")
    })
    expect(blocks(await loaded(gone.note)).has("app")).toBe(false)
  })

  it("is put back by code that puts back what the note held", async () => {
    const { note } = await stored({ "prop:path": "/.." })
    const removed = await note.write(AGENT, writing((doc) => ({ result: void blocks(doc).delete("app") })), yes)
    expect(removed).toHaveProperty("seq")
    const back = await note.write(AGENT, writing((doc) => ({ result: void app(doc, { "prop:path": "/.." }) })), yes)
    expect(back).toHaveProperty("seq")
    expect(block(await loaded(note), "app").get("prop:path")).toBe("/..")
  })
})
