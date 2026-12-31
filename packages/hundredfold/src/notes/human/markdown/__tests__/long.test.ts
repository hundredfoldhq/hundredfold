/** Long notes saved with a small change everywhere: a save must not hold everybody else up. The limits are generous. */
import { describe, expect, it } from "vitest"
import { saveNote } from "../index.js"
import { note, options, read } from "./fixtures.js"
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
