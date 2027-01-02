/** What recording a change to richly formatted text takes, which is counted like the rest of it. */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { spent } from "../change-work.js"
import { InForce, MOST_FORMATTING } from "../change-values.js"
import { ChangeRecorder, NotRecorded, undoChange, type ChangeRecord } from "../changes.js"
import { pack, unpack } from "../record-codec.js"
import { restoreState } from "../restore.js"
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

/** The formatting of each character of the first paragraph. */
const formattingOf = (doc: Y.Doc): unknown[] =>
  (textOf(doc, "p0").toDelta() as { insert: string; attributes?: object }[])
    .flatMap(({ insert, attributes }) => [...insert].map((char) => [char, attributes ?? {}]))

const copyOf = (doc: Y.Doc): Y.Doc => {
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

/** How many places the formatting of the first paragraph changes at. */
function placesIn(doc: Y.Doc): number {
  let found = 0
  for (let item = textOf(doc, "p0")._start; item; item = item.right) {
    if (!item.deleted && item.content instanceof Y.ContentFormat) found++
  }
  return found
}

/** As it is read back after a restart. */
const stored = (record: ChangeRecord): ChangeRecord => unpack(pack(record).data)!

describe("taking back a change to formatted text", () => {
  it("is counted in proportion to the change", { timeout: 60_000 }, () => {
    const costs = [1_000, 2_000, 4_000].map((count) => {
      const doc = noteWith("formatted words")
      const record = recorded(doc, () => {
        for (let i = 0; i < count; i++) textOf(doc, "p0").format(0, 3, { [`m${i}`]: true })
      })
      const other = copyOf(doc)
      const later = recorded(other, () => textOf(other, "p0").insert(textOf(other, "p0").length, "x"))
      return [[doc, []], [other, [later]]].map(([note, since]) => {
        const before = spent()
        const undone = undoChange(note as Y.Doc, stored(record), since as ChangeRecord[], {})
        undoChange(note as Y.Doc, stored(undone.record), since as ChangeRecord[], {})
        expect(formattingOf(note as Y.Doc)[0]).toEqual(["f", marks(count)])
        return spent() - before
      })
    })
    // Twice the marks, no more than twice the work, and what does not grow with them: as it was left, and not.
    for (const way of [0, 1]) {
      costs.slice(1).forEach((cost, i) => expect(cost[way]).toBeLessThanOrEqual(2 * costs[i][way] + 200))
    }
  })

  it("gives each character the formatting it had", () => {
    const doc = noteWith("one two three four")
    const text = textOf(doc, "p0")
    text.format(0, 7, { bold: true })
    text.format(4, 9, { link: { href: "https://example.com/" } })
    const had = formattingOf(doc)
    const record = recorded(doc, () => {
      text.format(2, 10, { bold: null, italic: true })
      text.format(0, 6, { link: { href: "https://example.com/other" } })
      text.delete(5, 4)
    })
    const other = copyOf(doc)
    const later = recorded(other, () => textOf(other, "p0").insert(textOf(other, "p0").length, "x"))
    undoChange(doc, stored(record), [], {})
    undoChange(other, stored(record), [later], {})
    expect(formattingOf(doc)).toEqual(had)
    expect(formattingOf(other).slice(0, had.length)).toEqual(had)
  })

  it.each(["undo by the rules", "exact undo", "restore"])(
    "leaves no more places where formatting changes than there were, marks lying over one another: %s",
    (way) => {
      const doc = noteWith("a".repeat(30))
      const text = textOf(doc, "p0")
      text.format(0, 30, { bold: true })
      const version = Y.encodeStateAsUpdate(doc)
      const record = recorded(doc, () => {
        for (let i = 0; i < 30; i++) text.format(i, 30 - i, { [`m${i}`]: true })
        text.format(0, 20, { italic: true })
      })
      const later = way === "undo by the rules" ? [recorded(doc, () => text.insert(text.length, "x"))] : []
      const before = placesIn(doc)
      if (way === "restore") doc.transact(() => restoreState(doc, version))
      else expect(undoChange(doc, record, later, {}).exact).toBe(way === "exact undo")
      expect(formattingOf(doc).slice(0, 30)).toEqual(Array.from({ length: 30 }, () => ["a", { bold: true }]))
      expect(placesIn(doc)).toBeLessThanOrEqual(before)
    },
  )

  it.each(["exact undo", "restore"])("gives the same formatting where it writes only once: %s", (way) => {
    const doc = noteWith("one two three four")
    const text = textOf(doc, "p0")
    text.format(0, 7, { bold: true })
    text.format(4, 9, { link: { href: "https://example.com/" } })
    const had = formattingOf(doc)
    const version = Y.encodeStateAsUpdate(doc)
    const record = recorded(doc, () => {
      text.format(2, 10, { bold: null, italic: true })
      text.format(0, 6, { link: { href: "https://example.com/other" } })
    })
    const most = MOST_FORMATTING.itemsPast
    MOST_FORMATTING.itemsPast = 0
    try {
      if (way === "restore") doc.transact(() => restoreState(doc, version))
      else expect(undoChange(doc, record, [], {}).exact).toBe(true)
    } finally {
      MOST_FORMATTING.itemsPast = most
    }
    expect(formattingOf(doc)).toEqual(had)
  })

  it("writes a text once where that is all it may do", () => {
    const doc = noteWith("a".repeat(30))
    const text = textOf(doc, "p0")
    const version = Y.encodeStateAsUpdate(doc)
    doc.transact(() => {
      for (let i = 0; i < 30; i++) text.format(i, 30 - i, { [`m${i}`]: true })
    })
    const most = MOST_FORMATTING.itemsPast
    MOST_FORMATTING.itemsPast = 0
    try {
      doc.transact(() => restoreState(doc, version))
    } finally {
      MOST_FORMATTING.itemsPast = most
    }
    expect(formattingOf(doc)).toEqual(Array.from({ length: 30 }, () => ["a", {}]))
    expect(placesIn(doc)).toBeGreaterThan(2 * 30 * 2)
  })

  it("counts each time it goes along a text to write formatting back", () => {
    const over = 20
    const costs = [200, 400].map((before) => {
      const doc = noteWith("a".repeat(before + 2 * over))
      const text = textOf(doc, "p0")
      doc.transact(() => {
        for (let i = 0; i < before; i += 2) text.format(i, 1, { bold: true })
      })
      const record = recorded(doc, () => {
        for (let i = 0; i < over; i++) text.format(before + i, 2 * (over - i), { [`m${i}`]: true })
      })
      const later = recorded(doc, () => text.insert(text.length, "x"))
      const start = spent()
      undoChange(doc, record, [later], {})
      return spent() - start
    })
    // The text is longer by 200 characters, each a piece of it, and is gone along once for each mark over another.
    expect(costs[1] - costs[0]).toBeGreaterThanOrEqual(over * 200)
  })

  it("leaves what somebody else has made of the formatting since, and says so", () => {
    const doc = noteWith("one two three")
    const text = textOf(doc, "p0")
    const link = (page: string) => ({ link: { href: `https://example.com/${page}` } })
    const record = recorded(doc, () => text.format(0, 7, link("first")))
    const later = recorded(doc, () => text.format(4, 3, link("second")))
    const { left } = undoChange(doc, record, [later], {})
    expect(text.toDelta()).toEqual([{ insert: "one " }, { insert: "two", attributes: link("second") }, { insert: " three" }])
    expect(left).toEqual([{ block: "p0", what: "setting" }])
  })

  it("puts a version back working a formatting out once for all that shares it", () => {
    const doc = noteWith("a".repeat(5_000))
    const plain = Y.encodeStateAsUpdate(doc)
    const text = textOf(doc, "p0")
    text.format(0, text.length, marks(200))
    const formatted = Y.encodeStateAsUpdate(doc)
    const costs = [plain, formatted].map((version) => {
      const before = spent()
      doc.transact(() => restoreState(doc, version))
      return spent() - before
    })
    for (const cost of costs) expect(cost).toBeLessThan(2_000)
    expect(formattingOf(doc)[4_999]).toEqual(["a", marks(200)])
  })
})
