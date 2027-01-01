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

  it("makes no rows of what is not read: the page, a stroke or a shape with no words", () => {
    const doc = note("Page\n\n```canvas\ncard a: Left\ncard b: Right\n```")
    put(doc, "Left", 0, 65)
    put(doc, "Right", 600, 55)
    element(doc, "stroke", { type: "brush", xywh: at(2000, 0, 5, 5) })
    element(doc, "blank", { type: "shape", xywh: at(900, 0, 100, 80) })
    expect(said(doc)).toEqual(["card Left", "card Right"])
  })

  it("reads short things one under the other from the top, however close their tops are", () => {
    const doc = note("Page")
    element(doc, "one", { type: "text", xywh: at(10, 500, 80, 24), text: new Y.Text("Step one") })
    element(doc, "two", { type: "text", xywh: at(5, 540, 80, 24), text: new Y.Text("Step two") })
    expect(said(doc)).toEqual(["text Step one", "text Step two"])
  })

  it("puts a group where what is in it is", () => {
    const doc = spread()
    const members = new Y.Map<unknown>([["round", true], ["below", true]])
    element(doc, "both", { type: "group", children: members, title: new Y.Text("Grouped") })
    expect(said(doc)).toEqual(["card First", "text Grouped", "card Second", "text Beside", "text Between", "card Third"])
  })

  it("reads arrows that stand on arrows, however long the chain and where it leads back", () => {
    const doc = note("Page")
    ensureSurface(doc)
    doc.transact(() => {
      for (let i = 0; i < 3000; i++) {
        element(doc, `c${i}`, {
          type: "connector", source: { id: `c${(i + 1) % 3000}` }, target: { position: [i, i] }, text: new Y.Text(`w${i}`),
        })
      }
    })
    expect(said(doc)).toHaveLength(3000)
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
      type: "connector", source: { position: [900, 900] }, target: { id: card },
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

  /** The editor keeps no box for an arrow: only its ends, and where its label is once it has drawn one. */
  it("is read where its label is, or else midway between its ends", () => {
    const doc = note("Page\n\n```canvas\ncard a: Price\ncard b: Plan\n```")
    put(doc, "Price", 0, 1000)
    put(doc, "Plan", 0, 2000)
    const ends = { type: "connector", source: { position: [0, 0] }, target: { position: [300, 20] } }
    element(doc, "high", { ...ends, text: new Y.Text("By its ends") })
    element(doc, "drawn", { ...ends, text: new Y.Text("By its label"), labelXYWH: [110, 1500, 80, 24] })
    element(doc, "held", {
      type: "connector", source: { position: [0, 5000] }, target: { id: idOf(cardSaying(doc, "Plan")) },
      text: new Y.Text("Below"),
    })
    expect(said(doc)).toEqual(
      ["text By its ends", "card Price", "text By its label", "card Plan", "text Below"])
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

  it("refuses a second where one of the two has a line that cannot be read, and removes no card", () => {
    const two = "Page\n\n```canvas\ncard a: Price\ncard b: Plan\n```"
    for (const bad of ["- note", "card a: Twice"]) {
      const doc = note(two)
      const was = read(doc)
      const [price, plan] = was.markdown.match(/^card .*$/gm)!
      const first = bad.startsWith("card") ? `${price}\n${price}` : `${price}\n${bad}`
      refused(doc, () => saveNote(doc, was, `Page\n\n\`\`\`canvas\n${first}\n\`\`\`\n\n\`\`\`canvas\n${plan}\n\`\`\``, options), 3)
    }
  })

  it("refuses two with text after them where there is no canvas yet", () => {
    const text = "```canvas\ncard c: One\n```\n\n```canvas\ncard d: Two\n```\n\nafter"
    const doc = note("Page")
    const was = read(doc)
    refused(doc, () => saveNote(doc, was, `Page\n\n${text}`, options), 7)
    refused(doc, () => appendToNote(doc, text, options), 5)
    const empty = new Y.Doc()
    refused(empty, () => writeNote(empty, { title: "Plan", markdown: text }, options), 5)
  })

  it("takes the one block of appended text for the canvas with text after it, where there is a canvas", () => {
    const doc = note(body)
    appendToNote(doc, "More\n\n```canvas\ncard c: Added\n```\n\nafter", options)
    expect(said(doc)).toEqual(["card Price", "card Added"])
    expect(read(doc).markdown).toMatch(/^Page words\n\nMore\n\nafter\n\n```canvas\n/)
  })

  it("keeps as code one with text after it in a note that had no canvas", () => {
    const empty = new Y.Doc()
    const markdown = "```canvas\ncard c: One\n```\n\nafter"
    writeNote(empty, { title: "Plan", markdown }, options)
    expect(read(empty).markdown).toBe(markdown)
  })

  it("leaves a sample inside a list item or a quote where it is, as code", () => {
    for (const sample of ["- item\n\n  ```canvas\n  card z: sample\n  ```", "> ```canvas\n> card z: sample\n> ```"]) {
      const doc = new Y.Doc()
      writeNote(doc, { title: "Plan", markdown: `${sample}\n\n\`\`\`canvas\ncard a: Price\n\`\`\`` }, options)
      expect(said(doc)).toEqual(["card Price"])
      expect(blockWith(doc, "card z: sample")).toBeDefined()
    }
    // Neither is it taken for the canvas block by being the only one and last.
    const doc = note(body)
    const was = read(doc)
    saveNote(doc, was, "Page words\n\n- item\n\n  ```canvas\n  card z: sample\n  ```", options)
    expect(said(doc)).toEqual(["card Price"])
    expect(blockWith(doc, "card z: sample")).toBeDefined()
  })

  it.each([
    ["code", "- ```js\n  x()\n  ```"],
    ["code in a numbered item", "1. ```bash\n   ls\n   ```"],
    ["a canvas sample", "- ```canvas\n  card z: sample\n  ```"],
    ["code in front matter", "---\nkey: |\n  ```\n---"],
  ])("finds the block after %s that opens on a list item's own line", (_kind, sample) => {
    const empty = new Y.Doc()
    writeNote(empty, { title: "Plan", markdown: `${sample}\n\n\`\`\`canvas\ncard a: Price\n\`\`\`` }, options)
    expect(cardSaying(empty, "Price")).toBeDefined()
    const doc = note(body)
    edit(doc, (md) => md.replace("Page words", sample).replace(": Price", ": Price, yearly"))
    expect(cardSaying(doc, "Price, yearly")).toBeDefined()
    expect(read(doc).markdown.match(/^```canvas$/gm)).toHaveLength(1)
  })

  it.each([["maths", "$$"], ["a comment", "<!--"]])("finds the block after %s that was never closed", (_kind, opening) => {
    const empty = new Y.Doc()
    const markdown = `\`\`\`sh\nls\n\`\`\`\n\n${opening}\n\n\`\`\`canvas\ncard a: Price\n\`\`\``
    writeNote(empty, { title: "Plan", markdown }, options)
    expect(cardSaying(empty, "Price")).toBeDefined()
  })

  it("says how to keep one as code, and that way does", () => {
    const doc = note(body)
    const was = read(doc)
    expect(() => saveNote(doc, was, `${was.markdown}${second}`, options)).toThrow("put a longer fence around it")
    const markdown = edit(doc, (md) => md.replace("Page words", "Page words\n\n````\n```canvas\ncard z: sample\n```\n````"))
    expect(markdown).toMatch(/^Page words\n\n````\n```canvas\ncard z: sample\n```\n````\n\n```canvas\ncard [\w-]+: Price\n```$/)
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
