/**
 * What recording one change, and taking one back, may take: past it the change is kept without a record, and an undo is
 * refused with nothing written. An ordinary large act is well inside.
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { ChangeRecorder, NotRecorded, undoChange, UndoTooLarge, type ChangeRecord } from "../changes.js"
import { refuseLarge, UNDO_ITEMS } from "../change-cost.js"
import { LIMITS } from "../change-record.js"
import type { Step } from "../change-types.js"
import { insertText } from "../change-values.js"
import { forwardLate } from "../forward.js"
import { Engine } from "../helper-engine.js"
import type { Answer, ToHelper } from "../helper-protocol.js"
import type { Author, Recorded, Unplaced } from "../live-types.js"
import { restoreState } from "../restore.js"
import { addBlock, addParagraph, blocks, children, elements, textOf, writeStart } from "./live-world.js"

const ANN: Author = { person: "user:1" }
const BEN: Author = { person: "user:2" }
const LINE = "Some ordinary words of a paragraph in a note, about a hundred characters long, as people write them."

const ids = (count: number, prefix = "p"): string[] => Array.from({ length: count }, (_, i) => `${prefix}${i}`)
/** A block with every property the editor gives one of its kind. */
function block(doc: Y.Doc, id: string, text: string, parent = "note", props: Record<string, unknown> = {}) {
  const written = { "sys:version": 1, "prop:type": "text", "prop:text": new Y.Text(text), "prop:collapsed": false, ...props }
  return addBlock(doc, id, props["prop:type"] === "bulleted" ? "affine:list" : "affine:paragraph", parent, written)
}

const LIST_ITEM = { "prop:type": "bulleted", "prop:checked": false, "prop:order": null }
const item = (doc: Y.Doc, id: string, text: string, parent?: string) => block(doc, id, text, parent, LIST_ITEM)
const words = (i: number): string => `${i} ${LINE}`.slice(0, 100)

/** A note of `count` paragraphs under the start every note has. */
function noteOf(count: number, text: (i: number) => string = words, add = block): Y.Doc {
  const doc = new Y.Doc()
  writeStart(doc)
  doc.transact(() => ids(count).forEach((id, i) => add(doc, id, text(i))))
  return doc
}

function remove(doc: Y.Doc, made: string[]): void {
  const list = children(doc, "note")
  const gone = new Set(made)
  const held = list.toArray()
  for (let i = held.length - 1; i >= 0; i--) if (gone.has(held[i])) list.delete(i, 1)
  for (const id of made) blocks(doc).delete(id)
}

const add = (doc: Y.Doc, made: string[]): void => made.forEach((id, i) => void block(doc, id, words(i)))

/** Each paragraph made a list item of the same words, as the editor does it: a new block in its place. */
function turn(doc: Y.Doc, made: string[]): void {
  const list = children(doc, "note")
  const at = list.toArray().indexOf(made[0])
  const old = made.map((id) => {
    const block = blocks(doc).get(id)!
    return { text: (block.get("prop:text") as Y.Text).toString(), under: (block.get("sys:children") as Y.Array<string>).toArray() }
  })
  list.delete(at, made.length)
  old.forEach(({ text, under }, i) => {
    blocks(doc).delete(made[i])
    const turned = addBlock(doc, `turned-${made[i]}`, "affine:list", undefined, {
      "sys:version": 1,
      "prop:text": new Y.Text(text),
      "prop:collapsed": false,
      ...LIST_ITEM,
    })
    ;(turned.get("sys:children") as Y.Array<string>).push(under)
  })
  list.insert(at, made.map((id) => `turned-${id}`))
}

/** The record of each of `works`, as one change, and the CPU it took is not the concern here. */
function recording(doc: Y.Doc, ...works: (() => void)[]): ChangeRecorder {
  const recorder = new ChangeRecorder()
  const listen = (tr: Y.Transaction): void => recorder.add(tr, { oneAction: true })
  doc.on("afterTransaction", listen)
  try {
    for (const work of works) doc.transact(work)
  } finally {
    doc.off("afterTransaction", listen)
  }
  return recorder
}

