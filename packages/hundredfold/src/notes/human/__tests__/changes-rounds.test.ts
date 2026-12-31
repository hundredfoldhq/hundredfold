/**
 * Random rounds for every kind of change. One person's change is undone after two others have edited. Where
 * each thing a person does reaches the gateway as one update marked as that, as the page sends it, the result
 * is compared with a plain model of the rules. Without the mark, however the change arrives, and where an
 * update is marked that holds several things, the undo only has to lose nothing. A round's seed also picks what
 * is typed: characters that are all different, ordinary words, or two letters and a space. Writes from code,
 * which replace texts and move words about, are not modelled: an undo of them alone is exact, and otherwise it
 * only has to lose nothing.
 *
 * HUNDREDFOLD_NOTES_UNDO_ROUNDS sets how many rounds each kind of change gets (2000 for the long run).
 * HUNDREDFOLD_NOTES_UNDO_SEED replays one round, by the seed a failure printed.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { findBreaks, repairTree, undoChange, type ChangeRecord } from "../changes.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { applyOp, charsOf, clone, undoModel, type Note, type Op, type Renamed } from "./note-model.js"
import {
  around,
  KINDS,
  makeOp,
  OWN_KINDS,
  random,
  rewriteOps,
  seedOps,
  WRITES,
  type Alphabet,
  type Kind,
  type Random,
} from "./note-random.js"
import {
  closeWorld,
  flush,
  openWorld,
  read,
  receive,
  recording,
  reload,
  run,
  seeded,
  type Person,
  type World,
} from "./note-world.js"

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
  Object.fromEntries(
    [...note.blocks].map(([id, { stamp: _stamp, text, ...block }]) => [
      id,
      { ...block, text: text?.map(({ c, bold }) => ({ c, bold })) },
    ]),
  )

function assertCopiesAgree(world: World): Note {
  const note = read(world.server)
  for (const person of world.people) {
    receive(world, person)
    expect(comparable(read(person.store.spaceDoc))).toEqual(comparable(note))
  }
  return note
}

const tally = (chars: string[]): Map<string, number> => {
  const counts = new Map<string, number>()
  for (const c of chars) counts.set(c, (counts.get(c) ?? 0) + 1)
  return counts
}

/**
 * Whatever was made of the change, nothing others wrote is lost: their blocks are there, and so is every
 * character that is in the note and was not typed by the change. `excused` is what somebody typed into an
 * update they falsely marked as one thing, which is theirs to lose.
 */
function assertKept(got: Note, before: Note, changed: Note, now: Note, excused = new Set<number>()): void {
  const old = charsOf(before)
  const typedByChange = new Set([...charsOf(changed).keys()].filter((id) => !old.has(id)))
  const owed = [...charsOf(now)]
    .filter(([id]) => !typedByChange.has(id) && !excused.has(id))
    .map(([, { char }]) => char.c)
  const held = tally(typed(got))
  const short = [...tally(owed)].filter(([c, count]) => (held.get(c) ?? 0) < count)
  expect(short, "text is gone: character, and how many there should be").toEqual([])
  const added = [...now.blocks.keys()].filter((id) => !changed.blocks.has(id))
  expect(added.filter((id) => !got.blocks.has(id)), "others' blocks are gone").toEqual([])
}

/** Characters that stand for more than one that was typed: somebody typed or wrote them again. */
function retyped(notes: Note[]): Set<string> {
  const ids = new Map<string, Set<number>>()
  for (const note of notes) {
    for (const [id, { char }] of charsOf(note)) ids.set(char.c, (ids.get(char.c) ?? new Set()).add(id))
  }
  return new Set([...ids].filter(([, of]) => of.size > 1).map(([c]) => c))
}

/** The stretches of `text` that are all of `of`. */
const stretchesOf = (text: string[], of: Set<string>): string[][] =>
  text
    .map((c) => (of.has(c) ? c : " "))
    .join("")
    .split(" ")
    .filter(Boolean)
    .map((stretch) => [...stretch])

