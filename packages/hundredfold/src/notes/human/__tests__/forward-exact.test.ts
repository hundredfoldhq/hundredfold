/**
 * One person types in a paragraph, anywhere in it, and a change of kind, a join or a split meets that on the way: the
 * note is to read, letter for letter and mark for mark, as they saw it. Rounds of random typing, with their updates sent
 * one by one or as one, and the same with the replacement arriving late on somebody else's typing.
 *
 * HUNDREDFOLD_NOTES_FORWARD_ROUNDS sets how many rounds there are of each case, as for `forward-rounds.test.ts`, and
 * HUNDREDFOLD_NOTES_FORWARD_SEED replays one.
 */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { arrive, change, openGateway, type Gateway } from "./forward-world.js"
import type { Op } from "./note-model.js"
import { random, type Random } from "./note-random.js"
import { asOne, closeWorld, openWorld, receive, run, type Person, type World } from "./note-world.js"

let library: BlockSuite
beforeAll(async () => {
  library = await loadBlockSuite()
})

const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_FORWARD_ROUNDS ?? 40)
const SEED = Number(process.env.HUNDREDFOLD_NOTES_FORWARD_SEED ?? 0)

type Kind = "turn" | "join" | "split"
interface Case {
  kind: Kind
  marks: boolean
  merged: boolean
  late: "typing" | "replacement"
}

const MARKS = [{}, {}, { bold: true }, { link: "u" }, { italic: true }]

/** Each character of a block with what is on it. */
function chars(doc: Y.Doc, id: string): string[] {
  const text = doc.getMap<Y.Map<unknown>>("blocks").get(id)?.get("prop:text") as Y.Text | undefined
  const delta = (text?.toDelta() ?? []) as { insert: string; attributes?: object }[]
  return delta.flatMap(({ insert, attributes }) => [...insert].map((c) => c + (attributes ? JSON.stringify(attributes) : "")))
}

interface Round {
  world: World
  gateway: Gateway
  agent: Person
  ben: Person
  cam: Person
  rng: Random
  marks: boolean
  /** Letters not used yet: each is typed once, so that it is known wherever it goes. */
  fresh: (length: number) => string
  typed: Set<string>
  log: string[]
}

function openRound(seed: number, marks: boolean): Round {
  let next = 0x3b1
  const world = openWorld(library, [
    { kind: "add", id: "b0", parent: "note", index: 0, flavour: "affine:paragraph", text: "ab " },
    { kind: "add", id: "b1", parent: "note", index: 1, flavour: "affine:paragraph", text: "cdefghij" },
  ], seed)
  const [agent, ben, cam] = world.people
  const fresh = (length: number): string => Array.from({ length }, () => String.fromCharCode(next++)).join("")
  return { world, gateway: openGateway(world), agent, ben, cam, rng: random(seed), marks, fresh, typed: new Set(), log: [] }
}

/** `person` types a word or two somewhere in `b1`, short of `short` places at its end. */
function types(round: Round, person: Person, marks: object, short: number): { words: string; write: () => void } {
  const at = round.rng.below(chars(person.store.spaceDoc, "b1").length + 1 - short)
  const words = round.fresh(1 + round.rng.below(3))
  round.log.push(`type ${words}@${at} ${JSON.stringify(marks)}`)
  const model = (person.store.getBlock("b1") as unknown as { model: { text: { insert(w: string, a: number, m: object): void } } }).model
  return { words, write: () => asOne(round.world, person, () => model.text.insert(words, at, marks)) }
}

const pick = (round: Round, from = 0): object => (round.marks ? MARKS[from + round.rng.below(MARKS.length - from)] : {})

/** Marked words that everybody has seen, for late ones to stand beside. */
function seeded(round: Round): void {
  for (let i = round.marks ? round.rng.below(3) : 0; i > 0; i--) {
    const { write } = types(round, round.agent, pick(round, 2), 0)
    change(round.gateway, round.agent, write)
  }
  receive(round.world, round.ben)
  receive(round.world, round.cam)
  round.cam.offline = true
}

function replacement(round: Round, kind: Kind): Op {
  if (kind === "turn") return { kind, id: "b1", newId: "two" }
  if (kind === "join") return { kind, id: "b1" }
  return { kind, id: "b1", at: 1 + round.rng.below(6), newId: "two" }
}