const shown = (doc: Y.Doc): unknown => blocks(doc).toJSON()

function canvasOf(count: number): Y.Doc {
  const doc = noteOf(1)
  doc.transact(() => {
    for (const [i, id] of ids(count, "e").entries()) {
      elements(doc).set(id, new Y.Map<unknown>([["type", "shape"], ["id", id], ["xywh", `[${i},0,10,10]`]]))
    }
  })
  return doc
}

const moveShapes = (doc: Y.Doc): void => {
  for (const [i, id] of [...elements(doc).keys()].entries()) elements(doc).get(id)!.set("xywh", `[${i},50,10,10]`)
}

/** A table as the editor keeps one: every row, column and cell a setting of the one block. */
function tableOf(rows: number, columns: number): Y.Doc {
  const doc = noteOf(1)
  doc.transact(() => {
    const table = addBlock(doc, "table", "affine:table", "note", { "sys:version": 1 })
    for (const row of ids(rows, "r")) {
      table.set(`prop:rows.${row}.rowId`, row)
      table.set(`prop:rows.${row}.order`, row)
      for (const column of ids(columns, "c")) table.set(`prop:cells.${row}:${column}.text`, new Y.Text())
    }
    for (const column of ids(columns, "c")) {
      table.set(`prop:columns.${column}.columnId`, column)
      table.set(`prop:columns.${column}.order`, column)
    }
  })
  return doc
}

const fillCells = (doc: Y.Doc): void => {
  for (const [key, value] of blocks(doc).get("table")!.entries()) {
    if (key.startsWith("prop:cells.")) (value as Y.Text).insert(0, "cell")
  }
}

const EMPTY = { version: 1 as const, steps: [], copies: [], replaced: [], returned: { ids: [], was: [] } }

describe("a change too large to record", () => {
  it("has no record at all, not that of what came before it", { timeout: 30_000 }, () => {
    const doc = noteOf(20_000, () => "")
    const recorder = recording(doc, () => textOf(doc, "p0").insert(0, "kept"))
    expect(recorder.record().steps).toHaveLength(1)
    const listen = (tr: Y.Transaction): void => recorder.add(tr, { oneAction: true })
    doc.on("afterTransaction", listen)
    // A listener that throws leaves the document as the transaction made it.
    expect(() => doc.transact(() => remove(doc, ids(20_000)))).toThrow(NotRecorded)
    expect(recorder.record()).toEqual(EMPTY)
    // Nothing taken afterwards makes a part of a record of it.
    expect(() => doc.transact(() => addParagraph(doc, "next", "more"))).toThrow(NotRecorded)
    doc.off("afterTransaction", listen)
    recorder.complete({ copies: [[1, 0, 2, 0, 1]] })
    expect(recorder.close()).toEqual(EMPTY)
    // The next change is another, and is recorded.
    expect(recording(doc, () => addParagraph(doc, "after", "words")).close().steps).toHaveLength(1)
  })

  it("is given up for what it holds in all, however little each update adds", () => {
    const doc = noteOf(1)
    const recorder = new ChangeRecorder(undefined, { work: LIMITS.work, size: 10 })
    const listen = (tr: Y.Transaction): void => recorder.add(tr, { oneAction: true })
    doc.on("afterTransaction", listen)
    expect(() => {
      for (let i = 0; i < 20; i++) doc.transact(() => textOf(doc, "p0").insert(0, "k"))
    }).toThrow(NotRecorded)
    expect(recorder.close()).toEqual(EMPTY)
  })

  it("is not recorded where it was written while an earlier write was still being finished", () => {
    const doc = noteOf(3)
    const list = children(doc, "note")
    const recorder = new ChangeRecorder()
    let thrown: unknown
    doc.on("afterTransaction", (tr: Y.Transaction) => {
      if (tr.origin !== "then") return
      try {
        recorder.add(tr, { oneAction: true })
      } catch (error) {
        thrown = error
      }
    })
    let once = true
    list.observe(() => {
      if (!once) return
      once = false
      doc.transact(() => {
        const at = list.toArray().indexOf("p1")
        list.delete(at, 1)
        list.push(["p1"])
      }, "then")
    })
    doc.transact(() => {
      const at = list.toArray().indexOf("p0")
      list.delete(at, 1)
      list.push(["p0"])
    })
    expect(thrown).toBeInstanceOf(NotRecorded)
    expect(recorder.close()).toEqual(EMPTY)
  })
})

