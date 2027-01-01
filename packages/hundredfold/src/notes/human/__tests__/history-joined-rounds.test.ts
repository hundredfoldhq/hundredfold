/**
 * Random rounds for a change that was still being made when the helper stopped: what the helper's history has kept of
 * it, its updates joined a few at a time, against one record for each update and against the record of all of it. Words
 * arrive late, from the one whose change it is and from others.
 *
 * HUNDREDFOLD_NOTES_JOIN_ROUNDS sets how many rounds there are (2000 for a long run). HUNDREDFOLD_NOTES_JOIN_SEED
 * replays one round, by the seed a failure printed.
 */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { findBreaks, undoChange, type ChangeRecord } from "../changes.js"
import { NoteHistory } from "../helper-history.js"
import { together } from "../helper-undo.js"
import type { Kept } from "../helper-protocol.js"
import { unpack } from "../record-codec.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { arrive, change, openGateway, type Gateway } from "./forward-world.js"
import { clone, type Note } from "./note-model.js"
import { KINDS, makeOp, OWN_KINDS, random, seedOps, type Kind } from "./note-random.js"
import { closeWorld, openWorld, read, receive, run, type Person, type World } from "./note-world.js"

const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_JOIN_ROUNDS ?? 150)
const SEED = process.env.HUNDREDFOLD_NOTES_JOIN_SEED

/** Few enough updates that a short round is joined several times over, both ways. */
const JOIN_AT = { few: 3, many: 10 }

const TYPING: Kind[] = ["text", "text", "text", "text", "split", "join", "add", "delete"]

let library: BlockSuite
beforeAll(async () => {
  library = await loadBlockSuite()
})

const chars = (note: Note): string[] => [...note.blocks.values()].flatMap((block) => (block.text ?? []).map((one) => one.c))

const comparable = (doc: Y.Doc) =>
  Object.fromEntries(
    [...read(doc).blocks].sort(([a], [b]) => a.localeCompare(b)).map(([id, { stamp: _stamp, text, ...block }]) => [
      id,
      { ...block, text: text?.map(({ c, bold }) => `${c}${bold ? "*" : ""}`).join("") },
    ]),
  )

function copyOf(doc: Y.Doc): Y.Doc {
  const copy = new Y.Doc()
  // The same in every copy, as it decides who wins between writes.
  copy.clientID = 7
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  return copy
}

/** The three ways the change of one round could be on record. */
interface Records {
  updates: ChangeRecord[]
  joined: ChangeRecord[]
  whole: ChangeRecord
}

/** What one person does in the round, with the words and blocks that are new to the note by it. */
interface Made {
  chars: Set<string>
  blocks: Set<string>
}

/** Words written at once can leave a block listed twice, or not there, or off the page: nothing more is typed then. */
function sound(note: Note): boolean {
  const seen = new Set(["page"])
  const queue = ["page"]
  for (let i = 0; i < queue.length; i++) {
    for (const child of note.blocks.get(queue[i])!.children) {
      if (!note.blocks.has(child) || seen.has(child)) return false
      seen.add(child)
      queue.push(child)
    }
  }
  return seen.size === note.blocks.size
}

function act(world: World, person: Person, kinds: Kind[], rng: ReturnType<typeof random>, made?: Made): void {
  const had = read(person.store.spaceDoc)
  if (!sound(had)) return
  const op = makeOp(rng.pick(kinds), clone(had), rng)
  if (!op) return
  const fresh = op.kind === "add" ? op.id : op.kind === "split" || op.kind === "turn" ? op.newId : undefined
  if (fresh && (had.blocks.has(fresh) || read(world.server).blocks.has(fresh))) return
  const before = new Set(chars(had))
  run(world, person, op)
  if (!made) return
  const now = read(person.store.spaceDoc)
  for (const c of chars(now)) if (!before.has(c)) made.chars.add(c)
  for (const id of now.blocks.keys()) if (!had.blocks.has(id)) made.blocks.add(id)
}

/** The first person's updates go into the history, as the helper puts them there, and are all one change. */
class Typist {
  private readonly history = new NoteHistory([], () => {}, JOIN_AT)
  private readonly updates: ChangeRecord[] = []
  private readonly joined: ChangeRecord[] = []
  /** Where the change stands among the gateway's records, for those who read it there. */
  at?: number

