/** One named case for each rule, on documents the real BlockSuite store makes and on hand-made ones. */
import { beforeAll, describe, expect, it } from "vitest"
import * as Y from "yjs"
import {
  ChangeRecorder,
  findBreaks,
  repairOrigin,
  repairTree,
  stillBroken,
  undoChange,
  type ChangeRecord,
} from "../changes.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import type { Op } from "./note-model.js"
import {
  closeWorld,
  flush,
  openWorld,
  read,
  receive,
  recording,
  reload,
  run,
  type Person,
  type World,
} from "./note-world.js"

let library: BlockSuite

beforeAll(async () => {
  library = await loadBlockSuite()
})

const paragraph = (id: string, text: string, parent = "note", index = 0): Extract<Op, { kind: "add" }> => ({
  kind: "add",
  id,
  parent,
  index,
  flavour: "affine:paragraph",
  text,
})

const list = (id: string, text: string, index = 0): Op => ({ ...paragraph(id, text, "note", index), flavour: "affine:list" })

interface Stage {
  world: World
  agent: Person
  ben: Person
  cam: Person
}

/** A gateway and three people on a note holding `seed`, closed again whatever happens. */
function on(seed: Op[], work: (stage: Stage) => void): void {
  const world = openWorld(library, seed)
  const [agent, ben, cam] = world.people
  try {
    work({ world, agent, ben, cam })
  } finally {
    closeWorld(world)
  }
}

const change = (world: World, person: Person, ...ops: Op[]): ChangeRecord => {
  receive(world, person)
  return recording(world, person, () => ops.forEach((op) => run(world, person, op)))
}

/** Edits made without seeing what reaches the gateway meanwhile; `send` delivers and records them. */
function offline(world: World, person: Person, ...ops: Op[]): { send: () => ChangeRecord } {
  receive(world, person)
  person.offline = true
  ops.forEach((op) => run(world, person, op))
  return { send: () => recording(world, person, () => flush(world, person)) }
}

const textOf = (doc: Y.Doc, id: string): string =>
  (read(doc).blocks.get(id)?.text ?? []).map((char) => char.c).join("")
const childrenOf = (doc: Y.Doc, id: string): string[] | undefined => read(doc).blocks.get(id)?.children
const undo = (world: World, record: ChangeRecord, later: ChangeRecord[] = []) =>
  undoChange(world.server, record, later, {})

describe("text", () => {
  it("removes what the change typed and keeps what others typed", () => {
    on([paragraph("a", "hello")], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "type", id: "a", at: 5, text: " world" })
      const later = [change(world, ben, { kind: "type", id: "a", at: 11, text: "!" })]
      expect(undo(world, record, later).left).toEqual([])
      expect(textOf(world.server, "a")).toBe("hello!")
    })
  })

  it("brings erased characters back after what stood before them, wherever that is now", () => {
    on([paragraph("a", "one two")], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "erase", id: "a", at: 4, length: 3 })
      const later = [change(world, ben, { kind: "split", id: "a", at: 2, newId: "b" })]
      undo(world, record, later)
      expect([textOf(world.server, "a"), textOf(world.server, "b")]).toEqual(["on", "e two"])
    })
  })

  it("keeps a setting somebody has set since, and says so", () => {
    on([list("a", "x")], ({ world, agent, ben }) => {
      const type = (value: string): Op => ({ kind: "prop", id: "a", key: "type", value })
      // Set and set back within the change: the value it only passed through is not the change's to take back.
      const record = change(world, agent, type("numbered"), type("bulleted"))
      const later = [change(world, ben, type("numbered"))]
      undo(world, record, later)
      expect(read(world.server).blocks.get("a")?.type).toBe("numbered")

      const set = change(world, agent, type("todo"))
      const since = [change(world, ben, type("bulleted"))]
      expect(undo(world, set, since).left).toEqual([{ block: "a", what: "setting" }])
      expect(read(world.server).blocks.get("a")?.type).toBe("bulleted")
    })
  })
})

describe("copies", () => {
  it("does not take the same words deleted here and typed there for a move", () => {
    on([paragraph("a", "keep word"), paragraph("b", "other ", "note", 1)], ({ world, agent, ben }) => {
      const record = offline(world, agent, { kind: "erase", id: "a", at: 5, length: 4 }, {
        kind: "type",
        id: "b",
        at: 6,
        text: "word",
      }).send()
      expect(record.copies).toEqual([])
      const later = [change(world, ben, { kind: "type", id: "b", at: 10, text: "s" })]
      undo(world, record, later)
      expect([textOf(world.server, "a"), textOf(world.server, "b")]).toEqual(["keep word", "other s"])
    })
  })

  it("does not take a removed block's words, typed again elsewhere, for a move", () => {
    on([paragraph("a", "start "), paragraph("b", "todo", "note", 1), paragraph("c", "end ", "note", 2)], (stage) => {
      const { world, agent } = stage
      const record = offline(world, agent, { kind: "delete", id: "b" }, { kind: "type", id: "c", at: 4, text: "todo" })
        .send()
      expect(record.copies).toEqual([])
    })
  })

  it("follows the second of the same phrase twice in a block", () => {
    on([paragraph("a", "say say")], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "split", id: "a", at: 4, newId: "b" })
      const later = [change(world, ben, { kind: "erase", id: "b", at: 0, length: 1 })]
      expect(undo(world, record, later).left).toEqual([{ block: "a", what: "gone" }])
      expect(textOf(world.server, "a")).toBe("say ay")
      expect(read(world.server).blocks.has("b")).toBe(false)
    })
  })

  it("undoes the many edits of a page that was offline, which arrive as one update", () => {
    on([paragraph("a", "first second"), paragraph("b", "third", "note", 1)], ({ world, agent, ben }) => {
      const work = offline(
        world,
        agent,
        { kind: "split", id: "a", at: 6, newId: "c" },
        { kind: "type", id: "c", at: 6, text: " more" },
        { kind: "delete", id: "b" },
        paragraph("d", "new", "note", 0),
      )
      const record = work.send()
      const later = [change(world, ben, { kind: "type", id: "c", at: 0, text: "ben " })]
      undo(world, record, later)
      expect([textOf(world.server, "a"), textOf(world.server, "b"), textOf(world.server, "c")]).toEqual([
        "first second",
        "third",
        "ben ",
      ])
      expect(read(world.server).blocks.has("d")).toBe(false)
    })
  })

  it("leaves the copied text where it is once its old block is gone", () => {
    on([paragraph("a", "one two")], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "split", id: "a", at: 4, newId: "b" })
      const later = [change(world, ben, { kind: "delete", id: "a" })]
      expect(undo(world, record, later).left).toEqual([
        { block: "a", what: "gone" },
        { block: "b", what: "kept" },
      ])
      expect(textOf(world.server, "b")).toBe("two")
    })
  })

  it("follows an undo and a change still being typed", () => {
    on([paragraph("a", "abcdef")], ({ world, agent, ben, cam }) => {
      const record = change(world, agent, { kind: "type", id: "a", at: 6, text: "XY" })
      const split = change(world, ben, { kind: "split", id: "a", at: 3, newId: "b" })
      const unsplit = undo(world, split).record
      const recorder = new ChangeRecorder()
      const listen = (tr: Y.Transaction) => tr.origin === cam.name && recorder.add(tr, { oneAction: world.marked })
      world.server.on("afterTransaction", listen)
      receive(world, cam)
      run(world, cam, { kind: "split", id: "a", at: 7, newId: "c" })
      world.server.off("afterTransaction", listen)
      undo(world, record, [split, unsplit, recorder.record()])
      expect([textOf(world.server, "a"), textOf(world.server, "c")]).toEqual(["abcdef", ""])
    })
  })
})