// Each takes more to record than what it wrote alone, in one of the places where that grows faster than the change.
describe("the work of recording", () => {
  const takeFrom = (doc: Y.Doc, id: string, from: string): string => {
    const text = textOf(doc, id)
    const rest = text.toString().slice(text.toString().indexOf(from))
    text.delete(text.length - rest.length, rest.length)
    return rest
  }
  /** A block after another, as Enter makes one. */
  const after = (doc: Y.Doc, previous: string, id: string, text: string): void => {
    block(doc, id, text, "surface")
    children(doc, "surface").delete(children(doc, "surface").length - 1, 1)
    children(doc, "note").insert(children(doc, "note").toArray().indexOf(previous) + 1, [id])
  }
  const headings = (count: number) =>
    noteOf(count, (i) => `title ${i} more`, (doc, id, text) => block(doc, id, text, "note", { "prop:type": "h2", "prop:collapsed": true }))
  const cutAndPaste = (count: number, pasted: number, text: string) => (doc: Y.Doc) => {
    ids(count).forEach((id) => textOf(doc, id).delete(textOf(doc, id).length - 4, 4))
    ids(pasted, "n").forEach((id) => void block(doc, id, text))
  }

  const cases: [string, number, () => Y.Doc, (doc: Y.Doc) => void][] = [
    [
      "the pairs of blocks with the same words",
      4_600,
      () => noteOf(200, () => "same"),
      (doc) => {
        remove(doc, ids(200))
        ids(200, "n").forEach((id) => void item(doc, id, "same"))
      },
    ],
    [
      "the characters copied",
      9_000,
      () => noteOf(1, () => "x".repeat(100_000)),
      (doc) => {
        const rest = textOf(doc, "p0").toString().slice(5)
        textOf(doc, "p0").delete(5, rest.length)
        block(doc, "b", rest)
      },
    ],
    [
      "the ends that could meet",
      2_900,
      () => noteOf(200, (i) => `head ${i} tail ${i}`),
      (doc) => ids(200).forEach((id) => after(doc, id, `s-${id}`, takeFrom(doc, id, "tail"))),
    ],
    ["the collapsed headings cut", 100_000, () => headings(300), cutAndPaste(300, 1_600, "other words")],
    ["the lists read for the sections they hide", 500_000, () => headings(100), cutAndPaste(100, 800, "more")],
    [
      "the fences held against code blocks",
      50_000,
      () => noteOf(100, (i) => "```rest " + i),
      (doc) => {
        const list = children(doc, "note")
        ids(100).forEach((id, i) => {
          const at = list.toArray().indexOf(id)
          remove(doc, [id])
          addBlock(doc, `code${i}`, "affine:code", undefined, { "sys:version": 1, "prop:text": new Y.Text(""), "prop:language": null })
          after(doc, list.get(at - 1), `r${i}`, `rest ${i}`)
          list.insert(at, [`code${i}`])
        })
      },
    ],
  ]

  it.each(cases)("counts %s", { timeout: 60_000 }, (_, work, start, act) => {
    const doc = start()
    const recorder = new ChangeRecorder(undefined, { work, size: LIMITS.size })
    const listen = (tr: Y.Transaction): void => recorder.add(tr, { oneAction: true })
    doc.on("afterTransaction", listen)
    expect(() => doc.transact(() => act(doc))).toThrow(NotRecorded)
  })

  it("counts the blocks above each that goes, which for a deep chain is the square of its depth", { timeout: 60_000 }, () => {
    const doc = noteOf(1)
    const chain = ids(3_000, "c")
    doc.transact(() => chain.forEach((id, i) => void block(doc, id, "x", i ? chain[i - 1] : "note")))
    expect(() =>
      recording(doc, () => {
        children(doc, "note").delete(1, 1)
        for (const id of chain) blocks(doc).delete(id)
      }),
    ).toThrow(NotRecorded)
  })
})

