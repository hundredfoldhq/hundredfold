/**
 * The editor's own shapes of a copy, each run as its commands run it (`@blocksuite` 0.22.4) on the real store,
 * in one update marked as one action.
 */
import fs from "node:fs"
import { beforeAll, describe, expect, it } from "vitest"
import { ChangeRecorder, undoChange, type ChangeRecord, type Left } from "../changes.js"
import { loadBlockSuite, type BlockSuite, type Model, type Store } from "./blocksuite.js"
import type { Op } from "./note-model.js"
import { asOne, closeWorld, flush, openWorld, read, receive, recording, run, type Person, type World } from "./note-world.js"

let library: BlockSuite

beforeAll(async () => {
  library = await loadBlockSuite()
})

const block = (store: Store, id: string): Model => store.getBlock(id)!.model
const above = (store: Store, id: string): Model => store.getParent(block(store, id)) as Model
const at = (store: Store, id: string): number => above(store, id).children.indexOf(block(store, id))

const add = (id: string, text: string, index = 0, flavour = "affine:paragraph", parent = "note"): Op => ({
  kind: "add",
  id,
  parent,
  index,
  flavour,
  text,
})

/** Sets up what an `add` cannot say, before anybody opens the note. */
type Prepare = Record<string, object>

interface Stage {
  world: World
  agent: Person
  ben: Person
}

function on(seed: Op[], prepare: Prepare, work: (stage: Stage) => void): void {
  const world = openWorld(library, seed)
  const [agent, ben] = world.people
  try {
    asOne(world, agent, () => {
      for (const [id, props] of Object.entries(prepare)) agent.store.updateBlock(block(agent.store, id), props)
    })
    receive(world, ben)
    work({ world, agent, ben })
  } finally {
    closeWorld(world)
  }
}

/** One action of the editor, recorded, sent marked as such unless `claim` says otherwise. */
function act(world: World, person: Person, work: (store: Store) => void, claim = true): ChangeRecord {
  receive(world, person)
  person.offline = true
  asOne(world, person, () => work(person.store))
  return recording(world, person, () => flush(world, person, false, claim))
}

const texts = (world: World): Record<string, string> =>
  Object.fromEntries(
    [...read(world.server).blocks].flatMap(([id, { text }]) => (text ? [[id, text.map((c) => c.c).join("")]] : [])),
  )

interface Shape {
  does: string
  seed: Op[]
  prepare?: Prepare
  action: (store: Store) => void
  /** Where the copy of older text is once the action is done. */
  copy: { id: string; at: number; length: number }
  /** By block, the text after undoing when somebody has deleted the copy, and when no copy was known. */
  followed: Record<string, string>
  missed: Record<string, string>
}

/** `splitParagraphCommand` and `splitListCommand`: the text is cut in two and a block added for the second. */
function enter(store: Store, id: string, index: number, selected: number, where?: number): void {
  const model = block(store, id)
  const parent = above(store, id)
  const place = where ?? at(store, id) + 1
  const right = model.text!.split(index, selected)
  store.addBlock(model.flavour, { id: "n", text: right, type: model.props.type }, parent, place)
}

/** The list shortcut: the typed prefix goes, a list item is added with the rest, and the paragraph goes. */
function listShortcut(store: Store, id: string, prefix: string): void {
  const model = block(store, id)
  const parent = above(store, id)
  const index = at(store, id)
  model.text!.insert(" ", prefix.length)
  model.text!.delete(0, prefix.length + 1)
  store.addBlock("affine:list", { id: "n", type: "numbered", text: model.text!.clone() }, parent, index)
  store.deleteBlock(model, { deleteChildren: false })
}

/** The heading shortcut on a list item: the other way round, the old block goes first. */
function headingShortcut(store: Store, id: string, prefix: string, made?: "h2"): void {
  const model = block(store, id)
  const parent = above(store, id)
  const index = at(store, id)
  model.text!.insert(" ", prefix.length)
  model.text!.delete(0, prefix.length + 1)
  const text = model.text!.clone()
  const children = [...model.children]
  store.deleteBlock(model, { deleteChildren: false })
  const type = made ?? (prefix === ">" ? "quote" : (`h${prefix.length}` as "h1"))
  store.addBlock("affine:paragraph", { id: "n", type, text, children }, parent, index)
}

