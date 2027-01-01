/**
 * What recording one change, and taking one back, may take: past it the change is kept without a record, and an undo is
 * refused with nothing written. An ordinary large act is well inside.
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { ChangeRecorder, NotRecorded, undoChange, UndoTooLarge, type ChangeRecord } from "../changes.js"
import { LIMITS } from "../change-record.js"
import { forwardLate } from "../forward.js"
import { Engine } from "../helper-engine.js"
import type { Answer, ToHelper } from "../helper-protocol.js"
import type { Author, Recorded, Unplaced } from "../live-types.js"
import { addBlock, addParagraph, blocks, children, textOf, writeStart } from "./live-world.js"

const ANN: Author = { person: "user:1" }
const BEN: Author = { person: "user:2" }
const LINE = "Some ordinary words of a paragraph in a note, about a hundred characters long, as people write them."

const ids = (count: number, prefix = "p"): string[] => Array.from({ length: count }, (_, i) => `${prefix}${i}`)
const words = (i: number): string => `${i} ${LINE}`.slice(0, 100)

/** A note of `count` paragraphs under the start every note has. */
function noteOf(count: number, text: (i: number) => string = words): Y.Doc {
  const doc = new Y.Doc()
  writeStart(doc)
  doc.transact(() => ids(count).forEach((id, i) => addParagraph(doc, id, text(i))))
  return doc
}

function remove(doc: Y.Doc, made: string[]): void {
  const list = children(doc, "note")
  const gone = new Set(made)
  const held = list.toArray()
  for (let i = held.length - 1; i >= 0; i--) if (gone.has(held[i])) list.delete(i, 1)
  for (const id of made) blocks(doc).delete(id)
}

const add = (doc: Y.Doc, made: string[]): void => made.forEach((id, i) => addParagraph(doc, id, words(i)))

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
    const block = addBlock(doc, `turned-${made[i]}`, "affine:list", undefined, { "prop:text": new Y.Text(text), "prop:type": "bulleted" })
    ;(block.get("sys:children") as Y.Array<string>).push(under)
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

const EMPTY = { version: 1, steps: [], copies: [], replaced: [], returned: { ids: [], was: [] } }

describe("a change too large to record", () => {
  it("has no record at all, not that of what came before it", () => {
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

describe("an ordinary large act", () => {
  const acts: [string, () => Y.Doc, (doc: Y.Doc) => void][] = [
    ["every block of 10,000 taken out", () => noteOf(10_000), (doc) => remove(doc, ids(10_000))],
    ["10,000 paragraphs pasted, a megabyte of words", () => noteOf(1), (doc) => add(doc, ids(10_000, "new"))],
    ["1,000 paragraphs pasted", () => noteOf(1), (doc) => add(doc, ids(1_000, "new"))],
    ["a megabyte pasted into one paragraph", () => noteOf(1), (doc) => textOf(doc, "p0").insert(3, "x".repeat(1_000_000))],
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

describe("a change too large to take back", () => {
  /** Refused, with nothing written, once somebody else has typed where the change was. */
  function refused(doc: Y.Doc, record: ChangeRecord, block: string): void {
    const later = recording(doc, () => textOf(doc, block).insert(0, "since ")).close()
    const state = Y.encodeStateAsUpdate(doc)
    expect(() => undoChange(doc, record, [later], {})).toThrow(UndoTooLarge)
    expect(Y.encodeStateAsUpdate(doc)).toEqual(state)
  }

  it("is refused for 2,000 blocks of one child each, all turned", { timeout: 60_000 }, () => {
    const doc = noteOf(2_000)
    doc.transact(() => ids(2_000).forEach((id, i) => addParagraph(doc, `c${i}`, "child", id)))
    const record = recording(doc, () => turn(doc, ids(2_000))).close()
    expect(record.replaced).toHaveLength(2_000)
    refused(doc, record, "turned-p0")
  })

  it("is refused for one block of 20,000 children, turned", { timeout: 60_000 }, () => {
    const doc = noteOf(1)
    doc.transact(() => ids(20_000, "c").forEach((id) => addParagraph(doc, id, "child", "p0")))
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
    expect(unplaced).toEqual([{ by: BEN, block: null, text: "late words " }])
    expect(helper.text()).not.toContain("late words")
  })

  it("are reported to their typist, where the change had not seen them", { timeout: 60_000 }, () => {
    const server = noteOf(COUNT)
    const [ann, ben] = [page(server), page(server)]
    const helper = helperOf(server)
    helper.send(ben((doc) => textOf(doc, "p5").insert(0, "late words ")), BEN)
    const unplaced = helper.send(ann((doc) => turn(doc, ids(COUNT))), ANN)
    expect(unplaced).toEqual([{ by: BEN, block: null, text: "late words " }])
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
