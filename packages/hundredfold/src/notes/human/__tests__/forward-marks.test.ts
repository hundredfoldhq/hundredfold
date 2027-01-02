/**
 * Late words keep exactly the marks their typist saw, wherever they are put; late typing into a split; and what a large
 * paste or a large moved stretch costs.
 */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { forwardLate } from "../forward.js"
import { giveMarks } from "../forward-marks.js"
import { takenOut, type Taken } from "../taken-out.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { arrive, change, openGateway } from "./forward-world.js"
import { marksIn } from "./live-world.js"
import type { Op } from "./note-model.js"
import { asOne, closeWorld, openWorld, receive, run, type Person } from "./note-world.js"

let library: BlockSuite
beforeAll(async () => {
  library = await loadBlockSuite()
})

interface Text {
  insert(words: string, at: number, attributes?: object): void
}
const textOf = (person: Person, id: string): Text => (person.store.getBlock(id) as unknown as { model: { text: Text } }).model.text

function scene() {
  const world = openWorld(library, [
    { kind: "add", id: "b0", parent: "note", index: 0, flavour: "affine:paragraph", text: "above " },
    { kind: "add", id: "b1", parent: "note", index: 1, flavour: "affine:paragraph", text: "milk and eggs" },
  ])
  const [agent, ben, cam] = world.people
  return { world, gateway: openGateway(world), agent, ben, cam }
}
type Scene = ReturnType<typeof scene>

/** Each character of the block with what is on it, as the gateway or a person has it. */
function marked(doc: Y.Doc, id: string): [string, unknown][] {
  const text = doc.getMap<Y.Map<unknown>>("blocks").get(id)!.get("prop:text") as Y.Text
  const delta = text.toDelta() as { insert: string; attributes?: object }[]
  return delta.flatMap(({ insert, attributes }) => [...insert].map((c): [string, unknown] => [c, attributes ?? {}]))
}

const writes = (s: Scene, person: Person, words: string, at: number, attributes: object = {}): void =>
  asOne(s.world, person, () => textOf(person, "b1").insert(words, at, attributes))

const MARKS: [string, string, object][] = [
  ["bold", "LK", { bold: true }],
  ["a link", "LK", { link: "https://x.test" }],
  ["a mention", " ", { reference: { type: "LinkedPage", pageId: "p1" } }],
]

/** Where the marked words are put, and where the late ones are then typed, by how long the marked words are. */
const PLACES: [string, number, (length: number) => number][] = [
  ["after it, at the end", 13, (length) => 13 + length],
  ["after it, before more words", 4, (length) => 4 + length],
  ["before it", 4, () => 4],
]

const turn: Op = { kind: "turn", id: "b1", newId: "two" }
const join: Op = { kind: "join", id: "b1" }

describe.each(MARKS)("plain words typed late beside %s", (_name, words, attributes) => {
  describe.each(PLACES)("%s", (_where, markAt, typeAt) => {
    /** Everybody has seen the marked words. */
    function prepared(): Scene {
      const s = scene()
      change(s.gateway, s.agent, () => writes(s, s.agent, words, markAt, attributes))
      for (const person of [s.ben, s.cam]) receive(s.world, person)
      return s
    }
    const expected = (s: Scene, op: Op, seen: [string, unknown][]) =>
      op.kind === "join" ? [...marked(s.ben.store.spaceDoc, "b0").slice(0, 6), ...seen] : seen

    it.each([turn, join])("keep what was on them when the $kind came first", (op) => {
      const s = prepared()
      s.cam.offline = true
      writes(s, s.cam, "HI", typeAt(words.length))
      const seen = marked(s.cam.store.spaceDoc, "b1")
      change(s.gateway, s.agent, () => run(s.world, s.agent, op))
      for (const update of s.cam.held.splice(0)) arrive(s.gateway, s.cam, update)
      expect(marked(s.world.server, op.kind === "join" ? "b0" : "two")).toEqual(expected(s, op, seen))
      expect(s.gateway.unplaced).toEqual([])
      closeWorld(s.world)
    })

    it.each([turn, join])("keep what was on them when the $kind comes late", (op) => {
      const s = prepared()
      s.cam.offline = true
      change(s.gateway, s.ben, () => writes(s, s.ben, "HI", typeAt(words.length)))
      receive(s.world, s.ben)
      const seen = marked(s.ben.store.spaceDoc, "b1")
      const want = expected(s, op, seen)
      run(s.world, s.cam, op)
      for (const update of s.cam.held.splice(0)) arrive(s.gateway, s.cam, update)
      expect(marked(s.world.server, op.kind === "join" ? "b0" : "two")).toEqual(want)
      expect(s.gateway.unplaced).toEqual([])
      closeWorld(s.world)
    })
  })
})

