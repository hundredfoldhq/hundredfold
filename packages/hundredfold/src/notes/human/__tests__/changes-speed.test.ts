/**
 * Recording a very large change takes time in line with its size, as everybody's notes wait while it does. Each case
 * is one that once took the square of its size, or something for every letter. The limits are several times what it
 * takes, and well under what it took.
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { ChangeRecorder, undoChange, type ChangeRecord } from "../changes.js"
import { UNLIMITED } from "../change-record.js"
import { newAfter } from "../change-shape.js"
import { parentsRead, placeOf, type ChildRef } from "../change-tree.js"
import { Places } from "../forward-places.js"
import { restoreState } from "../restore.js"

const cpu = (): number => {
  const { user, system } = process.cpuUsage()
  return (user + system) / 1000
}

type Text = string | null

const blocksIn = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("blocks")
const listOf = (doc: Y.Doc, id: string) => blocksIn(doc).get(id)!.get("sys:children") as Y.Array<string>
const textOf = (doc: Y.Doc, id: string) => blocksIn(doc).get(id)!.get("prop:text") as Y.Text

/** A block: a paragraph with `text`, or a divider where it has none. */
function block(doc: Y.Doc, id: string, text: Text, flavour = text === null ? "affine:divider" : "affine:paragraph") {
  const map = new Y.Map<unknown>()
  blocksIn(doc).set(id, map)
  map.set("sys:id", id)
  map.set("sys:flavour", flavour)
  map.set("sys:children", new Y.Array<string>())
  if (text === null) return map
  map.set("prop:text", new Y.Text(text))
  map.set("prop:type", "text")
  return map
}

const ids = (count: number, mark = "b"): string[] => Array.from({ length: count }, (_, i) => `${mark}${i}`)

/** A note of the blocks `b0`, `b1` and so on. */
function note(count: number, text: (i: number) => Text): Y.Doc {
  const doc = new Y.Doc()
  doc.transact(() => {
    for (const [i, id] of ids(count).entries()) block(doc, id, text(i))
    block(doc, "note", null, "affine:note")
    listOf(doc, "note").push(ids(count))
  })
  return doc
}

/** Adds blocks to the end of the note. */
function add(doc: Y.Doc, made: string[], text: (i: number) => Text, flavour?: string): void {
  for (const [i, id] of made.entries()) block(doc, id, text(i), flavour)
  listOf(doc, "note").push(made)
}

function take(doc: Y.Doc, gone: string[]): void {
  const list = listOf(doc, "note")
  const out = new Set(gone)
  const held = list.toArray()
  for (let i = held.length - 1; i >= 0; i--) if (out.has(held[i])) list.delete(i, 1)
  for (const id of gone) blocksIn(doc).delete(id)
}

/** The record of the transactions `works`, and the CPU time the recorder took over them. */
function record(doc: Y.Doc, ...works: (() => void)[]): { record: ChangeRecord; ms: number } {
  // Far past what one change is recorded at: this is about how long the recorder takes where it does go on.
  const recorder = new ChangeRecorder(undefined, UNLIMITED)
  let ms = 0
  const listen = (tr: Y.Transaction) => {
    const from = cpu()
    recorder.add(tr, { oneAction: true })
    ms += cpu() - from
  }
  doc.on("afterTransaction", listen)
  for (const work of works) doc.transact(work)
  doc.off("afterTransaction", listen)
  const from = cpu()
  const made = recorder.close()
  return { record: made, ms: ms + cpu() - from }
}

const LINE = "a line of a few words"
const numbered = (i: number): string => `${i} ${LINE}`
const LONG = "lorem ipsum dolor sit amet ".repeat(40_000).slice(0, 1_000_000)