/** The code block shortcut: a code block, then a paragraph with what followed the prefix. */
function codeShortcut(store: Store, id: string, prefix: string): void {
  const model = block(store, id)
  const parent = above(store, id)
  const index = at(store, id)
  model.text!.insert(" ", prefix.length)
  store.addBlock("affine:code", { id: "code", language: prefix.slice(3) }, parent, index)
  const text = model.text!.clone()
  store.addBlock("affine:paragraph", { id: "n", text }, parent, index + 1)
  text.delete(0, prefix.length + 1)
  store.deleteBlock(model, { bringChildrenTo: parent })
}

/**
 * The paste middleware: the first line replaces what followed the cursor, and `after`, which is that text or,
 * over a selection, what followed the selection, ends the last block pasted.
 */
function pasteBlocks(store: Store, id: string, cursor: number, lines: [string, string, string], after: string): void {
  const model = block(store, id)
  const parent = above(store, id)
  const index = at(store, id)
  model.text!.applyDelta([{ retain: cursor }, { delete: model.text!.length - cursor }, { insert: lines[0] }])
  store.addBlock("affine:paragraph", { id: "m", text: library.text(lines[1]) }, parent, index + 1)
  store.addBlock("affine:paragraph", { id: "n", text: library.text(lines[2] + after) }, parent, index + 2)
}

/** A place in the text of a block. */
type Point = [block: string, index: number]

/** `deleteTextCommand` over a selection between two blocks, or typing `typed` over it. */
function deleteSelection(store: Store, [first, from]: Point, [last, to]: Point, typed = ""): void {
  const [start, end] = [block(store, first), block(store, last)]
  const between = above(store, first).children
  const selected = between.slice(between.indexOf(start) + 1, between.indexOf(end) + 1)
  start.text!.delete(from, start.text!.length - from)
  if (typed) start.text!.insert(typed, from)
  end.text!.delete(0, to)
  start.text!.join(end.text!)
  for (const model of selected) store.deleteBlock(model, { bringChildrenTo: start })
}

/** Backspace at the start of a block, which joins it to the block before it as the note is read. */
function backspace(store: Store, id: string, into: string): void {
  const model = block(store, id)
  block(store, into).text!.join(model.text!)
  store.deleteBlock(model, { bringChildrenTo: above(store, id) })
}

const SHAPES: Shape[] = [
  {
    does: "Enter in a paragraph",
    seed: [add("a", "one two")],
    action: (store) => enter(store, "a", 4, 0),
    copy: { id: "n", at: 0, length: 3 },
    followed: { a: "one " },
    missed: { a: "one two" },
  },
  {
    does: "Enter with text selected",
    seed: [add("a", "one two three")],
    action: (store) => enter(store, "a", 4, 4),
    copy: { id: "n", at: 0, length: 5 },
    followed: { a: "one two " },
    missed: { a: "one two three" },
  },
  {
    does: "Enter in a collapsed heading",
    seed: [add("h", "Title more"), add("u", "under", 1), add("next", "Next", 2)],
    prepare: { h: { type: "h2", collapsed: true }, next: { type: "h2" } },
    action: (store) => enter(store, "h", 5, 0, 2),
    copy: { id: "n", at: 0, length: 5 },
    followed: { h: "Title", u: "under", next: "Next" },
    missed: { h: "Title more", u: "under", next: "Next" },
  },
  {
    does: "a paste of several blocks at the cursor",
    seed: [add("a", "Hello world")],
    action: (store) => pasteBlocks(store, "a", 6, ["one", "two", "three "], "world"),
    copy: { id: "n", at: 6, length: 5 },
    followed: { a: "Hello " },
    missed: { a: "Hello world" },
  },
  {
    does: "a selection over two blocks deleted",
    seed: [add("a", "one two"), add("b", "three four", 1)],
    action: (store) => deleteSelection(store, ["a", 4], ["b", 6]),
    copy: { id: "a", at: 4, length: 4 },
    followed: { a: "one two", b: "three " },
    missed: { a: "one two", b: "three four" },
  },
  {
    does: "Backspace into the last block inside the one before",
    seed: [add("a", "top"), add("a1", "inner ", 0, "affine:paragraph", "a"), add("b", "tail", 1)],
    action: (store) => backspace(store, "b", "a1"),
    copy: { id: "a1", at: 6, length: 4 },
    followed: { a: "top", a1: "inner ", b: "" },
    missed: { a: "top", a1: "inner ", b: "tail" },
  },
  {
    does: "a list shortcut typed at the start of a paragraph",
    seed: [add("a", "1.rest")],
    action: (store) => listShortcut(store, "a", "1."),
    copy: { id: "n", at: 0, length: 4 },
    followed: { a: "1." },
    missed: { a: "1.rest" },
  },
  {
    does: "a heading shortcut typed at the start of a list item",
    seed: [add("a", "##rest", 0, "affine:list")],
    action: (store) => headingShortcut(store, "a", "##"),
    copy: { id: "n", at: 0, length: 4 },
    followed: { a: "##" },
    missed: { a: "##rest" },
  },
  {
    does: "a quote shortcut typed at the start of a list item with one under it",
    seed: [add("a", ">rest", 0, "affine:list"), add("a1", "under", 0, "affine:list", "a")],
    action: (store) => headingShortcut(store, "a", ">"),
    copy: { id: "n", at: 0, length: 4 },
    followed: { a: ">", a1: "under" },
    missed: { a: ">rest", a1: "under" },
  },
  {
    does: "a code block shortcut with text after it",
    seed: [add("a", "```tsconst x")],
    action: (store) => codeShortcut(store, "a", "```ts"),
    copy: { id: "n", at: 0, length: 7 },
    followed: { a: "```ts" },
    missed: { a: "```tsconst x" },
  },
]