describe("blocks", () => {
  it("keeps a block the change added once somebody has written in it", () => {
    on([], ({ world, agent, ben }) => {
      const record = change(world, agent, paragraph("a", ""))
      const later = [change(world, ben, { kind: "type", id: "a", at: 0, text: "mine" })]
      expect(undo(world, record, later).left).toEqual([{ block: "a", what: "kept" }])
      expect(textOf(world.server, "a")).toBe("mine")
    })
  })

  it("leaves a block somebody else has moved since", () => {
    on([paragraph("a", "1"), paragraph("b", "2", "note", 1), paragraph("c", "3", "note", 2)], (stage) => {
      const { world, agent, ben } = stage
      const record = change(world, agent, { kind: "move", id: "a", parent: "b", index: 0 })
      const later = [change(world, ben, { kind: "move", id: "a", parent: "c", index: 0 })]
      expect(undo(world, record, later).left).toEqual([{ block: "a", what: "moved" }])
      expect(childrenOf(world.server, "c")).toEqual(["a"])
    })
  })

  // A page can take a block out of the tree and leave the block itself, which the editor never does.
  it("leaves a block the change took out of the tree where somebody has listed it again since", () => {
    on([paragraph("a", "1"), paragraph("b", "2", "note", 1)], ({ world, agent, ben }) => {
      const listOf = (person: Person, id: string) =>
        person.store.spaceDoc.getMap<Y.Map<unknown>>("blocks").get(id)!.get("sys:children") as Y.Array<string>
      receive(world, agent)
      const record = recording(world, agent, () => listOf(agent, "note").delete(1, 1))
      receive(world, ben)
      const later = [recording(world, ben, () => listOf(ben, "a").push(["b"]))]
      expect(undo(world, record, later).left).toEqual([{ block: "b", what: "moved" }])
      expect([childrenOf(world.server, "note"), childrenOf(world.server, "a")]).toEqual([["a"], ["b"]])
    })
  })

  it("looks for that parent where the change found the block, not where its own moves had left it", () => {
    const seed = [paragraph("a", "1"), paragraph("b", "2", "a"), paragraph("c", "3", "b")]
    on(seed, ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "unnest", id: "b" }, { kind: "delete", id: "c" })
      const later = [change(world, ben, { kind: "delete", id: "b" })]
      undo(world, record, later)
      expect(childrenOf(world.server, "a")).toEqual(["c"])
    })
  })

  // Both parents change kind, but what goes from one's old kind to the other's new one was moved, not carried over.
  it("takes a block back from a new parent that is not its old one in another kind", () => {
    const seed = [list("a", "one"), paragraph("b", "two", "a"), paragraph("c", "three", "a", 1)]
    on(seed, ({ world, agent, ben }) => {
      // Moving b out takes c, which stood below it, along inside it.
      const record = change(
        world,
        agent,
        { kind: "unnest", id: "b" },
        { kind: "turn", id: "b", newId: "d" },
        { kind: "turn", id: "a", newId: "e" },
      )
      const later = [change(world, ben, { kind: "type", id: "d", at: 0, text: "Q" })]
      expect(undo(world, record, later).left).toEqual([])
      expect([childrenOf(world.server, "a"), childrenOf(world.server, "b")]).toEqual([["b", "c"], []])
      expect(textOf(world.server, "b")).toBe("Qtwo")
    })
  })

  it.each([
    ["among its siblings", [{ kind: "move", id: "c", parent: "a", index: 0 }]],
    ["out and back", [{ kind: "move", id: "c", parent: "note", index: 0 }, { kind: "move", id: "c", parent: "a", index: 0 }]],
  ] as [string, Op[]][])("puts a block back in its place when the change moved it %s and then turned its parent", (_how, moves) => {
    const seed = [list("a", "one"), paragraph("b", "two", "a"), paragraph("c", "three", "a", 1)]
    on(seed, ({ world, agent, ben }) => {
      const record = change(world, agent, ...moves, { kind: "turn", id: "a", newId: "e" })
      // Written in the turned block, so that undo goes by the rules and not the exact way.
      const later = [change(world, ben, { kind: "type", id: "e", at: 0, text: "Q" })]
      expect(undo(world, record, later).left).toEqual([])
      expect(childrenOf(world.server, "a")).toEqual(["b", "c"])
    })
  })

  it("puts a block back where it was when the change moved it between two blocks it turned", () => {
    const seed = [list("a", "one"), paragraph("b", "two", "note", 1), paragraph("c", "three", "a")]
    on(seed, ({ world, agent, ben }) => {
      const record = change(
        world, agent,
        { kind: "turn", id: "b", newId: "e" },
        { kind: "move", id: "c", parent: "e", index: 0 },
        { kind: "turn", id: "a", newId: "f" },
      )
      const later = [change(world, ben, { kind: "type", id: "e", at: 0, text: "Q" })]
      expect(undo(world, record, later).left).toEqual([])
      expect(childrenOf(world.server, "a")).toEqual(["c"])
    })
  })

  it("leaves a moved block where it is when going back would put it inside itself", () => {
    on([paragraph("a", "outer"), paragraph("b", "inner", "a")], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "unnest", id: "b" })
      const later = [change(world, ben, { kind: "move", id: "a", parent: "b", index: 0 })]
      expect(undo(world, record, later).left).toEqual([{ block: "b", what: "moved" }])
      expect([childrenOf(world.server, "note"), childrenOf(world.server, "b")]).toEqual([["b"], ["a"]])
      expect(findBreaks(world.server)).toEqual([])
    })
  })

  it("brings a block back under the nearest parent left", () => {
    on([paragraph("a", "1"), paragraph("b", "2", "a")], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "delete", id: "b" })
      const later = [change(world, ben, { kind: "delete", id: "a" })]
      expect(undo(world, record, later).left).toEqual([{ block: "b", what: "moved" }])
      expect(childrenOf(world.server, "note")).toEqual(["b"])
    })
  })

  it("brings back a block that others removed at the same moment", () => {
    on([paragraph("a", "1")], ({ world, agent, ben }) => {
      const theirs = offline(world, ben, { kind: "delete", id: "a" })
      const record = change(world, agent, { kind: "delete", id: "a" })
      undo(world, record, [theirs.send()])
      expect(textOf(world.server, "a")).toBe("1")
    })
  })

  it("keeps a block added inside one that others removed at the same moment", () => {
    on([paragraph("a", "1")], ({ world, agent, ben }) => {
      const adding = offline(world, ben, paragraph("b", "kept", "a"))
      change(world, agent, { kind: "delete", id: "a" })
      adding.send()
      expect(findBreaks(world.server)).toEqual([{ block: "b", listedBy: [], cutOff: true, missing: false }])
      repairTree(world.server)
      expect(childrenOf(world.server, "note")).toEqual(["b"])
      expect(textOf(world.server, "b")).toBe("kept")
    })
  })

  it("cannot be asked from inside a transaction", () => {
    on([], ({ world, agent }) => {
      const record = change(world, agent, paragraph("a", "1"))
      expect(() => world.server.transact(() => undo(world, record))).toThrow("inside a transaction")
    })
  })

  it("records the first transaction on a note just loaded", () => {
    on([], ({ world, agent }) => {
      reload(world)
      const record = change(world, agent, paragraph("a", "1"))
      expect(record.steps.flatMap((step) => step.added.map((block) => block.id))).toEqual(["a"])
    })
  })
})

