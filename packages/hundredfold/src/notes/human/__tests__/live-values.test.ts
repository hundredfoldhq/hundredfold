/**
 * Everything a note takes can be used again: copied into a new note, stored, loaded and read for search. One test over
 * every kind of content an update can hold, at every place one can stand, written byte by byte: most of these no page
 * can write.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { __closeDbForTest, initDb } from "../../../shared/db.js"
import { logger } from "../../../shared/logger.js"
import { searchText } from "../live-words.js"
import { copyContent, type LiveNotes } from "../live.js"
import { testNotes, writing } from "./in-process.js"
import { addNoteRow, blocks, elements, loaded, Page, PERSON, textOf, writeStart, yes } from "./live-world.js"

let db: ReturnType<typeof initDb>

beforeAll(() => {
  db = initDb()
})
afterAll(() => __closeDbForTest())

const uint = (value: number): number[] =>
  value < 128 ? [value] : [(value % 128) + 128, ...uint(Math.floor(value / 128))]
const str = (text: string): number[] => [...uint(Buffer.byteLength(text)), ...Buffer.from(text)]
const float = (kind: 123 | 124, value: number): number[] => {
  const bytes = Buffer.alloc(kind === 124 ? 4 : 8)
  if (kind === 124) bytes.writeFloatBE(value)
  else bytes.writeDoubleBE(value)
  return [kind, ...bytes]
}
const object = (...entries: [string, number[]][]): number[] =>
  [118, ...uint(entries.length), ...entries.flatMap(([key, value]) => [...str(key), ...value])]
const list = (...values: number[][]): number[] => [117, ...uint(values.length), ...values.flat()]

const NULL = [126]
const ONE = [125, 1]
/** Names that mean something to a plain object. */
const NAMES = ["constructor", "__proto__", "prototype", "toString", "valueOf", "hasOwnProperty", "toJSON", "then", ""]

const PLAIN: [string, number[]][] = [
  ["undefined", [127]], ["null", NULL], ["an int", ONE], ["a negative int", [125, 0x41]], ["minus zero", [125, 0x40]],
  ["a float32", float(124, 1.5)], ["a float64", float(123, 1.1)], ["a large int", float(123, 2 ** 40)],
  ["NaN", float(123, NaN)], ["infinity", float(123, Infinity)], ["minus infinity", float(124, -Infinity)],
  ["a bigint", [122, 0, 0, 0, 0, 0, 0, 0, 1]], ["false", [121]], ["true", [120]], ["a word", [119, ...str("w")]],
  ["no word", [119, 0]], ["bytes that are no text", [119, 2, 0xed, 0xa0]], ["bytes", [116, 1, 0]],
  ["an empty map", object()], ["an empty list", list()], ["a list of nothing", list([127], NULL)],
  ["a map of nothing", object(["a", [127]])], ["lists in lists", list(list(list(ONE)))],
  ...NAMES.flatMap((name): [string, number[]][] => [
    [`a map naming ${name}`, object([name, ONE])],
    [`a map naming ${name} as a map`, object([name, object()])],
    [`a map naming ${name} as nothing`, object([name, NULL])],
    [`a map inside naming ${name}`, object(["in", list(object([name, ONE]))])],
  ]),
]

const JSONS = [
  "null", "1", "-0", "1e400", "true", "\"\"", "\"s\"", "{}", "[]", "[null]", "{\"a\":1e400}",
  ...NAMES.flatMap((name) => [`{"${name}":1}`, `{"${name}":{}}`, `{"in":[{"${name}":1}]}`]),
]

/** `[content's kind, its bytes, how many units long]`. */
type Content = [string, number, number[]]

const CONTENTS: Content[] = [
  ...PLAIN.map(([name, value]): Content => [name, 8, [1, ...value]]),
  ["two values", 8, [2, ...ONE, ...NULL]],
  ["a value and no value", 8, [2, ...ONE, 127]],
  ["no value and a value", 8, [2, 127, ...ONE]],
  ...[...JSONS, "undefined"].map((json): Content => [`old JSON ${json}`, 2, [1, ...str(json)]]),
  ...JSONS.map((json): Content => [`an embed of ${json}`, 5, str(json)]),
  ...["bold", "reference", "constructor", "__proto__", "toString", ""].flatMap((key) =>
    JSONS.map((json): Content => [`a format ${key} of ${json}`, 6, [...str(key), ...str(json)]])),
  ["characters", 4, str("abc")], ["an emoji", 4, str("😀")], ["no characters", 4, [0]],
  ["something deleted", 1, [1]], ["bytes as content", 3, [1, 0]],
  ["a list type", 7, [0]], ["a map type", 7, [1]], ["a text type", 7, [2]],
  ["an element type", 7, [3, ...str("p")]], ["a fragment type", 7, [4]], ["a hook type", 7, [5, ...str("h")]],
  ["a text of XML", 7, [6]], ["a document", 9, [...str("g"), ...object()]],
]

type Place = [string, (doc: Y.Doc) => unknown, string | null]

