/**
 * Random rounds for a change that was still being made when the helper stopped, and so is left as one record for each
 * update: taking those back put together, as the helper does, against taking each back by itself. Words arrive late,
 * from the one whose change it is and from others.
 *
 * HUNDREDFOLD_NOTES_TOGETHER_ROUNDS sets how many rounds there are (2000 for a long run).
 * HUNDREDFOLD_NOTES_TOGETHER_SEED replays one round, by the seed a failure printed.
 */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { undoChange, type ChangeRecord } from "../changes.js"
import { NoteHistory } from "../helper-history.js"
import { together } from "../helper-undo.js"
import { unpack } from "../record-codec.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { arrive, change, openGateway, type Gateway } from "./forward-world.js"
import { clone, type Note } from "./note-model.js"
import { KINDS, makeOp, OWN_KINDS, random, seedOps, type Kind } from "./note-random.js"
import { closeWorld, openWorld, read, receive, run, type Person, type World } from "./note-world.js"

const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_TOGETHER_ROUNDS ?? 150)
const SEED = process.env.HUNDREDFOLD_NOTES_TOGETHER_SEED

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

function act(world: World, person: Person, kinds: Kind[], rng: ReturnType<typeof random>): void {
  const had = read(person.store.spaceDoc)
  if (!sound(had)) return
  const op = makeOp(rng.pick(kinds), clone(had), rng)
  if (!op) return
  const fresh = op.kind === "add" ? op.id : op.kind === "split" || op.kind === "turn" ? op.newId : undefined
  if (fresh && (had.blocks.has(fresh) || read(world.server).blocks.has(fresh))) return
  run(world, person, op)
}

/** The first person's updates go into the history, as the helper puts them there, and are all one change. */
class Typist {
  private readonly history = new NoteHistory([], () => {})
  readonly records: ChangeRecord[] = []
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
    const kept = this.history.took("change", of).history
    if (kept) this.records.push(unpack(kept.record)!)
  }
}

interface Round {
  records: ChangeRecord[]
  doc: Y.Doc
  start: Record<string, unknown>
  others: ChangeRecord[]
  earlier: ChangeRecord[]
  alone: boolean
}

function play(seed: number, own?: Kind[]): Round | undefined {
  const rng = random(seed, (["unique", "words", "letters"] as const)[seed % 3])
  const world = openWorld(library, seedOps(rng), seed)
  const gateway = openGateway(world)
  const [agent, ben, cam] = world.people
  const typist = new Typist(gateway, agent)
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
      act(world, other, KINDS, rng)
    } else if (other.held.length) {
      arrives(other)
    } else if (!other.offline) {
      receive(world, other)
      change(gateway, other, () => act(world, other, KINDS, rng))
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
    const { at, records } = typist
    if (at === undefined || records.length < 2) return undefined
    return {
      records,
      doc: copyOf(world.server),
      start,
      others: gateway.history.flatMap((one, i) => (i > at ? [one.record] : [])),
      earlier: gateway.history.slice(0, at).map((one) => one.record),
      alone,
    }
  } finally {
    closeWorld(world)
  }
}

/**
 * As the helper takes back a change with these records, given the oldest first. `grouped`: put together first, as the
 * helper does; without it each is taken back by itself.
 */
function takeBack(doc: Y.Doc, target: ChangeRecord[], { others, earlier }: Round, grouped: boolean) {
  const newest = [...target].reverse()
  const own = grouped ? together(newest) : newest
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
function undone(round: Round, grouped: boolean) {
  const doc = copyOf(round.doc)
  const { records: back, left } = takeBack(doc, round.records, round, grouped)
  const without = { note: read(doc), seen: comparable(doc) }
  takeBack(doc, back, round, grouped)
  return { without, left, again: { note: read(doc), seen: comparable(doc) } }
}

const letters = (note: Note): string => chars(note).sort().join("")

/** The blocks that hold words or other blocks: one with neither may be there or not, as the change left it or took it. */
function holding(seen: ReturnType<typeof comparable>) {
  const blocks = seen as Record<string, { text?: string; children?: string[] }>
  const empty = new Set(Object.keys(blocks).filter((id) => !blocks[id].text && !blocks[id].children?.length))
  return Object.fromEntries(Object.entries(blocks).filter(([id]) => !empty.has(id))
    .map(([id, block]) => [id, { ...block, children: block.children?.filter((one) => !empty.has(one)) }]))
}

describe("the records of a change that was left, put together", () => {
  it.each([
    ["every kind of edit", undefined],
    // Which is most of what is put together, and of what is typed and erased again.
    ["typing, erasing and new blocks", ["text", "text", "text", "add"] as Kind[]],
  ])("of %s are taken back as one by one", (_, kinds) => {
    const seeds = SEED ? [Number(SEED)] : Array.from({ length: ROUNDS }, (_, i) => i + 1)
    let fewer = 0
    for (const seed of seeds) {
      const round = play(seed, kinds)
      if (!round) continue
      fewer += round.records.length - together([...round.records].reverse()).length
      const one = undone(round, false)
      const grouped = undone(round, true)
      // Of what could not be put back, nothing is said that one by one is not: what was typed and erased is not asked for.
      expect(one.left, `seed ${seed}: left`).toEqual(expect.arrayContaining(grouped.left))
      if (round.alone) {
        expect(grouped.without.seen, `seed ${seed}: alone`).toEqual(one.without.seen)
        expect(grouped.again.seen, `seed ${seed}: alone, undone again`).toEqual(one.again.seen)
        continue
      }
      expect(letters(grouped.without.note), `seed ${seed}: letters`).toBe(letters(one.without.note))
      expect(holding(grouped.without.seen), `seed ${seed}: blocks`).toEqual(holding(one.without.seen))
      expect(letters(grouped.again.note), `seed ${seed}: letters, undone again`).toBe(letters(one.again.note))
    }
    if (!SEED) expect(fewer).toBeGreaterThan(ROUNDS)
  }, 60_000 + ROUNDS * 200)
})