  constructor(private readonly gateway: Gateway, private readonly person: Person) {}

  send(update: Uint8Array): void {
    const { of } = this.history.recording("change", { person: this.person.name })
    const recorder = of as unknown as NonNullable<Gateway["open"]>["recorder"]
    const from = this.gateway.history.length
    this.gateway.open = { recorder, at: this.at }
    const arrived = arrive(this.gateway, this.person, update)
    this.gateway.open = undefined
    if (!arrived) return
    this.at ??= from
    this.keep(this.history.took("change", of).history)
  }

  private keep(kept: Kept | undefined): void {
    if (!kept) return
    const record = unpack(kept.record)!
    this.updates.push(record)
    this.joined.push(record)
    if (kept.joined) this.joined.splice(-kept.joined.count, kept.joined.count, unpack(kept.joined.record)!)
  }

  records(): Records | undefined {
    if (this.at === undefined || this.updates.length < 2) return undefined
    return { updates: this.updates, joined: this.joined, whole: this.gateway.history[this.at].record }
  }
}

interface Round {
  records: Records
  doc: Y.Doc
  start: Record<string, unknown>
  others: ChangeRecord[]
  earlier: ChangeRecord[]
  alone: boolean
  /** What others made that is in the note. */
  theirs: Made
}

function play(seed: number, own?: Kind[]): Round | undefined {
  const rng = random(seed, (["unique", "words", "letters"] as const)[seed % 3])
  const world = openWorld(library, seedOps(rng), seed)
  const gateway = openGateway(world)
  const [agent, ben, cam] = world.people
  const typist = new Typist(gateway, agent)
  const theirs: Made = { chars: new Set(), blocks: new Set() }
  const start = comparable(world.server)
  const kinds = own ?? (rng.chance(0.5) ? TYPING : OWN_KINDS)
  const count = 4 + rng.below(rng.chance(0.2) ? 40 : 14)
  const alone = rng.chance(0.25)

  /** What one of the others held back arrives, all of it. */
  const arrives = (other: Person): void => {
    other.offline = false
    for (const update of other.held.splice(0)) arrive(gateway, other, update)
  }
  const othersTurn = (): void => {
    const other = rng.chance(0.5) ? ben : cam
    if (rng.chance(0.5)) {
      other.offline = true
      act(world, other, KINDS, rng, theirs)
    } else if (other.held.length) {
      arrives(other)
    } else if (!other.offline) {
      receive(world, other)
      change(gateway, other, () => act(world, other, KINDS, rng, theirs))
    }
  }

  try {
    for (let i = 0; i < count; i++) {
      if (!alone && rng.chance(0.3)) othersTurn()
      receive(world, agent)
      agent.offline = true
      act(world, agent, kinds, rng)
      agent.offline = false
      for (const update of agent.held.splice(0)) typist.send(update)
    }
    for (const other of [ben, cam]) if (other.held.length) arrives(other)
    const records = typist.records()
    if (!records) return undefined
    const { at } = typist
    const now = read(world.server)
    const there = new Set(chars(now))
    return {
      records,
      doc: copyOf(world.server),
      start,
      others: gateway.history.flatMap((one, i) => (i > at! ? [one.record] : [])),
      earlier: gateway.history.slice(0, at).map((one) => one.record),
      alone,
      theirs: {
        chars: new Set([...theirs.chars].filter((c) => seed % 3 === 0 && there.has(c))),
        blocks: new Set([...theirs.blocks].filter((id) => now.blocks.has(id))),
      },
    }
  } finally {
    closeWorld(world)
  }
}

/**
 * As the helper takes back a change with these records, given the oldest first. `gathered`: put together first, as the
 * helper does; without it each is taken back by itself.
 */
function takeBack(doc: Y.Doc, target: ChangeRecord[], { others, earlier }: Round, gathered = true) {
  const newest = [...target].reverse()
  const own = gathered ? together(newest) : newest
  const records: ChangeRecord[] = []
  const left = new Set<string>()
  own.forEach((record, i) => {
    const since = [...others, ...own.slice(0, i).reverse(), ...records]
    const done = undoChange(doc, structuredClone(record), since, {}, earlier)
    records.push(done.record)
    for (const one of done.left) left.add(`${one.block} ${one.what}`)
  })
  return { records, left: [...left].sort() }
}