describe("an ordinary large act", () => {
  const acts: [string, () => Y.Doc, (doc: Y.Doc) => void][] = [
    ["every block of 10,000 taken out", () => noteOf(10_000), (doc) => remove(doc, ids(10_000))],
    ["10,000 paragraphs pasted, a megabyte of words", () => noteOf(1), (doc) => add(doc, ids(10_000, "new"))],
    ["1,000 paragraphs pasted", () => noteOf(1), (doc) => add(doc, ids(1_000, "new"))],
    ["a megabyte pasted into one paragraph", () => noteOf(1), (doc) => textOf(doc, "p0").insert(3, "x".repeat(1_000_000))],
    ["every item of a list of 10,000 taken out", () => noteOf(10_000, words, item), (doc) => remove(doc, ids(10_000))],
    ["10,000 shapes of a canvas moved together", () => canvasOf(10_000), moveShapes],
    ["10,000 cells of a table filled", () => tableOf(100, 100), fillCells],
    [
      "every other letter taken out of a paragraph of 20,000",
      () => noteOf(1, () => "ab".repeat(10_000)),
      (doc) => {
        for (let i = 9_999; i >= 0; i--) textOf(doc, "p0").delete(2 * i, 1)
      },
    ],
  ]

  it.each(acts)("is recorded, undone and redone: %s", { timeout: 60_000 }, (_, start, act) => {
    const doc = start()
    const before = shown(doc)
    const record = recording(doc, () => act(doc)).close()
    expect(record.steps).not.toHaveLength(0)
    const after = shown(doc)
    const undone = undoChange(doc, record, [], {})
    expect(undone.exact).toBe(true)
    expect(shown(doc)).toEqual(before)
    const redone = undoChange(doc, undone.record, [], {})
    expect(redone.exact).toBe(true)
    expect(shown(doc)).toEqual(after)
  })
})

