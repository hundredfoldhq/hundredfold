import { afterEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { blocksWith, findInNote, matcher, onAsked, takeAsked } from "../find-in-note"

afterEach(() => vi.useRealTimers())

function block(doc: Y.Doc, id: string, flavour: string, props: Record<string, unknown> = {}, children: string[] = []): void {
  const made = new Y.Map<unknown>()
  made.set("sys:flavour", flavour)
  const held = new Y.Array<string>()
  held.push(children)
  made.set("sys:children", held)
  for (const [key, value] of Object.entries(props)) made.set(key, value)
  doc.getMap("blocks").set(id, made)
}

describe("the words handed to a note's page", () => {
  it("are given once, to that note alone, and told of as they are asked", () => {
    const told = vi.fn()
    const stop = onAsked(told)
    findInNote("one", "harbour")
    expect(told).toHaveBeenCalledTimes(1)
    expect(takeAsked("two")).toBeUndefined()
    expect(takeAsked("one")).toBe("harbour")
    expect(takeAsked("one")).toBeUndefined()
    stop()
  })

  it("are dropped when they have waited too long, and for a search with none", () => {
    vi.useFakeTimers()
    findInNote("one", "harbour")
    vi.advanceTimersByTime(61_000)
    expect(takeAsked("one")).toBeUndefined()
    findInNote("one", "  ")
    expect(takeAsked("one")).toBeUndefined()
  })
})

describe("where in a note the words are", () => {
  it("matches the start of a word, whatever its case and accents", () => {
    const matches = matcher("CREME re-op")!
    expect(matches("with Crème")).toBe(true)
    expect(matches("to re-open it")).toBe(true)
    expect(matches("icecreme, deco")).toBe(false)
    expect(matcher("( )")).toBeUndefined()
    expect(matcher("\u2764\ufe0f")).toBeUndefined()
    expect(matcher("ΟΔΟΣ")!("οδος")).toBe(true)
    expect(matcher("\u4f1a\u8bae")!("\u660e\u5929\u7684\u4f1a\u8bae")).toBe(true)
    // Of a very long one, the start is looked for, as the gateway does.
    expect(matcher(`${"\u8bae".repeat(40)}\u4f1a`)!("\u8bae".repeat(32))).toBe(true)
  })

  it("names the blocks with a word in reading order, table cells and shapes with words among them", () => {
    const doc = new Y.Doc()
    const elements = new Y.Map<unknown>([["value", new Y.Map([["shape", new Y.Map([["text", new Y.Text("a kelp shape")]])]])]])
    // Stored in another order than they are read.
    block(doc, "z-last", "affine:paragraph", { "prop:text": new Y.Text("more kelp") })
    block(doc, "table", "affine:table", { "prop:cells.a.text": new Y.Text("kelp in a cell") })
    block(doc, "page", "affine:page", { "prop:title": new Y.Text("Kelp") }, ["surface", "note"])
    block(doc, "surface", "affine:surface", { "prop:elements": elements })
    block(doc, "note", "affine:note", {}, ["table", "plain", "caption", "z-last"])
    block(doc, "plain", "affine:paragraph", { "prop:text": new Y.Text("nothing") })
    block(doc, "caption", "affine:image", { "prop:caption": "Kelp beds" })

    expect(blocksWith(doc, "kelp")).toEqual(["surface", "table", "caption", "z-last"])
    expect(blocksWith(doc, "nowhere")).toEqual([])
  })
})
