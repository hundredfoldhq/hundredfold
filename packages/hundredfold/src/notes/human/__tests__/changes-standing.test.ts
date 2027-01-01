/**
 * What a change took out may be in the note again by the time it is undone, by a restore or by another undo.
 * Undo then brings back only the rest. HUNDREDFOLD_NOTES_UNDO_ROUNDS sets how many random rounds there are,
 * eight times over (2000 for the long run), and HUNDREDFOLD_NOTES_UNDO_SEED replays one.
 */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { ChangeRecorder, undoChange, type ChangeRecord, type Left } from "../changes.js"
import { restoreState } from "../restore.js"
import { random, type Random } from "./note-random.js"

const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_UNDO_ROUNDS ?? 25) * 8
const SEED = process.env.HUNDREDFOLD_NOTES_UNDO_SEED

type Blocks = Y.Map<Y.Map<unknown>>

const blocksIn = (doc: Y.Doc): Blocks => doc.getMap("blocks")
const childrenOf = (doc: Y.Doc) => blocksIn(doc).get("note")!.get("sys:children") as Y.Array<string>
const textOf = (doc: Y.Doc, id: string) => blocksIn(doc).get(id)!.get("prop:text") as Y.Text
const texts = (doc: Y.Doc): string[] => childrenOf(doc).toArray().map((id) => textOf(doc, id).toString())

const paragraph = (text: string, props: Record<string, unknown> = {}): Y.Map<unknown> =>
  new Y.Map<unknown>([
    ["sys:flavour", "affine:paragraph"],
    ["sys:children", new Y.Array()],
    ["prop:text", new Y.Text(text)],
    ...Object.entries(props).map(([key, value]): [string, unknown] => [`prop:${key}`, value]),
  ])

function note(...paragraphs: Y.Map<unknown>[]): Y.Doc {
  const doc = new Y.Doc()
  doc.transact(() => {
    const ids = paragraphs.map((_, i) => String.fromCharCode(97 + i))
    blocksIn(doc).set("note", new Y.Map<unknown>([
      ["sys:flavour", "affine:note"],
      ["sys:children", Y.Array.from(ids)],
    ]))
    paragraphs.forEach((block, i) => blocksIn(doc).set(ids[i], block))
  })
  return doc
}

/**
 * A note's history: every record in the order it was finished, as it is stored, and for one that others fell within,
 * where it began, which is from where an undo of it reads.
 */
class History {
  readonly records: ChangeRecord[] = []
  private readonly began = new Map<ChangeRecord, number>()
  readonly versions: Uint8Array[] = []

  constructor(readonly doc: Y.Doc) {}

  /** One thing a person did, or several that make one change. */
  change(...work: (() => void)[]): number {
    const recorder = new ChangeRecorder()
    const listen = (tr: Y.Transaction): void => void (tr.origin === "change" && recorder.add(tr, { oneAction: true }))
    this.doc.on("afterTransaction", listen)
    for (const one of work) this.doc.transact(one, "change")
    this.doc.off("afterTransaction", listen)
    return this.records.push(structuredClone(recorder.close())) - 1
  }

  /** A change still being made when somebody else restores or undoes: `between` is recorded after it. */
  around(first: () => void, between: () => void, then: () => void): number {
    const recorder = new ChangeRecorder()
    const listen = (tr: Y.Transaction): void => void (tr.origin === "change" && recorder.add(tr, { oneAction: true }))
    this.doc.on("afterTransaction", listen)
    this.doc.transact(first, "change")
    const from = this.records.length
    between()
    this.doc.transact(then, "change")
    this.doc.off("afterTransaction", listen)
    const record = structuredClone(recorder.close())
    this.began.set(record, from)
    return this.records.push(record) - 1
  }

  keep(): number {
    return this.versions.push(Y.encodeStateAsUpdate(this.doc)) - 1
  }

