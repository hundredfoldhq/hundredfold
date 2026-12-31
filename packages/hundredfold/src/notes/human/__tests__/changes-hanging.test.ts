/**
 * Tables and the canvas keep many things in one block. An undo is judged by what the change altered and nothing
 * else, and a thing it added goes only if nothing of anybody else's hangs on it.
 *
 * HUNDREDFOLD_NOTES_UNDO_SEQUENCES sets how long the sequences are that are all tried (4 for the long run).
 * HUNDREDFOLD_NOTES_UNDO_ROUNDS sets how many random rounds there are, eight times over (2000 for the long run).
 * HUNDREDFOLD_NOTES_UNDO_SEED replays one round, by the seed a failure printed.
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { ChangeRecorder, findBreaks, undoChange, type ChangeRecord, type Undone } from "../changes.js"
import { random, type Random } from "./note-random.js"

const LENGTH = Number(process.env.HUNDREDFOLD_NOTES_UNDO_SEQUENCES ?? 2)
const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_UNDO_ROUNDS ?? 25) * 8
const SEED = process.env.HUNDREDFOLD_NOTES_UNDO_SEED

type Fields = Record<string, unknown>
const map = (fields: Fields): Y.Map<unknown> => new Y.Map(Object.entries(fields))

function addBlock(doc: Y.Doc, parent: string | null, id: string, flavour: string, props: Fields = {}): void {
  const fields: Fields = { "sys:id": id, "sys:flavour": flavour, "sys:children": new Y.Array<string>() }
  for (const [key, value] of Object.entries(props)) fields[`prop:${key}`] = value
  blocksIn(doc).set(id, map(fields))
  if (parent) childrenOf(doc, parent).push([id])
}

const blocksIn = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("blocks")
const childrenOf = (doc: Y.Doc, id: string) => blocksIn(doc).get(id)!.get("sys:children") as Y.Array<string>
const table = (doc: Y.Doc) => blocksIn(doc).get("table")!
const elements = (doc: Y.Doc) =>
  (blocksIn(doc).get("surface")!.get("prop:elements") as Y.Map<unknown>).get("value") as Y.Map<Y.Map<unknown>>
const element = (doc: Y.Doc, id: string) => elements(doc).get(id)!
const members = (doc: Y.Doc, id: string) => element(doc, id).get("children") as Y.Map<unknown>
const words = (doc: Y.Doc, cell: string) => table(doc).get(`prop:cells.${cell}.text`) as Y.Text | undefined

const linesOf = (doc: Y.Doc, axis: "rows" | "columns"): string[] =>
  [...table(doc).keys()].flatMap((key) => new RegExp(`^prop:${axis}\\.([^.]+)\\.order$`).exec(key)?.[1] ?? [])

/** A row or a column as the editor adds one: with an empty cell where it crosses each of the others. */
function addLine(doc: Y.Doc, axis: "rows" | "columns", id: string): void {
  const own = axis === "rows" ? "rowId" : "columnId"
  table(doc).set(`prop:${axis}.${id}.${own}`, id)
  table(doc).set(`prop:${axis}.${id}.order`, id)
  for (const other of linesOf(doc, axis === "rows" ? "columns" : "rows")) {
    const cell = axis === "rows" ? `${id}:${other}` : `${other}:${id}`
    table(doc).set(`prop:cells.${cell}.text`, new Y.Text())
  }
}

function removeRow(doc: Y.Doc, id: string): void {
  for (const key of [...table(doc).keys()]) {
    if (key.startsWith(`prop:rows.${id}.`) || key.startsWith(`prop:cells.${id}:`)) table(doc).delete(key)
  }
}

function removeColumn(doc: Y.Doc, id: string): void {
  for (const key of [...table(doc).keys()]) {
    if (key.startsWith(`prop:columns.${id}.`) || key.endsWith(`:${id}.text`)) table(doc).delete(key)
  }
}

const addShape = (doc: Y.Doc, id: string, xywh = "[0,0,9,9]") => elements(doc).set(id, map({ type: "shape", xywh }))
const connect = (doc: Y.Doc, id: string, from: string, to: string) =>
  elements(doc).set(id, map({ type: "connector", source: { id: from }, target: { id: to } }))
const group = (doc: Y.Doc, id: string, ids: string[]) =>
  elements(doc).set(id, map({ type: "group", children: map(Object.fromEntries(ids.map((one) => [one, true]))) }))
/** Takes a shape out as the editor does: with the connectors on it, and off every list it is on. */
function erase(doc: Y.Doc, id: string): void {
  const ends = (one: Y.Map<unknown>) => ["source", "target"].map((end) => (one.get(end) as { id?: string } | undefined)?.id)
  for (const [other, one] of [...elements(doc).entries()]) {
    if (one.get("type") === "connector" && ends(one).includes(id)) erase(doc, other)
  }
  const lists = [
    ...[...elements(doc).values()].map((one) => one.get("children")),
    ...[...blocksIn(doc).values()].map((block) => block.get("prop:childElementIds")),
  ]
  for (const list of lists) {
    if (!(list instanceof Y.Map)) continue
    // What hung under it in a mind map goes with it.
    const under = [...(list as Y.Map<{ parent?: string } | boolean>).entries()].filter(([, one]) => typeof one === "object" && one.parent === id)
    for (const [child] of under) erase(doc, child)
    list.delete(id)
  }
  elements(doc).delete(id)
}
const frame = (doc: Y.Doc, id: string, ids: string[]) =>
  addBlock(doc, "surface", id, "affine:frame", {
    childElementIds: map(Object.fromEntries(ids.map((one) => [one, true]))),
  })