const erase = (copy: Shape["copy"]) => (store: Store) => block(store, copy.id).text!.delete(copy.at, copy.length)

/** The action is done, `then` somebody may delete the copy, and the action is undone. */
function undone(shape: Shape, { claim = true, then = false }) {
  let result = {} as { texts: Record<string, string>; left: Left[] }
  on(shape.seed, shape.prepare ?? {}, ({ world, agent, ben }) => {
    const record = act(world, agent, shape.action, claim)
    const later = then ? [act(world, ben, erase(shape.copy))] : []
    const { left } = undoChange(world.server, record, later, {})
    result = { texts: texts(world), left }
  })
  return result
}

const before = (shape: Shape) => {
  let result = {} as Record<string, string>
  on(shape.seed, shape.prepare ?? {}, ({ world }) => void (result = texts(world)))
  return result
}

describe("the editor's shapes", () => {
  it("are those of the editor version the store is from: check them all again when it moves", () => {
    const store = new URL("../../../../node_modules/@blocksuite/store/package.json", import.meta.url)
    expect(JSON.parse(fs.readFileSync(store, "utf8")).version).toBe("0.22.4")
  })

  it.each(SHAPES)("$does: undo gives back what was there", (shape) => {
    expect(undone(shape, {})).toEqual({ texts: before(shape), left: [] })
  })

  it.each(SHAPES)("$does: what others delete from the copy stays deleted", (shape) => {
    expect(undone(shape, { then: true }).texts).toMatchObject(shape.followed)
  })

  it.each(SHAPES)("$does: without the mark no copy is taken, and nothing is lost", (shape) => {
    expect(undone(shape, { claim: false }).texts).toEqual(before(shape))
    expect(undone(shape, { claim: false, then: true }).texts).toMatchObject(shape.missed)
  })

  const over: Shape = {
    does: "typing over a selection",
    seed: [add("a", "one two"), add("b", "three four", 1)],
    action: (store) => deleteSelection(store, ["a", 4], ["b", 6], "X"),
    copy: { id: "a", at: 5, length: 4 },
    followed: {},
    missed: {},
  }

  it("takes no copy where typed text stands before what was joined on, and says what may be back", () => {
    expect(undone(over, {})).toEqual({ texts: before(over), left: [] })
    const { texts: got, left } = undone(over, { then: true })
    expect(got).toEqual({ a: "one two", b: "three four" })
    expect(left).toContainEqual({ block: "b", what: "back" })
  })

  it("takes no copy where two removed blocks could be what was joined on", () => {
    const two: Shape = {
      ...over,
      seed: [add("a", "one two"), add("m", "four", 1), add("b", "three four", 2)],
      action: (store) => deleteSelection(store, ["a", 4], ["b", 6]),
      copy: { id: "a", at: 4, length: 4 },
    }
    expect(undone(two, {})).toEqual({ texts: before(two), left: [] })
    expect(undone(two, { then: true }).texts).toEqual({ a: "one two", m: "four", b: "three four" })
  })

  const listItem = (prefix: string, made?: "h2"): Shape => ({
    does: `"${prefix}" typed on a list item`,
    seed: [add("a", `${prefix}rest`, 0, "affine:list")],
    action: (store) => headingShortcut(store, "a", prefix, made),
    copy: { id: "n", at: 0, length: 4 },
    followed: { a: prefix },
    missed: { a: `${prefix}rest` },
  })

  it.each([1, 2, 3, 4, 5, 6])("follows a list item into a heading of level %i", (level) => {
    const shape = listItem("#".repeat(level))
    expect(undone(shape, { then: true }).texts).toMatchObject(shape.followed)
  })

  it("takes no copy where the heading made is not the one the typed signs ask for", () => {
    const shape = listItem("#", "h2")
    expect(undone(shape, { then: true }).texts).toMatchObject(shape.missed)
  })

  it.each([
    { halves: [true, true], replaced: [["a", "n"]] },
    { halves: [true, false], replaced: [] },
    { halves: [false, true], replaced: [] },
    { halves: [false, false], replaced: [] },
  ])("takes a change of kind sent in two updates only with both marked: $halves", ({ halves, replaced }) => {
    on([add("a", "text")], {}, ({ world, agent }) => {
      agent.offline = true
      run(world, agent, { kind: "turn", id: "a", newId: "n" }, true)
      const recorder = new ChangeRecorder()
      world.server.on("afterTransaction", (tr) => recorder.add(tr, { oneAction: world.marked }))
      agent.held.forEach((update, i) => {
        if (halves[i]) world.actions.add(update)
      })
      flush(world, agent)
      expect(recorder.record().replaced).toEqual(replaced)
    })
  })
})