// Each by a record that holds little but the one thing, so that leaving it out of the count is noticed.
describe("what the estimate of an undo counts", () => {
  const step = (held: Partial<Step>): Step =>
    ({ oneAction: true, removed: [], added: [], moves: [], values: [], cuts: [], puts: [], elements: [], marks: [], ...held })
  const many = <T>(count: number, one: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => one(i))
  const refused = (record: Partial<ChangeRecord>, asItWas = true): void => {
    expect(() => refuseLarge({ ...EMPTY, ...record }, [], asItWas)).toThrow(UndoTooLarge)
  }

  it("counts formatting to be put back", () => {
    const marks = many(13_000, (i) => ({ spans: [[1, i * 50, 50] as [number, number, number]], key: "bold", before: null, after: true }))
    refused({ steps: [step({ marks })] })
  })

  it("counts the change's own copies, by the rules and where something comes back to stand for them", () => {
    const copies: ChangeRecord["copies"] = [[1, 0, 2, 0, 700_000]]
    refused({ copies }, false)
    refused({ copies, steps: [step({ cuts: [{ path: ["a", "prop:text"], kind: "text", runs: [] }] })] })
    // Nothing of it comes back, so none of them is followed.
    expect(() => refuseLarge({ ...EMPTY, copies }, [])).not.toThrow()
  })

  it("counts settings changed, either way", () => {
    const values = (count: number) =>
      [step({ values: many(count, (i) => ({ path: ["s", `e${i}`], key: "xywh" }) as never) })]
    for (const asItWas of [true, false]) {
      refused({ steps: values(44_000) }, asItWas)
      expect(() => refuseLarge({ ...EMPTY, steps: values(42_000) }, [], asItWas)).not.toThrow()
    }
  })

  /** A record whose change wrote into `count` texts of one block. */
  const written = (count: number): Partial<ChangeRecord> => {
    const sequences = many(count, (i) => [[`prop:cells.${i}.text`], []] as [string[], []])
    return { before: { blocks: [{ id: "t", was: {}, now: { sequences } } as never], lists: [] } }
  }

  it("counts the texts that were only written into, either way", () => {
    refused(written(85_000))
    expect(() => refuseLarge({ ...EMPTY, ...written(82_000) }, [])).not.toThrow()
    refused(written(80_000), false)
    expect(() => refuseLarge({ ...EMPTY, ...written(78_000) }, [], false)).not.toThrow()
  })

  it("does not count a reformatted text again among those written into", () => {
    const marks = many(12_000, (i) => ({ spans: [[1, i * 50, 5] as [number, number, number]], key: "bold", before: null, after: true }))
    expect(() => refuseLarge({ ...EMPTY, ...written(12_000), steps: [step({ marks })] }, [])).not.toThrow()
  })

  it("counts each stretch copied since for more than its few characters", () => {
    const copies: ChangeRecord["copies"] = many(60_000, (i) => [1, i, 2, i, 1])
    expect(() => refuseLarge(EMPTY, [{ ...EMPTY, copies }])).toThrow(UndoTooLarge)
  })

  it("counts the cells of a table as filled, which the ids put in do not tell apart", () => {
    const doc = noteOf(0)
    const table = addBlock(doc, "t", "affine:table", "note")
    doc.transact(() => ids(60_000, "c").forEach((id) => table.set(`prop:cells.${id}.text`, new Y.Text())))
    const record = recording(doc, () => {
      ids(60_000, "c").forEach((id) => (table.get(`prop:cells.${id}.text`) as Y.Text).insert(0, "cell"))
    }).close()
    expect(() => refuseLarge(record, [])).not.toThrow()
    expect(() => refuseLarge(record, [], false)).toThrow(UndoTooLarge)
  })

  it("counts the texts written into where the record keeps no state to tell by", { timeout: 60_000 }, () => {
    const doc = noteOf(0)
    const table = addBlock(doc, "t", "affine:table", "note")
    doc.transact(() => ids(70_000, "c").forEach((id) => table.set(`prop:cells.${id}.text`, new Y.Text())))
    const record = recording(doc, () => {
      ids(70_000, "c").forEach((id) => (table.get(`prop:cells.${id}.text`) as Y.Text).insert(0, "x"))
    }).close()
    delete record.before
    // What was typed alone is well inside.
    expect(() => refuseLarge(record, [], false)).not.toThrow()
    expect(() => undoChange(doc, record, [], {})).toThrow(UndoTooLarge)
  })

  it("counts the blocks above each that was moved", () => {
    const up = many(1_600, (i) => `above${i}`)
    refused({ steps: [step({ moves: many(1_500, (i) => ({ id: `b${i}`, up })) })] })
  })

  it("counts what the change made", () => {
    const entries = many(9, (i) => [`prop:${i}`, { kind: "json" as const, value: i }])
    const added = many(30_000, (i) => ({ id: `b${i}`, snap: { kind: "map" as const, entries }, up: [] }))
    refused({ steps: [step({ added: added as never })] })
  })

  it("puts marks named like an object's own properties back beside what it leaves alone", () => {
    const doc = new Y.Doc()
    const text = doc.getText("t")
    text.insert(0, "abcd", { constructor: true } as unknown as object)
    insertText(text, 2, [{ value: "X", attributes: {} }])
    expect(text.toDelta()).toEqual([
      { insert: "ab", attributes: { constructor: true } },
      { insert: "X" },
      { insert: "cd", attributes: { constructor: true } },
    ])
  })
})

