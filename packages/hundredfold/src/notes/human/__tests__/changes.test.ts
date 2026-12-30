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
      const listen = (tr: Y.Transaction) => tr.origin === cam.name && recorder.add(tr)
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
      run(world, agent, { kind: "turn", id: "a", newId: "n" })
      expect(agent.held.length).toBe(2)
      const merged = Y.mergeUpdates(agent.held.splice(0))
      let transactions = 0
      world.server.on("afterTransaction", () => transactions++)
      const recorder = new ChangeRecorder()
      world.server.on("afterTransaction", (tr) => recorder.add(tr))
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
      run(world, cam, { kind: "turn", id: "d", newId: "n" })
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
      run(world, cam, { kind: "turn", id: "n", newId: "m" })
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
      block("affine:paragraph", "words"),
    )
    repairTree(doc)
    expect(findBreaks(doc)).toEqual([])
    expect(listed(doc, "page")).toEqual(["surface", "note", "lost-note"])
    expect(listed(doc, "surface")).toEqual(["frame", "picture"])
    expect(listed(doc, "note")).toEqual(["inline", "words"])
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