describe("a mark on an update that holds more than one action", () => {
  // What it can cost somebody else, as `changes.ts` states: the added block is deleted, and in the same update
  // another block's words are joined on where the added ones would have gone, spelling what they spelt.
  it.each([
    { sent: "marked", claim: true, after: "top " },
    { sent: "unmarked", claim: false, after: "top ok" },
  ])("can take words moved onto a copy's place, and the undo can be undone: $sent", ({ claim, after }) => {
    on([add("a", "top "), add("m", "mid", 1), add("c", "ok", 2)], {}, ({ world, agent, ben }) => {
      const added = written(world, agent, [add("n", "ok", 1)], false)
      const both = act(
        world,
        ben,
        (store) => {
          store.deleteBlock(block(store, "n"))
          block(store, "a").text!.join(block(store, "c").text!)
          store.deleteBlock(block(store, "c"))
        },
        claim,
      )
      const undone = undoChange(world.server, added, [both], {})
      expect(texts(world)).toEqual({ a: after, m: "mid" })
      undoChange(world.server, undone.record, [], {})
      expect(texts(world).a).toBe("top ok")
    })
  })
})

describe("a text replaced by code", () => {
  const seed = [add("a", "old words"), add("z", "end", 1)]
  const out: Op[] = [{ kind: "extract", id: "a", newId: "x" }]

  it.each([
    { sent: "as one action", merged: false },
    { sent: "unmarked", merged: true },
  ])("keeps the old words where the change put them once their block is deleted, sent $sent", ({ merged }) => {
    on(seed, {}, ({ world, agent, ben }) => {
      const record = written(world, agent, out, merged)
      const later = [written(world, ben, [{ kind: "delete", id: "a" }], false)]
      const { left } = undoChange(world.server, record, later, {})
      expect(texts(world)).toEqual({ x: "old words", z: "end" })
      expect(left).toEqual([
        { block: "x", what: "kept" },
        { block: "a", what: "gone" },
      ])
    })
  })

  const replaced: Op = { kind: "replace", id: "a", text: "xyz" }

  it("puts the old words back when the change's copy of them has been joined into their place", () => {
    on(seed, {}, ({ world, agent, ben }) => {
      const record = written(world, agent, out, false)
      const later = [written(world, ben, [{ kind: "join", id: "x" }], false)]
      undoChange(world.server, record, later, {})
      expect(texts(world)).toEqual({ a: "old words", z: "end" })
    })
  })

  it("keeps words that somebody else has written the same as the change's", () => {
    on(seed, {}, ({ world, agent, ben }) => {
      const record = written(world, agent, [replaced], false)
      const later = [written(world, ben, [replaced], false)]
      undoChange(world.server, record, later, {})
      expect(texts(world).a).toContain("xyz")
      expect(texts(world).a).toContain("old words")
    })
  })

  it("keeps words written into a replaced text whose old block is deleted, with the old words in front", () => {
    on([add("a", "old words"), add("b", "notes ", 1)], {}, ({ world, agent, ben }) => {
      const moved: Op[] = [
        { kind: "replace", id: "b", text: "new " },
        { kind: "drag", id: "a", at: 0, length: 4, to: "b", index: 4 },
      ]
      const record = written(world, agent, moved, true)
      const later = [written(world, ben, [{ kind: "delete", id: "a" }], false)]
      undoChange(world.server, record, later, {})
      expect(texts(world)).toEqual({ b: "notes new old " })
    })
  })

  it.each([
    { does: "moves a block's words to a new one", work: out },
    {
      does: "turns a block into a list item and replaces its text",
      work: [
        { kind: "turn", id: "a", newId: "n" },
        { kind: "replace", id: "n", text: "xyz" },
      ] satisfies Op[],
    },
    {
      does: "turns a block twice, replacing its text each time",
      work: [
        { kind: "turn", id: "a", newId: "n" },
        { kind: "replace", id: "n", text: "xyz" },
        { kind: "turn", id: "n", newId: "m" },
        { kind: "replace", id: "m", text: "uvw" },
      ] satisfies Op[],
    },
    {
      does: "splits a block and replaces the new one's text with some of the same letters",
      work: [
        { kind: "split", id: "a", at: 4, newId: "n" },
        { kind: "replace", id: "n", text: "row" },
      ] satisfies Op[],
    },
    {
      does: "joins two blocks and replaces the text",
      work: [
        { kind: "join", id: "z" },
        { kind: "replace", id: "a", text: "xyz" },
      ] satisfies Op[],
    },
  ])("undoes exactly a change that $does", ({ work }) => {
    on(seed, {}, ({ world, agent }) => {
      const record = written(world, agent, work, false)
      expect(undoChange(world.server, record, [], {}).left).toEqual([])
      expect(texts(world)).toEqual({ a: "old words", z: "end" })
    })
  })
})