describe("a change of kind", () => {
  const conversions = [
    { from: paragraph("a", "text"), flavour: "affine:list", order: "add first" },
    { from: list("a", "text"), flavour: "affine:paragraph", order: "delete first" },
  ]

  it.each(conversions)("is one change in either order: $order", ({ from, flavour }) => {
    on([from, paragraph("child", "under", "a")], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "turn", id: "a", newId: "n" })
      expect(record.replaced).toEqual([["a", "n"]])
      const later = [change(world, ben, { kind: "type", id: "n", at: 4, text: "!" })]
      expect(undo(world, record, later).left).toEqual([])
      expect(childrenOf(world.server, "note")).toEqual(["a"])
      expect([textOf(world.server, "a"), childrenOf(world.server, "a")]).toEqual(["text!", ["child"]])
      expect(read(world.server).blocks.get("a")?.flavour).not.toBe(flavour)
    })
  })

  it.each(conversions)("sent as one merged update is one transaction with a sound tree: $order", ({ from }) => {
    on([from, paragraph("child", "under", "a")], ({ world, agent }) => {
      agent.offline = true
      run(world, agent, { kind: "turn", id: "a", newId: "n" }, true)
      expect(agent.held.length).toBe(2)
      const merged = Y.mergeUpdates(agent.held.splice(0))
      let transactions = 0
      world.server.on("afterTransaction", () => transactions++)
      const recorder = new ChangeRecorder()
      world.server.on("afterTransaction", (tr) => recorder.add(tr, { oneAction: true }))
      Y.applyUpdate(world.server, merged)
      expect(transactions).toBe(1)
      expect(findBreaks(world.server)).toEqual([])
      expect(recorder.record().replaced).toEqual([["a", "n"]])
    })
  })
})

/** Words typed at the end of a block by somebody who has not yet seen what another person did to it. */
describe("words typed into a block while another person changes it", () => {
  const before = paragraph("x", "before")
  const after = (op: Op): Op => ({ ...op, index: 1 }) as Op
  const cases: { does: string; seed: Op; op: Op; left: string }[] = [
    { does: "removes it", seed: paragraph("a", "1"), op: { kind: "delete", id: "a" }, left: "before" },
    {
      does: "turns the paragraph into a list item",
      seed: paragraph("a", "1"),
      op: { kind: "turn", id: "a", newId: "n" },
      left: "before1",
    },
    {
      does: "turns the list item into a paragraph",
      seed: list("a", "1"),
      op: { kind: "turn", id: "a", newId: "n" },
      left: "before1",
    },
    { does: "joins it to the one above", seed: paragraph("a", "1"), op: { kind: "join", id: "a" }, left: "before1" },
  ]
  const words = (doc: Y.Doc): string => [...read(doc).blocks.keys()].map((id) => textOf(doc, id)).join("")

  it.each(cases)("are not in the note when the other person $does", ({ seed, op, left }) => {
    on([before, after(seed)], ({ world, agent, ben }) => {
      const typing = offline(world, ben, { kind: "type", id: "a", at: 1, text: "23" })
      change(world, agent, op)
      typing.send()
      expect(words(world.server)).toBe(left)
    })
  })

  it.each<{ does: string; op: Op }>([
    { does: "splits it", op: { kind: "split", id: "a", at: 0, newId: "b" } },
    { does: "moves it", op: { kind: "move", id: "a", parent: "x", index: 0 } },
  ])("stay when the other person $does", ({ op }) => {
    on([before, after(paragraph("a", "1"))], ({ world, agent, ben }) => {
      const typing = offline(world, ben, { kind: "type", id: "a", at: 1, text: "23" })
      change(world, agent, op)
      typing.send()
      expect(words(world.server)).toContain("23")
    })
  })
})

/** The same edits, sent as a page sends them after being offline or for one action: as a single update. */
function merged(world: World, person: Person, ...ops: Op[]): ChangeRecord {
  receive(world, person)
  person.offline = true
  ops.forEach((op) => run(world, person, op))
  return recording(world, person, () => flush(world, person, true))
}

