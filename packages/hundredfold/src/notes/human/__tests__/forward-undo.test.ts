/** Undo after words were forwarded, or reported, from a change that arrived late, or that they arrived late for. */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { ChangeRecorder, findBreaks, undoChange, type Left } from "../changes.js"
import { loadBlockSuite, type BlockSuite, type Store } from "./blocksuite.js"
import { arrive, authorOf, change, openGateway, type Gateway } from "./forward-world.js"
import type { Op } from "./note-model.js"
import { asOne, closeWorld, openWorld, receive, run, type Person } from "./note-world.js"

let library: BlockSuite
beforeAll(async () => {
  library = await loadBlockSuite()
})

interface Scene {
  gateway: Gateway
  agent: Person
  ben: Person
  cam: Person
}

function scene(): Scene {
  const world = openWorld(library, [
    { kind: "add", id: "b0", parent: "note", index: 0, flavour: "affine:paragraph", text: "above " },
    { kind: "add", id: "b1", parent: "note", index: 1, flavour: "affine:paragraph", text: "hello" },
    { kind: "add", id: "b2", parent: "note", index: 2, flavour: "affine:paragraph", text: "other" },
  ])
  const [agent, ben, cam] = world.people
  cam.offline = true
  return { gateway: openGateway(world), agent, ben, cam }
}

const type = (at: number, text: string): Op => ({ kind: "type", id: "b1", at, text })
const turn: Op = { kind: "turn", id: "b1", newId: "t" }
const join: Op = { kind: "join", id: "b1" }

/** What `person` does, as a change of theirs. */
const does = (s: Scene, person: Person, op: Op): number =>
  change(s.gateway, person, () => run(s.gateway.world, person, op))

/** Cam's offline work arrives, one update at a time. The last is the replacement. */
function arrives(s: Scene): number {
  const all = s.cam.held.splice(0).map((update) => arrive(s.gateway, s.cam, update)!)
  return all.at(-1)!.own
}

/** Whether the last undo put back exactly what was there, by the record's account of it. */
let exact = false

function undo(s: Scene, index: number): number {
  const { history, world } = s.gateway
  const later = history.slice(index + 1).map((one) => one.record)
  const done = undoChange(world.server, history[index].record, later, {})
  exact = done.exact
  history.push({ by: authorOf(s.cam), record: done.record })
  expect(findBreaks(world.server)).toEqual([])
  return history.length - 1
}

const texts = (s: Scene): string =>
  [...s.gateway.world.server.getMap<Y.Map<unknown>>("blocks")]
    .filter(([, block]) => block.get("prop:text"))
    .map(([id, block]) => `${id}=${String(block.get("prop:text"))}`)
    .join(", ")

/** How often each of `words` stands in the note. */
const counts = (s: Scene, words: string): number[] => {
  const all = texts(s).replace(/[a-z0-9]+=/g, "")
  return [...words].map((c) => all.split(c).length - 1)
}

const each = (words: string, times: number): number[] => [...words].map(() => times)

const camDoes = (s: Scene, work: (store: Store) => void): void => asOne(s.gateway.world, s.cam, () => work(s.cam.store))
const block = (store: Store, id: string) => (store.getBlock(id) as { model: never }).model as import("./blocksuite.js").Model

