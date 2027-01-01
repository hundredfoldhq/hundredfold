/**
 * Random rounds of late typing, and of replacements that arrive late, with three people, against a plain model that
 * shares no code with `forward.ts`: every word the gateway accepted is in the note once or was reported to its typist,
 * all copies agree, the tree is sound, and a page that answers a sync changes nothing.
 *
 * HUNDREDFOLD_NOTES_FORWARD_ROUNDS sets how many rounds there are of each kind (2000 for the long run, which takes a
 * few minutes; run it in two halves with `-t late` and `-t 'note$'`). HUNDREDFOLD_NOTES_FORWARD_SEED replays one
 * round, by the seed a failure printed.
 */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { findBreaks } from "../changes.js"
import { arrive, change, openGateway, type Gateway } from "./forward-world.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import type { Op } from "./note-model.js"
import { random, type Random } from "./note-random.js"
import { closeWorld, openWorld, read, receive, run, type Person, type World } from "./note-world.js"

/** The model: each block is a list of characters, erased ones kept. A character is its own name. */
interface Entry {
  c: string
  by: string
  erased: boolean
  /** A copy nothing links the original to: late typing cannot find it. */
  detached?: true
}
type Model = Map<string, Entry[]>

interface Typed {
  c: string
  block: string
  left: string | null
  right: string | null
}
type Held = { update: Uint8Array; typed: Typed[]; erased: string[] }

interface Round {
  world: World
  gateway: Gateway
  model: Model
  renamed: Map<string, string>
  joined: Map<string, string>
  queues: Map<Person, Held[]>
  sent: Set<Held>
  /** By person, what the model has not had yet, in the order it was made. */
  made: Map<Person, Held[]>
  lost: Set<string>
  /** For each character typed, what its typist saw to the left and to the right of it. */
  saw: Map<string, [before: string, after: string]>
  /** By person and block, the characters they have had there, those they erased included. */
  had: Map<string, string[]>
  /** In a copy no link leads to, so an erasure heard later is not carried to it. */
  unlinked: Set<string>
  /** Erased by somebody, which may be heard before the typing. */
  unwanted: Set<string>
  log: string[]
}

let library: BlockSuite
beforeAll(async () => {
  library = await loadBlockSuite()
})

const find = (model: Model, c: string): [string, number] | null => {
  for (const [block, entries] of model) {
    const at = entries.findIndex((entry) => entry.c === c && !entry.detached)
    if (at >= 0) return [block, at]
  }
  return null
}

const textOf = (_world: World, doc: Y.Doc, id: string): string =>
  String(doc.getMap<Y.Map<unknown>>("blocks").get(id)!.get("prop:text"))
const blocksUnder = (doc: Y.Doc): string[] =>
  (doc.getMap<Y.Map<unknown>>("blocks").get("note")!.get("sys:children") as Y.Array<string>).toArray()

/** Delivers one held update the way the gateway would, and tells the model once it is in. */
function deliver(round: Round, person: Person, held: Held): void {
  round.log.push(`  -> ${person.name} ${held.typed.map((t) => `${t.c}(${t.left},${t.right})`).join("")}${held.erased.length ? ` -${held.erased.join("")}` : ""}`)
  arrive(round.gateway, person, held.update, () => {
    round.sent.add(held)
    for (const c of held.erased) round.unwanted.add(c)
    const made = round.made.get(person)!
    while (made.length && round.sent.has(made[0])) applyTyping(round, person, made.shift()!)
    applyErasures(round)
  })
}

function applyTyping(round: Round, person: Person, held: Held): void {
  const { model } = round
  for (const typed of held.typed) {
    const entry = { c: typed.c, by: person.name, erased: false }
    const left = typed.left ? find(model, typed.left) : null
    const right = typed.right ? find(model, typed.right) : null
    if (left) model.get(left[0])!.splice(left[1] + 1, 0, entry)
    else if (right) model.get(right[0])!.splice(right[1], 0, entry)
    else placeAlone(round, typed.block, entry)
  }
}

/** A character with no neighbour goes to the block that took its block's place, if one did. */
function placeAlone(round: Round, typedIn: string, entry: Entry): void {
  let block = typedIn
  while (round.renamed.has(block)) block = round.renamed.get(block)!
  // A block that was joined to another went there with the words it had.
  while (round.joined.has(block)) block = round.joined.get(block)!
  const entries = round.model.get(block)
  if (entries) entries.push(entry)
  else round.lost.add(entry.c)
}

function applyErasures({ model, unwanted, unlinked }: Round): void {
  for (const entries of model.values()) {
    for (const entry of entries) if (unwanted.has(entry.c) && !unlinked.has(entry.c)) entry.erased = true
  }
}