/** The note as it is once the change is taken back, and once that is. */
function undone(round: Round, records: ChangeRecord[], gathered = true) {
  const doc = copyOf(round.doc)
  const { records: back, left } = takeBack(doc, records, round, gathered)
  const without = comparable(doc)
  const note = read(doc)
  const breaks = findBreaks(doc).length
  takeBack(doc, back, round, gathered)
  return { without, left, note, breaks, again: comparable(doc) }
}

describe("a change left as its updates were joined", () => {
  it.each([
    ["every kind of edit", undefined],
    // Which is what is gathered when it is taken back: one by one nothing is, and the two are held against each other.
    ["typing, erasing and new blocks", ["text", "text", "text", "add"] as Kind[]],
  ])("of %s is taken back as it should be", (_, kinds) => {
    const seeds = SEED ? [Number(SEED)] : Array.from({ length: ROUNDS }, (_, i) => i + 1)
    /** Rounds with others in them where each way left what the record of all of the change would have. */
    const asWhole = { updates: 0, joined: 0 }
    let joins = 0
    let gathered = 0
    for (const seed of seeds) {
      const round = play(seed, kinds)
      if (!round) continue
      const { records, theirs, alone } = round
      joins += records.updates.length - records.joined.length
      gathered += records.joined.length - together([...records.joined].reverse()).length
      const one = undone(round, records.updates, false)
      const joined = undone(round, records.joined)
      if (alone) {
        expect(joined.without, `seed ${seed}: alone, the note as it was`).toEqual(round.start)
        const now = comparable(round.doc)
        // Undoing an undo is not always exact for a change that was never left either: then there is nothing to hold to.
        if (JSON.stringify(joined.again) !== JSON.stringify(now) && JSON.stringify(undone(round, [records.whole]).again) === JSON.stringify(now)) {
          expect(joined.again, `seed ${seed}: alone, and as it had become`).toEqual(now)
        }
        continue
      }
      const lost = (note: Note): string[] => {
        const there = new Set(chars(note))
        return [...[...theirs.chars].filter((c) => !there.has(c)), ...[...theirs.blocks].filter((id) => !note.blocks.has(id))]
      }
      // Of what others made, nothing goes that one record for each update would have left.
      const kept = new Set(lost(one.note))
      expect(lost(joined.note).filter((gone) => !kept.has(gone)), `seed ${seed}: of others'`).toEqual([])
      // Words written at once can leave the tree broken before any undo: joining must not add to that.
      expect(joined.breaks, `seed ${seed}: breaks`).toBeLessThanOrEqual(Math.max(one.breaks, findBreaks(round.doc).length))
      const uninterrupted = undone(round, [records.whole])
      // Where one record for each update took back a character as if the change had never been left, joining leaves
      // no fewer of it. It may leave more, of words that might be ones a deletion had nowhere to put back, and says so.
      const count = (note: Note) => chars(note).reduce((all, c) => all.set(c, (all.get(c) ?? 0) + 1), new Map<string, number>())
      const [left, asOne, asJoined] = [count(uninterrupted.note), count(one.note), count(joined.note)]
      const handled = [...new Set([...left.keys(), ...asOne.keys()])].filter((c) => left.get(c) === asOne.get(c))
      expect(handled.filter((c) => (asJoined.get(c) ?? 0) < (left.get(c) ?? 0)), `seed ${seed}: fewer`).toEqual([])
      if ([...asJoined].some(([c, n]) => handled.includes(c) && n > (left.get(c) ?? 0))) {
        expect(joined.left.some((x) => x.endsWith("kept")), `seed ${seed}: more, and says so`).toBe(true)
      }
      const whole = JSON.stringify(uninterrupted.without)
      asWhole.updates += Number(JSON.stringify(one.without) === whole)
      asWhole.joined += Number(JSON.stringify(joined.without) === whole)
    }
    if (SEED) return
    expect(joins).toBeGreaterThan(ROUNDS)
    if (kinds) expect(gathered).toBeGreaterThan(ROUNDS / 4)
    expect(asWhole.joined, "further from the change left whole than one record an update").toBeGreaterThanOrEqual(asWhole.updates)
  }, 60_000 + ROUNDS * 200)
})