const late: [string, (s: Scene) => void, string][] = [
  ["a change of kind", (s) => run(s.gateway.world, s.cam, turn), "XYZ"],
  ["a join", (s) => run(s.gateway.world, s.cam, join), "XYZ"],
  ["a split", (s) => run(s.gateway.world, s.cam, { kind: "split", id: "b1", at: 3, newId: "s" }), "XYZ"],
  [
    "a selection over two blocks deleted",
    (s) =>
      camDoes(s, (store) => {
        const [first, second] = [block(store, "b0"), block(store, "b1")]
        first.text!.delete(3, 3)
        second.text!.delete(0, 2)
        first.text!.join(second.text!)
        store.deleteBlock(second)
      }),
    "XYZ",
  ],
  [
    "two people's words in one block",
    (s) => {
      does(s, s.agent, type(0, "QR"))
      run(s.gateway.world, s.cam, turn)
    },
    "XYZQR",
  ],
  [
    "a join, the remover's own typing beside them",
    (s) => {
      run(s.gateway.world, s.cam, type(5, "CD"))
      run(s.gateway.world, s.cam, join)
    },
    "XYZCD",
  ],
  [
    "the remover's own typing beside them",
    (s) => {
      run(s.gateway.world, s.cam, type(5, "CD"))
      run(s.gateway.world, s.cam, turn)
    },
    "XYZCD",
  ],
]

describe.each(late)("after %s arrives late", (_name, replaces, words) => {
  /** Ben types XYZ where cam has not seen it, then cam's replacement arrives. */
  function played() {
    const s = scene()
    const typing = does(s, s.ben, type(5, "XYZ"))
    replaces(s)
    const replacement = arrives(s)
    expect(counts(s, words)).toEqual(each(words, 1))
    expect(s.gateway.unplaced).toEqual([])
    return { s, typing, replacement }
  }

  it("has every word once with the replacement undone, and once with that undone", () => {
    const { s, replacement } = played()
    const undone = undo(s, replacement)
    expect(counts(s, words)).toEqual(each(words, 1))
    undo(s, undone)
    expect(counts(s, words)).toEqual(each(words, 1))
    closeWorld(s.gateway.world)
  })

  it("leaves out what was typed and undone, with the replacement undone after, and through redoing each", () => {
    const { s, replacement, typing } = played()
    const noTyping = undo(s, typing)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    const noReplacement = undo(s, replacement)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noReplacement)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noTyping)
    expect(counts(s, words)).toEqual(each(words, 1))
    closeWorld(s.gateway.world)
  })

  it("leaves out what was typed and undone after the replacement was, and has it again through redoing each", () => {
    const { s, replacement, typing } = played()
    const noReplacement = undo(s, replacement)
    const noTyping = undo(s, typing)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noTyping)
    expect(counts(s, words)).toEqual(each(words, 1))
    undo(s, noReplacement)
    expect(counts(s, words)).toEqual(each(words, 1))
    closeWorld(s.gateway.world)
  })
})

const sees: [string, Op, number][] = [
  ["a change of kind", turn, 5],
  ["a join", join, 5],
  ["a split", { kind: "split", id: "b1", at: 3, newId: "s" }, 4],
]