/** A page with a table of one row and one column, and a canvas with a shape and a mind map. */
function start(): Y.Doc {
  const doc = new Y.Doc()
  doc.transact(() => {
    addBlock(doc, null, "page", "affine:page")
    addBlock(doc, "page", "surface", "affine:surface", {
      elements: map({ type: "$blocksuite:internal:native$", value: new Y.Map() }),
    })
    addBlock(doc, "page", "note", "affine:note")
    addBlock(doc, "note", "table", "affine:table")
    addLine(doc, "rows", "r1")
    addLine(doc, "columns", "c1")
    table(doc).set("prop:cells.r1:c1.text", new Y.Text("one"))
    addShape(doc, "kept")
    addShape(doc, "other")
    elements(doc).set("mind", map({ type: "mindmap", children: map({ kept: { index: "a" } }) }))
  })
  return doc
}

const stored = (record: ChangeRecord): ChangeRecord => JSON.parse(JSON.stringify(record)) as ChangeRecord

/** Records what `work` does as one change, one transaction for each part of it. */
function change(doc: Y.Doc, ...work: (() => void)[]): ChangeRecord {
  const recorder = new ChangeRecorder()
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === "ann") recorder.add(tr)
  }
  doc.on("afterTransaction", listen)
  for (const part of work) doc.transact(part, "ann")
  doc.off("afterTransaction", listen)
  return stored(recorder.close())
}

const everything = (doc: Y.Doc): unknown => blocksIn(doc).toJSON()

const ways = ["putting back", "the careful way"] as const

/** Undoes by either way: without what the change kept, only the careful one is left. */
function undo(doc: Y.Doc, record: ChangeRecord, way: (typeof ways)[number], later: ChangeRecord[] = []): Undone {
  const { before, ...rest } = record
  return undoChange(doc, way === "putting back" ? { ...rest, before } : rest, later, {})
}

const tableKeys = (doc: Y.Doc, id: string): string[] => [...table(doc).keys()].filter((key) => key.includes(id)).sort()
const kept = (block: string) => [{ block, what: "kept" }]