describe("recording a very large change", () => {
  it("empties a note of 30,000 blocks", () => {
    const doc = note(30_000, () => null)
    const { record: made, ms } = record(doc, () => take(doc, ids(30_000)))
    expect(made.steps[0].removed).toHaveLength(30_000)
    expect(ms).toBeLessThan(12_000)
    // The limit above is on the recorder. Making a note this size takes seconds more on a busy machine.
  }, 60_000)

  it("moves 20,000 blocks from one parent to another", () => {
    const doc = note(20_001, () => null)
    const { record: made, ms } = record(doc, () => {
      const moved = ids(20_001).slice(1)
      listOf(doc, "note").delete(1, moved.length)
      listOf(doc, "b0").push(moved)
    })
    expect(made.steps[0].moves).toHaveLength(20_000)
    expect(ms).toBeLessThan(5_000)
  })

  it("says where each of 100,000 siblings stands", () => {
    const siblings: ChildRef[] = ids(100_000).map((child, clock) => ({ child, ref: [1, clock] }))
    const from = cpu()
    for (let i = 0; i < siblings.length; i++) placeOf("note", siblings, i)
    expect(cpu() - from).toBeLessThan(3_000)
  })

  it("goes through 100,000 blocks that stand after one", () => {
    const doc = note(100_001, () => null)
    const added = new Set(ids(100_001).slice(1))
    const from = cpu()
    expect(newAfter(blocksIn(doc), "b0", added, parentsRead(blocksIn(doc)))).toHaveLength(100_000)
    expect(cpu() - from).toBeLessThan(3_000)
  })

  it("takes out 5,000 blocks and puts them back", () => {
    const doc = note(5_000, numbered)
    const { record: made, ms } = record(
      doc,
      () => take(doc, ids(5_000)),
      () => add(doc, ids(5_000), numbered),
    )
    expect(made.steps.flatMap((step) => step.removed)).toHaveLength(0)
    expect(ms).toBeLessThan(5_000)
  })

  it("pastes a megabyte into one text, and erases it", () => {
    const doc = note(3, numbered)
    const pasted = record(doc, () => textOf(doc, "b1").insert(3, LONG))
    const erased = record(doc, () => textOf(doc, "b1").delete(3, LONG.length))
    expect(erased.record.steps[0].cuts).toHaveLength(1)
    expect(pasted.ms + erased.ms).toBeLessThan(500)
  })

  /** A text of `count` short words, and the change that makes every other five characters of it bold. */
  function formatted(count: number) {
    const doc = note(1, () => "word ".repeat(2 * count))
    const plain = Y.encodeStateAsUpdate(doc)
    const bold = Array.from({ length: count }, () => [{ retain: 5, attributes: { bold: true } }, { retain: 5 }]).flat()
    return { doc, plain, made: record(doc, () => textOf(doc, "b0").applyDelta(bold)).record }
  }

  it("takes formatting off many stretches of one text in one pass", { timeout: 60_000 }, () => {
    const { doc, made } = formatted(10_000)
    const from = cpu()
    expect(undoChange(doc, made, [], {}).exact).toBe(true)
    expect(cpu() - from).toBeLessThan(6_000)
    expect(textOf(doc, "b0").toDelta()).toHaveLength(1)
  })

  it("restores a text without the formatting of many stretches in one pass", { timeout: 60_000 }, () => {
    const { doc, plain } = formatted(20_000)
    const from = cpu()
    doc.transact(() => restoreState(doc, plain))
    expect(cpu() - from).toBeLessThan(6_000)
    expect(textOf(doc, "b0").toDelta()).toHaveLength(1)
  })

  it("takes 1,500 words back out of a long text in many pieces, by the rules", { timeout: 60_000 }, () => {
    const doc = note(1, () => "word ".repeat(10_000))
    const text = textOf(doc, "b0")
    doc.transact(() => {
      for (let i = 9_999; i >= 0; i--) {
        text.delete(i * 5, 4)
        text.insert(i * 5, "text")
      }
    })
    const removal = record(doc, () => {
      for (let i = 1_499; i >= 0; i--) text.delete(i * 30, 4)
    }).record
    const since = record(doc, () => text.insert(2, "Q")).record
    const from = cpu()
    expect(undoChange(doc, removal, [since], {}).exact).toBe(false)
    expect(cpu() - from).toBeLessThan(6_000)
    expect(text.toString()).toBe(`text tQext ${"text ".repeat(9_998)}`)
  })

  it("splits 4,000 paragraphs at once", () => {
    const doc = note(4_000, numbered)
    const { record: made, ms } = record(doc, () => {
      for (const [i, id] of ids(4_000).entries()) textOf(doc, id).delete(numbered(i).length - 5, 5)
      add(doc, ids(4_000, "s"), () => "words")
      // Each new one straight after the one it was split from.
      const list = listOf(doc, "note")
      list.delete(0, list.length)
      list.push(ids(4_000).flatMap((id, i) => [id, `s${i}`]))
    })
    expect(made.steps[0].added).toHaveLength(4_000)
    expect(ms).toBeLessThan(8_000)
  })

  it("joins 8,000 paragraphs in pairs at once", () => {
    const doc = note(8_000, () => LINE)
    const gone = ids(8_000).filter((_, i) => i % 2)
    const { record: made, ms } = record(doc, () => {
      for (let i = 0; i < 8_000; i += 2) textOf(doc, `b${i}`).insert(LINE.length, LINE)
      take(doc, gone)
    })
    expect(made.copies.length).toBeGreaterThan(3_999)
    expect(ms).toBeLessThan(8_000)
  })

  it("turns every other one of 8,000 paragraphs with the same words into another kind", () => {
    const doc = note(8_000, () => LINE)
    const gone = ids(8_000).filter((_, i) => i % 2)
    const { record: made, ms } = record(doc, () => {
      const list = listOf(doc, "note")
      for (const [i, id] of gone.entries()) {
        block(doc, `t${i}`, LINE, "affine:list")
        list.insert(2 * i + 1, [`t${i}`])
        list.delete(2 * i + 2, 1)
        blocksIn(doc).delete(id)
      }
    })
    expect(made.replaced).toHaveLength(4_000)
    expect(ms).toBeLessThan(6_000)
  })

  it("pastes 40,000 lines at the cursor", () => {
    const doc = note(3, numbered)
    const { record: made, ms } = record(doc, () => {
      textOf(doc, "b1").delete(3, numbered(1).length - 3)
      textOf(doc, "b1").insert(3, "first")
      const list = listOf(doc, "note")
      const lines = ids(40_000, "p")
      for (const [i, id] of lines.entries()) block(doc, id, i === lines.length - 1 ? `end${numbered(1).slice(3)}` : null)
      list.insert(2, lines)
    })
    expect(made.copies.length).toBeGreaterThan(0)
    expect(ms).toBeLessThan(15_000)
  })

  it("adds lines under 150 collapsed headings at once", () => {
    const doc = note(3_000, numbered)
    for (const id of ids(150)) {
      blocksIn(doc).get(id)!.set("prop:type", "h1")
      blocksIn(doc).get(id)!.set("prop:collapsed", true)
    }
    const { record: made, ms } = record(doc, () => {
      for (const id of ids(150)) textOf(doc, id).delete(textOf(doc, id).length - 5, 5)
      add(doc, ids(150, "s"), () => "words")
    })
    expect(made.steps[0].added).toHaveLength(150)
    expect(ms).toBeLessThan(5_000)
  })

  it("makes code blocks of 1,000 fenced paragraphs", () => {
    const doc = note(2_000, (i) => (i % 2 ? "```js rest" : numbered(i)))
    const gone = ids(2_000).filter((_, i) => i % 2)
    const { record: made, ms } = record(doc, () => {
      const list = listOf(doc, "note")
      for (let i = gone.length - 1; i >= 0; i--) {
        block(doc, `c${i}`, "", "affine:code").set("prop:language", "js")
        block(doc, `r${i}`, "rest")
        list.delete(2 * i + 1, 1)
        list.insert(2 * i + 1, [`c${i}`, `r${i}`])
        blocksIn(doc).delete(gone[i])
      }
    })
    expect(made.copies.length).toBeGreaterThan(999)
    expect(ms).toBeLessThan(6_000)
  })

  // What the change put in is its own, and stays its own under the ids it is put back with, as by undo and redo.
  it("pastes 2,000 paragraphs, takes them out and puts them back", () => {
    const doc = note(3, numbered)
    const pasted = ids(2_000, "p")
    const paste = () => add(doc, pasted, (i) => `${i} ${LINE} ${LINE} ${LINE} ${LINE} ${LINE}`)
    const { record: made, ms } = record(doc, paste, () => take(doc, pasted), paste)
    expect(made.steps.flatMap((step) => step.added)).toHaveLength(2_000)
    expect(made.steps.flatMap((step) => step.removed)).toEqual([])
    expect(ms).toBeLessThan(8_000)
  }, 120_000)

  // Each block put back is listed by a new reference, and is found again by the old one.
  it("takes out all 40,000 blocks of a note and puts them back", () => {
    const doc = note(40_000, () => null)
    const all = ids(40_000)
    const { record: made, ms } = record(doc, () => take(doc, all), () => add(doc, all, () => null))
    expect(made.steps.flatMap((step) => step.removed)).toEqual([])
    expect(ms).toBeLessThan(10_000)
  }, 120_000)

  it("looks past a very large erasure for what stands next", () => {
    const doc = note(1, () => `${"x".repeat(1_000_000)}y`)
    const text = textOf(doc, "b0")
    const first = text._start!.id
    text.delete(0, 1_000_000)
    const from = cpu()
    for (let i = 0; i < 20; i++) expect(new Places(doc, () => []).next([first.client, first.clock])).toEqual([first.client, first.clock + 1_000_000])
    expect(cpu() - from).toBeLessThan(500)
  })

  // A key press that splits or joins a paragraph changes one place in the note's list of blocks, which holds them all.
  it("records Enter and Backspace in a note of 20,000 blocks without going through them all again and again", () => {
    const doc = note(0, numbered)
    block(doc, "page", null, "affine:page")
    listOf(doc, "page").push(["note"])
    // One at a time, as typing makes them, so that the list is in as many pieces as it has blocks.
    doc.transact(() => ids(20_000).forEach((id, i) => add(doc, [id], () => numbered(i))))
    const list = listOf(doc, "note")
    let ms = 0
    for (let i = 0; i < 10; i++) {
      const first = textOf(doc, "b10000")
      const entered = record(doc, () => {
        block(doc, `n${i}`, first.toString().slice(5))
        list.insert(10_001, [`n${i}`])
        first.delete(5, first.length - 5)
      })
      const joined = record(doc, () => {
        first.insert(first.length, textOf(doc, `n${i}`).toString())
        list.delete(10_001, 1)
        blocksIn(doc).delete(`n${i}`)
      })
      expect(entered.record.steps[0].added[0].place).toMatchObject({ parent: "note", index: 10_001 })
      expect(joined.record.steps[0].removed[0].up).toEqual(["page"])
      ms += entered.ms + joined.ms
    }
    expect(ms).toBeLessThan(2_500)
  }, 60_000)
})

