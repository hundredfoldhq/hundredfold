import { afterEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { findInNote, matcher, onAsked, placesWith, takeAsked } from "../find-in-note"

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
    expect(takeAsked("one")).toEqual({ words: "harbour" })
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

  it("names what the page draws in reading order, table cells and captions among them", () => {
    const doc = new Y.Doc()
    // Stored in another order than they are read.
    block(doc, "z-last", "affine:paragraph", { "prop:text": new Y.Text("more kelp") })
    block(doc, "table", "affine:table", { "prop:cells.a.text": new Y.Text("kelp in a cell") })
    block(doc, "page", "affine:page", { "prop:title": new Y.Text("Kelp") }, ["note"])
    block(doc, "note", "affine:note", { "prop:displayMode": "both" }, ["table", "plain", "caption", "z-last"])
    block(doc, "plain", "affine:paragraph", { "prop:text": new Y.Text("nothing") })
    block(doc, "caption", "affine:image", { "prop:caption": "Kelp beds" })
    // Hanging from nowhere, it is drawn nowhere.
    block(doc, "loose", "affine:paragraph", { "prop:text": new Y.Text("loose kelp") })

    expect(placesWith(doc, "kelp")).toEqual({ page: ["table", "caption", "z-last"], canvas: [] })
    expect(placesWith(doc, "nowhere")).toEqual({ page: [], canvas: [] })
    expect(placesWith(doc, "( )")).toEqual({ page: [], canvas: [] })
  })

  it("names apart what the canvas alone draws: shapes, frames, pictures on it and the lines of its own cards", () => {
    const doc = new Y.Doc()
    const shape = (words: string) => new Y.Map<unknown>([["text", new Y.Text(words)]])
    const elements = new Y.Map<unknown>([["value", new Y.Map([["shape", shape("a kelp shape")], ["other", shape("a rope")]])]])
    block(doc, "page", "affine:page", {}, ["surface", "note", "card", "page-alone"])
    block(doc, "surface", "affine:surface", { "prop:elements": elements }, ["frame", "picture"])
    block(doc, "frame", "affine:frame", { "prop:title": new Y.Text("Kelp farm") })
    block(doc, "picture", "affine:image", { "prop:caption": "kelp" })
    block(doc, "note", "affine:note", { "prop:displayMode": "both" }, ["shared"])
    block(doc, "shared", "affine:paragraph", { "prop:text": new Y.Text("kelp on both") })
    block(doc, "card", "affine:note", { "prop:displayMode": "edgeless" }, ["list"])
    block(doc, "list", "affine:list", { "prop:text": new Y.Text("kelp to buy") }, ["nested"])
    block(doc, "nested", "affine:list", { "prop:text": new Y.Text("more kelp") })
    block(doc, "page-alone", "affine:note", { "prop:displayMode": "doc" }, ["only"])
    block(doc, "only", "affine:paragraph", { "prop:text": new Y.Text("kelp in ink") })

    expect(placesWith(doc, "kelp")).toEqual({ page: ["shared", "only"], canvas: ["shape", "frame", "picture", "list", "nested"] })
  })
})
