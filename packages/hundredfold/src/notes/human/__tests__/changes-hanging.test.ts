/**
 * Tables and the canvas keep many things in one block. An undo is judged by what the change altered and nothing
 * else, and a thing it added goes only if nothing of anybody else's hangs on it.
 *
 * HUNDREDFOLD_NOTES_UNDO_SEQUENCES sets how long the sequences are that are all tried (4 for the long run).
 */
import * as Y from "yjs"
import { describe, expect, it } from "vitest"
import { ChangeRecorder, findBreaks, undoChange, type ChangeRecord, type Undone } from "../changes.js"

const LENGTH = Number(process.env.HUNDREDFOLD_NOTES_UNDO_SEQUENCES ?? 2)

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

const addShape = (doc: Y.Doc, id: string) => elements(doc).set(id, map({ type: "shape", xywh: "[0,0,9,9]" }))
const connect = (doc: Y.Doc, id: string, from: string, to: string) =>
  elements(doc).set(id, map({ type: "connector", source: { id: from }, target: { id: to } }))
const group = (doc: Y.Doc, id: string, ids: string[]) =>
  elements(doc).set(id, map({ type: "group", children: map(Object.fromEntries(ids.map((one) => [one, true]))) }))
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
const STEPS: Record<string, (doc: Y.Doc, made: () => string) => (() => void) | null> = {
  row: (doc, made) => () => addLine(doc, "rows", made()),
  column: (doc, made) => () => addLine(doc, "columns", made()),
  typed: (doc) => () => {
    const cell = words(doc, `${linesOf(doc, "rows").at(-1)}:${linesOf(doc, "columns").at(-1)}`)!
    cell.insert(cell.length, "x")
  },
  coloured: (doc) => () => table(doc).set(`prop:rows.${linesOf(doc, "rows").at(-1)}.backgroundColor`, "red"),
  unrow: (doc) => (linesOf(doc, "rows").length > 1 ? () => removeRow(doc, linesOf(doc, "rows").at(-1)!) : null),
  shape: (doc, made) => () => addShape(doc, made()),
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
    records.push(change(doc, work))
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