// A canvas, a table and a database are one block each, however much is in them.
describe("a very large change to one block, or to blocks deep in one another", () => {
  /** A note with one block that holds `entries` maps or settings. */
  function holding(made: (map: Y.Map<unknown>) => void): Y.Doc {
    const doc = note(1, () => "")
    doc.transact(() => made(block(doc, "held", null, "affine:surface")))
    return doc
  }

  it("moves 20,000 shapes of a canvas", () => {
    const shapes = new Y.Map<Y.Map<unknown>>()
    const doc = holding((map) => {
      map.set("prop:elements", shapes)
      for (const id of ids(20_000, "e")) shapes.set(id, new Y.Map<unknown>([["xywh", "[0,0,1,1]"]]))
    })
    const { ms } = record(doc, () => ids(20_000, "e").forEach((id) => shapes.get(id)!.set("xywh", "[0,1,1,1]")))
    expect(ms).toBeLessThan(8_000)
  }, 120_000)

  it("fills 40,000 cells of a table", () => {
    const cells: Y.Text[] = []
    const doc = holding((map) => {
      for (const id of ids(40_000, "c")) cells.push(map.set(`prop:cells.${id}.text`, new Y.Text()))
    })
    const { ms } = record(doc, () => cells.forEach((cell) => cell.insert(0, "cell")))
    expect(ms).toBeLessThan(10_000)
  }, 120_000)

  it("takes out a chain of 3,000 blocks, each in the one before", () => {
    const chain = ids(3_000)
    const doc = note(1, () => "")
    doc.transact(() => {
      for (const [i, id] of chain.slice(1).entries()) {
        block(doc, id, "x")
        listOf(doc, chain[i]).push([id])
      }
    })
    const { ms } = record(doc, () => take(doc, chain))
    expect(ms).toBeLessThan(6_000)
  }, 120_000)
})

describe("taking back a very large change", () => {
  it("puts 20,000 scattered letters back into one text", () => {
    const doc = note(1, () => "ab".repeat(20_000))
    const text = textOf(doc, "b0")
    const { record: made } = record(doc, () => {
      for (let i = 19_999; i >= 0; i--) text.delete(2 * i, 1)
    })
    const from = cpu()
    expect(undoChange(doc, made, [], {}).exact).toBe(true)
    expect(cpu() - from).toBeLessThan(8_000)
    expect(text.toString()).toBe("ab".repeat(20_000))
  }, 120_000)

  // By the rules, as somebody has typed in it since: each word goes back by itself.
  it("puts 1,000 words back into a long text that somebody has typed in since", () => {
    const words = "word ".repeat(10_000)
    const doc = note(1, () => words)
    const text = textOf(doc, "b0")
    const { record: made } = record(doc, () => {
      for (let i = 999; i >= 0; i--) text.delete(i * 50, 4)
    })
    const { record: since } = record(doc, () => text.insert(1, "Q"))
    const from = cpu()
    undoChange(doc, made, [since], {})
    expect(cpu() - from).toBeLessThan(6_000)
    expect(text.toString().replace("Q", "")).toBe(words)
  }, 120_000)
})
