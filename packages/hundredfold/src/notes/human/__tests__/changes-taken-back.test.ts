/**
 * A block taken out and put back within one change, as the editor's own undo does, was never gone. Undo after
 * others have edited goes by what the record says of it, so each thing it says has a case here.
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { ChangeRecorder, type ChangeRecord } from "../changes.js"

type Blocks = Y.Map<Y.Map<unknown>>

const blocksIn = (doc: Y.Doc): Blocks => doc.getMap("blocks")
const childrenOf = (doc: Y.Doc, id: string) => blocksIn(doc).get(id)!.get("sys:children") as Y.Array<string>
const textOf = (doc: Y.Doc, id: string) => blocksIn(doc).get(id)!.get("prop:text") as Y.Text

function block(flavour: string, children: string[] = [], props: Record<string, unknown> = {}): Y.Map<unknown> {
  const entries: [string, unknown][] = [["sys:flavour", flavour], ["sys:children", Y.Array.from(children)]]
  for (const [key, value] of Object.entries(props)) entries.push([`prop:${key}`, value])
  return new Y.Map(entries)
}

const paragraph = (text: string, props: Record<string, unknown> = {}) =>
  block("affine:paragraph", [], { text: new Y.Text(text), ...props })

/** A note of the blocks `a`, `b` and `c`. */
function note(a: Y.Map<unknown> = paragraph("hello world")): Y.Doc {
  const doc = new Y.Doc()
  doc.clientID = 1
  doc.transact(() => {
    blocksIn(doc).set("note", block("affine:note", ["a", "b", "c"]))
    blocksIn(doc).set("a", a)
    blocksIn(doc).set("b", paragraph("second"))
    blocksIn(doc).set("c", paragraph("third"))
  })
  return doc
}

function recording(doc: Y.Doc): ChangeRecorder {
  const recorder = new ChangeRecorder()
  doc.on("afterTransaction", (tr) => recorder.add(tr, { oneAction: true }))
  return recorder
}

const add = (doc: Y.Doc, id: string, made: Y.Map<unknown>, index = childrenOf(doc, "note").length): void =>
  doc.transact(() => {
    blocksIn(doc).set(id, made)
    childrenOf(doc, "note").insert(index, [id])
  })

const remove = (doc: Y.Doc, id: string): void =>
  doc.transact(() => {
    childrenOf(doc, "note").delete(childrenOf(doc, "note").toArray().indexOf(id), 1)
    blocksIn(doc).delete(id)
  })

/** Takes a block out and puts `made` in its place under its id, each in a transaction of its own. */
function takenBack(doc: Y.Doc, id: string, made: Y.Map<unknown>): void {
  const index = childrenOf(doc, "note").toArray().indexOf(id)
  remove(doc, id)
  add(doc, id, made, index)
}

/** The id of each character of a text, in the order they stand. */
function ids(text: Y.Text): string[] {
  const found: string[] = []
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !(item.content instanceof Y.ContentString)) continue
    for (let i = 0; i < item.length; i++) found.push(`${item.id.client}:${item.id.clock + i}`)
  }
  return found
}

const spanned = (spans: [number, number, number][]): string[] =>
  spans.flatMap(([client, clock, length]) => Array.from({ length }, (_, i) => `${client}:${clock + i}`)).sort()

/** By the id each unit had, the one the record says it has now. */
const copied = ({ copies }: ChangeRecord): Map<string, string> =>
  new Map(copies.flatMap(([client, clock, to, at, length]) =>
    Array.from({ length }, (_, i): [string, string] => [`${client}:${clock + i}`, `${to}:${at + i}`])))

/**
 * Moves the end of `a` into a new block `id` and joins it back, which puts it back where it was from. No two calls
 * on one note may share an id: a block of that id put in again would be the same block put back.
 */
function splitAndJoin(doc: Y.Doc, from: number, id = "d"): void {
  const tail = textOf(doc, "a").toString().slice(from)
  doc.transact(() => {
    add(doc, id, paragraph(tail), 1)
    textOf(doc, "a").delete(from, tail.length)
  })
  doc.transact(() => {
    textOf(doc, "a").insert(from, tail)
    remove(doc, id)
  })
}