describe.each(ways)("something others hang on, undone by %s", (way) => {
  it("keeps a row that somebody else's words are in, under a column of theirs (A)", () => {
    const doc = start()
    const record = change(doc, () => addLine(doc, "rows", "r2"))
    addLine(doc, "columns", "c2")
    words(doc, "r2:c2")!.insert(0, "BEN")
    expect(undo(doc, record, way).left).toEqual(kept("table"))
    expect(linesOf(doc, "rows")).toEqual(["r1", "r2"])
    expect(String(words(doc, "r2:c2"))).toBe("BEN")
  })

  it("keeps a column in the same way", () => {
    const doc = start()
    const record = change(doc, () => addLine(doc, "columns", "c2"))
    addLine(doc, "rows", "r2")
    words(doc, "r2:c2")!.insert(0, "BEN")
    expect(undo(doc, record, way).left).toEqual(kept("table"))
    expect(linesOf(doc, "columns")).toEqual(["c1", "c2"])
  })

  it("keeps a row somebody else has typed in, and takes out what the change typed", () => {
    const doc = start()
    const record = change(doc, () => addLine(doc, "rows", "r2"), () => words(doc, "r2:c1")!.insert(0, "mine "))
    words(doc, "r2:c1")!.insert(5, "BEN")
    expect(undo(doc, record, way).left).toEqual(kept("table"))
    expect(String(words(doc, "r2:c1"))).toBe("BEN")
  })

  it("takes a row with the empty cells others made in it", () => {
    const doc = start()
    const record = change(doc, () => addLine(doc, "rows", "r2"))
    addLine(doc, "columns", "c2")
    expect(undo(doc, record, way).left).toEqual([])
    expect(tableKeys(doc, "r2")).toEqual([])
    expect(linesOf(doc, "columns")).toEqual(["c1", "c2"])
  })

  it("takes a row with the colour somebody gave it, which undoing that brings back (B)", () => {
    const doc = start()
    const record = change(doc, () => addLine(doc, "rows", "r2"))
    table(doc).set("prop:rows.r2.backgroundColor", "red")
    const was = everything(doc)
    const undone = undo(doc, record, way)
    expect([undone.left, tableKeys(doc, "r2")]).toEqual([[], []])
    undoChange(doc, stored(undone.record), [], {})
    expect(everything(doc)).toEqual(was)
  })

  const hung: [string, (doc: Y.Doc) => void][] = [
    ["connects to it (C)", (doc) => connect(doc, "link", "kept", "new")],
    ["groups it (D)", (doc) => group(doc, "set", ["new", "kept"])],
  ]

  it.each(hung)("keeps a shape once somebody else %s", (_, theirs) => {
    const doc = start()
    const record = change(doc, () => addShape(doc, "new"))
    theirs(doc)
    const was = everything(doc)
    expect(undo(doc, record, way).left).toEqual(kept("surface"))
    expect(everything(doc)).toEqual(was)
  })

  const node = (doc: Y.Doc) => () => {
    addShape(doc, "new")
    members(doc, "mind").set("new", { index: "b", parent: "kept" })
  }

  it("keeps a mind map's node that somebody else has put a child under", () => {
    const doc = start()
    const record = change(doc, node(doc))
    addShape(doc, "leaf")
    members(doc, "mind").set("leaf", { index: "c", parent: "new" })
    const was = everything(doc)
    expect(undo(doc, record, way).left).toEqual(kept("surface"))
    expect(everything(doc)).toEqual(was)
  })

  it("takes a node beside which somebody else has put one", () => {
    const doc = start()
    const record = change(doc, node(doc))
    addShape(doc, "leaf")
    members(doc, "mind").set("leaf", { index: "c", parent: "kept" })
    expect(undo(doc, record, way).left).toEqual([])
    expect([...elements(doc).keys()].sort()).toEqual(["kept", "leaf", "mind", "other"])
    expect([...members(doc, "mind").keys()].sort()).toEqual(["kept", "leaf"])
  })

  it("takes a shape out of the frame somebody drew round it, which undoing that puts back", () => {
    const doc = start()
    const record = change(doc, () => addShape(doc, "new"))
    frame(doc, "f", ["new", "kept"])
    const was = everything(doc)
    const held = () => [...(blocksIn(doc).get("f")!.get("prop:childElementIds") as Y.Map<unknown>).keys()]
    const undone = undo(doc, record, way)
    expect([undone.left, elements(doc).has("new"), held()]).toEqual([[], false, ["kept"]])
    undoChange(doc, stored(undone.record), [], {})
    expect(everything(doc)).toEqual(was)
  })

  // The editor adds a shape with no size and gives it one when the drag ends.
  const draw = (doc: Y.Doc) => [() => addShape(doc, "new", "[5,5,0,0]"), () => element(doc, "new").set("xywh", "[5,5,200,100]")]

  const taken: [string, (doc: Y.Doc) => void][] = [
    ...hung,
    ["recolours it", (doc) => element(doc, "new").set("fill", "red")],
    ["writes in it", (doc) => element(doc, "new").set("text", new Y.Text("BEN"))],
    ["moves it", (doc) => element(doc, "new").set("xywh", "[9,9,200,100]")],
  ]

  it.each(taken)("leaves a shape drawn by dragging its size once somebody else %s", (_, theirs) => {
    const doc = start()
    const record = change(doc, ...draw(doc))
    theirs(doc)
    const was = everything(doc)
    expect(undo(doc, record, way).left).toEqual(kept("surface"))
    expect(everything(doc)).toEqual(was)
  })

  it("leaves the ends of a connector drawn by dragging once somebody else groups it", () => {
    const doc = start()
    const line = () => elements(doc).set("line", map({ type: "connector", source: { id: "kept" }, target: { position: [1, 1] } }))
    const record = change(doc, line, () => element(doc, "line").set("target", { id: "other" }))
    group(doc, "set", ["line", "kept"])
    const was = everything(doc)
    expect(undo(doc, record, way).left).toEqual(kept("surface"))
    expect(everything(doc)).toEqual(was)
  })

  it("takes a shape drawn by dragging, written in and coloured, with nobody else's work on it", () => {
    const doc = start()
    const was = everything(doc)
    const record = change(
      doc,
      ...draw(doc),
      () => element(doc, "new").set("text", new Y.Text()),
      () => (element(doc, "new").get("text") as Y.Text).insert(0, "mine"),
      () => element(doc, "new").set("fill", "red"),
      () => element(doc, "new").delete("fill"),
    )
    const drawn = everything(doc)
    const undone = undo(doc, record, way)
    expect([undone.left, everything(doc)]).toEqual([[], was])
    undoChange(doc, stored(undone.record), [], {})
    expect(everything(doc)).toEqual(drawn)
  })

  it("keeps such a shape with somebody else's words, and takes out what the change typed", () => {
    const doc = start()
    const text = () => element(doc, "new").get("text") as Y.Text
    const record = change(doc, ...draw(doc), () => element(doc, "new").set("text", new Y.Text()), () => text().insert(0, "mine "))
    text().insert(5, "BEN")
    expect(undo(doc, record, way).left).toEqual(kept("surface"))
    expect([element(doc, "new").get("xywh"), String(text())]).toEqual(["[5,5,200,100]", "BEN"])
  })

  const inside: [string, (doc: Y.Doc) => void, string][] = [
    ["a setting", (doc) => element(doc, "kept").delete("fill"), "kept"],
    ["words", (doc) => element(doc, "kept").delete("text"), "kept"],
    ["a member", (doc) => members(doc, "set").delete("kept"), "set"],
  ]

  it.each(inside)("puts %s taken out of something on the canvas nowhere once that is gone", (_, take, holder) => {
    const doc = start()
    element(doc, "kept").set("fill", "red")
    element(doc, "kept").set("text", new Y.Text("words"))
    group(doc, "set", ["kept", "other"])
    const record = change(doc, () => take(doc))
    elements(doc).delete(holder)
    const was = everything(doc)
    const undone = undo(doc, record, way)
    expect([undone.exact, everything(doc)]).toEqual([false, was])
  })

  it("keeps a block on the canvas that somebody else connects to", () => {
    const doc = start()
    const record = change(doc, () => addBlock(doc, "surface", "card", "affine:frame"))
    connect(doc, "link", "kept", "card")
    expect(undo(doc, record, way).left).toEqual(kept("card"))
    expect(blocksIn(doc).has("card")).toBe(true)
  })

  it("takes a shape and the connector the change itself drew to it", () => {
    const doc = start()
    const was = everything(doc)
    const record = change(doc, () => addShape(doc, "new"), () => connect(doc, "link", "kept", "new"))
    expect(undo(doc, record, way).left).toEqual([])
    expect(everything(doc)).toEqual(was)
  })

  const own: [string, (doc: Y.Doc) => () => void, (doc: Y.Doc) => () => void][] = [
    ["a row", (doc) => () => addLine(doc, "rows", "r2"), (doc) => () => words(doc, "r2:c1")!.insert(0, "later")],
    ["a connected shape", (doc) => () => addShape(doc, "new"), (doc) => () => connect(doc, "link", "kept", "new")],
  ]

  it.each(own)("keeps %s that a later change of the same person hangs on, until that is undone", (_, add, then) => {
    const doc = start()
    const was = everything(doc)
    const first = change(doc, add(doc))
    const second = change(doc, then(doc))
    const both = everything(doc)
    const early = undo(doc, first, way, [second])
    expect([early.left.length, everything(doc)]).toEqual([1, both])
    const late = undo(doc, second, way, [early.record])
    undo(doc, first, way, [second, early.record, late.record])
    expect(everything(doc)).toEqual(was)
  })

  /** Ben's work is done without having seen the undo, and reaches the note after it. */
  function late(add: (doc: Y.Doc) => void, theirs: (doc: Y.Doc) => void): Y.Doc {
    const doc = start()
    const record = change(doc, () => add(doc))
    const ben = new Y.Doc()
    Y.applyUpdate(ben, Y.encodeStateAsUpdate(doc))
    ben.transact(() => theirs(ben))
    expect(undo(doc, record, way).left).toEqual([])
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(ben, Y.encodeStateVector(doc)))
    expect(findBreaks(doc)).toEqual([])
    return doc
  }

  // Nothing is lost from the note, but it is not seen: the gateway is to set such a thing right (T026).
  it("leaves a cell that arrives for a row already gone", () => {
    const doc = late(
      (doc) => addLine(doc, "rows", "r2"),
      (ben) => {
        addLine(ben, "columns", "c2")
        words(ben, "r2:c2")!.insert(0, "BEN")
      },
    )
    expect([linesOf(doc, "rows"), String(words(doc, "r2:c2"))]).toEqual([["r1"], "BEN"])
  })

  it("leaves a connector that arrives for a shape already gone", () => {
    const doc = late((doc) => addShape(doc, "new"), (ben) => connect(ben, "link", "kept", "new"))
    expect([elements(doc).has("new"), elements(doc).has("link")]).toEqual([false, true])
  })
})