/** Something a person who has not heard of anything types or erases. */
function type(round: Round, person: Person, rng: Random): void {
  const doc = person.store.spaceDoc
  const block = rng.pick(blocksUnder(doc))
  const text = textOf(round.world, doc, block)
  const from = person.held.length
  let typed: Typed[] = []
  let erased: string[] = []
  let op: Op
  const key = `${person.name} ${block}`
  const had = round.had.get(key) ?? [...text]
  round.had.set(key, had)
  if (text && rng.chance(0.25)) {
    const at = rng.below(text.length)
    const length = 1 + rng.below(Math.min(3, text.length - at))
    erased = [...text.slice(at, at + length)]
    op = { kind: "erase", id: block, at, length }
  } else {
    // Mostly at the end, where people type.
    const at = rng.chance(0.5) ? text.length : rng.below(text.length + 1)
    const words = rng.text(1 + rng.below(3))
    // As Yjs has it: after what was erased where the cursor stands.
    const spot = at < text.length ? had.indexOf(text[at]) : had.length
    typed = [...words].map((c, i) => ({
      c,
      block,
      left: i ? words[i - 1] : (had[spot - 1] ?? null),
      right: had[spot] ?? null,
    }))
    had.splice(spot, 0, ...words)
    ;[...words].forEach((c, i) => round.saw.set(c, [text.slice(0, at) + words.slice(0, i), text.slice(at)]))
    op = { kind: "type", id: block, at, text: words }
  }
  run(round.world, person, op)
  const updates = person.held.splice(from)
  const held = { update: updates[0], typed, erased }
  round.queues.get(person)!.push(held)
  // Only what types takes clocks, and so has others wait for it.
  if (typed.length) round.made.get(person)!.push(held)
  round.log.push(`${person.name} ${JSON.stringify(op)}`)
}

type Kind = "turn" | "join" | "split"

/** Something the agent does, seeing all the gateway has, or all it had before `meanwhile`. */
function replace(round: Round, kind: Kind | "erase" | "type", rng: Random, meanwhile?: () => void): boolean {
  const { world, model } = round
  const agent = world.people[0]
  receive(world, agent)
  const doc = agent.store.spaceDoc
  const blocks = blocksUnder(doc)
  const at = rng.below(blocks.length)
  const id = blocks[at]
  const text = textOf(world, doc, id)
  if (meanwhile) {
    meanwhile()
    return replaceLate(round, kind as Kind, blocks, at, rng)
  }
  const entries = model.get(id)!
  const entryOf = (i: number): Entry => entries.find((entry) => entry.c === text[i])!
  // If the model and the note disagree about where a character is, the end of the round says so.
  if ([...text].some((c) => !entries.some((entry) => entry.c === c))) return false
  let op: Op
  if (kind === "turn") {
    const newId = rng.id()
    op = { kind, id, newId }
    model.set(newId, entries)
    model.delete(id)
    round.renamed.set(id, newId)
  } else if (kind === "join") {
    if (!at) return false
    op = { kind, id }
    // Nothing links a block that had no words left to where it went.
    if (entries.some((entry) => !entry.erased)) {
      round.joined.set(id, blocks[at - 1])
      model.get(blocks[at - 1])!.push(...entries)
    }
    model.delete(id)
  } else if (kind === "split") {
    if (!text) return false
    const where = rng.below(text.length)
    const newId = rng.id()
    op = { kind, id, at: where, newId }
    const from = entries.indexOf(entryOf(where))
    model.set(newId, entries.splice(from))
  } else if (kind === "erase") {
    if (!text) return false
    const where = rng.below(text.length)
    const length = 1 + rng.below(text.length - where)
    op = { kind, id, at: where, length }
    for (let i = where; i < where + length; i++) entryOf(i).erased = true
  } else {
    const where = rng.below(text.length + 1)
    const c = rng.text(1)
    op = { kind: "type", id, at: where, text: c }
    round.saw.set(c, [text.slice(0, where), text.slice(where)])
    const before = where ? entries.indexOf(entryOf(where - 1)) + 1 : 0
    entries.splice(before, 0, { c, by: "agent", erased: false })
  }
  change(round.gateway, agent, () => run(world, agent, op))
  round.log.push(`agent ${JSON.stringify(op)}`)
  return true
}