describe("edits that arrive as one update", () => {
  it("leaves the children of a new block to whoever is working in them", () => {
    on([], ({ world, agent, ben }) => {
      const record = merged(world, agent, paragraph("p", ""), paragraph("c", "x", "p"))
      const later = [change(world, ben, { kind: "type", id: "c", at: 1, text: "ben" })]
      expect(undo(world, record, later).left).toEqual(
        expect.arrayContaining([
          { block: "c", what: "kept" },
          { block: "p", what: "kept" },
        ]),
      )
      expect([childrenOf(world.server, "note"), childrenOf(world.server, "p"), textOf(world.server, "c")]).toEqual([
        ["p"],
        ["c"],
        "ben",
      ])
    })
  })

  it("moves the children back after a split", () => {
    on([paragraph("a", "one two"), paragraph("k", "under", "a")], ({ world, agent, ben }) => {
      const record = merged(world, agent, { kind: "split", id: "a", at: 4, newId: "b" })
      const later = [change(world, ben, { kind: "type", id: "k", at: 5, text: "!" })]
      expect(undo(world, record, later).left).toEqual([])
      expect([childrenOf(world.server, "note"), childrenOf(world.server, "a")]).toEqual([["a"], ["k"]])
      expect([textOf(world.server, "a"), textOf(world.server, "k")]).toEqual(["one two", "under!"])
    })
  })

  const typedAndSplit: Op[] = [
    { kind: "type", id: "a", at: 11, text: "!" },
    { kind: "split", id: "a", at: 6, newId: "b" },
  ]

  it("undoes typing and a split made together", () => {
    on([paragraph("a", "hello world")], ({ world, agent }) => {
      expect(undo(world, merged(world, agent, ...typedAndSplit)).left).toEqual([])
      expect([childrenOf(world.server, "note"), textOf(world.server, "a")]).toEqual([["a"], "hello world"])
    })
  })

  it("keeps split text whose old block is gone, all of it when more was typed into it", () => {
    on([paragraph("a", "hello world")], ({ world, agent, ben }) => {
      const record = merged(world, agent, ...typedAndSplit)
      const later = [change(world, ben, { kind: "delete", id: "a" })]
      expect(undo(world, record, later).left).toContainEqual({ block: "b", what: "kept" })
      // The new block is not only what was cut, so no copy is known: the run that holds it stays whole.
      expect(textOf(world.server, "b")).toBe("world!")
    })
  })

  const seeds = [paragraph("a", "one "), paragraph("b", "two ", "note", 1), paragraph("c", "three", "note", 2)]
  const twoJoins: Op[] = [
    { kind: "join", id: "b" },
    { kind: "join", id: "c" },
  ]

  it("undoes two joins made together, and brings both blocks back if what they were joined to is gone", () => {
    on(seeds, ({ world, agent }) => {
      expect(undo(world, merged(world, agent, ...twoJoins)).left).toEqual([])
      expect(["a", "b", "c"].map((id) => textOf(world.server, id))).toEqual(["one ", "two ", "three"])
    })
    on(seeds, ({ world, agent, ben }) => {
      const record = merged(world, agent, ...twoJoins)
      const later = [change(world, ben, { kind: "delete", id: "a" })]
      // What went on the end of the first is both texts at once, which is no one block's: no copy is known.
      const { left } = undo(world, record, later)
      expect(left).toContainEqual({ block: "b", what: "back" })
      expect(["b", "c"].map((id) => textOf(world.server, id))).toEqual(["two ", "three"])
    })
  })

  it("loses nothing of text joined to a block that was then split, in one update", () => {
    const seed = [paragraph("a", "abc"), paragraph("b", "de", "note", 1)]
    on(seed, ({ world, agent, ben }) => {
      const record = merged(world, agent, { kind: "join", id: "b" }, { kind: "split", id: "a", at: 1, newId: "c" })
      const later = [change(world, ben, { kind: "delete", id: "c" })]
      expect(undo(world, record, later).left).toContainEqual({ block: "b", what: "back" })
      // No copy is known of a block's text with more before it, so what was deleted from the copy comes back.
      expect(["a", "b"].map((id) => textOf(world.server, id))).toEqual(["abc", "de"])
    })
  })

  it("follows a copy formatted afterwards, and without a mark only brings the copied text back", () => {
    const seed = [paragraph("a", "one "), paragraph("b", "two", "note", 1)]
    const work: Op[] = [
      { kind: "join", id: "b" },
      { kind: "bold", id: "a", at: 4, length: 1, on: true },
    ]
    on(seed, ({ world, agent }) => {
      expect(undo(world, merged(world, agent, ...work)).left).toEqual([])
      expect(read(world.server).blocks.get("b")?.text).toEqual([..."two"].map((c) => ({ c, bold: false })))
    })
    const gone = (made: (stage: Stage) => ChangeRecord, left: string) =>
      on(seed, (stage) => {
        const record = made(stage)
        const later = [change(stage.world, stage.ben, { kind: "delete", id: "a" })]
        undo(stage.world, record, later)
        expect(textOf(stage.world.server, "b")).toBe(left)
      })
    gone(({ world, agent }) => change(world, agent, ...work), "")
    gone(({ world, agent }) => merged(world, agent, ...work), "two")
  })

  it("keeps split text that could not be followed once its old block is gone", () => {
    on([paragraph("a", "one two"), paragraph("x", "other", "note", 1)], ({ world, agent, ben }) => {
      const splitting = offline(world, agent, { kind: "split", id: "a", at: 4, newId: "b" })
      // Moved away while the split is on its way, so the new block does not arrive beside it.
      change(world, ben, { kind: "move", id: "a", parent: "x", index: 0 })
      const record = splitting.send()
      const later = [change(world, ben, { kind: "delete", id: "a" })]
      expect(undo(world, record, later).left).toContainEqual({ block: "b", what: "kept" })
      expect(textOf(world.server, "b")).toBe("two")
    })
  })

  it("follows both halves of a text split twice", () => {
    const twice: Op[] = [
      { kind: "split", id: "a", at: 4, newId: "b" },
      { kind: "split", id: "a", at: 2, newId: "c" },
    ]
    on([paragraph("a", "abcdef")], ({ world, agent, ben }) => {
      const record = merged(world, agent, ...twice)
      const later = [change(world, ben, { kind: "delete", id: "a" })]
      undo(world, record, later)
      expect([textOf(world.server, "c"), textOf(world.server, "b")]).toEqual(["cd", "ef"])
    })
  })
})

describe("a block removed and taken back within one change", () => {
  const cases: { what: string; seed: Op[] }[] = [
    { what: "an empty paragraph", seed: [paragraph("a", "")] },
    { what: "a paragraph with words", seed: [paragraph("a", "words")] },
    { what: "a divider", seed: [{ ...paragraph("a", ""), flavour: "affine:divider" }] },
    { what: "a block with another under it", seed: [paragraph("a", "up"), paragraph("k", "under", "a")] },
  ]

  it.each(cases)("is left alone by undo: $what", ({ seed }) => {
    on(seed, ({ world, agent }) => {
      const before = read(world.server)
      const record = change(world, agent, { kind: "regret", id: "a" })
      expect(undo(world, record).left).toEqual([])
      expect([...read(world.server).blocks.keys()].sort()).toEqual([...before.blocks.keys()].sort())
      for (const id of before.blocks.keys()) {
        expect([textOf(world.server, id), childrenOf(world.server, id)]).toEqual([
          (before.blocks.get(id)?.text ?? []).map((char) => char.c).join(""),
          before.blocks.get(id)?.children,
        ])
      }
    })
  })

  it("has what was edited after it undone, when all of it arrives as one update", () => {
    on([list("a", "abc")], ({ world, agent }) => {
      const record = merged(
        world,
        agent,
        { kind: "regret", id: "a" },
        { kind: "type", id: "a", at: 3, text: "more" },
        { kind: "erase", id: "a", at: 0, length: 1 },
        { kind: "prop", id: "a", key: "type", value: "todo" },
      )
      expect(undo(world, record).left).toEqual([])
      expect([textOf(world.server, "a"), read(world.server).blocks.get("a")?.type]).toEqual(["abc", "bulleted"])
    })
  })

  it("goes back where it first stood when the change removes it after all", () => {
    const seed = [paragraph("a", "1"), paragraph("b", "2", "note", 1), paragraph("c", "3", "note", 2)]
    on(seed, ({ world, agent }) => {
      const gone: Op[] = [
        { kind: "regret", id: "c" },
        { kind: "delete", id: "b" },
        { kind: "delete", id: "c" },
      ]
      expect(undo(world, change(world, agent, ...gone)).left).toEqual([])
      expect(childrenOf(world.server, "note")).toEqual(["a", "b", "c"])
    })
  })

  it("does not stop the rest of the change being undone", () => {
    on([paragraph("a", "abc"), paragraph("m", "moved", "note", 1)], ({ world, agent }) => {
      const record = change(
        world,
        agent,
        { kind: "type", id: "a", at: 3, text: "typed" },
        { kind: "move", id: "m", parent: "a", index: 0 },
        { kind: "regret", id: "a" },
        { kind: "erase", id: "a", at: 0, length: 1 },
      )
      expect(undo(world, record).left).toEqual([])
      expect([childrenOf(world.server, "note"), textOf(world.server, "a"), textOf(world.server, "m")]).toEqual([
        ["a", "m"],
        "abc",
        "moved",
      ])
    })
  })
})

