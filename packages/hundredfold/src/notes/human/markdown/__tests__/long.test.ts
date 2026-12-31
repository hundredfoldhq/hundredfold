/** Long notes saved with a small change everywhere: a save must not hold everybody else up. The limits are generous. */
import { describe, expect, it } from "vitest"
import type * as Y from "yjs"
import { addBlock } from "../build.js"
import { saveNote } from "../index.js"
import { blockWith, idOf, note, options, person, read, stored, textIn } from "./fixtures.js"
import { random } from "./random.js"

/** Common words are in every paragraph, as in any real text, so each is a little like every other. */
function paragraphs(count: number, length: number): string[] {
  const dice = random(11)
  const word = () => (dice.below(2) ? `the${dice.below(30)}` : `word${dice.below(5000)}`)
  return Array.from({ length: count }, () => Array.from({ length }, word).join(" "))
}

const inMiddle = (text: string, put: string): string => {
  const words = text.split(" ")
  words[words.length >> 1] = put
  return words.join(" ")
}

describe("a long list turned into paragraphs, and put elsewhere", () => {
  it("is saved in time with a line added after each", { timeout: 12_000 }, () => {
    const items = Array.from({ length: 600 }, (_, i) => `line number ${i} says thing ${i * 7}`)
    const doc = note(["The first line\n\n- top of the list", ...items.map((item) => `  - ${item}`), "\nThe last line"].join("\n"))
    const was = read(doc)
    const one = person(doc)
    const kids = (block: ReturnType<typeof blockWith>) => block.get("sys:children") as Y.Array<string>
    one.doc.transact(() => {
      const top = blockWith(one.doc, "top of the list")
      const old = kids(top).toArray()
      const texts = old.map((id) => textIn(stored(one.doc).get(id)!).clone())
      const made = texts.map((text) => idOf(addBlock(one.doc, "affine:paragraph", { "prop:type": "text", "prop:text": text })))
      kids(top).delete(0, old.length)
      kids(top).insert(0, made)
      for (const id of old) stored(one.doc).delete(id)
      const page = kids([...stored(one.doc).values()].find((block) => kids(block).toArray().includes(idOf(top)))!)
      page.delete(page.toArray().indexOf(idOf(top)), 1)
      page.push([idOf(top)])
    })
    one.send()
    const sent = was.markdown.replace(/^ {2}- line number (\d+).*$/gm, "$&\n  - and one more $1")
    saveNote(doc, was, sent, options)
    const lines = read(doc).markdown.split("\n").filter(Boolean).map((line) => line.trim().replace(/^- /, ""))
    expect(lines).toEqual(["The first line", "The last line", "top of the list", ...items.flatMap((item, i) => [item, `and one more ${i}`])])
  })
})

describe("a long note with a word changed everywhere", () => {
  it("is saved in time where it is prose, each paragraph as itself", { timeout: 12_000 }, () => {
    const doc = note(paragraphs(490, 150).join("\n\n"))
    const was = read(doc)
    const sent = was.markdown.split("\n\n").map((text, i) => inMiddle(text, `colour${i}`))
    saveNote(doc, was, sent.join("\n\n"), options)
    const now = read(doc)
    expect(now.markdown).toBe(sent.join("\n\n"))
    expect(now.blocks).toEqual(was.blocks)
  })

  it("is saved in time where it is one block of code", { timeout: 12_000 }, () => {
    const lines = Array.from({ length: 2000 }, (_, i) => `const value${i} = compute(${i}, "some words here")`)
    const doc = note(["```ts", ...lines, "```"].join("\n"))
    const was = read(doc)
    const sent = was.markdown.split("\n").map((line, i) => (i % 2 ? line.replace("some", `other${i}`) : line)).join("\n")
    saveNote(doc, was, sent, options)
    expect(read(doc).markdown).toBe(sent)
  })
})