describe("words of the change's own that may be what is left of lost ones", () => {
  const seed = [add("a", "Plan for the party"), add("b", "Notes: ", 1)]
  /** A sentence typed into one block and Enter pressed in it, after words are erased in another. */
  const work: Op[] = [
    { kind: "erase", id: "a", at: 4, length: 14 },
    { kind: "type", id: "b", at: 7, text: "call the bank then book a room" },
    { kind: "split", id: "b", at: 20, newId: "n" },
  ]
  const deleted = (stage: Stage, record: ChangeRecord) => {
    const later = [written(stage.world, stage.ben, [{ kind: "delete", id: "a" }], false)]
    undoChange(stage.world.server, record, later, {})
    return texts(stage.world)
  }

  it("go with the change when its actions are apart from the one that erased", () => {
    on(seed, {}, (stage) => {
      expect(deleted(stage, written(stage.world, stage.agent, work, false))).toEqual({ b: "Notes: " })
    })
  })

  it("stay whole, each once, when nothing says what the actions were", () => {
    on(seed, {}, (stage) => {
      const record = written(stage.world, stage.agent, work, true)
      expect(deleted(stage, record)).toEqual({ b: "Notes: call the bank", n: " then book a room" })
    })
  })

  // The block the change joined away comes back without what was typed in it, which stays where it went.
  it("are kept once when typed into a block that was then joined to another", () => {
    on([add("x", "lost words"), add("a", "one", 1), add("b", "two", 2)], {}, ({ world, agent, ben }) => {
      const typedThenJoined: Op[] = [
        { kind: "erase", id: "x", at: 0, length: 10 },
        { kind: "type", id: "b", at: 3, text: "low" },
        { kind: "join", id: "b" },
      ]
      const record = written(world, agent, typedThenJoined, false)
      const later = [written(world, ben, [{ kind: "delete", id: "x" }], false)]
      undoChange(world.server, record, later, {})
      expect(texts(world)).toEqual({ a: "onelow", b: "two" })
    })
  })

  it("are kept once when typed and then split off within one action", () => {
    on([add("a", "abcdef rest"), add("b", "xx", 1)], {}, (stage) => {
      const typedThenSplit: Op[] = [
        { kind: "drag", id: "a", at: 0, length: 6, to: "b", index: 1 },
        { kind: "type", id: "b", at: 6, text: "ZYWVUT" },
        { kind: "split", id: "b", at: 4, newId: "n" },
      ]
      // The second "x" is older text, which goes home.
      const record = written(stage.world, stage.agent, typedThenSplit, false)
      expect(deleted(stage, record)).toEqual({ b: "xxabc", n: "deZYWVUTf" })
    })
  })
})