/** Records `mine` and `last` as one change, with `theirs` done by somebody else before the last of it. */
function around(doc: Y.Doc, mine: (() => void)[], theirs: () => void, last: () => void): ChangeRecord {
  const others = () => doc.transact(theirs, "ben")
  const recorder = new ChangeRecorder()
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === "ann") recorder.add(tr)
  }
  doc.on("afterTransaction", listen)
  for (const part of mine) doc.transact(part, "ann")
  others()
  doc.transact(last, "ann")
  doc.off("afterTransaction", listen)
  return stored(recorder.close())
}

describe.each(ways)("what others wrote in a thing the change then took out, undone by %s", (way) => {
  const write = (doc: Y.Doc, cell: string) => () => words(doc, cell)!.insert(0, "BEN")
  const inTable: [string, (doc: Y.Doc) => ChangeRecord, string][] = [
    ["a row", (doc) => around(doc, [() => addLine(doc, "rows", "r2")], write(doc, "r2:c1"), () => removeRow(doc, "r2")), "r2:c1"],
    [
      "a column",
      (doc) => around(doc, [() => addLine(doc, "columns", "c2")], write(doc, "r1:c2"), () => removeColumn(doc, "c2")),
      "r1:c2",
    ],
    [
      "a row, in a column of theirs",
      (doc) =>
        around(
          doc,
          [() => addLine(doc, "rows", "r2")],
          () => {
            addLine(doc, "columns", "c2")
            write(doc, "r2:c2")()
          },
          () => removeRow(doc, "r2"),
        ),
      "r2:c2",
    ],
    [
      "a row and a column that cross there",
      (doc) =>
        around(
          doc,
          [() => addLine(doc, "rows", "r2"), () => addLine(doc, "columns", "c2")],
          write(doc, "r2:c2"),
          () => {
            removeRow(doc, "r2")
            removeColumn(doc, "c2")
          },
        ),
      "r2:c2",
    ],
    [
      "words erased, then the row",
      (doc) => {
        const recorder = new ChangeRecorder()
        const listen = (tr: Y.Transaction) => {
          if (tr.origin === "ann") recorder.add(tr)
        }
        doc.on("afterTransaction", listen)
        doc.transact(() => addLine(doc, "rows", "r2"), "ann")
        doc.transact(write(doc, "r2:c1"), "ben")
        doc.transact(() => words(doc, "r2:c1")!.delete(0, 3), "ann")
        doc.transact(() => removeRow(doc, "r2"), "ann")
        doc.off("afterTransaction", listen)
        return stored(recorder.close())
      },
      "r2:c1",
    ],
    [
      "a cell of the row, given a new text",
      (doc) =>
        around(doc, [() => addLine(doc, "rows", "r2")], write(doc, "r2:c1"), () =>
          table(doc).set("prop:cells.r2:c1.text", new Y.Text("mine")),
        ),
      "r2:c1",
    ],
    [
      "their column, across the row",
      (doc) =>
        around(
          doc,
          [() => addLine(doc, "rows", "r2")],
          () => {
            addLine(doc, "columns", "c2")
            write(doc, "r2:c2")()
          },
          () => removeColumn(doc, "c2"),
        ),
      "r2:c2",
    ],
  ]

  it.each(inTable)("comes back in view: %s", (_, work, cell) => {
    const doc = start()
    const record = work(doc)
    const was = everything(doc)
    const undone = undo(doc, record, way)
    const [row, column] = cell.split(":")
    expect([undone.exact, undone.left]).toEqual([false, kept("table")])
    expect([linesOf(doc, "rows").includes(row), linesOf(doc, "columns").includes(column)]).toEqual([true, true])
    expect(table(doc).has(`prop:rows.${row}.rowId`)).toBe(true)
    expect(table(doc).has(`prop:columns.${column}.columnId`)).toBe(true)
    expect(String(words(doc, cell))).toBe("BEN")
    undoChange(doc, stored(undone.record), [], {})
    expect(everything(doc)).toEqual(was)
  })

  it("comes back with the row as it was, but for the change's own words", () => {
    const doc = start()
    doc.transact(() => addLine(doc, "columns", "c2"))
    const record = around(
      doc,
      [() => addLine(doc, "rows", "r2"), () => words(doc, "r2:c2")!.insert(0, "mine")],
      () => {
        write(doc, "r2:c1")()
        table(doc).set("prop:rows.r2.backgroundColor", "red")
      },
      () => removeRow(doc, "r2"),
    )
    undo(doc, record, way)
    expect([String(words(doc, "r2:c1")), String(words(doc, "r2:c2"))]).toEqual(["BEN", ""])
    expect(table(doc).get("prop:rows.r2.backgroundColor")).toBe("red")
  })

  it("does not bring a row back empty for words in a column that somebody else has taken out since", () => {
    const doc = start()
    doc.transact(() => addLine(doc, "columns", "c2"))
    const record = around(doc, [() => addLine(doc, "rows", "r2")], write(doc, "r2:c2"), () => removeRow(doc, "r2"))
    removeColumn(doc, "c2")
    expect(undo(doc, record, way).left).toEqual(kept("table"))
    expect([linesOf(doc, "rows"), linesOf(doc, "columns")]).toEqual([["r1"], ["c1"]])
    // In the note and not seen, as a cell that arrives late for a row already gone (T026).
    expect(String(words(doc, "r2:c2"))).toBe("BEN")
  })

  it("leaves nothing of a row in which nobody else wrote", () => {
    const doc = start()
    const was = everything(doc)
    const colour = () => table(doc).set("prop:rows.r2.backgroundColor", "red")
    const record = around(doc, [() => addLine(doc, "rows", "r2")], colour, () => removeRow(doc, "r2"))
    expect(undo(doc, record, way).left).toEqual([])
    expect(everything(doc)).toEqual(was)
  })

  const text = (doc: Y.Doc) => element(doc, "new").get("text") as Y.Text
  const inShape: [string, (doc: Y.Doc) => void][] = [
    ["the shape", (doc) => erase(doc, "new")],
    ["the words", (doc) => text(doc).delete(0, 3)],
    ["their text", (doc) => element(doc, "new").delete("text")],
    ["their text for another", (doc) => element(doc, "new").set("text", new Y.Text("mine"))],
  ]

  it.each(inShape)("comes back in a shape the change drew, when it took out %s", (_, take) => {
    const doc = start()
    const theirs = () => element(doc, "new").set("text", new Y.Text("BEN"))
    const record = around(doc, [() => addShape(doc, "new")], theirs, () => take(doc))
    const was = everything(doc)
    const undone = undo(doc, record, way)
    expect([undone.exact, undone.left]).toEqual([false, kept("surface")])
    expect(String(text(doc))).toBe("BEN")
    undoChange(doc, stored(undone.record), [], {})
    expect(everything(doc)).toEqual(was)
  })
})

