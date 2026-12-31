/** Undo after words were forwarded, or reported, from a change that arrived late, or that they arrived late for. */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { findBreaks, undoChange } from "../changes.js"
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

function undo(s: Scene, index: number): number {
  const { history, world } = s.gateway
  const later = history.slice(index + 1).map((one) => one.record)
  const done = undoChange(world.server, history[index].record, later, {})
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
