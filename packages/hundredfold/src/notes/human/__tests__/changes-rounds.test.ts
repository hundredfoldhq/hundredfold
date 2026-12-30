/**
 * Random rounds for every kind of change. One person's change is undone after two others have edited. Where
 * each thing a person does reaches the gateway as one update, as the page sends it, the result is compared with
 * a plain model of the rules. Where a whole change arrives as one update, or each transaction on its own, the
 * undo only has to lose nothing. A round's seed also picks what is typed: characters that are all different,
 * ordinary words, or two letters and a space.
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
 * character that is in the note and was not typed by the change.
 */
function assertKept(got: Note, before: Note, changed: Note, now: Note): void {
  const old = charsOf(before)
  const typedByChange = new Set([...charsOf(changed).keys()].filter((id) => !old.has(id)))
  const owed = [...charsOf(now)].filter(([id]) => !typedByChange.has(id)).map(([, { char }]) => char.c)
  const held = tally(typed(got))
  const short = [...tally(owed)].filter(([c, count]) => (held.get(c) ?? 0) < count)
  expect(short, "text is gone: character, and how many there should be").toEqual([])
  const added = [...now.blocks.keys()].filter((id) => !changed.blocks.has(id))
  expect(added.filter((id) => !got.blocks.has(id)), "others' blocks are gone").toEqual([])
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
 * How the edits reach the gateway: each thing a person does as one update, as the page sends it; a person's
 * whole change as one update; or each transaction on its own, which no page does.
 */
type Sent = "action" | "change" | "apart"

interface Round {
  world: World
  rng: Random
  before: Note
  changed: Note
  ops: Op[]
  record: ChangeRecord
  sent: Sent
}

/** Several edits of any kind, as a person's change is when it is grouped by time, or one that rewrites. */
type Change = Kind | "mixed" | "rewrite"
const CHANGES: Change[] = [...OWN_KINDS, "mixed", "rewrite"]

const opsIn = (kind: Change, rng: Random): number => {
  if (kind === "mixed") return 2 + rng.below(4)
  return kind === "text" ? 1 + rng.below(4) : 1
}

const ALPHABETS: Alphabet[] = ["unique", "words", "letters"]

/** Runs `work` as one change by `person`. */
function send(world: World, person: Person, sent: Sent, work: (apart: boolean) => void): ChangeRecord {
  return recording(world, person, () => {
    person.offline = sent === "change"
    work(sent === "apart")
    if (sent === "change") flush(world, person, true)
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

function changeOps(kind: Change, rng: Random, changed: Note, allowed: Kind[]): Op[] {
  if (kind === "rewrite") return rewriteOps(changed, rng, (op) => applyOp(changed, op))
  const ops: Op[] = []
  for (let i = opsIn(kind, rng); i > 0; i--) {
    const op = makeOp(kind === "mixed" ? rng.pick(allowed) : kind, changed, rng)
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
}

/** Two others edit, each seeing all that came before. Some of their changes remove text and write beside it. */
function othersEdit({ world, rng, changed, ops, sent }: Round, count: number): Others {
  const now = clone(changed)
  const later: ChangeRecord[] = []
  const renamed: Renamed = new Map()
  const near = new Set(ops.flatMap((op) => [...around(changed, op)]))
  for (let i = 0; i < count; i++) {
    const person = world.people[1 + rng.below(2)]
    receive(world, person)
    const theirs: Op[] = []
    if (rng.chance(0.3)) {
      theirs.push(...rewriteOps(now, rng, (op) => applyOp(now, op), near))
    } else {
      const op = makeOp(rng.pick(KINDS), now, rng, near)
      if (op) {
        theirs.push(op)
        applyOp(now, op)
      }
    }
    if (!theirs.length) continue
    later.push(send(world, person, sent, (apart) => theirs.forEach((op) => run(world, person, op, apart))))
    for (const op of theirs) if (op.kind === "turn") renamed.set(op.id, op.newId)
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

/** Kinds of change that are several things a person does, which one update cannot tell apart. */
const SEVERAL: Change[] = ["mixed", "text", "rewrite", "regret"]

/**
 * The model says what a mixed change should leave only when none of it changed a block's kind, so kind changes
 * are mixed in only where nobody else edits.
 */
function sequentialRound(kind: Change, seed: number, sent: Sent): boolean {
  const rng = random(seed, ALPHABETS[seed % ALPHABETS.length])
  const alone = sent === "action" && rng.chance(0.15)
  const allowed = alone ? OWN_KINDS : OWN_KINDS.filter((other) => other !== "turn")
  const round = begin(kind, seed, rng, { allowed, sent })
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
    assertKept(got, before, changed, now)
    // Exact where each thing done arrives on its own, or the change is one thing.
    if (sent === "apart" || (sent === "change" && SEVERAL.includes(kind))) return true
    const want = undoModel(before, ops, changed, now, renamed)
    if (!want.stranded) assertMatches(got, want.result, before, changed, now)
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
  const later = work.map((person) => recording(world, person, () => flush(world, person, rng.chance(0.5))))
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
    // What the change typed has gone, unless somebody else copied text about while not seeing it.
    const typedByChange = typed(changed).filter((c) => !typed(before).includes(c))
    if (!copied) expect(typedByChange.filter((c) => left.has(c)), "the change is not undone").toEqual([])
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
    if (op.kind === "add" || op.kind === "type") for (const c of op.text) own.add(c)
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
function anyOrderRound(seed: number): boolean {
  const rng = random(seed)
  const world = openWorld(library, seedOps(rng), seed)
  const history: Entry[] = []
  try {
    for (let i = 3 + rng.below(4); i > 0; i--) {
      const person = rng.pick(world.people)
      const change = edits(world, person, rng, KINDS)
      const how = rng.chance(0.3) ? "change" : "action"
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
  ["change", "one update", "a change sent as one update loses nothing", 60],
  ["apart", "apart", "transactions sent apart lose nothing", 40],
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
    () => rounds("any order", anyOrderRound, ROUNDS, 80 * 1e6),
    TIMEOUT,
  )
})