  restore(version: number): number {
    const stated: ReturnType<typeof restoreState> = { copies: [], replaced: [] }
    const recorder = new ChangeRecorder(stated)
    const listen = (tr: Y.Transaction): void => void (tr.origin === "restore" && recorder.add(tr))
    this.doc.on("afterTransaction", listen)
    this.doc.transact(() => {
      stated.copies.push(...restoreState(this.doc, this.versions[version]).copies)
    }, "restore")
    this.doc.off("afterTransaction", listen)
    return this.records.push(structuredClone(recorder.close())) - 1
  }

  undo(at: number): { left: Left[]; exact: boolean; made: boolean } {
    const target = this.records[at]
    const first = this.began.get(target) ?? at
    const earlier = this.records.slice(0, first)
    const later = this.records.slice(first).filter((one) => one !== target)
    const { record, left, exact } = undoChange(this.doc, target, later, {}, earlier)
    this.records.push(structuredClone(record))
    return { left, exact, made: record.steps.length > 0 }
  }
}

/** Splits a paragraph as one thing a person does: the words after `at` go to a new paragraph. */
function split(doc: Y.Doc, id: string, at: number, fresh: string): void {
  const text = textOf(doc, id)
  const tail = text.toString().slice(at)
  text.delete(at, tail.length)
  blocksIn(doc).set(fresh, paragraph(tail))
  childrenOf(doc).insert(childrenOf(doc).toArray().indexOf(id) + 1, [fresh])
}

function remove(doc: Y.Doc, id: string): void {
  childrenOf(doc).delete(childrenOf(doc).toArray().indexOf(id), 1)
  blocksIn(doc).delete(id)
}

/** "hello world", a version of it, and " world" deleted. */
function deleted(): { doc: Y.Doc; history: History; version: number; taken: number } {
  const doc = note(paragraph("hello world"))
  const history = new History(doc)
  const version = history.keep()
  const taken = history.change(() => textOf(doc, "a").delete(5, 6))
  return { doc, history, version, taken }
}

const nothing = { left: [], made: false }

