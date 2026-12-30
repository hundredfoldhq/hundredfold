/**
 * Random rounds for every kind of change. One person's change is undone after two others have edited, and the
 * result is compared with a plain model of the rules.
 *
 * HUNDREDFOLD_NOTES_UNDO_ROUNDS sets how many rounds each kind of change gets (2000 for the long run).
 * HUNDREDFOLD_NOTES_UNDO_SEED replays one round, by the seed a failure printed.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { repairTree, undoChange, type ChangeRecord } from "../changes.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { applyOp, charsOf, clone, undoModel, type Note, type Op, type Renamed } from "./note-model.js"
import { around, KINDS, makeOp, random, seedOps, type Kind, type Random } from "./note-random.js"
import { closeWorld, flush, openWorld, read, receive, recording, reload, run, seeded, type World } from "./note-world.js"

const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_UNDO_ROUNDS ?? 25)
const SEED = process.env.HUNDREDFOLD_NOTES_UNDO_SEED

let library: BlockSuite

/** Every block but the page listed once, and reachable from the page. */
function assertSound(note: Note): void {
  const seen = new Set(["page"])
  const queue = ["page"]
  for (let i = 0; i < queue.length; i++) {
    for (const child of note.blocks.get(queue[i])!.children) {
      expect(note.blocks.has(child), `${child} is listed but gone`).toBe(true)
      expect(seen.has(child), `${child} is listed twice or in a loop`).toBe(false)
      seen.add(child)
      queue.push(child)
    }
  }
  expect([...note.blocks.keys()].filter((id) => !seen.has(id)), "cut off from the page").toEqual([])
}

const comparable = (note: Note) =>
  Object.fromEntries([...note.blocks].map(([id, { stamp: _stamp, ...block }]) => [id, block]))

function assertCopiesAgree(world: World): Note {
  const note = read(world.server)
  for (const person of world.people) {
    receive(world, person)
    expect(comparable(read(person.store.spaceDoc))).toEqual(comparable(note))
  }
  return note
}

const inOrderOf = (text: string[], reference: string[]) => text.filter((c) => reference.includes(c))

/** Characters the change took from one block to another: split and join move them, and undo moves them back. */
function movedBy(before: Note, changed: Note): Set<string> {
  const old = charsOf(before)
  return new Set([...charsOf(changed)].filter(([c, spot]) => old.has(c) && old.get(c)!.block !== spot.block).map(([c]) => c))
}

/**
 * Blocks, settings and child order must be the model's. Text must hold the model's characters, in the order
 * the old text had the ones it had, and in the order others left those the change did not move.
 */
function assertMatches(got: Note, want: Note, before: Note, changed: Note, now: Note): void {
  const strip = (note: Note) =>
    Object.fromEntries(
      [...note.blocks].map(([id, { stamp: _stamp, text, ...block }]) => [
        id,
        { ...block, text: text && text.map((char) => `${char.c}${char.bold ? "*" : ""}`).sort() },
      ]),
    )
  expect(strip(got)).toEqual(strip(want))
  const moved = movedBy(before, changed)
  const charsIn = (note: Note, id: string) => (note.blocks.get(id)?.text ?? []).map((char) => char.c)
  for (const id of got.blocks.keys()) {
    const chars = charsIn(got, id)
    for (const old of [charsIn(before, id), charsIn(now, id).filter((c) => !moved.has(c))]) {
      expect(inOrderOf(chars, old), `order in ${id}`).toEqual(inOrderOf(old, chars))
    }
  }
}

interface Round {
  world: World
  rng: Random
  before: Note
  changed: Note
  ops: Op[]
  record: ChangeRecord
}

/** Several edits of any kind, as a person's change is when it is grouped by time. */
type Change = Kind | "mixed"
const CHANGES: Change[] = [...KINDS, "mixed"]

const opsIn = (kind: Change, rng: Random): number => {
  if (kind === "mixed") return 2 + rng.below(4)
  return kind === "text" ? 1 + rng.below(4) : 1
}

/** The agent makes one change, and every transaction of it is recorded. */
function begin(kind: Change, rng: Random, allowed: Kind[] = KINDS): Round | null {
  const seed = seedOps(rng)
  const before = seeded(seed)
  const changed = clone(before)
  const ops: Op[] = []
  for (let i = opsIn(kind, rng); i > 0; i--) {
    const op = makeOp(kind === "mixed" ? rng.pick(allowed) : kind, changed, rng)
    if (!op) continue
    ops.push(op)
    applyOp(changed, op)
  }
  if (!ops.length) return null
  const world = openWorld(library, seed)
  const agent = world.people[0]
  const record = recording(world, agent, () => {
    for (const op of ops) run(world, agent, op)
  })
  expect(comparable(read(world.server)), "the store and the model disagree on the change").toEqual(comparable(changed))
  return { world, rng, before, changed, ops, record }
}

interface Others {
  now: Note
  later: ChangeRecord[]
  renamed: Renamed
}

/** Two others edit, each seeing all that came before. */
function othersEdit({ world, rng, changed, ops }: Round, count: number): Others {
  const now = clone(changed)
  const later: ChangeRecord[] = []
  const renamed: Renamed = new Map()
  const near = new Set(ops.flatMap((op) => [...around(changed, op)]))
  for (let i = 0; i < count; i++) {
    const op = makeOp(rng.pick(KINDS), now, rng, near)
    if (!op) continue
    const person = world.people[1 + rng.below(2)]
    receive(world, person)
    later.push(recording(world, person, () => run(world, person, op)))
    applyOp(now, op)
    if (op.kind === "turn") renamed.set(op.id, op.newId)
  }
  expect(comparable(read(world.server)), "the store and the model disagree on others' edits").toEqual(comparable(now))
  return { now, later, renamed }
}

