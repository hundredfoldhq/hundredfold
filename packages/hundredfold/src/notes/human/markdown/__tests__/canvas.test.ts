/**
 * The canvas as text (specs/025-notes-canvas: FR-010, FR-025, T041, T042): everything on it that has words, in the order a
 * reader comes to it, each kind reworded where it stands, and one canvas block to a text.
 */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { ensureSurface } from "../build.js"
import { appendToNote, CanvasLineError, saveNote, writeNote } from "../index.js"
import { childIds } from "../note.js"
import { elementsOf } from "../surface.js"
import { blockWith, edit, idOf, note, options, read, save, type Stored, stored, textIn } from "./fixtures.js"

const at = (x: number, y: number, w = 300, h = 120): string => `[${x},${y},${w},${h}]`

const cardSaying = (doc: Y.Doc, words: string): Stored =>
  [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:note" &&
    childIds(block).toArray().some((id) => String(stored(doc).get(id)?.get("prop:text") ?? "") === words))!

const put = (doc: Y.Doc, words: string, x: number, y: number, h?: number): void =>
  void cardSaying(doc, words).set("prop:xywh", at(x, y, 300, h))

function element(doc: Y.Doc, id: string, values: Record<string, unknown>): Y.Map<unknown> {
  ensureSurface(doc)
  const made = new Y.Map<unknown>([["id", id], ...Object.entries(values)])
  elementsOf(doc)!.set(id, made)
  return made
}

const shape = (doc: Y.Doc, id: string, words: string, x: number, y: number): Y.Map<unknown> =>
  element(doc, id, { type: "shape", xywh: at(x, y, 100, 80), text: new Y.Text(words) })

/** A block put straight on the canvas, as the editor puts a frame, a picture or a file. */
function onSurface(doc: Y.Doc, id: string, flavour: string, props: Record<string, unknown>): Stored {
  const surface = ensureSurface(doc)
  const block: Stored = new Y.Map<unknown>([["sys:id", id], ["sys:flavour", flavour], ["sys:children", new Y.Array<string>()],
    ...Object.entries(props)])
  doc.transact(() => {
    stored(doc).set(id, block)
    childIds(surface).push([id])
  })
  return block
}

const canvasLines = (doc: Y.Doc): string[] => /\n```canvas\n([\s\S]*?)\n?```$/.exec(`\n${read(doc).markdown}`)![1].split("\n")

/** Each line without the names, which are made afresh every time. */
const said = (doc: Y.Doc): string[] => {
  const lines = canvasLines(doc)
  const names = new Map(lines.flatMap((line) => {
    const found = /^(?:card|text) ([\w-]+): (.*)$/.exec(line)
    return found ? [[found[1]!, found[2]!]] : []
  }))
  const name = (one: string): string => names.get(one) ?? one
  return lines.map((line) => {
    const arrow = /^arrow ([\w-]+) -> ([\w-]+)(.*)$/.exec(line)
    return arrow ? `arrow ${name(arrow[1]!)} -> ${name(arrow[2]!)}${arrow[3]}` : line.replace(/^(card|text) [\w-]+:/, "$1")
  })
}

const THREE = "Page\n\n```canvas\ncard a: Third\ncard b: First\ncard c: Second\n```"

function spread(): Y.Doc {
  const doc = note(THREE)
  put(doc, "First", 0, 0, 400)
  put(doc, "Second", 600, 30)
  put(doc, "Third", 0, 600)
  shape(doc, "round", "Beside", 1200, 10)
  shape(doc, "below", "Between", 300, 300)
  return doc
}

describe("the order the canvas is read in", () => {
  it("is row by row from the top and each row from the left, cards and texts together", () => {
    expect(said(spread())).toEqual(["card First", "card Second", "text Beside", "text Between", "card Third"])
  })

  it("puts what says nowhere it is last", () => {
    const doc = spread()
    element(doc, "adrift", { type: "shape", text: new Y.Text("Nowhere") })
    expect(said(doc).at(-1)).toBe("text Nowhere")
  })

  it("follows a card that is moved, and a text saved as it was read changes nothing", () => {
    const doc = spread()
    put(doc, "Third", 0, -500)
    expect(said(doc)[0]).toBe("card Third")
    const was = read(doc)
    expect(save(doc, was, `${was.markdown}\n`).updates).toBe(0)
  })

  it("writes arrows in the order of what they come from, the page first, and then of what they go to", () => {
    const doc = spread()
    const name = (words: string): string => idOf(cardSaying(doc, words))
    const lines = [`arrow ${name("Third")} -> ${name("First")}`, `arrow ${name("First")} -> ${name("Third")}`,
      `arrow ${name("First")} -> ${name("Second")}`, `arrow page -> ${name("Third")}`]
    edit(doc, (md) => md.replace(/```$/, `${lines.join("\n")}\n\`\`\``))
    expect(said(doc).filter((line) => line.startsWith("arrow"))).toEqual(
      ["arrow page -> Third", "arrow First -> Second", "arrow First -> Third", "arrow Third -> First"])
  })
})