describe("a block taken out and put back within one change", () => {
  it("has typed what the change typed, and nothing else", () => {
    const doc = note()
    const recorder = recording(doc)
    textOf(doc, "a").insert(11, " typed")
    takenBack(doc, "a", paragraph("hello world typed"))
    splitAndJoin(doc, 11, "d")
    splitAndJoin(doc, 6, "e")
    // Older text came back to where it was from. What the change typed was never anywhere for it to come back to.
    expect(spanned(recorder.close().returned.ids)).toEqual(ids(textOf(doc, "a")).slice(6, 11).sort())
  })

  it("names text that had come back to where it was from by the ids it has now", () => {
    const doc = note()
    const recorder = recording(doc)
    splitAndJoin(doc, 6)
    const joined = ids(textOf(doc, "a")).slice(6)
    takenBack(doc, "a", paragraph("hello world"))
    const { returned } = recorder.close()
    const now = ids(textOf(doc, "a")).slice(6)
    expect(spanned(returned.ids)).toEqual([...now].sort())
    expect(spanned(returned.was)).toEqual(expect.arrayContaining(joined))
  })

  it("is still told of from where the change found it when it goes again", () => {
    const doc = note()
    const recorder = recording(doc)
    remove(doc, "b")
    add(doc, "b", paragraph("second"))
    remove(doc, "b")
    const removed = recorder.close().steps.flatMap((step) => step.removed)
    expect(removed.map((one) => one.place)).toMatchObject([{ index: 1, prev: ["a"], next: ["c"] }])
  })

  it("says which formatting changed on the way", () => {
    const doc = note()
    const recorder = recording(doc)
    const made = paragraph("hello world")
    takenBack(doc, "a", made)
    const plain = recorder.record().steps.flatMap((step) => step.marks)
    expect(plain).toEqual([])
    const bold = new Y.Text()
    bold.applyDelta([{ insert: "h" }, { insert: "ell", attributes: { bold: true } }, { insert: "o world" }])
    takenBack(doc, "a", block("affine:paragraph", [], { text: bold }))
    const marks = recorder.close().steps.flatMap((step) => step.marks)
    expect(JSON.stringify(marks)).toContain("bold")
  })

  it("anchors what was cut from the middle of a text by what stayed on each side", () => {
    const doc = note()
    const recorder = recording(doc)
    takenBack(doc, "a", paragraph("helrld"))
    const now = ids(textOf(doc, "a")).map((id) => id.split(":").map(Number))
    const [cut] = recorder.close().steps.flatMap((step) => step.cuts)
    expect(cut.runs.map((run) => run[2]).join("")).toBe("lo wo")
    expect([cut.left, cut.right]).toEqual([now[2], now[3]])
  })

  it("cuts a letter that changed next to the last one", () => {
    const doc = note(paragraph("abcXz"))
    const recorder = recording(doc)
    takenBack(doc, "a", paragraph("abcYz"))
    const cuts = recorder.close().steps.flatMap((step) => step.cuts)
    expect(cuts.flatMap((cut) => cut.runs.map((run) => run[2]))).toEqual(["X"])
  })

  it("knows what is written inside a value by its new ids", () => {
    const rows = (words: Y.Text) => ({ rows: Y.Array.from([words]) })
    const [first, second] = [new Y.Text("cell"), new Y.Text("cell")]
    const doc = note(paragraph("hello", rows(first)))
    const before = ids(first)
    const recorder = recording(doc)
    takenBack(doc, "a", paragraph("hello", rows(second)))
    const now = copied(recorder.close())
    expect(before.map((id) => now.get(id))).toEqual(ids(second))
  })
})

describe("an entry taken out of a list while a change is being finished", () => {
  it("does not move where the change put a block", () => {
    const doc = note()
    const recorder = new ChangeRecorder()
    doc.on("afterTransaction", (tr) => {
      if (tr.origin === "change") recorder.add(tr)
    })
    let written = false
    childrenOf(doc, "note").observe(() => {
      if (written) return
      written = true
      doc.transact(() => childrenOf(doc, "note").delete(0, 1), "another")
    })
    doc.transact(() => add(doc, "d", paragraph("fourth")), "change")
    const [added] = recorder.close().steps[0].added
    expect(added.place).toMatchObject({ index: 3, prev: ["c", "b", "a"] })
  })
})