/**
 * With characters that are all different: what was there before the change and still is after the others has
 * not gone. Where the copies are all known, of the change's own words, where lost text leaves some standing,
 * each run also stays whole or goes whole, and nothing is there twice.
 */
function assertWhole(got: Note, { before, changed }: Round, { now, excused }: Others, known: boolean): void {
  const held = tally(typed(got))
  const old = new Set(typed(before))
  const gone = [...charsOf(now)].filter(([id, { char }]) => old.has(char.c) && !excused.has(id) && !held.has(char.c))
  expect(gone.map(([, { char }]) => char.c), "old text is gone").toEqual([])
  if (!known) return
  const again = retyped([before, changed, now])
  expect([...held].filter(([c, count]) => count > 1 && !again.has(c)), "there twice").toEqual([])
  // A character somebody has typed again says nothing of which one is left.
  const own = new Set(typed(changed).filter((c) => !old.has(c) && !again.has(c)))
  for (const { text } of now.blocks.values()) {
    for (const run of stretchesOf((text ?? []).map((char) => char.c), own)) {
      expect([0, run.length], `${run.join("")} is cut up`).toContain(run.filter((c) => held.has(c)).length)
    }
  }
}

/** Whether `part` is in `whole` in order. */
function inOrder(part: string[], whole: string[]): boolean {
  let at = 0
  for (const c of whole) if (part[at] === c) at++
  return at >= part.length
}

/** Characters the change took from one block to another: split and join move them, and undo moves them back. */
function movedBy(before: Note, changed: Note): Set<number> {
  const old = charsOf(before)
  return new Set(
    [...charsOf(changed)].filter(([id, spot]) => old.has(id) && old.get(id)!.block !== spot.block).map(([id]) => id),
  )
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
  for (const [id, block] of want.blocks) {
    const wanted = new Set(block.text?.map((char) => char.id))
    const chars = (got.blocks.get(id)!.text ?? []).map((char) => char.c)
    const old = (before.blocks.get(id)?.text ?? []).filter((char) => wanted.has(char.id))
    const others = (now.blocks.get(id)?.text ?? []).filter((char) => wanted.has(char.id) && !moved.has(char.id!))
    for (const order of [old, others]) {
      expect(inOrder(order.map((char) => char.c), chars), `order in ${id}`).toBe(true)
    }
  }
}

/**
 * How the edits reach the gateway: each thing a person does as one update marked as that, as the page sends
 * it; the same without the mark; a person's whole change as one update; each transaction on its own; or a
 * whole change as one update marked as one thing, which is a false claim where it holds several.
 */
type Sent = "action" | "unmarked" | "change" | "apart" | "claimed"

interface Round {
  world: World
  rng: Random
  before: Note
  changed: Note
  ops: Op[]
  record: ChangeRecord
  sent: Sent
}

/**
 * Several edits of any kind, as a person's change is when it is grouped by time, one that rewrites, or one with
 * writes from code among its edits.
 */
type Change = Kind | "mixed" | "rewrite" | "code"
const CHANGES: Change[] = [...OWN_KINDS, "mixed", "rewrite", "code"]

const ALPHABETS: Alphabet[] = ["unique", "words", "letters"]

/** Runs `work` as one change by `person`. */
function send(world: World, person: Person, sent: Sent, work: (apart: boolean) => void): ChangeRecord {
  return recording(world, person, () => {
    person.offline = sent !== "action" && sent !== "apart"
    work(sent === "apart")
    if (person.offline) flush(world, person, sent !== "unmarked", sent === "claimed")
  })
}

const kindName = (note: Note, id: string): string => `${note.blocks.get(id)?.flavour} ${note.blocks.get(id)?.type}`

/**
 * A block taken away and one with the same text put in its place, of another kind, in two updates that follow
 * each other: that is a change of kind to the module, and only two edits to the model, so no round has it.
 */