/** The model for a split made by somebody who had not seen all of the block. */
function modelSplitLate(round: Round, id: string, newId: string, moved: string[]): void {
  const { world, model } = round
  const entries = model.get(id)!
  // A split adds nothing beside the words it did not see, so nothing shows them unseen, and no copy is told.
  const missed =
    moved.some((c) => entries.some((entry) => entry.c === c && entry.erased)) ||
    !textOf(world, world.server, id).endsWith(moved.join(""))
  if (missed) forgetLinks(round, moved)
  const from = entries.findIndex((entry) => entry.c === moved[0])
  model.set(newId, entries.splice(from))
}

/** A copy of a character erased meanwhile brings it back: only that nothing is lost or said twice is checked. */
function forgetLinks(round: Round, moved: string[]): void {
  for (const held of round.model.values()) for (const entry of held) if (moved.includes(entry.c)) entry.erased = false
  for (const c of moved) round.unlinked.add(c)
}

/** The model for a change of kind or a join made by somebody who had not seen all of the block. */
function modelReplacedLate(round: Round, id: string, target: string, kind: Kind, saw: string): void {
  const { model } = round
  const entries = model.get(id)!
  const unseen = entries.filter((entry) => !saw.includes(entry.c) && !entry.erased)
  // An empty block turned is known by its place; joined away, it says nothing of where its words would go. Nor does one
  // of which every letter the sender saw has been erased: none can be read, to tell that the copy is of them.
  const linked = saw.length ? entries.some((entry) => saw.includes(entry.c) && !entry.erased) : kind === "turn"
  // A letter somebody erased meanwhile is back with the copy, and its erasure has been heard.
  for (const entry of entries) {
    if (!saw.includes(entry.c) || !entry.erased) continue
    entry.erased = false
    round.unlinked.add(entry.c)
  }
  model.delete(id)
  if (linked) {
    if (kind === "turn") {
      model.set(target, entries)
      round.renamed.set(id, target)
    } else {
      model.get(target)!.push(...entries)
      round.joined.set(id, target)
    }
  } else {
    // The copy is all that is there; what the sender had not seen is to be reported.
    for (const entry of unseen) round.lost.add(entry.c)
    const copy = [...saw].map((c) => ({ c, by: find(model, c) ? "agent" : "seed", erased: false, detached: true as const }))
    if (kind === "turn") model.set(target, copy)
    else model.get(target)!.push(...copy)
    for (const c of saw) round.unlinked.add(c)
  }
  round.log.push(`agent, late ${kind} ${id} ${linked ? "" : "missed"}`)
}

/** A replacement the agent made of the block at `at`, seeing `saw`, which arrives after others have typed there. */
function replaceLate(round: Round, kind: Kind, blocks: string[], at: number, rng: Random): boolean {
  const { world } = round
  const agent = world.people[0]
  const id = blocks[at]
  const saw = textOf(world, agent.store.spaceDoc, id)
  if ((kind === "join" && !at) || (kind === "split" && !saw)) return false
  const where = kind === "split" ? rng.below(saw.length) : 0
  const newId = kind === "join" ? blocks[at - 1] : rng.id()
  const op: Op =
    kind === "turn" ? { kind, id, newId } : kind === "split" ? { kind, id, at: where, newId } : { kind: "join", id }
  round.log.push(`saw ${saw} gateway ${textOf(world, world.server, id)}`)
  agent.offline = true
  run(world, agent, op)
  agent.offline = false
  const update = agent.held.splice(0)
  if (kind === "split") modelSplitLate(round, id, newId, [...saw.slice(where)])
  else modelReplacedLate(round, id, newId, kind, saw)
  for (const one of update) arrive(round.gateway, agent, one)
  return true
}

function openRound(seed: number): Round & { rng: Random } {
  const rng = random(seed)
  const ops: Op[] = []
  const count = 2 + rng.below(3)
  for (let i = 0; i < count; i++) {
    const flavour = rng.pick(["affine:paragraph", "affine:list"])
    ops.push({ kind: "add", id: rng.id(), parent: "note", index: i, flavour, text: rng.text(rng.below(6)) })
  }
  const world = openWorld(library, ops, seed)
  const model: Model = new Map(
    ops.map((op) => {
      const add = op as Extract<Op, { kind: "add" }>
      return [add.id, [...add.text].map((c) => ({ c, by: "seed", erased: false }))]
    }),
  )
  const queues = new Map(world.people.slice(1).map((person) => [person, [] as Held[]]))
  for (const person of queues.keys()) person.offline = true
  return { rng, world, gateway: openGateway(world), model, renamed: new Map(), joined: new Map(), queues, sent: new Set(), made: new Map(world.people.map((person) => [person, [] as Held[]])), lost: new Set(), unlinked: new Set(), saw: new Map(), had: new Map(), unwanted: new Set(), log: [] }
}