/** Cam types offline; the agent's replacement is at the gateway first. Answers with what cam saw. */
function lateTyping(round: Round, { kind, merged }: Case): string[] {
  // Not at the very end of a paragraph that is split: those words stay in the first half.
  for (let i = 1 + round.rng.below(4); i > 0; i--) {
    const { words, write } = types(round, round.cam, pick(round), kind === "split" ? 1 : 0)
    for (const c of words) round.typed.add(c)
    write()
  }
  const seen = chars(round.cam.store.spaceDoc, "b1")
  const op = replacement(round, kind)
  round.log.push(JSON.stringify(op))
  change(round.gateway, round.agent, () => run(round.world, round.agent, op))
  const held = round.cam.held.splice(0)
  for (const update of merged ? [Y.mergeUpdates(held)] : held) arrive(round.gateway, round.cam, update)
  return seen
}

/** Ben's typing is at the gateway first; cam's replacement, made without it, arrives after. */
function lateReplacement(round: Round, { kind }: Case): string[] {
  for (let i = 1 + round.rng.below(4); i > 0; i--) change(round.gateway, round.ben, types(round, round.ben, pick(round), 0).write)
  receive(round.world, round.ben)
  const seen = chars(round.ben.store.spaceDoc, "b1")
  const op = replacement(round, kind)
  round.log.push(`late ${JSON.stringify(op)}`)
  run(round.world, round.cam, op)
  for (const update of round.cam.held.splice(0)) arrive(round.gateway, round.cam, update)
  return seen
}

/** What the gateway has where `b1` was. */
function result(doc: Y.Doc, kind: Kind): string[] {
  if (kind === "turn") return chars(doc, "two")
  if (kind === "join") return chars(doc, "b0").slice(3)
  return [...chars(doc, "b1"), ...chars(doc, "two")]
}

const letters = (list: string[]): string => list.map((c) => c[0]).join("")

/**
 * What typed stayed at the cut of a split, after everything of the first half that was there before, can lose a mark
 * that went to the second half, or take one: those places may differ in their marks.
 */
function atCut(round: Round, got: string[]): number {
  let from = chars(round.world.server, "b1").length
  while (from > 0 && round.typed.has(got[from - 1][0])) from--
  return from
}

function play(seed: number, one: Case): string | undefined {
  const round = openRound(seed, one.marks)
  seeded(round)
  const want = (one.late === "typing" ? lateTyping : lateReplacement)(round, one)
  const got = result(round.world.server, one.kind)
  const end = one.kind === "split" ? chars(round.world.server, "b1").length : 0
  const from = one.kind === "split" ? atCut(round, got) : 0
  const differs = got.length !== want.length || got.some((c, i) => c !== want[i] && !(i >= from && i < end && c[0] === want[i][0]))
  const said = round.gateway.unplaced.map((u) => u.text).join("")
  closeWorld(round.world)
  if (!differs && !said) return undefined
  return `seed ${seed}: ${round.log.join("; ")}\n  want ${letters(want)} ${want.join("")}\n  got  ${got.join("")}\n  unplaced "${said}"`
}

const CASES: [string, Case][] = (["turn", "join", "split"] as const).flatMap((kind) =>
  [false, true].flatMap((marks) => {
    const name = `a ${kind}${marks ? " among marks" : ""}`
    const typing: [string, Case][] = [false, true].map((merged) => [
      `late typing across ${name}${merged ? ", sent as one update" : ""}`,
      { kind, marks, merged, late: "typing" },
    ])
    // A split that arrives late leaves in the first half what it had not seen: see `forward.ts`.
    if (kind === "split") return typing
    return [...typing, [`${name} that arrives late`, { kind, marks, merged: false, late: "replacement" }]]
  }))

/** Rounds past the first few that have failed before, which every run plays. */
const KEPT: Record<string, number[]> = {
  "late typing across a turn among marks, sent as one update": [545],
  "late typing across a split among marks, sent as one update": [342, 545],
}

function seeds(name: string): number[] {
  if (SEED) return [SEED]
  const first = Array.from({ length: ROUNDS }, (_, i) => i + 1)
  return [...first, ...(KEPT[name] ?? []).filter((seed) => seed > ROUNDS)]
}

describe("the note reads as its typist saw it", () => {
  it.each(CASES)("after %s", { timeout: 3_600_000 }, (name, one) => {
    const failed: string[] = []
    for (const seed of seeds(name)) {
      if (failed.length >= 4) break
      const problem = play(seed, one)
      if (problem) failed.push(problem)
    }
    expect(failed).toEqual([])
  })
})