function looksLikeTurn(before: Note, ops: Op[]): boolean {
  const note = clone(before)
  return ops.some((op, i) => {
    const next = ops[i + 1]
    const [gone, came] = op.kind === "delete" ? [op, next] : [next, op]
    const earlier = clone(note)
    applyOp(note, op)
    if (gone?.kind !== "delete" || came?.kind !== "add") return false
    const held = earlier.blocks.get(gone.id) ?? note.blocks.get(gone.id)
    const text = held?.text?.map((char) => char.c).join("")
    return text !== undefined && text === came.text && !kindName(earlier, gone.id).startsWith(came.flavour + " ")
  })
}

/** The kinds of the edits one change is made of. */
function kindsIn(kind: Change, rng: Random, allowed: Kind[]): Kind[] {
  if (kind === "code") {
    const kinds = Array.from({ length: rng.below(4) }, () => rng.pick([...allowed, ...WRITES]))
    kinds.splice(rng.below(kinds.length + 1), 0, rng.pick(WRITES))
    return kinds
  }
  if (kind === "mixed") return Array.from({ length: 2 + rng.below(4) }, () => rng.pick(allowed))
  return Array.from({ length: kind === "text" ? 1 + rng.below(4) : 1 }, () => kind as Kind)
}

function changeOps(kind: Change, rng: Random, changed: Note, allowed: Kind[]): Op[] {
  if (kind === "rewrite") return rewriteOps(changed, rng, (op) => applyOp(changed, op))
  const ops: Op[] = []
  for (const one of kindsIn(kind, rng, allowed)) {
    const op = makeOp(one, changed, rng)
    if (!op) continue
    ops.push(op)
    applyOp(changed, op)
  }
  return ops
}

interface How {
  allowed?: Kind[]
  sent?: Sent
}

/** The agent makes one change, and every transaction of it is recorded. */
function begin(kind: Change, salt: number, rng: Random, { allowed = OWN_KINDS, sent = "action" }: How = {}) {
  const seed = seedOps(rng)
  const before = seeded(seed)
  const changed = clone(before)
  const ops = changeOps(kind, rng, changed, allowed)
  if (!ops.length || looksLikeTurn(before, ops)) return null
  const world = openWorld(library, seed, salt)
  const agent = world.people[0]
  const record = send(world, agent, sent, (apart) => {
    for (const op of ops) run(world, agent, op, apart)
  })
  expect(comparable(read(world.server)), "the store and the model disagree on the change").toEqual(comparable(changed))
  return { world, rng, before, changed, ops, record, sent }
}

interface Others {
  now: Note
  later: ChangeRecord[]
  renamed: Renamed
  /** Characters typed into updates that were falsely marked. */
  excused: Set<number>
}

/** One thing somebody does, or a rewrite, or several things, applied to `now`. */
function theirOps(rng: Random, now: Note, near: Set<string>, { several = false, kinds = KINDS }): Op[] {
  if (rng.chance(0.3)) return rewriteOps(now, rng, (op) => applyOp(now, op), near)
  const ops: Op[] = []
  for (let i = several ? 2 + rng.below(3) : 1; i > 0; i--) {
    const op = makeOp(rng.pick(kinds), now, rng, near)
    if (!op) continue
    ops.push(op)
    applyOp(now, op)
  }
  return ops
}

/**
 * Two others edit, each seeing all that came before. Some of their changes remove text and write beside it.
 * With a `claimant`, that one of them sends several things as one update and marks it as one.
 */