describe("a block somebody else has changed the kind of", () => {
  it("stays, and is reported, when the change added it", () => {
    on([], ({ world, agent, ben }) => {
      const record = change(world, agent, paragraph("a", "mine"))
      const later = [change(world, ben, { kind: "turn", id: "a", newId: "n" })]
      expect(undo(world, record, later).left).toEqual([{ block: "n", what: "kept" }])
      expect([childrenOf(world.server, "note"), textOf(world.server, "n")]).toEqual([["n"], ""])
    })
  })

  it("still goes back where it was when the change moved it", () => {
    on([paragraph("a", "1"), paragraph("b", "2", "note", 1)], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "move", id: "a", parent: "b", index: 0 })
      const later = [change(world, ben, { kind: "turn", id: "a", newId: "n" })]
      expect(undo(world, record, later).left).toEqual([])
      expect([childrenOf(world.server, "note"), childrenOf(world.server, "b")]).toEqual([["n", "b"], []])
    })
  })
})

describe("long text", () => {
  /** Splits one text of `words` near its start, and with `typed` has somebody else type in what was split off. */
  const split = (words: number, typed: boolean) => {
    const long = "word ".repeat(words)
    on([paragraph("a", long)], ({ world, agent, ben }) => {
      const record = change(world, agent, { kind: "split", id: "a", at: 10, newId: "b" })
      const later = typed ? [change(world, ben, { kind: "type", id: "b", at: 0, text: "!" })] : []
      expect(undo(world, record, later).left).toEqual(typed ? [{ block: "b", what: "kept" }] : [])
      expect(textOf(world.server, "a")).toEqual(long)
      if (typed) expect(textOf(world.server, "b")).toEqual("!")
    })
  }

  // Longer than a function call can be given arguments.
  it("is split and put back without stalling", () => split(30_000, false), 60_000)

  // Long enough that work for each pair of characters shows. Much longer is refused, as it takes too long this way.
  it("is split and taken back by the rules without stalling", () => split(10_000, true), 60_000)
})

describe("repair", () => {
  const two = [paragraph("a", "1"), paragraph("b", "2", "note", 1), paragraph("c", "3", "note", 2)]
  const into = (id: string, parent: string): Op => ({ kind: "move", id, parent, index: 0 })

  it("writes nothing to a sound note, and twice does no more than once", () => {
    on(two, ({ world, agent, ben }) => {
      let updates = 0
      world.server.on("update", () => updates++)
      repairTree(world.server)
      expect(updates).toBe(0)

      const moved = offline(world, ben, into("a", "c"))
      change(world, agent, into("a", "b"))
      moved.send()
      updates = 0
      const origins: unknown[] = []
      world.server.on("update", (_update: Uint8Array, origin: unknown) => origins.push(origin))
      repairTree(world.server)
      const once = read(world.server)
      repairTree(world.server)
      expect([updates, origins]).toEqual([1, [repairOrigin]])
      expect(read(world.server)).toEqual(once)
      expect(findBreaks(world.server)).toEqual([])
    })
  })

  it("lets a move it has pulled out of a loop still be undone", () => {
    on(two, ({ world, agent, ben }) => {
      const theirs = offline(world, ben, into("b", "a"))
      const record = change(world, agent, into("a", "b"))
      const later = [theirs.send()]
      later.push(repairTree(world.server))
      expect(childrenOf(world.server, "note")).toContain("a")
      expect(undo(world, record, later).left).toEqual([])
      expect(childrenOf(world.server, "note")).toEqual(["a", "c"])
      expect(childrenOf(world.server, "a")).toEqual(["b"])
    })
  })

  it("mends only what has stayed broken, not a change of kind half done", () => {
    on([...two, list("d", "4", 3), paragraph("e", "5", "d")], ({ world, agent, ben, cam }) => {
      const theirs = offline(world, ben, into("a", "c"))
      change(world, agent, into("a", "b"))
      theirs.send()
      receive(world, cam)
      cam.offline = true
      run(world, cam, { kind: "turn", id: "d", newId: "n" }, true)
      // The first half arrives: the block is gone and its child is listed by nobody.
      const [first, second] = cam.held.splice(0)
      Y.applyUpdate(world.server, first)
      const earlier = findBreaks(world.server)
      expect(earlier.map((one) => one.block)).toEqual(["a", "e"])
      Y.applyUpdate(world.server, second)
      repairTree(world.server, stillBroken(earlier, findBreaks(world.server)))
      expect(findBreaks(world.server)).toEqual([])
      expect(childrenOf(world.server, "n")).toEqual(["e"])

      // The same, with the second half of another still to come when the real break is mended.
      const again = offline(world, ben, into("c", "a"))
      change(world, agent, into("c", "b"))
      again.send()
      const before = findBreaks(world.server)
      expect(before.map((one) => one.block)).toEqual(["c"])
      receive(world, cam)
      cam.offline = true
      run(world, cam, { kind: "turn", id: "n", newId: "m" }, true)
      Y.applyUpdate(world.server, cam.held[0])
      repairTree(world.server, stillBroken(before, findBreaks(world.server)))
      // The real break is mended; the child the new half has still to take over is left alone.
      expect(findBreaks(world.server).map((one) => one.block)).toEqual(["e"])
      Y.applyUpdate(world.server, cam.held[1])
      expect(findBreaks(world.server)).toEqual([])
    })
  })

  it("is left to the gateway when the tree was broken before an undo", () => {
    on(two, ({ world, agent, ben }) => {
      const typed = change(world, ben, { kind: "type", id: "c", at: 1, text: "x" })
      const theirs = offline(world, ben, into("a", "c"))
      change(world, agent, into("a", "b"))
      theirs.send()
      const broken = findBreaks(world.server)
      undo(world, typed)
      expect(findBreaks(world.server)).toEqual(broken)
    })
  })
})

/** A block as BlockSuite stores it. */
function block(flavour: string, id: string, children: string[] = [], props: Record<string, unknown> = {}) {
  const list = new Y.Array<string>()
  list.push(children)
  const entries: [string, unknown][] = [["sys:id", id], ["sys:flavour", flavour], ["sys:children", list]]
  for (const [key, value] of Object.entries(props)) entries.push([`prop:${key}`, value])
  return [id, new Y.Map(entries)] as const
}

function handMade(...blocks: ReturnType<typeof block>[]): Y.Doc {
  const doc = new Y.Doc()
  doc.transact(() => blocks.forEach(([id, map]) => doc.getMap("blocks").set(id, map)))
  return doc
}

const listed = (doc: Y.Doc, id: string): string[] =>
  ((doc.getMap("blocks").get(id) as Y.Map<unknown>).get("sys:children") as Y.Array<string>).toArray()