describe("a long text and many cells or shapes in one change", () => {
  const COUNT = 300
  const names = Array.from({ length: COUNT }, (_, i) => `m${i}`)
  const many: [string, (doc: Y.Doc) => void, (doc: Y.Doc) => void][] = [
    [
      "cells",
      (doc) =>
        names.forEach((id) => {
          addLine(doc, "rows", id)
          words(doc, `${id}:c1`)!.insert(0, "word")
        }),
      (doc) => names.forEach((id) => removeRow(doc, id)),
    ],
    [
      "shapes",
      (doc) =>
        names.forEach((id) => {
          addShape(doc, id)
          element(doc, id).set("text", new Y.Text("word"))
        }),
      (doc) => names.forEach((id) => elements(doc).delete(id)),
    ],
  ]

  // The bound is loose, for a busy machine: work that grew as the one times the other took half a minute.
  it.each(many)("is undone in time once somebody else has put the %s back", (_, add, remove) => {
    const doc = start()
    doc.transact(() => add(doc))
    const was = everything(doc)
    const record = change(
      doc,
      () => remove(doc),
      () => words(doc, "r1:c1")!.insert(0, "words ".repeat(3500)),
    )
    doc.transact(() => add(doc), "ben")
    const from = performance.now()
    undoChange(doc, record, [], {})
    expect(performance.now() - from).toBeLessThan(5_000)
    expect(everything(doc)).toEqual(was)
  }, 60_000)
})

describe("one thing among many in a block", () => {
  const two = () => {
    const doc = start()
    doc.transact(() => addLine(doc, "columns", "c2"))
    return doc
  }

  const apart: [string, (doc: Y.Doc) => () => void, (doc: Y.Doc) => void][] = [
    ["a shape, another moved", (doc) => () => element(doc, "kept").set("xywh", "[1,1,9,9]"), (doc) =>
      element(doc, "other").set("xywh", "[2,2,9,9]")],
    ["a shape, its colour set", (doc) => () => element(doc, "kept").set("xywh", "[1,1,9,9]"), (doc) =>
      element(doc, "kept").set("fill", "red")],
    ["a cell, another typed in", (doc) => () => words(doc, "r1:c1")!.insert(3, " mine"), (doc) =>
      words(doc, "r1:c2")!.insert(0, "BEN")],
    ["a row added, a column too", (doc) => () => addLine(doc, "rows", "r2"), (doc) => addLine(doc, "columns", "c3")],
  ]

  it.each(apart)("is put back exactly when somebody else edits beside it: %s", (_, mine, theirs) => {
    const doc = two()
    const expected = two()
    theirs(expected)
    const record = change(doc, mine(doc))
    theirs(doc)
    expect(undoChange(doc, record, [], {}).exact).toBe(true)
    expect(everything(doc)).toEqual(everything(expected))
  })

  it.each(apart)("is put back exactly when somebody else edits beside it meanwhile: %s", (_, mine, theirs) => {
    const doc = two()
    const expected = two()
    theirs(expected)
    const recorder = new ChangeRecorder()
    const listen = (tr: Y.Transaction) => {
      if (tr.origin === "ann") recorder.add(tr)
    }
    doc.on("afterTransaction", listen)
    doc.transact(mine(doc), "ann")
    doc.transact(() => theirs(doc), "ben")
    // A second key of the change, which leaves no trace of itself.
    doc.transact(() => {
      element(doc, "other").set("seen", true)
      element(doc, "other").delete("seen")
    }, "ann")
    const undone = undoChange(doc, stored(recorder.close()), [], {})
    expect([undone.exact, everything(doc)]).toEqual([true, everything(expected)])
  })

  it("goes the careful way when somebody else writes in the very thing", () => {
    const doc = two()
    const record = change(doc, () => element(doc, "kept").set("xywh", "[1,1,9,9]"))
    element(doc, "kept").set("xywh", "[3,3,9,9]")
    const undone = undoChange(doc, record, [], {})
    expect([undone.exact, undone.left]).toEqual([false, [{ block: "surface", what: "setting" }]])
  })

  it("keeps what is stored of one setting small, whatever else the block holds", () => {
    const doc = start()
    doc.transact(() => {
      for (let i = 0; i < 1000; i++) addShape(doc, `s${i}`)
    })
    const record = change(doc, () => element(doc, "kept").set("xywh", "[1,1,9,9]"))
    expect(JSON.stringify(record.before).length).toBeLessThan(600)
  })
})