function othersEdit({ world, rng, changed, ops, sent }: Round, how: How & { count: number; claimant?: Person }): Others {
  const { count, claimant, allowed: kinds } = how
  const now = clone(changed)
  const later: ChangeRecord[] = []
  const renamed: Renamed = new Map()
  const excused = new Set<number>()
  const near = new Set(ops.flatMap((op) => [...around(changed, op)]))
  for (let i = 0; i < count; i++) {
    const person = world.people[1 + rng.below(2)]
    receive(world, person)
    const held = new Set(charsOf(now).keys())
    const theirs = theirOps(rng, now, near, { several: person === claimant, kinds })
    if (!theirs.length) continue
    // A round whose change is the claimant's has the others send what they do as the page does.
    const way = person === claimant ? "claimed" : sent === "claimed" ? "action" : sent
    later.push(send(world, person, way, (apart) => theirs.forEach((op) => run(world, person, op, apart))))
    const fresh = person === claimant ? [...charsOf(now).keys()].filter((id) => !held.has(id)) : []
    for (const id of fresh) excused.add(id)
    for (const op of theirs) if (op.kind === "turn") renamed.set(op.id, op.newId)
  }
  expect(comparable(read(world.server)), "the store and the model disagree on others' edits").toEqual(comparable(now))
  return { now, later, renamed, excused }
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

/** What an undo after others' edits has to have left, by how the round's edits were sent. */
function judge(round: Round, { kind, sent, unique }: { kind: Change; sent: Sent; unique: boolean }, others: Others): void {
  const { world, before, changed, ops } = round
  const { now, renamed, excused } = others
  const got = assertCopiesAgree(world)
  assertSound(got)
  assertKept(got, before, changed, now, excused)
  if (unique && (sent === "action" || kind === "code")) assertWhole(got, round, others, sent === "action")
  if (sent !== "action" || kind === "code") return
  const want = undoModel(before, ops, changed, now, renamed)
  if (!want.stranded) assertMatches(got, want.result, before, changed, now)
}

/**
 * The model says what a mixed change should leave only when none of it changed a block's kind, so kind changes
 * are mixed in only where nobody else edits.
 */
function sequentialRound(kind: Change, seed: number, sent: Sent): boolean {
  const alphabet = ALPHABETS[seed % ALPHABETS.length]
  const rng = random(seed, alphabet)
  const alone = sent === "action" && rng.chance(0.15)
  const allowed = alone ? OWN_KINDS : OWN_KINDS.filter((other) => other !== "turn")
  // Whose false claim it is: that of the change to be undone, or of one of those who edit after it.
  const theirClaim = sent === "claimed" && rng.chance(0.6)
  const round = begin(kind, seed, rng, { allowed, sent: theirClaim ? "action" : sent })
  if (!round) return false
  const { world, record } = round
  try {
    if (rng.chance(0.3)) reload(world)
    if (alone) {
      assertExact(round)
      return true
    }
    const claimant = theirClaim ? world.people[1] : undefined
    const theirs = kind === "code" ? [...KINDS, ...WRITES] : KINDS
    const others = othersEdit(round, { count: 1 + rng.below(5), claimant, allowed: theirs })
    if (rng.chance(0.3)) reload(world)
    undoChange(world.server, record, others.later, {})
    judge(round, { kind, sent, unique: alphabet === "unique" }, others)
    return true
  } finally {
    closeWorld(world)
  }
}

/** Two others edit at the same time, without seeing each other's work, and then both arrive. */
function othersEditAtOnce({ world, rng, changed, ops }: Round) {
  let copied = false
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
      copied ||= op.kind === "split" || op.kind === "join" || op.kind === "turn"
    }
    return person
  })
  const later = work.map((person) => {
    // Merged, or each update on its own, with its mark or without.
    const [merged, unmarked] = [rng.chance(0.5), rng.chance(0.3)]
    return recording(world, person, () => flush(world, person, merged, merged || unmarked ? false : undefined))
  })
  return { later, copied }
}

const typed = (note: Note): string[] =>
  [...note.blocks.values()].flatMap((block) => (block.text ?? []).map((char) => char.c))

/**
 * Concurrent edits can leave the tree broken before any undo, so there is no single right answer. After the
 * undo the copies must agree, the tree be sound, and nothing others typed be gone.
 */