describe("undoing a change whose words are in the note again", () => {
  it("brings nothing back after a restore brought it back", () => {
    const { doc, history, version, taken } = deleted()
    history.restore(version)
    expect(history.undo(taken)).toMatchObject(nothing)
    expect(texts(doc)).toEqual(["hello world"])
  })

  it("knows them after the same version is restored twice", () => {
    const { doc, history, version, taken } = deleted()
    history.restore(version)
    const again = history.change(() => textOf(doc, "a").delete(5, 6))
    history.restore(version)
    expect(history.undo(again)).toMatchObject(nothing)
    expect(history.undo(taken)).toMatchObject(nothing)
    expect(texts(doc)).toEqual(["hello world"])
  })

  it.each([
    ["the end", 8, 3],
    ["the start", 5, 2],
    ["the middle", 7, 3],
    ["both ends but not the middle", 5, 1],
  ])("puts the rest in around what is there, where %s was erased again", (_, from, length) => {
    const { doc, history, version, taken } = deleted()
    history.restore(version)
    history.change(() => textOf(doc, "a").delete(from, length))
    history.undo(taken)
    expect(texts(doc)).toEqual(["hello world"])
  })

  it("puts the rest before what is there, where that has moved on since", () => {
    const { doc, history, version, taken } = deleted()
    history.restore(version)
    history.change(() => textOf(doc, "a").delete(5, 3))
    history.change(() => split(doc, "a", 5, "n"))
    history.undo(taken)
    expect(texts(doc)).toEqual(["hello", " world"])
  })

  it("keeps the order where what stood before was erased too", () => {
    const { doc, history, version, taken } = deleted()
    history.restore(version)
    history.change(() => textOf(doc, "a").delete(4, 3))
    history.undo(taken)
    expect(texts(doc)).toEqual(["hell world"])
  })

  it("knows words the change itself had copied, once a restore has put them back", () => {
    const doc = note(paragraph("hello world"))
    const history = new History(doc)
    const version = history.keep()
    const parted = history.change(() => split(doc, "a", 5, "n"))
    history.restore(version)
    history.undo(parted)
    expect(texts(doc)).toEqual(["hello world"])
  })

  it("does not put back exactly what has since moved elsewhere", () => {
    const { doc, history, version, taken } = deleted()
    history.restore(version)
    history.change(() => split(doc, "a", 5, "n"))
    expect(history.undo(taken)).toMatchObject({ made: false })
    expect(texts(doc)).toEqual(["hello", " world"])
  })

  it("brings a word back once after undo, redo and undo again", () => {
    const { doc, history, taken } = deleted()
    history.undo(taken)
    const undone = history.records.length - 1
    history.undo(undone)
    expect(texts(doc)).toEqual(["hello"])
    history.undo(taken)
    expect(texts(doc)).toEqual(["hello world"])
    expect(history.undo(taken)).toMatchObject(nothing)
    expect(texts(doc)).toEqual(["hello world"])
  })

  it("brings it back once where somebody has erased what the undo brought back", () => {
    const { doc, history, taken } = deleted()
    history.undo(taken)
    history.change(() => textOf(doc, "a").delete(5, 6))
    history.undo(taken)
    expect(texts(doc)).toEqual(["hello world"])
  })

  it("counts for the entries of a list", () => {
    const list = Y.Array.from(["one", "two", "three"])
    const doc = note(paragraph("x", { list }))
    const history = new History(doc)
    const version = history.keep()
    const entries = () => (blocksIn(doc).get("a")!.get("prop:list") as Y.Array<string>).toArray()
    const taken = history.change(() => (blocksIn(doc).get("a")!.get("prop:list") as Y.Array<string>).delete(1, 2))
    history.restore(version)
    history.undo(taken)
    expect(entries()).toEqual(["one", "two", "three"])
  })

  it("counts for a whole paragraph, and for its words elsewhere", () => {
    const doc = note(paragraph("first"), paragraph("hello world"))
    const history = new History(doc)
    const version = history.keep()
    const removed = history.change(() => remove(doc, "b"))
    history.restore(version)
    expect(history.undo(removed)).toMatchObject(nothing)
    expect(texts(doc)).toEqual(["first", "hello world"])
    const parted = history.change(() => split(doc, "b", 5, "n"))
    const again = history.change(() => remove(doc, "b"))
    expect(parted).toBeLessThan(again)
    history.undo(removed)
    expect(texts(doc).join("|").match(/world/g)).toHaveLength(1)
  })
})