describe.each(sees)("what somebody types into a block without having seen %s of it", (_name, op, at) => {
  /** The agent replaces b1; what cam then does to it offline arrives. */
  function played(work: (s: Scene) => void) {
    const s = scene()
    const replacement = does(s, s.agent, op)
    const before = texts(s)
    work(s)
    const own = arrives(s)
    expect(s.gateway.unplaced).toEqual([])
    // What carried it over is part of that change, and has no record of its own.
    expect(s.gateway.history).toHaveLength(own + 1)
    return { s, replacement, before, own }
  }
  const types = (s: Scene): void => void run(s.gateway.world, s.cam, type(at, "XYZ"))

  it("is theirs to undo, which leaves the note as it was, and to have again", () => {
    const { s, before, own } = played(types)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    const after = texts(s)
    const undone = undo(s, own)
    expect(texts(s)).toBe(before)
    // The record still says how the note was: what was carried over is the change's own writing, not somebody else's.
    expect(exact).toBe(true)
    const redone = undo(s, undone)
    expect(texts(s)).toBe(after)
    undo(s, redone)
    expect(texts(s)).toBe(before)
    closeWorld(s.gateway.world)
  })

  it("is undone, and had again, with the replacement undone in between", () => {
    const { s, replacement, own } = played(types)
    const noReplacement = undo(s, replacement)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    const noTyping = undo(s, own)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noTyping)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    undo(s, noReplacement)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    closeWorld(s.gateway.world)
  })

  it("stays undone with the replacement undone after, and through redoing that", () => {
    const { s, replacement, own } = played(types)
    const noTyping = undo(s, own)
    const noReplacement = undo(s, replacement)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noReplacement)
    expect(counts(s, "XYZ")).toEqual([0, 0, 0])
    undo(s, noTyping)
    expect(counts(s, "XYZ")).toEqual([1, 1, 1])
    closeWorld(s.gateway.world)
  })

  it("is undone with what they typed elsewhere before and after it, in one change", () => {
    const s = scene()
    does(s, s.agent, op)
    const before = texts(s)
    run(s.gateway.world, s.cam, { kind: "type", id: "b2", at: 0, text: "A" })
    run(s.gateway.world, s.cam, type(at, "XYZ"))
    run(s.gateway.world, s.cam, { kind: "type", id: "b2", at: 0, text: "B" })
    s.gateway.open = { recorder: new ChangeRecorder() }
    const own = arrives(s)
    s.gateway.open = undefined
    expect(s.gateway.history).toHaveLength(own + 1)
    expect(counts(s, "ABXYZ")).toEqual(each("ABXYZ", 1))
    const after = texts(s)
    const undone = undo(s, own)
    expect(texts(s)).toBe(before)
    undo(s, undone)
    expect(texts(s)).toBe(after)
    closeWorld(s.gateway.world)
  })

  it("is theirs to undo where it was erasing", () => {
    const { s, before, own } = played((s) => run(s.gateway.world, s.cam, { kind: "erase", id: "b1", at: at - 1, length: 1 }))
    const after = texts(s)
    expect(after).not.toBe(before)
    const undone = undo(s, own)
    expect(texts(s)).toBe(before)
    undo(s, undone)
    expect(texts(s)).toBe(after)
    closeWorld(s.gateway.world)
  })
})

describe("words a page typed into a block joined away, and then took along itself, in one change", () => {
  const paragraphs = (words: string[]): Op[] =>
    words.map((text, index) => ({ kind: "add", id: `p${index}`, parent: "note", index, flavour: "affine:paragraph", text }))

  it.each<[string, Op]>([
    ["typed", { kind: "type", id: "p2", at: 5, text: "XY" }],
    ["dragged there from another block", { kind: "drag", id: "p3", at: 1, length: 2, to: "p2", index: 5 }],
  ])("are gone with that change undone, where they were %s", (_name, first) => {
    const world = openWorld(library, paragraphs(["top ", "above ", "hello", "oXYr"]))
    const [agent, ben, cam] = world.people
    const s: Scene = { gateway: openGateway(world), agent, ben, cam }
    cam.offline = true
    does(s, agent, { kind: "join", id: "p2" })
    const sorted = (): string[] => texts(s).split(", ").sort()
    const before = sorted()
    run(world, cam, first)
    // The join of the block above takes the words along, in the copy that carried them over.
    run(world, cam, { kind: "join", id: "p1" })
    s.gateway.open = { recorder: new ChangeRecorder() }
    const own = arrives(s)
    s.gateway.open = undefined
    const after = sorted()
    const undone = undo(s, own)
    expect(sorted()).toEqual(before)
    undo(s, undone)
    expect(sorted()).toEqual(after)
    closeWorld(world)
  })
})