const split: Op = { kind: "split", id: "b1", at: 4, newId: "two" }

describe("typing that arrives after a split of the paragraph", () => {
  const spelled = (doc: Y.Doc, id: string): string => marked(doc, id).map(([c]) => c).join("")

  it.each([["plain", "HI", {}], ...MARKS])("%s: each half gets what was typed in it, with its marks", (_name, words, attributes) => {
    const s = scene()
    s.cam.offline = true
    writes(s, s.cam, words, 9, attributes)
    writes(s, s.cam, words, 2, attributes)
    const seen = marked(s.cam.store.spaceDoc, "b1")
    change(s.gateway, s.agent, () => run(s.world, s.agent, split))
    for (const update of s.cam.held.splice(0)) arrive(s.gateway, s.cam, update)
    const cut = 4 + words.length
    expect(marked(s.world.server, "b1")).toEqual(seen.slice(0, cut))
    expect(marked(s.world.server, "two")).toEqual(seen.slice(cut))
    expect(s.gateway.unplaced).toEqual([])
    closeWorld(s.world)
  })

  /** `types` are what cam typed; the split has reached the gateway first, and then cam's updates, one by one or as one. */
  function arrivesSplit(s: Scene, merged: boolean): void {
    const seen = marked(s.cam.store.spaceDoc, "b1")
    change(s.gateway, s.agent, () => run(s.world, s.agent, split))
    const held = s.cam.held.splice(0)
    for (const update of merged ? [Y.mergeUpdates(held)] : held) arrive(s.gateway, s.cam, update)
    expect(spelled(s.world.server, "b1")).toBe("milk")
    expect(marked(s.world.server, "two")).toEqual(seen.slice(4))
    expect(s.gateway.unplaced).toEqual([])
    closeWorld(s.world)
  }

  it.each(MARKS)("takes plain words typed just before %s that was there", (_name, words, attributes) => {
    const s = scene()
    change(s.gateway, s.agent, () => writes(s, s.agent, words, 9, attributes))
    receive(s.world, s.cam)
    s.cam.offline = true
    writes(s, s.cam, "X ", 9)
    arrivesSplit(s, false)
  })

  it.each(MARKS)("takes plain words typed in front of %s of their own", (_name, words, attributes) => {
    const s = scene()
    s.cam.offline = true
    writes(s, s.cam, words, 9, attributes)
    writes(s, s.cam, "X ", 9)
    arrivesSplit(s, false)
  })

  const CORRECTIONS: [string, [string, number][]][] = [
    ["words in front of their own", [["world", 9], ["hello ", 9]]],
    ["a letter into their own word", [["SIE ", 9], ["T", 11]]],
    ["words in front of their own, twice over", [["c ", 9], ["b ", 9], ["a ", 9]]],
  ]

  describe.each(CORRECTIONS)("takes %s", (_name, typed) => {
    it.each([
      ["sent one by one", false],
      ["as one update, as an answer to a sync is", true],
    ])("%s", (_how, merged) => {
      const s = scene()
      s.cam.offline = true
      for (const [words, at] of typed) writes(s, s.cam, words, at)
      arrivesSplit(s, merged)
    })
  })

  it("moves words typed key by key into the second half, in their order", () => {
    const s = scene()
    s.cam.offline = true
    ;[..."SITE "].forEach((c, i) => writes(s, s.cam, c, 9 + i))
    change(s.gateway, s.agent, () => run(s.world, s.agent, split))
    for (const update of s.cam.held.splice(0)) arrive(s.gateway, s.cam, update)
    expect([spelled(s.world.server, "b1"), spelled(s.world.server, "two")]).toEqual(["milk", " and SITE eggs"])
    closeWorld(s.world)
  })
})