describe("undoing a change that took the same words out twice, or one of two copies", () => {
  const out = (doc: Y.Doc) => () => textOf(doc, "a").delete(5, 6)

  it.each([
    ["a restore", false],
    ["an undo", true],
  ])("brings them back once, with %s between the two", (_, undone) => {
    const { doc, history, version, taken } = deleted()
    history.undo(taken)
    const first = history.records.length - 1
    history.undo(first)
    history.undo(taken)
    const back = (): void => void (undone ? history.undo(history.records.length - 2) : history.restore(version))
    const both = history.around(out(doc), back, out(doc))
    expect(texts(doc)).toEqual(["hello"])
    history.undo(both)
    expect(texts(doc)).toEqual(["hello world"])
  })

  it("does not put them back exactly where one change took them out twice, which would bring both back", () => {
    const doc = note(paragraph("hello world"))
    const history = new History(doc)
    const version = history.keep()
    history.change(() => split(doc, "a", 5, "s"))
    const restored = history.restore(version)
    // Nothing of this change is written over by the taking back of the restore, so all of it looks as it left it.
    const both = history.around(
      () => textOf(doc, "a").delete(5, 6),
      () => history.undo(restored),
      () => textOf(doc, "s").delete(0, 6),
    )
    expect(texts(doc)).toEqual(["hello", ""])
    expect(history.records[both].before).toBeDefined()
    expect(history.undo(both).exact).toBe(false)
    expect(texts(doc)).toEqual(["hello", " world"])
  })

  it("brings them back once after three times", () => {
    const doc = note(paragraph("hello world"))
    const history = new History(doc)
    const version = history.keep()
    const all = history.around(out(doc), () => {
      history.restore(version)
      out(doc)()
      history.restore(version)
    }, out(doc))
    history.undo(all)
    expect(texts(doc)).toEqual(["hello world"])
  })

  it("puts what else was taken out around the words that come back newer", () => {
    const doc = note(paragraph("two"))
    const history = new History(doc)
    const version = history.keep()
    textOf(doc, "a").insert(0, "one ")
    textOf(doc, "a").insert(7, " three")
    const all = (): void => textOf(doc, "a").delete(0, textOf(doc, "a").length)
    // The whole line goes, a restore puts the middle word of it back, and that goes again: all one change.
    const both = history.around(all, () => history.restore(version), all)
    expect(texts(doc)).toEqual([""])
    history.undo(both)
    expect(texts(doc)).toEqual(["one two three"])
  })

  it("brings a whole paragraph back once", () => {
    const doc = note(paragraph("first"), paragraph("hello world"))
    const history = new History(doc)
    const version = history.keep()
    const both = history.around(() => remove(doc, "b"), () => history.restore(version), () => remove(doc, "b"))
    history.undo(both)
    expect(texts(doc)).toEqual(["first", "hello world"])
  })

  it("brings back both of two copies that were there before", () => {
    const { doc, history, both } = doubled()
    const gone = history.change(() => {
      remove(doc, "one")
      remove(doc, "two")
    })
    history.undo(gone)
    expect(texts(doc)).toEqual(both)
  })

  it("brings back one of two copies that was deleted", () => {
    const { doc, history, both } = doubled()
    const gone = history.change(() => remove(doc, "two"))
    expect(history.undo(gone)).toMatchObject({ made: true })
    expect(texts(doc)).toEqual(both)
  })
})

/** Two people split a paragraph at once, so that its end stands twice. */
function doubled(): { doc: Y.Doc; history: History; both: string[] } {
  const doc = note(paragraph("hello world"))
  const history = new History(doc)
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
  history.change(() => split(doc, "a", 5, "one"))
  const theirs = new ChangeRecorder()
  const before = Y.encodeStateVector(doc)
  const words = textOf(other, "a")._start!.id
  other.transact(() => split(other, "a", 5, "two"))
  const listen = (tr: Y.Transaction): void => void (tr.origin === "theirs" && theirs.add(tr, { oneAction: true }))
  doc.on("afterTransaction", listen)
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, before), "theirs")
  doc.off("afterTransaction", listen)
  // The words were gone here already, so where their copy came from is stated, as the gateway does for words that
  // arrive late.
  const copy = textOf(doc, "two")._start!.id
  theirs.complete({ copies: [[words.client, words.clock + 5, copy.client, copy.clock, 6]] })
  history.records.push(structuredClone(theirs.close()))
  return { doc, history, both: texts(doc) }
}

it("reads the copies a long history states by their stretches, and only when something was taken out", () => {
  const doc = note(paragraph("hello world"))
  const history = new History(doc)
  // Far more ids than could be gone through one at a time.
  const copies: ChangeRecord["copies"] = [[doc.clientID, 0, 1, 0, 2 ** 40], [1, 0, 2, 0, 2 ** 40]]
  history.records.push({ version: 1, steps: [], copies, replaced: [], returned: { ids: [], was: [] } })
  const typed = history.change(() => textOf(doc, "a").insert(0, "X"))
  const gone = history.change(() => textOf(doc, "a").delete(6, 6))
  history.undo(gone)
  history.undo(typed)
  expect(texts(doc)).toEqual(["hello world"])
})