/** Where an item can stand: a type of the note, and a key in it or none for a place in it. */
const PLACES: Place[] = [
  ["a block's setting", (doc) => blocks(doc).get("first")!, "prop:odd"],
  ["a caption", (doc) => blocks(doc).get("first")!, "prop:caption"],
  ["the title", (doc) => blocks(doc).get("page")!, "prop:title"],
  ["a block's prototype", (doc) => blocks(doc).get("first")!, "__proto__"],
  ["a block's constructor", (doc) => blocks(doc).get("first")!, "constructor"],
  ["a block's flavour", (doc) => blocks(doc).get("first")!, "sys:flavour"],
  ["a map in a setting", (doc) => blocks(doc).get("first")!.get("prop:map") as Y.Map<unknown>, "in"],
  ["a list", (doc) => blocks(doc).get("first")!.get("prop:list") as Y.Array<unknown>, null],
  ["a list in a map", (doc) => (blocks(doc).get("first")!.get("prop:map") as Y.Map<unknown>).get("list") as Y.Array<unknown>, null],
  ["a text", (doc) => textOf(doc, "first"), null],
  ["what is said of a text", (doc) => textOf(doc, "first"), "a"],
  ["a canvas element", (doc) => elements(doc).get("shape")!, "kind"],
  ["the list of children", (doc) => blocks(doc).get("note")!.get("sys:children") as Y.Array<string>, null],
]

/** Items of a writer of its own, each first in its type or under its key. */
function update(writer: number, type: unknown, key: string | null, [, ref, content]: Content, times: number): Uint8Array {
  const at = (type as { _item: { id: Y.ID } })._item.id
  const item = [
    ref | (key === null ? 0 : 32), 0, ...uint(at.client), ...uint(at.clock), ...(key === null ? [] : str(key)), ...content,
  ]
  return new Uint8Array([1, times, ...uint(writer), 0, ...Array.from({ length: times }, () => item).flat(), 0])
}

const named = (keys: Iterable<[string, unknown]>): unknown[] =>
  [...keys].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, inner]) => [key, held(inner)])

/**
 * A text's characters and embeds, each with what is said of it, read from its items: `toDelta` gathers the formats into
 * a plain object, which keeps no format named for a prototype.
 */
function written(text: Y.Text): unknown[] {
  const said = new Map<string, unknown>()
  const out: unknown[] = []
  for (let item = text._start; item; item = item.right) {
    const { content, deleted } = item
    if (deleted) continue
    if (content instanceof Y.ContentFormat) {
      if (content.value === null) said.delete(content.key)
      else said.set(content.key, content.value)
    } else for (const unit of content.getContent()) out.push([held(unit), named(said)])
  }
  return out
}

/** A document as data, with nothing left to what a plain object does with a name. */
function held(value: unknown): unknown {
  if (value instanceof Y.Text) return ["text", written(value), named(Object.entries(value.getAttributes()))]
  if (value instanceof Y.Map) return ["map", named(value)]
  if (value instanceof Y.Array) return ["list", value.toArray().map(held)]
  if (Array.isArray(value)) return value.map(held)
  return value && typeof value === "object" ? ["object", named(Object.entries(value))] : value
}

const all = (doc: Y.Doc): unknown => held(doc.getMap("blocks"))

/** What is wrong with a note that has taken this, or nothing. Undefined if it was refused. */
async function trial(live: LiveNotes, place: Place, content: Content, times: number): Promise<string | undefined> {
  const [, type, key] = place
  const id = addNoteRow(db)
  const note = live.open(id)
  await note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
  const page = await Page.open(note)
  await page.send(note, (doc) => {
    const first = blocks(doc).get("first")!
    first.set("prop:map", new Y.Map([["list", new Y.Array()]]))
    first.set("prop:list", new Y.Array())
    elements(doc).set("shape", new Y.Map([["id", "shape"]]))
    // So that a format put at the start has something to be said of.
    textOf(doc, "first").insert(0, "ab")
  })
  const sent = update(77, type(page.doc), key, content, times)
  const answer = await note.apply(sent, PERSON)
  if (!("seq" in answer)) return "waiting" in answer ? "waits" : undefined
  const source = await loaded(note)
  const before = all(source)
  // The page's copy with the same bytes applied holds what the gateway holds in memory.
  Y.applyUpdate(page.doc, sent)
  expect(before, "what is given out").toStrictEqual(all(page.doc))
  const words = searchText(source)
  const copy = live.open(addNoteRow(db))
  const copied = await copy.write(PERSON, writing((doc) => ({ result: copyContent(source, doc) })), yes)
  if (!("seq" in copied)) return `the copy was refused: ${JSON.stringify(copied)}`
  expect(all(await loaded(copy)), "the copy").toStrictEqual(before)
  await live.close()
  for (const stored of [id, copy.id]) {
    const again = await loaded(testNotes(db).open(stored))
    expect(all(again), stored === id ? "loaded again" : "the copy loaded again").toStrictEqual(before)
    expect(searchText(again), "its words for search").toStrictEqual(words)
  }
  return ""
}

/** Every content at one place, once and twice in one update: how many were taken, and what was wrong with those. */
async function trials(place: Place): Promise<{ taken: number; wrong: string[] }> {
  const wrong: string[] = []
  let taken = 0
  const cases = CONTENTS.flatMap((content) => [1, 2].map((times) => [content, times] as const))
  for (const [content, times] of cases) {
    const live = testNotes(db)
    try {
      const found = await trial(live, place, content, times)
      if (found === "") taken++
      else if (found) wrong.push(`${content[0]} x${times}: ${found}`)
    } catch (error) {
      wrong.push(`${content[0]} x${times}: ${String(error).split("\n")[0].slice(0, 120)}`)
    }
    await live.close()
  }
  return { taken, wrong }
}

describe("whatever a note takes, at whatever place", () => {
  it.each(PLACES)("can be copied, stored, loaded and searched: %s", async (...place: Place) => {
    const warn = vi.spyOn(logger, "warn")
    const { taken, wrong } = await trials(place)
    const unread = warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes("could not"))
    warn.mockRestore()
    expect(wrong).toEqual([])
    expect(unread).toEqual([])
    // The editor says nothing of a whole text, so nothing is taken there. Every other place takes something.
    expect(taken > 0).toBe(place[0] !== "what is said of a text")
  }, 600_000)
})
