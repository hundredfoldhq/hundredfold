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
function turn(doc: Y.Doc, words: string, kind: "affine:paragraph" | "affine:code" | "affine:list" = "affine:paragraph"): void {
  const block = blockWith(doc, words)
  const list = kids(holderOf(doc, idOf(block)))
  const at = list.toArray().indexOf(idOf(block))
  const props = { "affine:code": { "prop:language": null }, "affine:list": { "prop:type": "bulleted" }, "affine:paragraph": { "prop:type": "text" } }[kind]
  const made = addBlock(doc, kind, { ...props, "prop:text": textIn(block).clone() })
  doc.transact(() => {
    kids(made).push(kids(block).toArray())
    list.insert(at, [idOf(made)])
    list.delete(at + 1, 1)
    stored(doc).delete(idOf(block))
  })
}

/** A line taken out, as the editor does it: what it held takes its place. */
function takeOut(doc: Y.Doc, words: string): void {
  const block = blockWith(doc, words)
  const list = kids(holderOf(doc, idOf(block)))
  const at = list.toArray().indexOf(idOf(block))
  doc.transact(() => {
    list.insert(at + 1, kids(block).toArray())
    list.delete(at, 1)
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

  it("rewords a turned line that somebody has put elsewhere", () => {
    const doc = note(LIST)
    const was = read(doc)
    const one = person(doc)
    turn(one.doc, WORDS[1])
    const id = idOf(blockWith(one.doc, WORDS[1]))
    const list = kids(holderOf(one.doc, id))
    one.doc.transact(() => {
      list.delete(list.toArray().indexOf(id), 1)
      list.push([id])
    })
    one.send()
    const now = `${WORDS[1]}, and the brushes`
    saveNote(doc, was, was.markdown.replace(WORDS[1], now), options)
    expect(bare(doc)).toEqual([WORDS[0], WORDS[2], now])
  })
})

/** The lines without their markers, in order. */
const bare = (doc: Y.Doc): string[] => shown(doc).map((line) => line.replace(/^- /, ""))
const holderWords = (doc: Y.Doc, words: string): string => String(holderOf(doc, idOf(blockWith(doc, words))).get("prop:text") ?? "")

const NESTED = `- ${WORDS[0]}\n  - ${WORDS[1]}\n    - ${WORDS[2]}`
const TURNS = [[0], [1], [2], [0, 1], [1, 0], [1, 2], [2, 1], [0, 2], [2, 0], [0, 1, 2], [2, 1, 0], [1, 0, 2]].map((lines) => [lines] as const)

describe("lines turned along with those they are under", () => {
  it.each(TURNS)("rewords each where it is now, and leaves none twice: %j", (lines) => {
    for (const line of lines) {
      const doc = note(NESTED)
      const was = read(doc)
      turned(doc, [[...lines]])
      const now = `${WORDS[line]}, and the brushes`
      saveNote(doc, was, was.markdown.replace(WORDS[line], now), options)
      expect(bare(doc)).toEqual(WORDS.map((words, i) => (i === line ? now : words)))
      expect(flavour(blockWith(doc, now))).toBe("paragraph")
    }
  })

  it.each(TURNS)("puts a new line under each, and after what each holds: %j", (lines) => {
    for (const [i, words] of WORDS.entries()) {
      const doc = note(NESTED)
      const was = read(doc)
      turned(doc, [[...lines]])
      saveNote(doc, was, `${was.markdown}\n${"  ".repeat(i + 1)}- and then one more`, options)
      expect(holderWords(doc, "and then one more")).toBe(words)
      expect(bare(doc)).toEqual([...WORDS, "and then one more"])
    }
  })

  it("rewords a turned line whose holder somebody has taken out", () => {
    const doc = note(NESTED)
    const was = read(doc)
    const one = person(doc)
    turn(one.doc, WORDS[1])
    takeOut(one.doc, WORDS[0])
    one.send()
    const now = `${WORDS[1]}, and the brushes`
    saveNote(doc, was, was.markdown.replace(WORDS[1], now), options)
    expect(bare(doc)).toEqual([now, WORDS[2]])
  })

  it("does not bring back a line taken out from under a turned one", () => {
    const doc = note(NESTED)
    const was = read(doc)
    const one = person(doc)
    turn(one.doc, WORDS[0])
    takeOut(one.doc, WORDS[1])
    one.send()
    saveNote(doc, was, `${was.markdown}\n\nA last line`, options)
    expect(bare(doc)).toEqual([WORDS[0], WORDS[2], "A last line"])
  })

  it("puts what is new under the nearest line over it, where the one it was written under has gone", () => {
    const doc = note(NESTED)
    const was = read(doc)
    const one = person(doc)
    takeOut(one.doc, WORDS[1])
    one.send()
    saveNote(doc, was, `- ${WORDS[0]}\n  - ${WORDS[1]}\n    - and then one more\n    - ${WORDS[2]}`, options)
    expect(holderWords(doc, "and then one more")).toBe(WORDS[0])
  })

  it.each([
    ["further in", `- ${WORDS[0]}\n  - ${WORDS[1]}\n    - and then one more\n- ${WORDS[2]}`],
    ["further down", `- ${WORDS[0]}\n- ${WORDS[2]}\n- ${WORDS[1]}\n  - and then one more`],
    ["further up", `- ${WORDS[1]}\n  - and then one more\n- ${WORDS[0]}\n- ${WORDS[2]}`],
  ])("puts a new line under a turned one that the writer has put %s", (_, sent) => {
    const doc = note(LIST)
    const was = read(doc)
    turned(doc, [[1]])
    saveNote(doc, was, sent, options)
    expect(holderWords(doc, "and then one more")).toBe(WORDS[1])
  })

  it("leaves other words where they were written, though the short line they replace was turned and put elsewhere", () => {
    const doc = note(["To buy", WORDS[1], WORDS[2]].join("\n\n"))
    const was = read(doc)
    const one = person(doc)
    turn(one.doc, "To buy", "affine:list")
    const id = idOf(blockWith(one.doc, "To buy"))
    const list = kids(holderOf(one.doc, id))
    one.doc.transact(() => {
      list.delete(0, 1)
      list.push([id])
    })
    one.send()
    saveNote(doc, was, was.markdown.replace("To buy", "Something else entirely"), options)
    expect(bare(doc)).toEqual(["Something else entirely", WORDS[1], WORDS[2], "To buy"])
  })

  it("keeps a link's address where the line it was added to has been turned into code", () => {
    const doc = note(LIST)
    const was = read(doc)
    const one = person(doc)
    turn(one.doc, WORDS[1], "affine:code")
    one.send()
    saveNote(doc, was, was.markdown.replace("front", "front [and back](https://example.com/plan)"), options)
    expect(read(doc).markdown).toContain("clear the whole front [and back](https://example.com/plan) room")
  })

  it.each([[[0, 1]], [[1]]])("puts a first line before one that was turned, whatever became of its holder: %j", (lines) => {
    const doc = note(`- ${WORDS[0]}\n  - ${WORDS[1]}\n\n${WORDS[2]}`)
    const was = read(doc)
    const one = person(doc)
    for (const line of lines) turn(one.doc, WORDS[line])
    takeOut(one.doc, WORDS[0])
    one.send()
    saveNote(doc, was, `A new first line\n\n${was.markdown}`, options)
    expect(bare(doc)).toEqual(["A new first line", WORDS[1], WORDS[2]])
  })

  it("does not go by a turned line whose holder somebody has put elsewhere", () => {
    const doc = note(`- ${WORDS[0]}\n  - ${WORDS[1]}\n\n${WORDS[2]}\n\nThe last line`)
    const was = read(doc)
    const one = person(doc)
    turn(one.doc, WORDS[1])
    const id = idOf(blockWith(one.doc, WORDS[0]))
    const list = kids(holderOf(one.doc, id))
    one.doc.transact(() => {
      list.delete(list.toArray().indexOf(id), 1)
      list.push([id])
    })
    one.send()
    saveNote(doc, was, `The last line\n\n- ${WORDS[0]}\n  - ${WORDS[1]}\n\n${WORDS[2]}`, options)
    expect(bare(doc)).toEqual(["The last line", WORDS[2], WORDS[0], WORDS[1]])
  })

  it("tells two short lines that say the same apart by where they stood", () => {
    const doc = note("- milk\n- bread\n- milk")
    const was = read(doc)
    const one = person(doc)
    turn(one.doc, "milk")
    one.send()
    saveNote(doc, was, "- milk\n  - oat\n- bread\n- milk", options)
    expect(bare(doc)).toEqual(["milk", "oat", "bread", "milk"])
  })
})

describe("a line taken out and another written", () => {
  it.each([[[]], [[0]], [[0, 1, 2]]])("puts the new one where it was written, whoever turned what: %j", (lines) => {
    const doc = note(LIST)
    const was = read(doc)
    turned(doc, [lines])
    saveNote(doc, was, `- ${WORDS[1]}\n- ${WORDS[2]}\n- something else`, options)
    // One somebody has turned was not the agent's to take out.
    expect(bare(doc)).toEqual([...WORDS.slice(lines.length ? 0 : 1), "something else"])
  })

  it("is not one line reworded where they hang under different lines", () => {
    const doc = note(LIST)
    const was = read(doc)
    turned(doc, [[2]])
    saveNote(doc, was, `- ${WORDS[0]}\n- ${WORDS[1]}\n  - something else`, options)
    expect(holderWords(doc, "something else")).toBe(WORDS[1])
  })

  it("is the same line where it stood", () => {
    const doc = note(LIST)
    const was = read(doc)
    const id = idOf(blockWith(doc, WORDS[1]))
    saveNote(doc, was, `- ${WORDS[0]}\n- something else\n- ${WORDS[2]}`, options)
    expect(idOf(blockWith(doc, "something else"))).toBe(id)
  })
})