function concurrentRound(kind: Change, seed: number): boolean {
  const rng = random(seed)
  const round = begin(kind, seed, rng, { sent: rng.chance(0.5) ? "change" : "apart" })
  if (!round) return false
  const { world, before, changed, record } = round
  try {
    const { later, copied } = othersEditAtOnce(round)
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
    // What the change typed has gone, unless somebody else copied text about while not seeing it. A text the
    // change put in place of another stays where somebody has typed in it.
    const typedByChange = typed(changed).filter((c) => !typed(before).includes(c))
    if (!copied && kind !== "code") expect(typedByChange.filter((c) => left.has(c)), "the change is not undone").toEqual([])
    return true
  } finally {
    closeWorld(world)
  }
}

interface Entry {
  record: ChangeRecord
  /** The characters an undo of it may take away. */
  own: Set<string>
  /** It can still be undone. A repair never can. */
  open: boolean
}

/** The characters an edit writes again elsewhere: a split's end, a joined block, a converted one. */
function copiedBy(view: Note, op: Op): string[] {
  if (op.kind !== "split" && op.kind !== "join" && op.kind !== "turn") return []
  const text = view.blocks.get(op.id)?.text ?? []
  return text.slice(op.kind === "split" ? op.at : 0).map((char) => char.c)
}

/** A few edits by `person` on what they can see now, and the characters they type and copy. */
function edits(world: World, person: Person, rng: Random, kinds: Kind[]) {
  receive(world, person)
  const view = read(person.store.spaceDoc)
  const own = new Set<string>()
  const copied = new Set<string>()
  const ops: Op[] = []
  for (let i = 1 + rng.below(3); i > 0; i--) {
    const op = makeOp(rng.pick(kinds), view, rng)
    if (!op) continue
    ops.push(op)
    for (const c of copiedBy(view, op)) copied.add(c)
    applyOp(view, op)
    if (op.kind === "add" || op.kind === "type" || op.kind === "replace") for (const c of op.text) own.add(c)
  }
  return { own, copied, work: (apart = false) => ops.forEach((op) => run(world, person, op, apart)) }
}

/** Every character in the note, as often as it is there. */
const written = (doc: World["server"]): string[] =>
  [...read(doc).blocks.values()].flatMap((block) => (block.text ?? []).map((char) => char.c))

const times = (list: string[], c: string): number => list.filter((one) => one === c).length

const STRUCTURAL: Kind[] = ["add", "delete", "move", "nest", "unnest", "split", "join", "turn"]

/** Undoes one change, any one, while somebody who has not seen that rearranges the note. */
function undoOne(world: World, rng: Random, history: Entry[]): void {
  const open = history.filter((entry) => entry.open)
  if (!open.length) return
  const chosen = rng.pick(open)
  const sound = !findBreaks(world.server).length
  const person = rng.pick(world.people)
  let unsynced: ReturnType<typeof edits> | null = null
  if (sound) {
    receive(world, person)
    person.offline = true
    unsynced = edits(world, person, rng, STRUCTURAL)
    unsynced.work()
  }
  const before = typed(read(world.server))
  const counted = written(world.server)
  const later = history.slice(history.indexOf(chosen) + 1).map((entry) => entry.record)
  const { record } = undoChange(world.server, chosen.record, later, {})
  chosen.open = false
  const after = new Set(typed(read(world.server)))
  expect(before.filter((c) => !chosen.own.has(c) && !after.has(c)), "others' text is gone").toEqual([])
  if (sound) assertSound(read(world.server))
  // What the undo wrote, even where a copy of it was there already: undoing the undo may take either.
  const all = written(world.server)
  history.push({ record, own: new Set([...after].filter((c) => times(all, c) > times(counted, c))), open: true })
  if (unsynced) {
    const held = new Set(typed(read(world.server)))
    const arrived = recording(world, person, () => flush(world, person))
    // Text copied by somebody who had not seen it removed or moved arrives as text their change put in: it was
    // not there, or it is now there twice.
    const all = written(world.server)
    const fresh = [...unsynced.copied].filter((c) => !held.has(c) || all.indexOf(c) !== all.lastIndexOf(c))
    history.push({ record: arrived, own: new Set([...unsynced.own, ...fresh]), open: true })
  }
}