/** Letters that are each typed once only, so that any one standing twice is a fault. */
function letters(): (count: number) => string {
  let next = 0x4e00
  return (count) => Array.from({ length: count }, () => String.fromCharCode(next++)).join("")
}

function twice(doc: Y.Doc): string[] {
  const seen = new Set<string>()
  return [...texts(doc).join("")].filter((letter) => seen.size === seen.add(letter).size)
}

const any = (doc: Y.Doc, rng: Random): string => rng.pick(childrenOf(doc).toArray())

/** One thing done to the note, and what an undo among them left. */
function step(history: History, rng: Random, type: (count: number) => string, fresh: () => string): Left[] {
  const { doc } = history
  // Undos can leave no paragraph at all.
  if (!childrenOf(doc).length) {
    history.restore(0)
    return []
  }
  const id = any(doc, rng)
  const text = textOf(doc, id)
  const at = rng.below(text.length + 1)
  const some = 1 + rng.below(6)
  const ids = childrenOf(doc).toArray()
  switch (rng.below(11)) {
    case 0:
      history.change(() => text.insert(at, type(some)))
      return []
    case 1:
      if (at < text.length) history.change(() => text.delete(at, Math.min(some, text.length - at)))
      return []
    case 2:
      history.change(() => split(doc, id, at, fresh()))
      return []
    case 3:
      if (ids.length > 1) history.change(() => remove(doc, id))
      return []
    case 4:
      history.keep()
      return []
    case 5:
      history.restore(rng.below(history.versions.length))
      return []
    case 6:
    case 7:
      within(history, rng, id)
      return []
    default:
      return history.records.length ? history.undo(rng.below(history.records.length)).left : []
  }
}

/** Deletes, has the note restored or a change undone by somebody else, and deletes again: all one change. */
function within(history: History, rng: Random, id: string): void {
  const { doc } = history
  const cut = (): void => {
    if (!childrenOf(doc).length) return
    const from = childrenOf(doc).toArray().includes(id) ? id : any(doc, rng)
    const text = textOf(doc, from)
    if (childrenOf(doc).length > 1 && !rng.below(4)) remove(doc, from)
    else if (text.length) {
      const at = rng.below(text.length)
      text.delete(at, Math.min(1 + rng.below(8), text.length - at))
    }
  }
  const between = (): void => {
    if (history.records.length && rng.below(2)) history.undo(rng.below(history.records.length))
    else history.restore(rng.below(history.versions.length))
  }
  history.around(cut, between, cut)
}

function round(seed: number): void {
  const rng = random(seed)
  const type = letters()
  const doc = note(paragraph(type(8)), paragraph(type(8)))
  const history = new History(doc)
  history.keep()
  let blocks = 0
  // The letters that stood twice when an undo said it had left something: those may stay so.
  const told = new Set<string>()
  const done: string[] = []
  for (let i = 0; i < 24; i++) {
    const left = step(history, rng, type, () => `n${blocks++}`)
    done.push(texts(doc).join("|"))
    if (left.length) for (const letter of twice(doc)) told.add(letter)
    const untold = twice(doc).filter((letter) => !told.has(letter))
    expect(untold, `step ${i}: ${done.slice(-3).join("  >>  ")}`).toEqual([])
  }
}

it(`never has a letter twice that was typed once, over ${ROUNDS} random rounds`, () => {
  const seeds = SEED ? [Number(SEED)] : Array.from({ length: ROUNDS }, (_, i) => 71e6 + i)
  const failed: string[] = []
  for (const seed of seeds) {
    try {
      round(seed)
    } catch (error) {
      failed.push(`${seed}: ${String(error).split("\n")[0]}`)
    }
  }
  expect(failed.slice(0, 5), `${failed.length} rounds of ${seeds.length}`).toEqual([])
}, Math.max(60_000, ROUNDS * 100))