describe("a change too large to take back", () => {
  /** Refused, with nothing written, once somebody else has typed where the change was. */
  function refused(doc: Y.Doc, record: ChangeRecord, block: string): void {
    const later = recording(doc, () => textOf(doc, block).insert(0, "since ")).close()
    const state = Y.encodeStateAsUpdate(doc)
    expect(() => undoChange(doc, record, [later], {})).toThrow(UndoTooLarge)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(state)
  }

  it("is refused for a note's blocks indented into one another, 3,000 deep", { timeout: 60_000 }, () => {
    const doc = noteOf(3_000, () => "x")
    const record = recording(doc, () => {
      const made = ids(3_000)
      children(doc, "note").delete(2, made.length - 1)
      made.slice(1).forEach((id, i) => children(doc, made[i]).push([id]))
    }).close()
    refused(doc, record, "p0")
  })

  it("is held to what is gone past over all the records that share a count", () => {
    const doc = noteOf(2)
    const removal = recording(doc, () => textOf(doc, "p0").delete(0, 5)).close()
    const since = recording(doc, () => textOf(doc, "p0").insert(2, "Q")).close()
    const undo = (walked: { items: number }) => {
      const copy = new Y.Doc()
      Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
      return undoChange(copy, removal, [since], { walked })
    }
    const walked = { items: 0 }
    expect(undo(walked).exact).toBe(false)
    expect(walked.items).toBeGreaterThan(0)
    // What an earlier record of the same change used up is not there for this one.
    expect(() => undo({ items: UNDO_ITEMS })).toThrow(UndoTooLarge)
  })

  it("is refused with the note as it was, where only taking it back shows how long it would be", { timeout: 60_000 }, () => {
    const server = noteOf(1, () => "word ".repeat(20_000))
    const text = textOf(server, "p0")
    // Written over three times, so that it is in very many pieces, which no record says.
    for (let round = 0; round < 3; round++) {
      server.transact(() => {
        for (let i = 19_999; i >= 0; i--) {
          text.delete(i * 5, 4)
          text.insert(i * 5, "text")
        }
      })
    }
    const engine = new Engine(() => {}, {})
    let next = 1
    const ask = (message: object): any =>
      (engine.answer(next++, { note: "n", words: false, ...message } as unknown as ToHelper) as { result: unknown }).result
    ask({ kind: "load", parts: [Y.encodeStateAsUpdate(server)], traces: [] })
    const page = new Y.Doc()
    Y.applyUpdate(page, Y.encodeStateAsUpdate(server))
    /** What a page's `work` leaves in the helper as one record. */
    const record = (change: string, work: () => void): Uint8Array => {
      const had = Y.encodeStateVector(page)
      page.transact(work)
      const update = Y.encodeStateAsUpdate(page, had)
      ask({ kind: "apply", update, by: ANN, change, oneAction: true, room: 100, heavy: false })
      return ask({ kind: "close", changes: [change] }).records[0][1].record
    }
    const theirs = textOf(page, "p0")
    const removal = record("a", () => {
      for (let i = 1_899; i >= 0; i--) theirs.delete(i * 50, 4)
    })
    // Something typed since, so that it is not put back as it was.
    const since = record("b", () => theirs.insert(2, "Q"))
    const words = (): string => {
      const doc = new Y.Doc()
      Y.applyUpdate(doc, ask({ kind: "sync" }).update)
      return textOf(doc, "p0").toString()
    }
    const had = words()

    expect(ask({ kind: "undo", by: ANN, target: [removal], later: [since], earlier: [] })).toEqual({ refused: "large" })
    expect(words()).toBe(had)
  })

  it("is refused once words it could have put back as they were are in the note again", () => {
    const doc = noteOf(1, () => `hello${"x".repeat(200_000)}`)
    const version = Y.encodeStateAsUpdate(doc)
    const record = recording(doc, () => textOf(doc, "p0").delete(5, 200_000)).close()
    // A restore brings the words back, and they are then moved to a paragraph of their own.
    const stated: ReturnType<typeof restoreState> = { copies: [], replaced: [] }
    const restorer = new ChangeRecorder(stated)
    const listen = (tr: Y.Transaction): void => restorer.add(tr)
    doc.on("afterTransaction", listen)
    doc.transact(() => void stated.copies.push(...restoreState(doc, version).copies))
    doc.off("afterTransaction", listen)
    const moved = recording(doc, () => {
      const tail = textOf(doc, "p0").toString().slice(5)
      textOf(doc, "p0").delete(5, tail.length)
      addParagraph(doc, "n", tail)
    }).close()
    const later = [restorer.close(), moved]

    // Small enough to put back as it was, which is not how words already back are dealt with.
    expect(() => refuseLarge(record, later)).not.toThrow()
    const state = Y.encodeStateAsUpdate(doc)
    expect(() => undoChange(doc, record, later, {})).toThrow(UndoTooLarge)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(state)
  })

  it("is refused for thousands of scattered letters of one text, once it is not simply put back", () => {
    const doc = noteOf(1, () => "ab".repeat(2_500))
    const record = recording(doc, () => {
      for (let i = 2_499; i >= 0; i--) textOf(doc, "p0").delete(2 * i, 1)
    }).close()
    refused(doc, record, "p0")
  })

  it("is refused where very much has been copied since", () => {
    const doc = noteOf(1)
    const record = recording(doc, () => textOf(doc, "p0").insert(0, "typed")).close()
    const later: ChangeRecord = { ...record, steps: [], copies: [[1, 0, 2, 0, 10_000_000]] }
    const state = Y.encodeStateAsUpdate(doc)
    expect(() => undoChange(doc, record, [later], {})).toThrow(UndoTooLarge)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(state)
  })

  // Each update is recorded by itself, and the undo, which is one transaction, is past what one may take to record.
  it("is not stopped part way by what recording the undo takes", { timeout: 60_000 }, () => {
    const doc = noteOf(17_000, () => "")
    const recorder = recording(doc, () => remove(doc, ids(8_500)), () => remove(doc, ids(17_000).slice(8_500)))
    const undone = undoChange(doc, recorder.close(), [], {})
    expect(undone.exact).toBe(true)
    expect(children(doc, "note").length).toBe(17_001)
  })

  it("is refused for 2,000 blocks of one child each, all turned", { timeout: 60_000 }, () => {
    const doc = noteOf(2_000)
    doc.transact(() => ids(2_000).forEach((id, i) => void block(doc, `c${i}`, "child", id)))
    const record = recording(doc, () => turn(doc, ids(2_000))).close()
    expect(record.replaced).toHaveLength(2_000)
    refused(doc, record, "turned-p0")
  })

  it("is refused for one block of 20,000 children, turned", { timeout: 60_000 }, () => {
    const doc = noteOf(1)
    doc.transact(() => ids(20_000, "c").forEach((id) => void block(doc, id, "child", "p0")))
    const record = recording(doc, () => turn(doc, ["p0"])).close()
    expect(record.replaced).toHaveLength(1)
    refused(doc, record, "c0")
  })
})