describe("repair by kind", () => {
  it("puts a note under the page, a canvas block on the surface and content in the first note", () => {
    const doc = handMade(
      block("affine:page", "page", ["surface", "note"]),
      block("affine:surface", "surface"),
      block("affine:note", "note"),
      block("affine:note", "lost-note"),
      block("affine:frame", "frame"),
      block("affine:image", "picture", [], { xywh: "[10,10,200,100]" }),
      block("affine:image", "inline", [], { xywh: "[0,0,0,0]" }),
      block("affine:embed-app", "app", [], { xywh: "[0,0,0,0]" }),
      block("affine:embed-app", "canvas-app", [], { xywh: "[10,10,480,360]" }),
      block("affine:paragraph", "words"),
    )
    repairTree(doc)
    expect(findBreaks(doc)).toEqual([])
    expect(listed(doc, "page")).toEqual(["surface", "note", "lost-note"])
    expect(listed(doc, "surface")).toEqual(["canvas-app", "frame", "picture"])
    expect(listed(doc, "note")).toEqual(["app", "inline", "words"])
  })

  it("makes a note for content when there is none", () => {
    const doc = handMade(block("affine:page", "page"), block("affine:paragraph", "words"))
    repairTree(doc)
    const [note] = listed(doc, "page")
    const made = doc.getMap("blocks").get(note) as Y.Map<unknown>
    expect([made.get("sys:flavour"), made.get("prop:displayMode")]).toEqual(["affine:note", "both"])
    expect(listed(doc, note)).toEqual(["words"])
    expect(findBreaks(doc)).toEqual([])
  })
})

describe("canvas elements", () => {
  const elementsOf = (doc: Y.Doc): Y.Map<Y.Map<unknown>> => {
    const surface = doc.getMap("blocks").get("surface") as Y.Map<unknown>
    return (surface.get("prop:elements") as Y.Map<unknown>).get("value") as Y.Map<Y.Map<unknown>>
  }
  const shape = (xywh: string) => new Y.Map<unknown>([["type", "shape"], ["xywh", xywh]])
  const seen = (doc: Y.Doc) => elementsOf(doc).toJSON()

  it("undoes adding, moving and removing elements after others have edited the rest", () => {
    const elements = new Y.Map<unknown>([["kept", shape("[0,0,1,1]")], ["dropped", shape("[2,2,1,1]")]])
    const boxed = new Y.Map<unknown>([["type", "$blocksuite:internal:native$"], ["value", elements]])
    const doc = handMade(
      block("affine:page", "page", ["surface"]),
      block("affine:surface", "surface", [], { elements: boxed }),
    )
    const recorder = new ChangeRecorder()
    const listen = (tr: Y.Transaction) => tr.origin === "agent" && recorder.add(tr)
    doc.on("afterTransaction", listen)
    doc.transact(() => {
      elementsOf(doc).set("added", shape("[3,3,1,1]"))
      elementsOf(doc).get("kept")?.set("xywh", "[5,5,1,1]")
      elementsOf(doc).delete("dropped")
    }, "agent")
    doc.off("afterTransaction", listen)
    elementsOf(doc).get("kept")?.set("fill", "red")
    elementsOf(doc).set("theirs", shape("[4,4,1,1]"))
    const undone = undoChange(doc, recorder.record(), [], {})
    expect(undone.left).toEqual([])
    expect(seen(doc)).toEqual({
      kept: { type: "shape", xywh: "[0,0,1,1]", fill: "red" },
      dropped: { type: "shape", xywh: "[2,2,1,1]" },
      theirs: { type: "shape", xywh: "[4,4,1,1]" },
    })
  })
})

/** Records what `work` does to a hand-made document as one change. */
function recorded(doc: Y.Doc, work: () => void): ChangeRecord {
  const recorder = new ChangeRecorder()
  const listen = (tr: Y.Transaction) => tr.origin === "agent" && recorder.add(tr)
  doc.on("afterTransaction", listen)
  doc.transact(work, "agent")
  doc.off("afterTransaction", listen)
  return recorder.record()
}

describe("hand-made shapes", () => {
  const blockIn = (doc: Y.Doc, id: string) => doc.getMap("blocks").get(id) as Y.Map<unknown>

  it("hangs a loop back without taking apart what hangs from it", () => {
    const doc = handMade(
      block("affine:page", "page", ["note"]),
      block("affine:note", "note"),
      block("affine:paragraph", "yA", ["yB"]),
      block("affine:paragraph", "yB", ["yA", "aC"]),
      block("affine:paragraph", "aC"),
    )
    repairTree(doc)
    expect(findBreaks(doc)).toEqual([])
    expect([listed(doc, "note"), listed(doc, "yB")]).toEqual([["yB"], ["yA", "aC"]])
  })

  it("does not put old words back twice over a text somebody has set back", () => {
    const doc = handMade(
      block("affine:page", "page", ["note"]),
      block("affine:note", "note", ["a"]),
      block("affine:paragraph", "a", [], { text: new Y.Text("old") }),
    )
    const record = recorded(doc, () => blockIn(doc, "a").set("prop:text", new Y.Text("new")))
    blockIn(doc, "a").set("prop:text", new Y.Text("old"))
    expect(undoChange(doc, record, [], {}).left).toEqual([])
    expect(String(blockIn(doc, "a").get("prop:text"))).toBe("old")
  })

  it("keeps a list entry of an added block that somebody has typed in", () => {
    const doc = handMade(block("affine:page", "page", ["note"]), block("affine:note", "note"))
    const record = recorded(doc, () => {
      const column = new Y.Map<unknown>([["name", new Y.Text("made")]])
      const [id, map] = block("affine:database", "table", [], { columns: Y.Array.from([column]) })
      doc.getMap("blocks").set(id, map)
      ;(blockIn(doc, "note").get("sys:children") as Y.Array<string>).push([id])
    })
    const columns = blockIn(doc, "table").get("prop:columns") as Y.Array<Y.Map<Y.Text>>
    columns.get(0).get("name")?.insert(4, " theirs")
    expect(undoChange(doc, record, [], {}).left).toEqual([{ block: "table", what: "kept" }])
    expect(columns.length).toBe(1)
    expect(String(columns.get(0).get("name"))).toBe(" theirs")
  })
})

