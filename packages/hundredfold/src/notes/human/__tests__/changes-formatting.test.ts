/** What recording a change to richly formatted text takes, which is counted like the rest of it. */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { spent } from "../change-work.js"
import { InForce } from "../change-values.js"
import { ChangeRecorder, NotRecorded, type ChangeRecord } from "../changes.js"
import { addParagraph, textOf, writeStart } from "./live-world.js"

function noteWith(words: string): Y.Doc {
  const doc = new Y.Doc()
  writeStart(doc)
  doc.transact(() => addParagraph(doc, "p0", words))
  return doc
}

/** The record of `work`, made as one action. */
function recorded(doc: Y.Doc, work: () => void): ChangeRecord {
  const recorder = new ChangeRecorder()
  const listen = (tr: Y.Transaction): void => recorder.add(tr, { oneAction: true })
  doc.on("afterTransaction", listen)
  try {
    doc.transact(work)
  } finally {
    doc.off("afterTransaction", listen)
  }
  return recorder.record()
}

const marks = (count: number): Record<string, true> =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`m${i}`, true]))

/** A text that two writers typed between them. */
function byTurns(length: number): Y.Doc {
  const doc = noteWith("")
  const other = new Y.Doc()
  for (let i = 0; i < length; i++) {
    const writer = i % 2 ? other : doc
    Y.applyUpdate(writer, Y.encodeStateAsUpdate(writer === doc ? other : doc, Y.encodeStateVector(writer)))
    textOf(writer, "p0").insert(i, "a")
  }
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)))
  return doc
}

describe("the history of formatted text", () => {
  it("is counted in proportion to the text", { timeout: 60_000 }, () => {
    const costs = [500, 1_000, 2_000, 4_000].map((count) => {
      const doc = noteWith("formatted words")
      const text = textOf(doc, "p0")
      const before = spent()
      recorded(doc, () => {
        for (let i = 0; i < count; i++) text.format(0, 3, { [`m${i}`]: true })
      })
      recorded(doc, () => text.insert(2, "x"))
      return spent() - before
    })
    // Twice the marks, no more than twice the work, and what does not grow with them.
    costs.slice(1).forEach((cost, i) => expect(cost).toBeLessThanOrEqual(2 * costs[i] + 100))
  })

  it("is held to the limit as it is put in", { timeout: 60_000 }, () => {
    const doc = noteWith("a".repeat(2_000))
    const text = textOf(doc, "p0")
    expect(() => recorded(doc, () => {
      for (let i = 0; i < 2_000; i++) text.format(i, 2_000 - i, { [`m${i}`]: true })
    })).toThrow(NotRecorded)
  })

  it("is held to the limit as it is taken out", { timeout: 60_000 }, () => {
    const doc = byTurns(1_000)
    const text = textOf(doc, "p0")
    text.format(0, text.length, marks(2_000))
    expect(() => recorded(doc, () => text.delete(0, text.length))).toThrow(NotRecorded)
  })

  it("is held to the limit as it is put on", { timeout: 60_000 }, () => {
    const doc = byTurns(1_000)
    const text = textOf(doc, "p0")
    expect(() => recorded(doc, () => text.format(0, text.length, marks(2_000)))).toThrow(NotRecorded)
  })

  it("is counted once for all that shares it", () => {
    const doc = noteWith("words")
    const text = textOf(doc, "p0")
    text.format(0, text.length, marks(800))
    const force = new InForce()
    for (let item = text._start; item && !item.countable; item = item.right) force.apply(item.content as Y.ContentFormat)
    const before = spent()
    expect(force.attributes).toBe(force.attributes)
    expect(spent() - before).toBe(100)
  })

  it("keeps each stretch with the formatting it had, and each change of it", () => {
    const doc = noteWith("one two three")
    const text = textOf(doc, "p0")
    text.format(0, 3, { bold: true })
    text.format(4, 3, { link: { href: "https://example.com/" } })
    const [step] = recorded(doc, () => {
      text.format(0, 7, { italic: true })
      text.delete(2, 4)
    }).steps
    expect(step.cuts.flatMap((cut) => cut.runs.map(([, , words, attributes]) => [words, attributes]))).toEqual([
      ["e", { bold: true }], [" ", undefined], ["tw", { link: { href: "https://example.com/" } }],
    ])
    expect(step.marks.map(({ key, before, after, spans }) => [key, before, after, spans.reduce((sum, [, , length]) => sum + length, 0)]))
      .toEqual([["italic", null, true, 3]])
  })
})