/**
 * Each character typed stands after all its typist saw to its left and before all they saw to its right. Not of a letter
 * that a late copy brought back after it was erased: nothing says any more that it is the same.
 */
function disordered(texts: string[], { saw, unlinked }: Round): string {
  let wrong = ""
  for (const text of texts) {
    for (let at = 0; at < text.length; at++) {
      const [before, after] = saw.get(text[at]) ?? ["", ""]
      const early = [...before].some((c) => !unlinked.has(c) && text.indexOf(c) > at)
      const late = [...after].some((c) => !unlinked.has(c) && text.includes(c) && text.indexOf(c) < at)
      if (early || late) wrong += text[at]
    }
  }
  return wrong
}

/** The same characters, and those of the seed in the same order. */
const content = (text: string, seeded: (c: string) => boolean): string =>
  JSON.stringify([[...text].sort().join(""), [...text].filter(seeded).join("")])

function play(seed: number, kind: Kind, late = false): { round: Round; problems: string[] } {
  const round = openRound(seed)
  const { rng, queues } = round
  const people = [...queues.keys()]
  const sendOne = (person: Person): void => {
    const queue = queues.get(person)!
    if (!queue.length) return
    // Now and then two arrive the wrong way round, or one comes again.
    const late = queue.length > 1 && rng.chance(0.15) ? 1 : 0
    const [held] = queue.splice(late, 1)
    deliver(round, person, held)
    if (rng.chance(0.1)) deliver(round, person, held)
  }
  let replacements = 0
  const wanted = 1 + rng.below(3)
  for (let step = 0; step < 14 || replacements < wanted; step++) {
    const roll = rng.below(10)
    if (roll < 4) type(round, rng.pick(people), rng)
    else if (roll < 6) sendOne(rng.pick(people))
    else if (roll < 8 && replacements < wanted) {
      const meanwhile = (): void => {
        for (let i = rng.below(5); i >= 0; i--) {
          type(round, rng.pick(people), rng)
          if (rng.chance(0.8)) sendOne(rng.pick(people))
        }
      }
      if (replace(round, kind, rng, late ? meanwhile : undefined)) replacements++
    } else if (roll === 8) replace(round, "erase", rng)
    else replace(round, "type", rng)
    if (step > 60) break
  }
  for (const person of people) while (queues.get(person)!.length) sendOne(person)
  return { round, problems: judge(round, kind, late) }
}

const reportedIn = (round: Round): string => round.gateway.unplaced.map((one) => one.text).join("")

/** Each block holds what the model says, its seeded words in their order, and nobody's words out of order. */
function judgeBlocks(round: Round, final: ReturnType<typeof read>, shown: string[], expected: string[]): string[] {
  const { model } = round
  const problems: string[] = []
  const authors = new Map<string, string>()
  for (const entries of model.values()) for (const entry of entries) authors.set(entry.c, entry.by)
  const seeded = (c: string): boolean => authors.get(c) === "seed"
  for (const [id, entries] of model) {
    const want = entries.filter((e) => !e.erased).map((e) => e.c).join("")
    const got = (final.blocks.get(id)?.text ?? []).map((char) => char.c).join("")
    if (content(want, seeded) !== content(got, seeded)) problems.push(`block ${id}: want ${JSON.stringify(want)} got ${JSON.stringify(got)}`)
  }
  const texts = [...final.blocks.values()].map((block) => (block.text ?? []).map((char) => char.c).join(""))
  const wrong = disordered(texts, round)
  if (wrong) problems.push(`out of order ${wrong}`)
  const reported = reportedIn(round)
  const unreported = [...round.lost].filter((c) => !reported.includes(c) && expected.includes(c))
  if (unreported.length) problems.push(`lost unreported ${unreported.join("")} ${unreported.map((c) => [shown.includes(c), JSON.stringify(find(model, c))])}`)
  return problems
}

/**
 * For a split, whose ends the model cannot tell apart: what was typed between two characters that are now in one block
 * is in it too. Not for a split that arrived late, which takes only what its sender had seen.
 */
function judgeInside(round: Round, final: ReturnType<typeof read>): string[] {
  const where = new Map<string, string>()
  for (const [id, block] of final.blocks) for (const { c } of block.text ?? []) where.set(c, id)
  const astray = [...round.sent].flatMap(({ typed }) =>
    typed.filter(({ c, left, right }) => {
      const beside = left && right && where.get(left) === where.get(right) ? where.get(left) : undefined
      return !!beside && where.has(c) && where.get(c) !== beside
    }),
  )
  return astray.length ? [`not beside what they were typed between: ${astray.map(({ c }) => c).join("")}`] : []
}