describe("what it costs", () => {
  it("keeps the order of a large late paste in as little as that of a small one", () => {
    const s = scene()
    s.cam.offline = true
    writes(s, s.cam, "x".repeat(20_000), 5)
    change(s.gateway, s.agent, () => run(s.world, s.agent, turn))
    for (const update of s.cam.held.splice(0)) arrive(s.gateway, s.cam, update)
    const entries = s.gateway.history.flatMap(({ record }) => record.gone ?? [])
    expect(entries.length).toBeLessThan(4)
    expect(JSON.stringify(entries).length).toBeLessThan(1_000)
    expect(marked(s.world.server, "two")).toHaveLength(20_013)
    closeWorld(s.world)
  }, 30_000)

  it("answers a sync at once where a split moved a great many letters", () => {
    const s = scene()
    change(s.gateway, s.agent, () => writes(s, s.agent, "x".repeat(20_000), 13))
    receive(s.world, s.agent)
    change(s.gateway, s.agent, () => run(s.world, s.agent, split))
    receive(s.world, s.agent)
    const { server } = s.world
    const answer = Y.encodeStateAsUpdate(s.agent.store.spaceDoc, Y.encodeStateVector(server))
    const start = performance.now()
    const arrived = arrive(s.gateway, s.agent, answer)
    // Looking through the whole stretch for each letter of it took most of a minute.
    expect(performance.now() - start).toBeLessThan(5_000)
    expect(arrived?.writes ?? []).toEqual([])
    closeWorld(s.world)
  }, 60_000)
})

describe("records that cannot be read", () => {
  it("cost the names, not the report", () => {
    const s = scene()
    s.cam.offline = true
    writes(s, s.cam, "HI", 5)
    change(s.gateway, s.agent, () => run(s.world, s.agent, turn))
    const { server } = s.world
    const update = Y.diffUpdate(s.cam.held.splice(0)[0], Y.encodeStateVector(server))
    let taken: Taken = { late: [], unseen: new Set() }
    server.once("afterTransaction", (tr: Y.Transaction) => (taken = takenOut(tr, update)))
    let added: [number, number, number][] = []
    server.once("afterTransaction", (tr: Y.Transaction) => {
      added = [...tr.afterState].flatMap(([client, end]): [number, number, number][] => {
        const start = tr.beforeState.get(client) ?? 0
        return end > start ? [[client, start, end - start]] : []
      })
    })
    Y.applyUpdate(server, update)
    const done = forwardLate({
      noteId: "note", doc: server, update, sent: update, added, taken, by: { person: "cam" },
      records: () => {
        throw new Error("unreadable")
      },
    })
    expect(done?.unplaced).toEqual([{ by: { person: "cam" }, block: null, text: "HI", units: expect.any(Array) }])
    closeWorld(s.world)
  })
})

describe.each(["constructor", "toString", "__proto__"])("late words with a mark named %s", (key) => {
  // A computed key is the object's own, whatever the name.
  const typeMarked = (s: Scene, person: Person): void => writes(s, person, "HI", 4, { [key]: 1 })
  const read = (doc: Y.Doc, id: string): string[] =>
    marksIn(doc.getMap<Y.Map<unknown>>("blocks").get(id)!.get("prop:text") as Y.Text)

  it("have it where they are carried", () => {
    const s = scene()
    s.cam.offline = true
    typeMarked(s, s.cam)
    const seen = read(s.cam.store.spaceDoc, "b1")
    expect(seen).toContain(`H[${key}=1]`)
    change(s.gateway, s.agent, () => run(s.world, s.agent, turn))
    for (const update of s.cam.held.splice(0)) arrive(s.gateway, s.cam, update)
    expect(read(s.world.server, "two")).toEqual(seen)
    expect(s.gateway.unplaced).toEqual([])
    closeWorld(s.world)
  })

  it("have it where the replacement is what comes late", () => {
    const s = scene()
    s.cam.offline = true
    change(s.gateway, s.ben, () => typeMarked(s, s.ben))
    const seen = read(s.world.server, "b1")
    run(s.world, s.cam, turn)
    for (const update of s.cam.held.splice(0)) arrive(s.gateway, s.cam, update)
    expect(read(s.world.server, "two")).toEqual(seen)
    expect(s.gateway.unplaced).toEqual([])
    closeWorld(s.world)
  })
})

describe("marks put on words just written", () => {
  it("go to each of them where it stands, past what has been erased", () => {
    const doc = new Y.Doc()
    const text = doc.getText("words")
    text.insert(0, "aaaaaaa")
    text.delete(0, 1)
    /** One letter written at `at`, which is to be bold. */
    const bold = (at: number) => {
      const clock = Y.getState(doc.store, doc.clientID)
      text.insert(at, "x")
      return { clock, length: 1, marks: { bold: true } }
    }
    giveMarks(text, doc.clientID, [bold(2), bold(5)])
    const marked = { insert: "x", attributes: { bold: true } }
    expect(text.toDelta()).toEqual([{ insert: "aa" }, marked, { insert: "aa" }, marked, { insert: "aa" }])
  })
})