describe("a long change", () => {
  const paragraphs = (ids: string[], words: string) =>
    ids.map((id, i) => block("affine:paragraph", id, [], { text: new Y.Text(words.slice(i, i + 1000)) }))

  // The bounds are loose, for a busy machine. Work that grew with a text's length squared would pass neither.
  it.each(["the same words", "words of its own"])(
    "is recorded and undone in time when a thousand blocks, each with %s, are made list items at once",
    (words) => {
      const ids = Array.from({ length: 1000 }, (_, i) => i)
      const textIn = (i: number) => new Y.Text(words === "the same words" ? "todo" : `item ${i}`)
      const make = (flavour: string, name: string) =>
        ids.map((i) => block(flavour, `${name}${i}`, [], { text: textIn(i) }))
      const doc = handMade(
        block("affine:page", "page", ["note"]),
        block("affine:note", "note"),
        ...make("affine:paragraph", "o"),
      )
      const blocks = doc.getMap<Y.Map<unknown>>("blocks")
      // One at a time, as a note's blocks are added: Yjs walks such a list to find anything in it.
      const listed = (name: string) => {
        const children = blocks.get("note")!.get("sys:children") as Y.Array<string>
        for (let i = ids.length - 1; i >= 0; i--) children.insert(0, [`${name}${i}`])
      }
      listed("o")
      const recorder = new ChangeRecorder()
      let recording = 0
      doc.on("afterTransaction", (tr) => {
        if (tr.origin !== "agent") return
        const from = performance.now()
        recorder.add(tr, { oneAction: true })
        recording += performance.now() - from
      })
      doc.transact(() => {
        const children = blocks.get("note")!.get("sys:children") as Y.Array<string>
        children.delete(0, children.length)
        for (const i of ids) blocks.delete(`o${i}`)
        for (const [id, one] of make("affine:list", "n")) blocks.set(id, one as Y.Map<unknown>)
        listed("n")
      }, "agent")
      const record = recorder.record()
      const from = performance.now()
      expect(undoChange(doc, record, [], {}).left).toEqual([])
      expect(performance.now() - from).toBeLessThan(15_000)
      expect(recording).toBeLessThan(5_000)
    },
    60_000,
  )

  it("is recorded and undone in time when fifty blocks of a thousand characters are replaced", () => {
    const words = "the plan is to send a report on every order that came in this week ".repeat(40)
    const old = Array.from({ length: 50 }, (_, i) => `o${i}`)
    const made = old.map((_, i) => `n${i}`)
    const doc = handMade(
      block("affine:page", "page", ["note"]),
      block("affine:note", "note", old),
      ...paragraphs(old, words),
    )
    const blocks = doc.getMap<Y.Map<unknown>>("blocks")
    const recorder = new ChangeRecorder()
    let recording = 0
    doc.on("afterTransaction", (tr) => {
      if (tr.origin !== "agent") return
      const from = performance.now()
      recorder.add(tr, { oneAction: true })
      recording += performance.now() - from
    })
    doc.transact(() => {
      const children = blocks.get("note")!.get("sys:children") as Y.Array<string>
      children.delete(0, children.length)
      for (const id of old) blocks.delete(id)
      for (const [id, one] of paragraphs(made, words.slice(7))) blocks.set(id, one as Y.Map<unknown>)
      children.push(made)
    }, "agent")
    const record = recorder.record()
    const from = performance.now()
    expect(undoChange(doc, record, [], {}).left).toEqual([])
    expect(performance.now() - from).toBeLessThan(10_000)
    expect(recording).toBeLessThan(2_000)
  }, 60_000)
})

describe("what a record says of copies and marks", () => {
  const textIn = (doc: Y.Doc, id: string) =>
    (doc.getMap("blocks").get(id) as Y.Map<unknown>).get("prop:text") as Y.Text

  /** The id of each character of a text, by the character. */
  function idsOf(text: Y.Text): Map<string, string> {
    const found = new Map<string, string>()
    for (let item = text._start; item; item = item.right) {
      if (item.deleted || !(item.content instanceof Y.ContentString)) continue
      for (const [i, char] of [...item.content.str].entries()) found.set(char, `${item.id.client}:${item.id.clock + i}`)
    }
    return found
  }

  it("names each character of a copy by the id it has, in a text written in pieces", () => {
    const doc = handMade(
      block("affine:page", "page", ["note"]),
      block("affine:note", "note", ["a"]),
      block("affine:paragraph", "a", [], { text: new Y.Text("uvwdefghij") }),
    )
    const before = idsOf(textIn(doc, "a"))
    const recorder = new ChangeRecorder()
    doc.on("afterTransaction", (tr) => recorder.add(tr, { oneAction: true }))
    // A split, with the new paragraph's text written from its end, so that its ids do not run along it.
    doc.transact(() => {
      const text = new Y.Text()
      const made = block("affine:paragraph", "b", [], { text })
      doc.getMap("blocks").set("b", made[1])
      ;((doc.getMap("blocks").get("note") as Y.Map<unknown>).get("sys:children") as Y.Array<string>).push(["b"])
      for (const piece of ["ij", "gh", "def"]) text.insert(0, piece)
      textIn(doc, "a").delete(3, 7)
    })
    const after = idsOf(textIn(doc, "b"))
    const copied = new Map<string, string>()
    for (const [client, clock, toClient, toClock, length] of recorder.close().copies) {
      for (let i = 0; i < length; i++) copied.set(`${client}:${clock + i}`, `${toClient}:${toClock + i}`)
    }
    for (const char of "defghij") expect(copied.get(before.get(char)!), char).toBe(after.get(char))
  })

  it("holds a copy of a mark's value, through which the note cannot be reached", () => {
    const doc = handMade(
      block("affine:page", "page", ["note"]),
      block("affine:note", "note", ["a"]),
      block("affine:paragraph", "a", [], { text: new Y.Text("abc") }),
    )
    const text = textIn(doc, "a")
    text.format(0, 3, { link: { url: "as written" } })
    const recorder = new ChangeRecorder()
    doc.on("afterTransaction", (tr) => recorder.add(tr))
    doc.transact(() => text.delete(1, 1))
    // `close` hands over the record itself, which `record` only hands copies of.
    const mark = recorder.close().steps[0].cuts[0].runs[0][3] as { link: { url: string } }
    mark.link.url = "changed through the record"
    expect(text.toDelta()[0].attributes).toEqual({ link: { url: "as written" } })
  })
})

describe("an undo of a change that took out what it had put in", () => {
  const textIn = (doc: Y.Doc, id: string) =>
    (doc.getMap("blocks").get(id) as Y.Map<unknown>).get("prop:text") as Y.Text

  /**
   * Records what `steps` do, each a transaction of its own, then what `after` does as a later change, and answers
   * with what the undo of the first says it left.
   */
  function leftBy(steps: ((doc: Y.Doc, add: (id: string, text: string) => void) => void)[], after: (doc: Y.Doc) => void) {
    const doc = handMade(
      block("affine:page", "page", ["note"]),
      block("affine:note", "note", ["a", "b"]),
      block("affine:paragraph", "a", [], { text: new Y.Text("older words") }),
      block("affine:paragraph", "b", [], { text: new Y.Text("second") }),
    )
    const add = (id: string, text: string) => {
      const blocks = doc.getMap<Y.Map<unknown>>("blocks")
      blocks.set(id, block("affine:paragraph", id, [], { text: new Y.Text(text) })[1])
      ;(blocks.get("note")!.get("sys:children") as Y.Array<string>).push([id])
    }
    const record = (work: (() => void)[]) => {
      const recorder = new ChangeRecorder()
      const listen = (tr: Y.Transaction) => recorder.add(tr)
      doc.on("afterTransaction", listen)
      work.forEach((one) => doc.transact(one))
      doc.off("afterTransaction", listen)
      return recorder.close()
    }
    const first = record(steps.map((step) => () => step(doc, add)))
    const later = [record([() => after(doc)])]
    return undoChange(doc, first, later, {}).left
  }

  // Each step here both adds a block and cuts older text that no copy is known of.
  const addAndCut = (doc: Y.Doc, add: (id: string, text: string) => void): void => {
    add("d", "abc")
    textIn(doc, "a").delete(0, 6)
  }

  it("does not say text may be back for what the change took out itself", () => {
    const left = leftBy(
      [addAndCut, (doc) => textIn(doc, "d").delete(1, 1)],
      (doc) => textIn(doc, "a").insert(0, "Q"),
    )
    expect(left.filter(({ what }) => what === "back")).toEqual([])
  })

  it("does not look at later steps for a step the change took nothing out of", () => {
    const left = leftBy(
      [addAndCut, (_doc, add) => add("e", "zz")],
      (doc) => textIn(doc, "e").delete(0, 2),
    )
    expect(left.filter(({ what }) => what === "back")).toEqual([])
  })

  it("says text may be back where what it put in has since been taken out", () => {
    const left = leftBy([addAndCut], (doc) => textIn(doc, "d").delete(0, 3))
    expect(left).toContainEqual({ block: "a", what: "back" })
  })
})