/** One change each, on whatever the ones before have left. Answers with nothing where it cannot be done. */
const STEPS: Record<string, (doc: Y.Doc, made: () => string) => (() => void) | (() => void)[] | null> = {
  row: (doc, made) => () => addLine(doc, "rows", made()),
  column: (doc, made) => () => addLine(doc, "columns", made()),
  typed: (doc) => () => {
    const cell = words(doc, `${linesOf(doc, "rows").at(-1)}:${linesOf(doc, "columns").at(-1)}`)!
    cell.insert(cell.length, "x")
  },
  coloured: (doc) => () => table(doc).set(`prop:rows.${linesOf(doc, "rows").at(-1)}.backgroundColor`, "red"),
  unrow: (doc) => (linesOf(doc, "rows").length > 1 ? () => removeRow(doc, linesOf(doc, "rows").at(-1)!) : null),
  shape: (doc, made) => () => addShape(doc, made()),
  drawn: (doc, made) => {
    const id = made()
    return [() => addShape(doc, id, "[5,5,0,0]"), () => element(doc, id).set("xywh", "[5,5,20,10]")]
  },
  erased: (doc) => (newest(doc).startsWith("n") ? () => erase(doc, newest(doc)) : null),
  connected: (doc, made) => () => connect(doc, made(), "kept", newest(doc)),
  grouped: (doc, made) => () => group(doc, made(), [newest(doc), "other"]),
  moved: (doc) => () => element(doc, newest(doc)).set("xywh", "[7,7,9,9]"),
  framed: (doc, made) => () => frame(doc, made(), [newest(doc)]),
  node: (doc) => {
    const id = newest(doc)
    return members(doc, "mind").has(id) ? null : () => members(doc, "mind").set(id, { index: "b", parent: "kept" })
  },
}

/** The shape added last, or one that was there. */
const newest = (doc: Y.Doc): string =>
  [...elements(doc).entries()].filter(([, one]) => one.get("type") === "shape").at(-1)![0]

function sequences(length: number): string[][] {
  let last: string[][] = [[]]
  const all: string[][] = []
  for (let i = 0; i < length; i++) {
    last = last.flatMap((before) => Object.keys(STEPS).map((step) => [...before, step]))
    for (const one of last) all.push(one)
  }
  return all
}

/** Undoes every change, last first, redoes them and undoes them again, comparing the note after each. */
function inOrder(names: string[]): void {
  const doc = start()
  let ids = 0
  const made = () => `n${++ids}`
  const states = [everything(doc)]
  const records: ChangeRecord[] = []
  for (const name of names) {
    const work = STEPS[name](doc, made)
    if (!work) return
    records.push(change(doc, ...[work].flat()))
    states.push(everything(doc))
  }
  const log = [...records]
  const back = (record: ChangeRecord, want: unknown): ChangeRecord => {
    const undone = undoChange(doc, record, log.slice(log.indexOf(record) + 1), {})
    expect([undone.left, everything(doc)]).toEqual([[], want])
    log.push(stored(undone.record))
    return log.at(-1)!
  }
  const undos = [...records].reverse().map((record, i) => back(record, states[records.length - 1 - i]))
  const redos = [...undos].reverse().map((record, i) => back(record, states[i + 1]))
  for (let i = redos.length - 1; i >= 0; i--) back(redos[i], states[i])
}

describe("undoing in order, last first", () => {
  const run = (names: string[]) => {
    try {
      inOrder(names)
    } catch (error) {
      throw new Error(`${names.join(", ")}: ${(error as Error).message}`, { cause: error })
    }
  }

  it(
    `is exact after every sequence of up to ${Math.max(LENGTH, 3)} changes to a table and a canvas`,
    () => sequences(Math.max(LENGTH, 3)).forEach(run),
    3_600_000,
  )
})

const lastCell = (doc: Y.Doc): string => `${linesOf(doc, "rows").at(-1)}:${linesOf(doc, "columns").at(-1)}`
const textIn = (doc: Y.Doc, id: string) => element(doc, id).get("text") as Y.Text | undefined

/** What somebody else writes in the middle of a change. */
const WRITES: Record<string, (doc: Y.Doc) => void> = {
  "in the last cell": (doc) => words(doc, lastCell(doc))!.insert(0, "b"),
  "in a column of theirs": (doc) => {
    addLine(doc, "columns", "bens")
    words(doc, lastCell(doc))!.insert(0, "b")
  },
  "in the last shape": (doc) => {
    if (!textIn(doc, newest(doc))) element(doc, newest(doc)).set("text", new Y.Text())
    textIn(doc, newest(doc))!.insert(0, "b")
  },
}

