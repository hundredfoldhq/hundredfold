/**
 * One person alone, whose every update reaches the gateway before the next thing they do: nothing of theirs is ever
 * late, whatever they undo and redo, so the gateway writes nothing of its own and holds just what the page holds.
 *
 * What the gateway holds is judged against a document that only applies the page's updates. Yjs's own undo can leave a
 * page in another order than its updates say, and such a round ends there: it is no doing of the gateway's.
 *
 * HUNDREDFOLD_NOTES_ALONE_ROUNDS sets how many rounds there are, HUNDREDFOLD_NOTES_ALONE_SEED replays one.
 */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { arrive, change, openGateway, type Gateway } from "./forward-world.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import type { Op } from "./note-model.js"
import { random, type Kind, type Random } from "./note-random.js"
import { makeOp, seedOps } from "./note-random.js"
import { asOne, closeWorld, openWorld, read, receive, run, type Person, type World } from "./note-world.js"

let library: BlockSuite
beforeAll(async () => {
  library = await loadBlockSuite()
})

const KINDS: Kind[] = ["add", "delete", "move", "nest", "unnest", "split", "split", "split", "join", "join", "turn", "text", "text", "text", "text"]

/** What the person's page has just made, sent to the gateway and answered. Says what the gateway did of its own. */
function answered(gateway: Gateway, person: Person, plain: Y.Doc): string[] {
  const own: string[] = []
  for (const update of person.held.splice(0)) {
    Y.applyUpdate(plain, update)
    const arrived = arrive(gateway, person, update)
    if (arrived?.done?.writes.length) own.push(`wrote ${arrived.done.writes.length}`)
  }
  const said = gateway.unplaced.splice(0).map((one) => one.text)
  if (said.length) own.push(`reported ${said.join(",")}`)
  receive(gateway.world, person)
  return own
}

const words = (doc: Y.Doc): string => JSON.stringify([...read(doc).blocks].sort())

function step(world: World, person: Person, rng: Random, log: string[]): void {
  const choice = rng.below(10)
  if (choice < 3) {
    log.push("undo")
    asOne(world, person, () => person.store.undo())
  } else if (choice < 4) {
    log.push("redo")
    asOne(world, person, () => person.store.history.undoManager.redo())
  } else {
    const op = makeOp(rng.pick(KINDS), read(person.store.spaceDoc), rng)
    if (!op) return
    log.push(JSON.stringify(op))
    person.store.captureSync()
    run(world, person, op)
  }
}

function play(seed: number): string[] {
  const rng = random(seed)
  const world = openWorld(library, seedOps(rng), seed)
  const gateway = openGateway(world)
  const person = world.people[0]
  person.offline = true
  const plain = new Y.Doc()
  Y.applyUpdate(plain, Y.encodeStateAsUpdate(world.server))
  const log: string[] = []
  try {
    for (let at = 0; at < 40; at++) {
      step(world, person, rng, log)
      const own = answered(gateway, person, plain)
      const server = words(world.server)
      if (own.length || server !== words(plain)) {
        return [`seed ${seed} step ${at}: ${own.join("; ")}${server === words(plain) ? "" : " differs"}\n  ${log.slice(-8).join("\n  ")}`]
      }
      if (words(person.store.spaceDoc) !== server) {
        astray.push(seed)
        return []
      }
    }
    return []
  } catch (error) {
    return [`seed ${seed}: ${String(error)}\n  ${log.slice(-8).join("\n  ")}`]
  } finally {
    closeWorld(world)
  }
}

/** Rounds that ended because the page was no longer what its own updates make. */
const astray: number[] = []
const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_ALONE_ROUNDS ?? 200)
const SEED = Number(process.env.HUNDREDFOLD_NOTES_ALONE_SEED ?? 0)

describe("one person alone", () => {
  it("has a gateway that holds what their page holds and writes nothing of its own", { timeout: 3_600_000 }, () => {
    const failed: string[] = []
    let count = 0
    for (let seed = SEED || 1; seed <= (SEED || ROUNDS); seed++) {
      const found = play(seed)
      if (found.length) count++
      if (failed.length < 6) failed.push(...found)
    }
    console.log(`${count} of ${ROUNDS} rounds failed; Yjs left the page astray in ${astray.length}: ${astray.slice(0, 10)}`)
    expect(failed).toEqual([])
  })
})

/** A note, a gateway for it, and pages on it that hear only when told. */
function held(ops: Op[]) {
  const world = openWorld(library, ops, 7)
  const gateway = openGateway(world)
  const [person, other] = world.people
  person.offline = other.offline = true
  const plain = new Y.Doc()
  Y.applyUpdate(plain, Y.encodeStateAsUpdate(world.server))
  const does = (who: Person, op: Op): void => {
    who.store.captureSync()
    run(world, who, op)
  }
  const undo = (who: Person): void => asOne(world, who, () => who.store.undo())
  const redo = (who: Person): void => asOne(world, who, () => who.store.history.undoManager.redo())
  /** Sends what a page has made and answers it: nothing of the gateway's own, and both hold the same. */
  const settles = (who: Person = person): void => {
    expect(answered(gateway, who, plain)).toEqual([])
    expect(words(world.server)).toBe(words(who.store.spaceDoc))
  }
  return { world, gateway, person, other, plain, does, undo, redo, settles }
}