// A page can write an embed into a text, which the editor's own writing does not.
describe("embeds in something removed", () => {
  const blocks = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("blocks")
  const listOf = (doc: Y.Doc, id: string) => blocks(doc).get(id)!.get("sys:children") as Y.Array<string>
  const block = (doc: Y.Doc, id: string, flavour: string, held: string[], values: [string, unknown][] = []) =>
    void blocks(doc).set(id, new Y.Map<unknown>([["sys:id", id], ["sys:flavour", `affine:${flavour}`],
      ["sys:children", Y.Array.from(held)], ...values]))

  /** A note with one paragraph, with embeds in its text and in a text among its settings. */
  function withEmbeds(): Y.Doc {
    const doc = new Y.Doc()
    const texts = [new Y.Text(), new Y.Text()]
    doc.transact(() => {
      block(doc, "a", "paragraph", [], [["prop:text", texts[0]], ["prop:cells", new Y.Map([["cell", texts[1]]])]])
      block(doc, "note", "note", ["a"])
      block(doc, "page", "page", ["note"])
      for (const text of texts) {
        text.insert(0, "xy")
        text.insertEmbed(1, { n: 1 })
        text.insertEmbed(2, { n: 2 })
      }
    })
    return doc
  }

  const held = (doc: Y.Doc): unknown => {
    const a = blocks(doc).get("a")
    const cell = a && (a.get("prop:cells") as Y.Map<Y.Text>).get("cell")
    return a ? [(a.get("prop:text") as Y.Text).toDelta(), cell!.toDelta()] : null
  }

  function recorded(doc: Y.Doc, work: () => void): ChangeRecord {
    const recorder = new ChangeRecorder()
    const listen = (tr: Y.Transaction): void => recorder.add(tr, { oneAction: true })
    doc.on("afterTransaction", listen)
    doc.transact(work)
    doc.off("afterTransaction", listen)
    return structuredClone(recorder.close())
  }

  it("are known by their new ids once put back among formatted words, so that an older change is undone whole", () => {
    const doc = new Y.Doc()
    const text = new Y.Text()
    doc.transact(() => {
      block(doc, "a", "paragraph", [], [["prop:text", text]])
      block(doc, "note", "note", ["a"])
      block(doc, "page", "page", ["note"])
    })
    const written = recorded(doc, () => {
      text.insert(0, "ab")
      text.insert(2, "cd", { bold: true })
      // One that holds things of its own, which are written with it.
      text.insertEmbed(4, new Y.Map([["t", new Y.Text("deep")]]))
      text.insert(5, "ef", { bold: null })
    })
    const removal = recorded(doc, () => text.delete(1, 5))
    const since = recorded(doc, () => text.insert(0, "Q"))
    const back = undoChange(doc, removal, [since], {})
    expect(text.length).toBe(8)

    undoChange(doc, written, [removal, since, back.record], {})

    expect(text.toDelta()).toEqual([{ insert: "Q" }])
  })

  it.each([["as it was", false], ["by the rules", true]])("are all put back %s, and undone again", (_, typed) => {
    const doc = withEmbeds()
    const had = held(doc)
    const removal = recorded(doc, () => {
      listOf(doc, "note").delete(0, 1)
      blocks(doc).delete("a")
    })
    // Something written since sends it the other way.
    const later = typed ? [recorded(doc, () => {
      block(doc, "z", "paragraph", [], [["prop:text", new Y.Text("since")]])
      listOf(doc, "note").push(["z"])
    })] : []

    const back = undoChange(doc, removal, later, {})
    expect(held(doc)).toEqual(had)
    const gone = undoChange(doc, back.record, [], {})
    expect([back.exact, gone.exact, held(doc)]).toEqual([true, true, null])
    undoChange(doc, gone.record, [], {})
    expect(held(doc)).toEqual(had)
  })
})

describe("blocks put back side by side", () => {
  const paragraphs = (...made: string[]) => made.map((id) => block("affine:paragraph", id))
  const remove = (doc: Y.Doc, parent: string, id: string): void => {
    const list = (doc.getMap("blocks").get(parent) as Y.Map<unknown>).get("sys:children") as Y.Array<string>
    list.delete(list.toArray().indexOf(id), 1)
    doc.getMap("blocks").delete(id)
  }

  it("lists each in its own note, where its place follows on from one in another", () => {
    const doc = handMade(
      block("affine:page", "page", ["one", "two"]),
      block("affine:note", "one", ["a", "b", "c"]),
      block("affine:note", "two", ["d", "e", "f"]),
      ...paragraphs("a", "b", "c", "d", "e", "f"),
    )
    const setType = (value: string): void => void (doc.getMap("blocks").get("a") as Y.Map<unknown>).set("prop:type", value)
    // `b` was second in its note and `f` third in the other. With a setting of the change's set again since, what it
    // altered is not put back as it was.
    const record = recorded(doc, () => { remove(doc, "one", "b"); remove(doc, "two", "f"); setType("quote") })
    const later = recorded(doc, () => setType("h1"))
    expect(undoChange(doc, record, [later], {})).toMatchObject({ exact: false, left: [{ block: "a", what: "setting" }] })
    expect([listed(doc, "one"), listed(doc, "two")]).toEqual([["a", "b", "c"], ["d", "e", "f"]])
  })

  it("keeps their order where one whose note has gone joins them at the end of another", () => {
    const doc = handMade(
      block("affine:page", "page", ["one", "two"]),
      block("affine:note", "one", ["a", "b"]),
      block("affine:note", "two", ["c"]),
      ...paragraphs("a", "b", "c"),
    )
    const record = recorded(doc, () => { remove(doc, "one", "b"); remove(doc, "two", "c") })
    const later = recorded(doc, () => remove(doc, "page", "two"))
    expect(undoChange(doc, record, [later], {}).left).toEqual([{ block: "c", what: "moved" }])
    expect(listed(doc, "one")).toEqual(["a", "b", "c"])
  })
})

describe("formatting taken back by the rules", () => {
  it("comes off the words it is on, where those stand apart in one text", () => {
    const text = new Y.Text("one two three")
    const doc = handMade(
      block("affine:page", "page", ["note"]),
      block("affine:note", "note", ["a"]),
      block("affine:paragraph", "a", [], { text }),
    )
    const record = recorded(doc, () => {
      text.format(0, 3, { bold: true })
      text.format(8, 5, { bold: true })
    })
    // Something typed there since.
    const later = recorded(doc, () => text.insert(5, "!"))
    expect(undoChange(doc, record, [later], {}).exact).toBe(false)
    expect(text.toDelta()).toEqual([{ insert: "one t!wo three" }])
  })
})