describe("words on the canvas that are no card", () => {
  const WORDS: Array<[string, (doc: Y.Doc) => () => string]> = [
    ["a shape's", (doc) => {
      const made = shape(doc, "round", "Old words", 0, 0)
      return () => String(made.get("text"))
    }],
    ["a frame's title", (doc) => {
      const made = onSurface(doc, "frame1", "affine:frame", { "prop:title": new Y.Text("Old words"), "prop:xywh": at(0, 0) })
      return () => String(textIn(made, "prop:title"))
    }],
    ["a picture's caption", (doc) => {
      const made = onSurface(doc, "picture1", "affine:image", { "prop:sourceId": "abc", "prop:caption": "Old words", "prop:xywh": at(0, 0) })
      return () => String(made.get("prop:caption"))
    }],
    ["a file's name", (doc) => {
      const made = onSurface(doc, "file1", "affine:attachment", { "prop:sourceId": "abc", "prop:name": "Old words", "prop:xywh": at(0, 0) })
      return () => String(made.get("prop:name"))
    }],
  ]

  it.each(WORDS)("reads and rewords %s", (_kind, make) => {
    const doc = note("Page")
    const held = make(doc)
    expect(said(doc)).toEqual(["text Old words"])
    edit(doc, (md) => md.replace("Old words", "New words"))
    expect(held()).toBe("New words")
    expect(said(doc)).toEqual(["text New words"])
  })

  it("refuses a text line that is appended, for one that is there as well", () => {
    const doc = note("Page")
    shape(doc, "round", "Old words", 0, 0)
    const before = Y.encodeStateAsUpdate(doc)
    expect(() => appendToNote(doc, "More\n\n```canvas\ntext round: Again\n```", options)).toThrow(/a text cannot be added/)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  })
})

describe("an arrow with a loose end", () => {
  function loose(words = "leads on"): { doc: Y.Doc; arrow: Y.Map<unknown>; card: string } {
    const doc = note("Page\n\n```canvas\ncard a: Price\n```")
    const card = idOf(cardSaying(doc, "Price"))
    const arrow = element(doc, "stray", {
      type: "connector", source: { position: [900, 900] }, target: { id: card }, xywh: at(900, 900, 40, 40),
      ...(words ? { text: new Y.Text(words) } : {}),
    })
    return { doc, arrow, card }
  }

  it("has its label read as a text, and reworded, and is kept when its line goes", () => {
    const { doc, arrow } = loose()
    expect(said(doc)).toEqual(["card Price", "text leads on"])
    edit(doc, (md) => md.replace("leads on", "leads back"))
    expect(String(arrow.get("text"))).toBe("leads back")
    edit(doc, (md) => md.replace(/\ntext stray:.*/, ""))
    expect(said(doc)).toEqual(["card Price", "text leads back"])
  })

  it("is not listed with no label", () => {
    expect(said(loose("").doc)).toEqual(["card Price"])
  })

  it("has the new label where somebody has joined the loose end since the note was read", () => {
    const { doc, arrow, card } = loose()
    const was = read(doc)
    arrow.set("source", { id: card })
    save(doc, was, was.markdown.replace("leads on", "leads back"))
    expect(String(arrow.get("text"))).toBe("leads back")
    expect(said(doc)).toEqual(["card Price", "arrow Price -> Price: leads back"])
  })
})

describe("one canvas block to a text", () => {
  const body = "Page words\n\n```canvas\ncard a: Price\n```"
  const second = "\n\n```canvas\ncard b: Another\n```"

  const refused = (doc: Y.Doc, work: () => void, line: number): void => {
    const before = Y.encodeStateAsUpdate(doc)
    expect(work).toThrow(CanvasLineError)
    expect(work).toThrow(`line ${line} of the note: a note has one canvas block`)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
  }

  it("refuses a save with a second, by its line, and changes nothing", () => {
    const doc = note(body)
    const was = read(doc)
    refused(doc, () => saveNote(doc, was, `${was.markdown}${second}`, options), 3)
    // Neither ends the text, so both would have been left on the page as code.
    refused(doc, () => saveNote(doc, was, `${was.markdown}${second}\n\nafter`, options), 3)
  })

  it("refuses it in what is appended and in a new note", () => {
    const doc = note(body)
    refused(doc, () => appendToNote(doc, `More\n\n\`\`\`canvas\ncard c: One\n\`\`\`${second}`, options), 3)
    const empty = new Y.Doc()
    refused(empty, () => writeNote(empty, { title: "Plan", markdown: `${body}${second}` }, options), 3)
  })

  it("keeps code in that language which the page already held", () => {
    const doc = note("```canvas\ncard z: sample\n```\n\n```canvas\n```")
    edit(doc, (md) => md.replace("```canvas\n```", "```canvas\ncard a: Price\n```"))
    edit(doc, (md) => `More words\n\n${md}`)
    expect(read(doc).markdown).toMatch(/^More words\n\n```canvas\ncard z: sample\n```\n\n```canvas\ncard [\w-]+: Price\n```$/)
    expect(blockWith(doc, "card z: sample")).toBeDefined()
  })

  it("keeps as code what only reads like code", () => {
    const doc = note(body)
    const markdown = edit(doc, (md) => md.replace("Page words", "Page words\n\n```canvas\nconst x = 1\n```"))
    expect(markdown).toContain("```canvas\nconst x = 1\n```")
    expect(markdown).toMatch(/card [\w-]+: Price\n```$/)
  })
})