describe("a page that had seen a split, and sends all it ever deleted", () => {
  const split: Op = { kind: "split", id: "b1", at: 3, newId: "s" }
  const after: [string, (s: Scene) => void][] = [
    ["nothing since", () => {}],
    ["a change of kind since", (s) => byAgent(s, turn)],
    ["a join since", (s) => byAgent(s, join)],
    ["the other half changed since", (s) => byAgent(s, { kind: "turn", id: "s", newId: "u" })],
  ]
  function byAgent(s: Scene, op: Op): void {
    receive(s.gateway.world, s.agent)
    does(s, s.agent, op)
  }

  it.each(after)("moves and erases nothing, with %s", (_name, then) => {
    const s = scene()
    byAgent(s, split)
    receive(s.gateway.world, s.ben)
    s.ben.offline = true
    then(s)
    run(s.gateway.world, s.ben, { kind: "type", id: "b2", at: 0, text: "Z" })
    const before = texts(s)
    // The answer to a sync: what the note lacks, and the whole list of what this page knows to be deleted.
    const { server } = s.gateway.world
    arrive(s.gateway, s.ben, Y.encodeStateAsUpdate(s.ben.store.spaceDoc, Y.encodeStateVector(server)))
    expect(s.gateway.unplaced).toEqual([])
    expect(texts(s)).toBe(before.replace("b2=", "b2=Z"))
    closeWorld(s.gateway.world)
  })
})

/**
 * A split that arrives after somebody typed beside its cut links no copy (see the header of `forward.ts`), so an
 * undo cannot tell that what was erased from the moved half is what it puts back. It says so.
 */
describe("a split that arrived after words were typed beside its cut, and was then undone", () => {
  const split = (at: number, newId: string): Op => ({ kind: "split", id: "b1", at, newId })
  const rejoin = (id: string): Op => ({ kind: "join", id })

  /** Ben types at `typed` unseen, Cam does `ops` in one change, the agent erases `length` characters from `from`. */
  function undone(typed: number, ops: Op[], [id, from, length]: [string, number, number]): Left[] {
    const s = scene()
    does(s, s.ben, type(typed, "X"))
    for (const op of ops) run(s.gateway.world, s.cam, op)
    s.gateway.open = { recorder: new ChangeRecorder() }
    const own = arrives(s)
    s.gateway.open = undefined
    receive(s.gateway.world, s.agent)
    does(s, s.agent, { kind: "erase", id, at: from, length })
    const later = s.gateway.history.slice(own + 1).map((one) => one.record)
    return undoChange(s.gateway.world.server, s.gateway.history[own].record, later, {}).left
  }

  it.each<[string, number, Op[], [string, number, number]]>([
    ["typed at the end, the halves joined", 5, [split(0, "s"), rejoin("s")], ["b1", 4, 2]],
    ["typed inside what moved, the halves joined", 3, [split(0, "s"), rejoin("s")], ["b1", 4, 2]],
  ])("says that erased text may be back: %s", (_how, typed, ops, erased) => {
    expect(undone(typed, ops, erased)).toContainEqual({ block: "b1", what: "back" })
  })

  // The second split links no copy either, so what the first one moved is followed into what the second put in.
  it("says so where the halves were joined and split again, past another late letter", () => {
    const s = scene()
    does(s, s.ben, type(5, "X"))
    for (const op of [split(0, "s"), rejoin("s")]) run(s.gateway.world, s.cam, op)
    s.gateway.open = { recorder: new ChangeRecorder() }
    const own = arrives(s)
    // Right after the word, where the second split is about to cut.
    receive(s.gateway.world, s.ben)
    const moved = String(s.gateway.world.server.getMap<Y.Map<unknown>>("blocks").get("b1")!.get("prop:text"))
    does(s, s.ben, type(moved.indexOf("hello") + 5, "Y"))
    run(s.gateway.world, s.cam, split(0, "u"))
    arrives(s)
    s.gateway.open = undefined
    receive(s.gateway.world, s.agent)
    does(s, s.agent, { kind: "erase", id: "u", at: 3, length: 2 })
    const later = s.gateway.history.slice(own + 1).map((one) => one.record)
    const { left } = undoChange(s.gateway.world.server, s.gateway.history[own].record, later, {})
    expect(left).toContainEqual({ block: "b1", what: "back" })
  })

  it("says nothing of the kind where nothing was erased from what moved", () => {
    // The late letter itself is erased, which the change never held.
    expect(undone(5, [split(0, "s"), rejoin("s")], ["b1", 0, 1])).toEqual([])
  })
})