describe("lost text with nowhere to go back to", () => {
  const seed = [add("a", "Plan for the summer party"), add("m", "middle", 1), add("z", "end", 2)]
  const work: Op[] = [
    { kind: "erase", id: "a", at: 4, length: 21 },
    add("n", "Invoices for the trip are here", 3),
  ]

  it.each([
    { sent: "as two actions", merged: false, left: undefined },
    // Nothing says these are two edits, so the new block could be what became of the old words.
    { sent: "as one unmarked update", merged: true, left: "Invoices for the trip are here" },
  ])("keeps a whole run of the change's text or none of it, sent $sent", ({ merged, left }) => {
    on(seed, {}, ({ world, agent, ben }) => {
      const record = written(world, agent, work, merged)
      const later = [written(world, ben, [{ kind: "delete", id: "a" }], false)]
      undoChange(world.server, record, later, {})
      expect(texts(world).n).toBe(left)
    })
  })

  // No copy is known of the old words here, which end the last block pasted: they stay, with what was pasted.
  it("keeps the old words after pasting over a selection, when the block they came from is deleted", () => {
    on([add("a", "Hello old world")], {}, ({ world, agent, ben }) => {
      // "old " is selected and pasted over, so only "world" is left of what was after the cursor.
      const record = act(world, agent, (store) => pasteBlocks(store, "a", 6, ["one", "two", "new "], "world"))
      const cut = act(world, ben, (store) => store.deleteBlock(block(store, "a")))
      expect(undoChange(world.server, record, [cut], {}).left).toContainEqual({ block: "n", what: "kept" })
      expect(texts(world).n).toBe("new world")
    })
  })

  it("brings the children of two lost parents back with each parent's together", () => {
    const parents = [add("P1", "one"), add("P2", "two", 1)]
    const inside = (id: string, parent: string, index: number) => add(id, id, index, "affine:paragraph", parent)
    const all = [...parents, inside("a0", "P1", 0), inside("a1", "P1", 1), inside("b0", "P2", 0), inside("b1", "P2", 1)]
    on(all, {}, ({ world, agent, ben }) => {
      const gone: Op[] = ["a0", "a1", "b0", "b1"].map((id) => ({ kind: "delete", id }))
      const record = written(world, agent, gone, false)
      const later = [written(world, ben, [{ kind: "delete", id: "P1" }, { kind: "delete", id: "P2" }], false)]
      undoChange(world.server, record, later, {})
      expect(read(world.server).blocks.get("note")!.children).toEqual(["a0", "a1", "b0", "b1"])
    })
  })
})

const PHRASES = [
  "Send the report to Anna before lunch",
  "The invoice is sent out on Tuesday",
  "We need two more chairs in the office",
  "Call the supplier about the late order",
  "Draft agenda for the next team meeting",
  "Ask Ben which numbers are still missing",
  "Move the launch to the first week of May",
  "Photos from the event are in the shared folder",
  "Budget is tight so keep travel to a minimum",
  "Remember to book the room for Friday",
  "ok, done",
  "is set",
  "maybe later",
  "see below",
]