interface Sent {
  result?: { unplaced?: Unplaced[]; refused?: string }
}

/** The helper holding `server`, keeping the records of what it takes as a history would. */
function helperOf(server: Y.Doc): { send(update: Uint8Array, by: Author): Unplaced[]; text(): string; log: string[] } {
  const history: Recorded[] = []
  const log: string[] = []
  const engine = new Engine((message) => log.push(message), {
    afterUpdate: (arrived) => {
      const done = forwardLate({ ...arrived, records: () => [...history, ...arrived.records()] })
      history.push({ by: arrived.by, record: structuredClone(arrived.records()[0].record) })
      return done
    },
  })
  let next = 1
  /** With what history adds to each message. */
  const ask = (message: object): Answer =>
    engine.answer(next, { note: "n", traces: [], change: `change-${next++}`, words: false, ...message } as unknown as ToHelper)
  ask({ kind: "load", parts: [Y.encodeStateAsUpdate(server)] })
  return {
    log,
    send(update, by) {
      const answer = ask({ kind: "apply", update, by, oneAction: true, room: 100, heavy: false })
      const { result } = answer as unknown as Sent
      expect(result?.refused).toBeUndefined()
      return result?.unplaced ?? []
    },
    text() {
      const doc = new Y.Doc()
      const answer = ask({ kind: "sync" }) as unknown as { result: { update: Uint8Array } }
      Y.applyUpdate(doc, answer.result.update)
      return JSON.stringify(shown(doc))
    },
  }
}

