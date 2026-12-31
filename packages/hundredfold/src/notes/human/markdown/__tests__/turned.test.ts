/** Lines somebody has turned into another kind while the writer was writing: each is still where it stood. */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { addBlock } from "../build.js"
import { saveNote } from "../index.js"
import { blockWith, idOf, note, options, person, read, stored, type Stored, textIn } from "./fixtures.js"

const WORDS = ["buy the white paint today", "clear the whole front room", "measure the shelves twice"]

const kids = (block: Stored) => block.get("sys:children") as Y.Array<string>
const holderOf = (doc: Y.Doc, id: string) => [...stored(doc).values()].find((block) => kids(block)?.toArray().includes(id))!
const flavour = (block: Stored) => String(block.get("sys:flavour")).slice("affine:".length)

/** A list item turned into a paragraph, as the editor does it: a new block beside it, and the old one gone. */
function turn(doc: Y.Doc, words: string): void {
  const block = blockWith(doc, words)
  const list = kids(holderOf(doc, idOf(block)))
  const at = list.toArray().indexOf(idOf(block))
  const made = addBlock(doc, "affine:paragraph", { "prop:type": "text", "prop:text": textIn(block).clone() })
  doc.transact(() => {
    list.insert(at, [idOf(made)])
    list.delete(at + 1, 1)
    stored(doc).delete(idOf(block))
  })
}

/** Each person turns their lines: all at once, or each after what the one before did has arrived. */
function turned(doc: Y.Doc, people: number[][], inTurn = false): void {
  const pages = people.map((lines, i) => {
    const one = person(doc)
    one.doc.clientID = 100 + i
    for (const line of lines) turn(one.doc, WORDS[line])
    if (inTurn) one.send()
    return one
  })
  if (!inTurn) for (const one of pages) one.send()
}

const LIST = WORDS.map((words) => `- ${words}`).join("\n")
/** The lines in order, each as its kind and words. */
const shown = (doc: Y.Doc): string[] =>
  read(doc).markdown.split("\n").filter(Boolean).map((line) => line.trim())

const AFTER = [
  ["one person, two, the upper first", [[0, 1]]],
  ["one person, two, the lower first", [[1, 0]]],
  ["one person, the lower two, the upper first", [[1, 2]]],
  ["one person, the lower two, the lower first", [[2, 1]]],
  ["one person, three from the top", [[0, 1, 2]]],
  ["one person, three from the bottom", [[2, 1, 0]]],
  ["two people, two", [[0], [1]]],
  ["two people, two, the other way about", [[1], [0]]],
  ["two people, three", [[0, 2], [1]]],
  ["two people, three, the other way about", [[1], [2, 0]]],
  ["one after the other, the upper first", [[1], [2]], true],
  ["one after the other, the lower first", [[2], [1]], true],
  ["one after the other, three from the top", [[0], [1, 2]], true],
  ["one after the other, three from the bottom", [[2, 1], [0]], true],
] as [string, number[][], boolean?][]

describe("neighbouring lines turned into another kind", () => {
  it.each(AFTER)("keeps each new line under the one it was written under: %s", (_, people, inTurn) => {
    const doc = note(LIST)
    const was = read(doc)
    turned(doc, people, inTurn)
    const sent = WORDS.map((words, i) => `- ${words}\n  - and then note number ${i}`).join("\n")
    saveNote(doc, was, sent, options)
    const bare = shown(doc).map((line) => line.replace(/^- /, ""))
    expect(bare).toEqual(WORDS.flatMap((words, i) => [words, `and then note number ${i}`]))
  })

  it.each(AFTER)("rewords a turned line where it is now: %s", (_, people, inTurn) => {
    for (const line of new Set(people.flat())) {
      const doc = note(LIST)
      const was = read(doc)
      turned(doc, people, inTurn)
      const now = `${WORDS[line]}, and the brushes`
      saveNote(doc, was, was.markdown.replace(WORDS[line], now), options)
      expect(shown(doc).map((one) => one.replace(/^- /, ""))).toEqual(WORDS.map((words, i) => (i === line ? now : words)))
      expect(flavour(blockWith(doc, now))).toBe("paragraph")
    }
  })

  it("does not take one for in place across a line that was there at the read", () => {
    const doc = note(LIST)
    const was = read(doc)
    const one = person(doc)
    turn(one.doc, WORDS[1])
    // The line below is moved up, to between the new block and where the old one was listed.
    const third = idOf(blockWith(one.doc, WORDS[2]))
    const list = kids(holderOf(one.doc, third))
    one.doc.transact(() => {
      list.delete(list.toArray().indexOf(third), 1)
      list.insert(list.toArray().indexOf(idOf(blockWith(one.doc, WORDS[1]))) + 1, [third])
    })
    one.send()
    saveNote(doc, was, was.markdown.replace(WORDS[1], `${WORDS[1]}, and the brushes`), options)
    const bare = shown(doc).map((line) => line.replace(/^- /, ""))
    expect(bare.filter((line) => line.startsWith(WORDS[1])).sort()).toEqual([WORDS[1], `${WORDS[1]}, and the brushes`])
  })
})
