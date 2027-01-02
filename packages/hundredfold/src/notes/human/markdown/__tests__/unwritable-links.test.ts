import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { readNote, saveNote, writeNote } from "../index.js"

const files = { addressOf: (source: string) => source } as never
const UNWRITABLE = "example:open"
const SENT = "Use the **old** list and [the page](https://example.com/p) today"

const textsOf = (doc: Y.Doc): Y.Text[] => [...doc.getMap<Y.Map<unknown>>("blocks").values()]
  .flatMap((block) => {
    const text = block.get("prop:text")
    return text instanceof Y.Text && text.length ? [text] : []
  })

/** A note whose line has a link, on the word `list`, that a person put there and Markdown cannot write. */
function made(markdown = SENT): Y.Doc {
  const doc = new Y.Doc()
  writeNote(doc, { title: "Links", markdown }, files)
  const [text] = textsOf(doc)
  text!.format(text!.toString().indexOf("list"), 4, { link: UNWRITABLE })
  return doc
}

const read = (doc: Y.Doc) => readNote(doc, files)
const linked = (doc: Y.Doc) => (textsOf(doc)[0]!.toDelta() as { insert: string; attributes?: { link?: string } }[])
  .filter((run) => run.attributes?.link === UNWRITABLE).map((run) => run.insert)

describe("a link that cannot be written as Markdown", () => {
  it.each([
    ["a paragraph", SENT],
    ["a list item", `- ${SENT}`],
    ["a heading", `## ${SENT}`],
  ])("keeps its words, and leaves the rest of %s as it is", (_where, sent) => {
    expect(read(made(sent)).markdown).toBe(sent)
  })

  it("does the same in a table", () => {
    const doc = new Y.Doc()
    writeNote(doc, { title: "Links", markdown: "| a | b |\n| --- | --- |\n| the **old** list | c |" }, files)
    const cells = doc.getMap<Y.Map<unknown>>("blocks")
    const cell = [...cells.values()].flatMap((block) => [...block.values()])
      .find((value): value is Y.Text => value instanceof Y.Text && value.toString().includes("list"))!
    cell.format(cell.toString().indexOf("list"), 4, { link: UNWRITABLE })
    expect(read(doc).markdown).toContain("| the **old** list | c |")
  })

  it("stays through a save that changes nothing", () => {
    const doc = made()
    const was = read(doc)
    const state = Y.encodeStateVector(doc)
    saveNote(doc, was, was.markdown, files)
    expect(Y.encodeStateVector(doc)).toEqual(state)
    expect(linked(doc)).toEqual(["list"])
  })

  it.each([
    ["words before it", "Use the", "Keep to the"],
    ["words after it", "today", "on Monday"],
    ["the formatting beside it", "**old**", "*old*"],
  ])("stays through a save that changes %s", (_what, from, to) => {
    const doc = made()
    const was = read(doc)
    saveNote(doc, was, was.markdown.replace(from, to), files)
    expect(read(doc).markdown).toBe(SENT.replace(from, to))
    expect(linked(doc)).toEqual(["list"])
  })
})