/** A page of `server`, and what `work` on it makes. */
function page(server: Y.Doc): (work: (doc: Y.Doc) => void) => Uint8Array {
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
  return (work) => {
    const from = Y.encodeStateVector(doc)
    doc.transact(() => work(doc))
    return Y.encodeStateAsUpdate(doc, from)
  }
}

describe("words that arrive late for a change that was not recorded", () => {
  const COUNT = 8_000

  it("are reported to their typist, where the block they were typed into is gone", { timeout: 60_000 }, () => {
    const server = noteOf(COUNT)
    const [ann, ben] = [page(server), page(server)]
    const helper = helperOf(server)
    expect(helper.send(ann((doc) => turn(doc, ids(COUNT))), ANN)).toEqual([])
    expect(helper.log.join()).toContain("was not recorded")
    const unplaced = helper.send(ben((doc) => textOf(doc, "p5").insert(0, "late words ")), BEN)
    expect(unplaced).toEqual([{ by: BEN, block: null, text: "late words ", units: expect.any(Array) }])
    expect(helper.text()).not.toContain("late words")
  })

  it("are reported to their typist, where the change had not seen them", { timeout: 60_000 }, () => {
    const server = noteOf(COUNT)
    const [ann, ben] = [page(server), page(server)]
    const helper = helperOf(server)
    helper.send(ben((doc) => textOf(doc, "p5").insert(0, "late words ")), BEN)
    const unplaced = helper.send(ann((doc) => turn(doc, ids(COUNT))), ANN)
    expect(unplaced).toEqual([{ by: BEN, block: null, text: "late words ", units: expect.any(Array) }])
    expect(helper.text()).not.toContain("late words")
  })

  // Far more than one call can be handed at once.
  it("are reported however many they are", { timeout: 60_000 }, () => {
    const server = noteOf(2)
    const [ann, ben] = [page(server), page(server)]
    const helper = helperOf(server)
    const typed = "x".repeat(200_000)
    helper.send(ben((doc) => textOf(doc, "p0").insert(0, typed)), BEN)
    const unplaced = helper.send(ann((doc) => remove(doc, ["p0"])), ANN)
    expect(helper.log).toEqual([])
    expect(unplaced.map(({ by, text }) => ({ by, text }))).toEqual([{ by: BEN, text: typed }])
  })

  it("are carried over however many they are, where the change was recorded", { timeout: 60_000 }, () => {
    const server = noteOf(2)
    const [ann, ben] = [page(server), page(server)]
    const helper = helperOf(server)
    const typed = "y".repeat(50_000)
    helper.send(ben((doc) => textOf(doc, "p0").insert(0, typed)), BEN)
    expect(helper.send(ann((doc) => turn(doc, ["p0"])), ANN)).toEqual([])
    expect(helper.text()).toContain(`${typed}0 `)
  })

  it("are placed as ever where the change was recorded", () => {
    const server = noteOf(10)
    const [ann, ben] = [page(server), page(server)]
    const helper = helperOf(server)
    helper.send(ann((doc) => turn(doc, ids(10))), ANN)
    expect(helper.send(ben((doc) => textOf(doc, "p5").insert(0, "late words ")), BEN)).toEqual([])
    expect(helper.text()).toContain("late words 5 ")
  })
})