/** How a change then takes that out again. */
const TAKES: Record<string, (doc: Y.Doc) => void> = {
  "the row": (doc) => removeRow(doc, linesOf(doc, "rows").at(-1)!),
  "the column": (doc) => removeColumn(doc, linesOf(doc, "columns").at(-1)!),
  "the row and the column": (doc) => {
    const [row, column] = lastCell(doc).split(":")
    removeRow(doc, row)
    removeColumn(doc, column)
  },
  "the words in the cell": (doc) => words(doc, lastCell(doc))?.delete(0, words(doc, lastCell(doc))!.length),
  "the cell's text": (doc) => table(doc).set(`prop:cells.${lastCell(doc)}.text`, new Y.Text("a")),
  "the shape": (doc) => erase(doc, newest(doc)),
  "the words in the shape": (doc) => textIn(doc, newest(doc))?.delete(0, textIn(doc, newest(doc))!.length),
  "the shape's text": (doc) => element(doc, newest(doc)).delete("text"),
}

describe("somebody else writing in the middle of a change to a table or a canvas", () => {
  const letters = (doc: Y.Doc) => [seen(doc, "b"), inShapes(doc, "b")]

  /** Answers whether it could be done. */
  function middle(before: string[], write: string, takes: string[], way: (typeof ways)[number]): boolean {
    const doc = start()
    let ids = 0
    const recorder = new ChangeRecorder()
    const listen = (tr: Y.Transaction) => {
      if (tr.origin === "ann") recorder.add(tr)
    }
    doc.on("afterTransaction", listen)
    for (const name of before) {
      const work = STEPS[name](doc, () => `n${++ids}`)
      if (!work) return false
      for (const part of [work].flat()) doc.transact(part, "ann")
    }
    doc.transact(() => WRITES[write](doc), "ben")
    const there = idsOn(doc)
    const want = letters(doc)
    for (const take of takes) {
      const cell = lastCell(doc)
      if (cell.includes("undefined") || shapes(doc).length < 2) return false
      doc.transact(() => TAKES[take](doc), "ann")
    }
    doc.off("afterTransaction", listen)
    const was = everything(doc)
    const undone = undo(doc, stored(recorder.close()), way)
    expect(letters(doc), "somebody else's words went from view").toEqual(want)
    expect([namesNothing(doc, there), misshapen(doc), findBreaks(doc)]).toEqual([[], [], []])
    undoChange(doc, stored(undone.record), [], {})
    expect(everything(doc), "undoing the undo").toEqual(was)
    return true
  }

  it(
    "keeps their words, whatever the change did before and whatever it then took out",
    () => {
      const takes = Object.keys(TAKES).flatMap((one) => [[one], ...Object.keys(TAKES).map((other) => [one, other])])
      const all = sequences(Math.max(LENGTH - 1, 1)).filter((names) => names.length < 3)
      const tried = [[], ...all].flatMap((before) =>
        Object.keys(WRITES).flatMap((write) => takes.flatMap((take) => ways.map((way) => ({ before, write, take, way })))),
      )
      const done: string[] = []
      const failed = tried.flatMap(({ before, write, take, way }) => {
        const said = `${[...before, `(${write})`, ...take].join(", ")} by ${way}`
        try {
          if (middle(before, write, take, way)) done.push(said)
          return []
        } catch (error) {
          return [`${said}: ${(error as Error).message}`]
        }
      })
      expect(failed).toEqual([])
      expect(done.length).toBeGreaterThan(tried.length / 3)
    },
    3_600_000,
  )
})

type Act = (doc: Y.Doc, rng: Random, letter: string) => void

const shapes = (doc: Y.Doc): string[] =>
  [...elements(doc).entries()].flatMap(([id, one]) => (one.get("type") === "shape" ? [id] : []))
const cells = (doc: Y.Doc): string[] =>
  [...table(doc).keys()].flatMap((key) => /^prop:cells\.(.+)\.text$/.exec(key)?.[1] ?? [])

let added = 0
const fresh = (): string => `z${++added}`

const ACTS = {
  row: (doc) => addLine(doc, "rows", fresh()),
  column: (doc) => addLine(doc, "columns", fresh()),
  type: (doc, rng, letter) => {
    if (!cells(doc).length) return
    const cell = words(doc, rng.pick(cells(doc)))!
    cell.insert(rng.below(cell.length + 1), letter)
  },
  colour: (doc, rng) => table(doc).set(`prop:rows.${rng.pick(linesOf(doc, "rows"))}.backgroundColor`, "red"),
  unrow: (doc, rng) => {
    if (linesOf(doc, "rows").length > 1) removeRow(doc, rng.pick(linesOf(doc, "rows")))
  },
  shape: (doc) => addShape(doc, fresh()),
  draw: (doc) => addShape(doc, fresh(), "[5,5,0,0]"),
  write: (doc, rng, letter) => {
    const shape = element(doc, rng.pick(shapes(doc)))
    if (!shape.has("text")) shape.set("text", new Y.Text())
    ;(shape.get("text") as Y.Text).insert(0, letter)
  },
  paint: (doc, rng) => {
    const shape = element(doc, rng.pick(shapes(doc)))
    if (shape.has("fill")) shape.delete("fill")
    else shape.set("fill", "red")
  },
  erase: (doc, rng) => {
    if (shapes(doc).length > 1) erase(doc, rng.pick(shapes(doc)))
  },
  ungroup: (doc, rng) => {
    const groups = [...elements(doc).entries()].flatMap(([id, one]) => (one.get("type") === "group" ? [id] : []))
    if (groups.length) erase(doc, rng.pick(groups))
  },
  connect: (doc, rng) => connect(doc, fresh(), rng.pick(shapes(doc)), rng.pick(shapes(doc))),
  group: (doc, rng) => group(doc, fresh(), [rng.pick(shapes(doc))]),
  move: (doc, rng) => element(doc, rng.pick(shapes(doc))).set("xywh", `[${rng.below(9)},0,9,9]`),
  frame: (doc, rng) => frame(doc, fresh(), [rng.pick(shapes(doc))]),
  node: (doc, rng) => {
    const under = members(doc, "mind").size ? rng.pick([...members(doc, "mind").keys()]) : undefined
    const free = shapes(doc).filter((id) => !members(doc, "mind").has(id))
    if (free.length) members(doc, "mind").set(rng.pick(free), { index: "b", parent: under })
  },
} satisfies Record<string, Act>