/** Several changes by three people, undone in any order, undos among them. */
function anyOrderRound(seed: number, kinds: Kind[] = KINDS): boolean {
  const rng = random(seed)
  const world = openWorld(library, seedOps(rng), seed)
  const history: Entry[] = []
  try {
    for (let i = 3 + rng.below(4); i > 0; i--) {
      const person = rng.pick(world.people)
      const change = edits(world, person, rng, kinds)
      const how = rng.pick<Sent>(["action", "action", "unmarked", "change"])
      history.push({ record: send(world, person, how, change.work), own: change.own, open: true })
    }
    for (let i = 2 + rng.below(4); i > 0; i--) {
      undoOne(world, rng, history)
      // The gateway mends what stays broken, though not always before the next undo.
      if (rng.chance(0.8)) history.push({ record: repairTree(world.server), own: new Set(), open: false })
      if (rng.chance(0.2)) reload(world)
      assertCopiesAgree(world)
    }
    repairTree(world.server)
    assertSound(assertCopiesAgree(world))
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

const HOW: [Sent, string, string, number][] = [
  ["action", "sequential", "the note is as the rules say", 0],
  ["unmarked", "unmarked", "updates without the mark lose nothing", 100],
  ["change", "one update", "a change sent as one update loses nothing", 60],
  ["apart", "apart", "transactions sent apart lose nothing", 40],
  ["claimed", "falsely marked", "several things marked as one cost nobody else their words", 120],
]

describe("undoing a change after others edited", () => {
  describe.each(HOW)("%s", (sent, label, title, base) => {
    it.each(CHANGES.map((kind, index) => [kind, index] as const))(
      `%s: ${title}`,
      (kind, index) =>
        rounds(`${kind} (${label})`, (seed) => sequentialRound(kind, seed, sent), ROUNDS, (index + base) * 1e6),
      TIMEOUT,
    )
  })

  it.each(CHANGES.map((kind, index) => [kind, index] as const))(
    "%s: after edits made at once, the tree is sound and nothing is lost",
    (kind, index) =>
      rounds(`${kind} (concurrent)`, (seed) => concurrentRound(kind, seed), Math.ceil(ROUNDS / 2), (index + 20) * 1e6),
    TIMEOUT,
  )

  it(
    "changes undone in any order: nobody else's text goes, and the tree can always be mended",
    () => rounds("any order", (seed) => anyOrderRound(seed), ROUNDS, 80 * 1e6),
    TIMEOUT,
  )

  it(
    "changes undone in any order, writes from code among them: nobody else's text goes",
    () => rounds("any order, code", (seed) => anyOrderRound(seed, [...KINDS, ...WRITES]), ROUNDS, 81 * 1e6),
    TIMEOUT,
  )

  // Known differences from the model, from seeds the runs above do not reach. Each is a stated limit of the module
  // or a shape the model does not know: nothing here is new if it is found again.
  it.each([
    // Words come back inside a word, where what stood before them was erased from its copy. A limit `changes.ts`
    // states.
    [11700484, "words back inside a word", /order in b2/],
    // A join and then a split take an empty block away and put one of another kind in its place. The module reads
    // that as a change of kind, as `changes.ts` says it does; `looksLikeTurn` only knows a delete and an add, so
    // the model reads two edits.
    [11150194, "a join and a split that read as a change of kind", /to deeply equal/],
    [11350289, "a join and a split that read as a change of kind", /to deeply equal/],
  ])("seed %i still differs from the model: %s", (seed, _, how) => {
    expect(() => sequentialRound("mixed", seed, "action")).toThrow(how)
  })

  // Text copied several times over and moved about, then an undo of an undo whose target is gone.
  it("keeps others' text in rounds that once lost some", () => expect(anyOrderRound(80000691)).toBe(true))
})