/** With nobody else editing, undo gives back exactly the old note, and undoing the undo the changed one. */
function assertExact({ world, before, changed, record }: Round): void {
  const undone = undoChange(world.server, record, [], {})
  expect(comparable(assertCopiesAgree(world))).toEqual(comparable(before))
  expect(undone.left, "reported as left undone").toEqual([])
  const stored = JSON.parse(JSON.stringify(undone.record)) as ChangeRecord
  expect(undoChange(world.server, stored, [], {}).left, "reported as left undone by redo").toEqual([])
  expect(comparable(assertCopiesAgree(world))).toEqual(comparable(changed))
}

/**
 * The model says what a mixed change should leave only when none of it changed a block's kind, so kind changes
 * are mixed in only where nobody else edits.
 */
function sequentialRound(kind: Change, seed: number): boolean {
  const rng = random(seed)
  const alone = rng.chance(0.15)
  const round = begin(kind, rng, alone ? KINDS : KINDS.filter((other) => other !== "turn"))
  if (!round) return false
  const { world, before, changed, ops, record } = round
  try {
    if (rng.chance(0.3)) reload(world)
    if (alone) {
      assertExact(round)
      return true
    }
    const { now, later, renamed } = othersEdit(round, 1 + rng.below(5))
    if (rng.chance(0.3)) reload(world)
    undoChange(world.server, record, later, {})
    const got = assertCopiesAgree(world)
    assertSound(got)
    assertMatches(got, undoModel(before, ops, changed, now, renamed), before, changed, now)
    return true
  } finally {
    closeWorld(world)
  }
}

/** Two others edit at the same time, without seeing each other's work, and then both arrive. */
function othersEditAtOnce({ world, rng, changed, ops }: Round): ChangeRecord[] {
  const near = new Set(ops.flatMap((op) => [...around(changed, op)]))
  const work = world.people.slice(1).map((person) => {
    receive(world, person)
    person.offline = true
    const view = clone(changed)
    for (let i = 1 + rng.below(3); i > 0; i--) {
      const op = makeOp(rng.pick(KINDS), view, rng, near)
      if (!op) continue
      run(world, person, op)
      applyOp(view, op)
    }
    return person
  })
  return work.map((person) => recording(world, person, () => flush(world, person)))
}

const typed = (note: Note): string[] => [...charsOf(note).keys()]

/**
 * Concurrent edits can leave the tree broken before any undo, so there is no single right answer. After the
 * undo the copies must agree, the tree be sound, and nothing others typed be gone.
 */
function concurrentRound(kind: Change, seed: number): boolean {
  const rng = random(seed)
  const round = begin(kind, rng)
  if (!round) return false
  const { world, before, changed, record } = round
  try {
    const later = othersEditAtOnce(round)
    if (rng.chance(0.5)) later.push(repairTree(world.server))
    if (rng.chance(0.3)) reload(world)
    const own = new Set([...typed(before), ...typed(changed)])
    const merged = read(world.server)
    const theirs = typed(merged).filter((c) => !own.has(c))
    const added = [...merged.blocks.keys()].filter((id) => !before.blocks.has(id) && !changed.blocks.has(id))
    undoChange(world.server, record, later, {})
    repairTree(world.server)
    const got = assertCopiesAgree(world)
    assertSound(got)
    const left = new Set(typed(got))
    expect(theirs.filter((c) => !left.has(c)), "others' text is gone").toEqual([])
    expect(added.filter((id) => !got.blocks.has(id)), "others' blocks are gone").toEqual([])
    return true
  } finally {
    closeWorld(world)
  }
}

/** Runs rounds until enough had a change to make, naming the seed of the first that fails. */
function rounds(label: string, one: (seed: number) => boolean, wanted: number, base: number): void {
  const seeds = SEED ? [Number(SEED)] : null
  let done = 0
  for (let i = 0; seeds ? i < seeds.length : done < wanted; i++) {
    const seed = seeds ? seeds[i] : base + i
    try {
      if (one(seed)) done++
    } catch (error) {
      throw new Error(`${label} failed with HUNDREDFOLD_NOTES_UNDO_SEED=${seed}: ${(error as Error).message}`, {
        cause: error,
      })
    }
  }
}

beforeAll(async () => {
  library = await loadBlockSuite()
})

const TIMEOUT = Math.max(30_000, ROUNDS * 200)

describe("undoing a change after others edited", () => {
  it.each(CHANGES.map((kind, index) => [kind, index] as const))(
    "%s: the note is as the rules say",
    (kind, index) => rounds(`${kind} (sequential)`, (seed) => sequentialRound(kind, seed), ROUNDS, index * 1e6),
    TIMEOUT,
  )

  it.each(CHANGES.map((kind, index) => [kind, index] as const))(
    "%s: after edits made at once, the tree is sound and nothing is lost",
    (kind, index) =>
      rounds(`${kind} (concurrent)`, (seed) => concurrentRound(kind, seed), Math.ceil(ROUNDS / 2), (index + 20) * 1e6),
    TIMEOUT,
  )
})