/** What one person mostly does in a round, and what hangs on it, which is mostly the others'. */
const ADDS: Act[] = [ACTS.unrow, ACTS.row, ACTS.column, ACTS.shape, ACTS.row, ACTS.draw, ACTS.node, ACTS.connect, ACTS.type, ACTS.draw, ACTS.write, ACTS.paint, ACTS.erase]
const HANGS: Act[] = [ACTS.type, ACTS.type, ACTS.row, ACTS.column, ACTS.connect, ACTS.group, ACTS.node, ACTS.frame, ACTS.write, ACTS.paint, ACTS.erase, ACTS.ungroup]
const ANY: Act[] = Object.values(ACTS)

const inShapes = (doc: Y.Doc, letter: string): number =>
  shapes(doc).flatMap((id) => [...String(element(doc, id).get("text") ?? "")].filter((char) => char === letter)).length

/** What the editor cannot show: a thing of no type, which stops the whole canvas, and a shape of no size. */
const misshapen = (doc: Y.Doc): string[] =>
  [...elements(doc).entries()].flatMap(([id, one]) =>
    !one.get("type") || String(one.get("xywh")).endsWith(",0,0]") ? [id] : [],
  )

/** How many times `letter` can be seen: in a cell whose row and column are both there. */
function seen(doc: Y.Doc, letter: string): number {
  const [rows, columns] = [linesOf(doc, "rows"), linesOf(doc, "columns")]
  const shown = cells(doc).filter((cell) => {
    const [row, column] = cell.split(":")
    return rows.includes(row) && columns.includes(column)
  })
  return shown.flatMap((cell) => [...String(words(doc, cell))].filter((char) => char === letter)).length
}

const idsOn = (doc: Y.Doc): Set<unknown> => new Set([...elements(doc).keys(), ...blocksIn(doc).keys()])

/** Every place where the canvas names something of `once` that is not there. */
function namesNothing(doc: Y.Doc, once: Set<unknown>): string[] {
  const now = idsOn(doc)
  const there = (id: unknown) => now.has(id) || !once.has(id)
  return [...elements(doc).entries()].flatMap(([id, one]) => {
    const ends = ["source", "target"].map((end) => (one.get(end) as { id?: string } | undefined)?.id)
    const listed = one.get("children") as Y.Map<{ parent?: string }> | undefined
    const parents = [...(listed?.values() ?? [])].map((detail) => detail.parent)
    const missing = [...ends, ...(listed?.keys() ?? [])].filter((name) => !there(name))
    const orphans = parents.filter((parent) => parent && once.has(parent) && (!now.has(parent) || !listed!.has(parent)))
    return [...missing, ...orphans].map((name) => `${id} names ${String(name)}`)
  })
}

/**
 * One person's change, others' work during or after it, the undo, and the undo of that. What the others typed
 * stays in view, nothing comes to name what is gone, and undoing the undo gives back what was there.
 */
function randomRound(seed: number): void {
  const rng = random(seed)
  added = 0
  const doc = start()
  const act = (origin: string, among: Act[]) => {
    const one = rng.pick(among)
    doc.transact(() => (shapes(doc).length ? one : ACTS.shape)(doc, rng, origin[0]), origin)
  }
  for (let i = rng.below(3); i > 0; i--) act("setup", ANY)
  doc.transact(() => misshapen(doc).forEach((id) => element(doc, id).set("xywh", "[5,5,20,10]")), "setup")
  const recorder = new ChangeRecorder()
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === "ann") recorder.add(tr)
  }
  const meanwhile = rng.chance(0.4)
  // Others' words that the change itself takes out, which its undo is to bring back.
  const taken = { seen: 0, inShapes: 0 }
  doc.on("afterTransaction", listen)
  for (let i = 1 + rng.below(4); i > 0; i--) {
    const had = [seen(doc, "b"), inShapes(doc, "b")]
    act("ann", ADDS)
    taken.seen += had[0] - seen(doc, "b")
    taken.inShapes += had[1] - inShapes(doc, "b")
    // The drag ends before anything else is done, by anybody.
    doc.transact(() => misshapen(doc).forEach((id) => element(doc, id).set("xywh", "[5,5,20,10]")), "ann")
    if (meanwhile && rng.chance(0.5)) act("ben", HANGS)
  }
  doc.off("afterTransaction", listen)
  const record = stored(recorder.close())
  for (let i = rng.below(5); i > 0; i--) act("ben", HANGS)
  const was = everything(doc)
  const [shown, written, there] = [seen(doc, "b"), inShapes(doc, "b"), idsOn(doc)]
  const undone = undo(doc, record, rng.chance(0.2) ? "the careful way" : "putting back")
  expect(findBreaks(doc)).toEqual([])
  expect(seen(doc, "b"), "somebody else's words went from view").toBeGreaterThanOrEqual(shown + taken.seen)
  expect(inShapes(doc, "b"), "somebody else's words went from a shape").toBeGreaterThanOrEqual(written + taken.inShapes)
  expect(namesNothing(doc, there)).toEqual([])
  expect(misshapen(doc)).toEqual([])
  undoChange(doc, stored(undone.record), [], {})
  expect(everything(doc), "undoing the undo").toEqual(was)
}

describe("tables and the canvas with others in them", () => {
  it(
    `keeps what others hang on a change, over ${ROUNDS} random rounds`,
    () => {
      const seeds = SEED ? [Number(SEED)] : Array.from({ length: ROUNDS }, (_, i) => 93e6 + i)
      for (const seed of seeds) {
        try {
          randomRound(seed)
        } catch (error) {
          throw new Error(`failed with HUNDREDFOLD_NOTES_UNDO_SEED=${seed}: ${(error as Error).message}`, {
            cause: error,
          })
        }
      }
    },
    3_600_000,
  )
})