/** What is reported goes to whoever typed it, and to nobody else. */
function judgeReports(round: Round): string[] {
  const typists = new Map<string, string>()
  for (const entries of round.model.values()) for (const entry of entries) if (entry.by !== "seed") typists.set(entry.c, entry.by)
  for (const [person, made] of round.made) for (const held of made) for (const typed of held.typed) typists.set(typed.c, person.name)
  return round.gateway.unplaced.flatMap(({ by, text }) => {
    const wrong = [...text].filter((c) => typists.has(c) && typists.get(c) !== (by as { person: string }).person)
    return wrong.length ? [`${wrong.join("")} reported to ${JSON.stringify(by)}`] : []
  })
}

/** A page that has seen all of it, answering a sync, names everything ever deleted: nothing may move or go. */
function judgeAnswers(round: Round, final: ReturnType<typeof read>): string[] {
  const { world, gateway } = round
  const doc = world.server
  return world.people.flatMap((person) => {
    receive(world, person)
    const same = JSON.stringify([...read(person.store.spaceDoc).blocks].sort()) === JSON.stringify([...final.blocks].sort())
    const before = gateway.unplaced.length
    const arrived = arrive(gateway, person, Y.encodeStateAsUpdate(person.store.spaceDoc, Y.encodeStateVector(doc)))
    const changed = arrived?.writes.length || gateway.unplaced.length > before ||
      JSON.stringify([...read(doc).blocks]) !== JSON.stringify([...final.blocks])
    return [...(same ? [] : [`${person.name} differs`]), ...(changed ? [`${person.name}'s sync answer changed the note`] : [])]
  })
}

function judge(round: Round, kind: Kind, late: boolean): string[] {
  const { model } = round
  const doc = round.world.server
  const problems: string[] = []
  if (findBreaks(doc).length) problems.push("tree broken")
  if (round.gateway.waiting.length) problems.push("an update still waits")
  const final = read(doc)
  applyErasures(round)
  const shown = [...final.blocks.values()].flatMap((block) => (block.text ?? []).map((char) => char.c))
  const expected = [...model.values()].flatMap((entries) => entries.filter((e) => !e.erased).map((e) => e.c))
  // Every accepted character is there once or reported.
  const here = new Set(shown)
  if (here.size !== shown.length) problems.push("twice")
  // A whole run that a split moved, erased by somebody who had not seen the split, stays: see `forward.ts`.
  const kept = (c: string): boolean => kind === "split" && round.unwanted.has(c)
  erasedTotal += round.unwanted.size
  erasedStanding += shown.filter((c) => round.unwanted.has(c)).length
  const reported = reportedIn(round)
  const missing = expected.filter((c) => !here.has(c) && !reported.includes(c) && !kept(c))
  if (missing.length) problems.push(`missing ${missing.join("")}`)
  const extra = shown.filter((c) => !expected.includes(c) && !kept(c))
  if (extra.length) problems.push(`extra ${extra.join("")}`)
  if (kind !== "split") problems.push(...judgeBlocks(round, final, shown, expected))
  else if (!late) problems.push(...judgeInside(round, final))
  problems.push(...judgeReports(round), ...judgeAnswers(round, final))
  return problems
}

const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_FORWARD_ROUNDS ?? 40)
const SEED = Number(process.env.HUNDREDFOLD_NOTES_FORWARD_SEED ?? 0)
let erasedTotal = 0
let erasedStanding = 0

/** Plays the rounds of one case, and answers with those that failed. */
function playAll(kind: Kind, late: boolean): string[] {
  const failed: string[] = []
  let reported = 0
  let count = 0
  for (let seed = SEED || 1; seed <= (SEED || ROUNDS) && failed.length < 8; seed++) {
    const { round, problems } = play(seed, kind, late)
    const said = reportedIn(round)
    if (said) count++
    reported += [...said].length
    if (problems.length) failed.push(`seed ${seed}: ${problems.join("; ")}`)
    if (SEED) console.log(round.log.join("\n"), problems, "reported", said)
    closeWorld(round.world)
  }
  console.log(`${kind}${late ? " late" : ""}: ${count} rounds reported ${reported} chars, erased ${erasedTotal} of which ${erasedStanding} still stand`)
  erasedTotal = erasedStanding = 0
  return failed
}

describe("late typing", () => {
  it.each(["turn", "join", "split"] as const)("lands where it belongs after a %s of the note", { timeout: 3_600_000 }, (kind) => {
    expect(playAll(kind, false)).toEqual([])
  })
  it.each(["turn", "join", "split"] as const)("is carried on where a %s arrives late", { timeout: 3_600_000 }, (kind) => {
    expect(playAll(kind, true)).toEqual([])
  })
})