/** Every ordered pair in the long run, one in thirteen of them otherwise. */
const STEP = Number(process.env.HUNDREDFOLD_NOTES_UNDO_ROUNDS ?? 0) >= 2000 ? 1 : 13

const PAIRS = PHRASES.flatMap((first) => PHRASES.filter((second) => second !== first).map((second) => [first, second]))
  .filter((_, i) => i % STEP === 0)

const keys = (id: string, from: number, text: string): Op[] =>
  [...text].map((c, i) => ({ kind: "type", id, at: from + i, text: c }))

interface Rewrite {
  does: string
  /** What the first person writes, and the second then writes in its place. */
  first: (b: string) => Op[]
  second: (b: string, c: string) => Op[]
  want: (c: string) => Record<string, string>
  /** Where the second person's words are. */
  theirs: { id: string; at: number }
}

const REWRITES: Rewrite[] = [
  {
    does: "erases the end of a block and adds one after it",
    first: (b) => [{ kind: "type", id: "a", at: 4, text: b }],
    second: (b, c) => [{ kind: "erase", id: "a", at: 4, length: b.length }, add("n", c, 1)],
    want: (c) => ({ a: "Plan", n: c }),
    theirs: { id: "n", at: 0 },
  },
  {
    does: "deletes a block and types on at the end of the one before",
    first: (b) => [add("x", b, 1)],
    second: (_, c) => [{ kind: "delete", id: "x" }, ...keys("a", 4, c)],
    want: (c) => ({ a: `Plan${c}` }),
    theirs: { id: "a", at: 4 },
  },
  {
    does: "replaces a block with a new one",
    first: (b) => [add("x", b, 1)],
    second: (_, c) => [{ kind: "delete", id: "x" }, add("n", c, 1)],
    want: (c) => ({ a: "Plan", n: c }),
    theirs: { id: "n", at: 0 },
  },
]

/** As typed, or the whole rewrite as one update, without the mark or falsely with it. */
const WAYS: [string, boolean, boolean | undefined][] = [
  ["as typed", false, undefined],
  ["in one update", true, false],
  ["in one update marked as one action", true, true],
]

/** `ops` as one change by `person`. */
function written(world: World, person: Person, ops: Op[], merged: boolean, claim?: boolean): ChangeRecord {
  receive(world, person)
  return recording(world, person, () => {
    person.offline = merged
    ops.forEach((op) => run(world, person, op))
    if (merged) flush(world, person, true, claim)
  })
}

/** One rewrite, undone both ways: the first person's words from under the second's, and the other way about. */
function harmed(rewrite: Rewrite, [b, c]: string[], merged: boolean, claim?: boolean): string[] {
  const harm: string[] = []
  on([add("a", "Plan")], {}, ({ world, agent, ben }) => {
    const first = written(world, agent, rewrite.first(b), false)
    const second = written(world, ben, rewrite.second(b, c), merged, claim)
    undoChange(world.server, first, [second], {})
    const got = texts(world)
    if (Object.entries(rewrite.want(c)).some(([id, text]) => got[id] !== text)) harm.push(`first: ${b} / ${c}`)
  })
  on([add("a", "Plan"), ...rewrite.first(b)], {}, ({ world, agent, ben }) => {
    const old = Object.values(texts(world)).sort()
    const second = written(world, ben, rewrite.second(b, c), merged, claim)
    const { id, at: from } = rewrite.theirs
    const erased = written(world, agent, [{ kind: "erase", id, at: from, length: c.length }], false)
    undoChange(world.server, second, [erased], {})
    if (Object.values(texts(world)).sort().join("|") !== old.join("|")) harm.push(`second: ${b} / ${c}`)
  })
  return harm
}

describe("ordinary phrases, one person rewriting after another", () => {
  describe.each(REWRITES)("who $does", (rewrite) => {
    it.each(WAYS)("costs neither a word, %s", (_, merged, claim) => {
      expect(PAIRS.flatMap((pair) => harmed(rewrite, pair, merged, claim))).toEqual([])
    }, 120_000)
  })
})