const texts = (doc: Y.Doc): string[] =>
  blocksUnder(doc).map((id) => String(doc.getMap<Y.Map<unknown>>("blocks").get(id)!.get("prop:text")))
const blocksUnder = (doc: Y.Doc): string[] =>
  (doc.getMap<Y.Map<unknown>>("blocks").get("note")!.get("sys:children") as Y.Array<string>).toArray()
const paragraph = (id: string, text: string, index = 0): Op =>
  ({ kind: "add", id, parent: "note", index, flavour: "affine:paragraph", text })
const typing = (id: string, at: number, text: string): Op => ({ kind: "type", id, at, text })

describe("taking back what one did", () => {
  it.each([0, 1, 2])("takes a split at %i back, and then the typing before it", (at) => {
    const { world, person, does, undo, settles } = held([paragraph("b1", "")])
    does(person, typing("b1", 0, "ab"))
    settles()
    does(person, { kind: "split", id: "b1", at, newId: "b2" })
    settles()
    undo(person)
    settles()
    expect(texts(world.server)).toEqual(["ab"])
    undo(person)
    settles()
    expect(texts(world.server)).toEqual([""])
  })

  it("takes a join back, and then the typing before it", () => {
    const { world, person, does, undo, settles } = held([paragraph("b1", "ab"), paragraph("b2", "", 1)])
    does(person, typing("b2", 0, "cd"))
    settles()
    does(person, { kind: "join", id: "b2" })
    settles()
    undo(person)
    settles()
    undo(person)
    settles()
    expect(texts(world.server)).toEqual(["ab", ""])
  })

  it("takes a change of kind back, and then the typing before it", () => {
    const { world, person, does, undo, settles } = held([paragraph("b1", "")])
    does(person, typing("b1", 0, "ab"))
    settles()
    does(person, { kind: "turn", id: "b1", newId: "b2" })
    settles()
    undo(person)
    settles()
    undo(person)
    settles()
    expect(texts(world.server)).toEqual([""])
  })

  it("takes it back after an agent has saved in between", () => {
    const { world, gateway, person, other, plain, does, undo, settles } = held([paragraph("b1", "")])
    does(person, typing("b1", 0, "ab"))
    settles()
    does(person, { kind: "split", id: "b1", at: 1, newId: "b2" })
    settles()
    receive(world, other)
    change(gateway, other, () => {
      does(other, typing("b2", 1, " and the agent's"))
      for (const update of other.held.splice(0)) {
        Y.applyUpdate(world.server, update, other.name)
        Y.applyUpdate(plain, update)
      }
    })
    receive(world, person)
    undo(person)
    settles()
    undo(person)
    settles()
  })

  it("takes back what was taken back, again and again", () => {
    const { world, person, does, undo, redo, settles } = held([paragraph("b1", "")])
    does(person, typing("b1", 0, "ab"))
    settles()
    does(person, { kind: "split", id: "b1", at: 1, newId: "b2" })
    settles()
    for (const step of [undo, redo, undo, undo, redo, redo, undo, undo]) {
      step(person)
      settles()
    }
    expect(texts(world.server)).toEqual([""])
  })

  it("still carries on what somebody behind types into the part that was moved", () => {
    const { world, gateway, person, other, plain, does, undo, settles } = held([paragraph("b1", "abcd")])
    does(person, { kind: "split", id: "b1", at: 2, newId: "b2" })
    settles()
    does(other, typing("b1", 3, "X"))
    for (const update of other.held.splice(0)) {
      Y.applyUpdate(plain, update)
      arrive(gateway, other, update)
    }
    expect(texts(world.server)).toEqual(["ab", "cXd"])
    // Whoever split takes it back without having heard of that: what they had not seen goes where their words went back.
    undo(person)
    for (const update of person.held.splice(0)) arrive(gateway, person, update)
    expect(texts(world.server)).toEqual(["abcXd"])
    expect(gateway.unplaced).toEqual([])
  })

  it("takes somebody who has written beside what a split made as having seen it", () => {
    const { world, person, other, does, settles } = held([paragraph("b1", "abcd")])
    does(person, { kind: "split", id: "b1", at: 0, newId: "b2" })
    settles()
    receive(world, other)
    does(other, typing("b2", 4, "!"))
    settles(other)
    does(other, typing("b1", 0, "new"))
    settles(other)
    expect(texts(world.server)).toEqual(["new", "abcd!"])
  })
})
