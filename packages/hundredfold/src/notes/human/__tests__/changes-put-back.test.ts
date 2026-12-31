/**
 * Where nobody else has touched what a change altered, undoing it gives back exactly the note before, and undoing
 * the undo exactly the note after: every block, text, format, setting and order.
 *
 * HUNDREDFOLD_NOTES_UNDO_SEQUENCES sets how long the sequences are that are all tried (4 for the long run). Above 2,
 * the sequences with a key by somebody else run at length 3, each with every kind of key at both moments.
 * HUNDREDFOLD_NOTES_UNDO_ROUNDS sets how many random rounds each of the two kinds gets (2000 for the long run).
 * HUNDREDFOLD_NOTES_UNDO_SEED replays one round, by the seed a failure printed.
 */
import * as Y from "yjs"
import { beforeAll, describe, expect, it } from "vitest"
import { ChangeRecorder, findBreaks, undoChange, type ChangeRecord, type Undone } from "../changes.js"
import { live, plain, snapshot } from "../change-values.js"
import { loadBlockSuite, type BlockSuite } from "./blocksuite.js"
import { applyOp, type Op } from "./note-model.js"
import { KINDS, makeOp, random, seedOps, WRITES, type Kind, type Random } from "./note-random.js"
import { closeWorld, flush, openWorld, read, receive, recording, reload, run, type Person, type World } from "./note-world.js"

const LENGTH = Number(process.env.HUNDREDFOLD_NOTES_UNDO_SEQUENCES ?? 2)
const ROUNDS = Number(process.env.HUNDREDFOLD_NOTES_UNDO_ROUNDS ?? 25) * 4
const SEED = process.env.HUNDREDFOLD_NOTES_UNDO_SEED
const TIMEOUT = 3_600_000

let library: BlockSuite
beforeAll(async () => {
  library = await loadBlockSuite()
})

const blocksIn = (world: World) => world.server.getMap<Y.Map<unknown>>("blocks")

/** Every block with everything in it. */
function whole(world: World): Record<string, Record<string, unknown>> {
  const blocks = blocksIn(world)
  return Object.fromEntries(
    [...blocks.keys()].sort().map((id) => [id, plain(snapshot(blocks.get(id), live)) as Record<string, unknown>]),
  )
}

const words = (world: World, id: string): string => String(blocksIn(world).get(id)?.get("prop:text") ?? "")

const stored = (record: ChangeRecord): ChangeRecord => JSON.parse(JSON.stringify(record)) as ChangeRecord

type How = "action" | "unmarked" | "change"

/** Runs `work` as `person`'s one change, sent as they go, unmarked, or all at once when it is over. */
function change(world: World, person: Person, how: How, work: () => void): ChangeRecord {
  receive(world, person)
  return recording(world, person, () => {
    person.offline = how !== "action"
    work()
    if (how !== "action") flush(world, person, how === "change", how === "unmarked" ? false : undefined)
  })
}

const did = (world: World, person: Person, ...ops: Op[]): ChangeRecord =>
  change(world, person, "action", () => ops.forEach((op) => run(world, person, op)))

/** Undoes `records`, last first, then redoes and undoes them again, comparing the note after every one. */
function thereAndBack(world: World, records: ChangeRecord[], states: unknown[]): void {
  const log = [...records]
  const back = (record: ChangeRecord, want: unknown): ChangeRecord => {
    const undone = undoChange(world.server, record, log.slice(log.indexOf(record) + 1), {})
    expect(undone.exact, "not put back exactly").toBe(true)
    expect(whole(world)).toEqual(want)
    const made = stored(undone.record)
    log.push(made)
    return made
  }
  const undos = records.map((_, i) => records.length - 1 - i).map((i) => back(records[i], states[i]))
  const redos = records.map((_, i) => back(undos[records.length - 1 - i], states[i + 1]))
  for (let i = records.length - 1; i >= 0; i--) back(redos[i], states[i])
}

const paragraph = (id: string, text: string, index = 0, parent = "note"): Op => ({
  kind: "add",
  id,
  parent,
  index,
  flavour: "affine:paragraph",
  text,
})

/** One edit of the block in place `at`, as a name and the place: what it is depends on what is there. */
type Step = [name: keyof typeof EDITS, at: number]

interface Target {
  id: string
  other: string | undefined
  length: number
  otherLength: number
  fresh: () => string
}

const EDITS = {
  splitAtStart: ({ id, fresh }: Target): Op => ({ kind: "split", id, at: 0, newId: fresh() }),
  splitInside: ({ id, fresh, length }: Target): Op => ({ kind: "split", id, at: length >> 1, newId: fresh() }),
  splitAtEnd: ({ id, fresh, length }: Target): Op => ({ kind: "split", id, at: length, newId: fresh() }),
  join: ({ id }: Target): Op => ({ kind: "join", id }),
  turn: ({ id, fresh }: Target): Op => ({ kind: "turn", id, newId: fresh() }),
  delete: ({ id }: Target): Op => ({ kind: "delete", id }),
  type: ({ id, fresh, length }: Target): Op => ({ kind: "type", id, at: length >> 1, text: fresh() }),
  erase: ({ id, length }: Target): Op | null => (length ? { kind: "erase", id, at: 0, length: (length + 1) >> 1 } : null),
  extract: ({ id, fresh, length }: Target): Op | null => (length ? { kind: "extract", id, newId: fresh() } : null),
  replace: ({ id, fresh }: Target): Op => ({ kind: "replace", id, text: fresh() }),
  drag: ({ id, other, length, otherLength }: Target): Op | null =>
    length && other && otherLength ? { kind: "drag", id, at: 0, length: (length + 1) >> 1, to: other, index: 1 } : null,
}

/** A join needs a block before, so it is tried on the second place alone. */
const STEPS: Step[] = (Object.keys(EDITS) as Step[0][]).flatMap((name) =>
  (name === "join" ? [1] : [0, 1]).map((at): Step => [name, at]),
)

function sequences(length: number): Step[][] {
  let last: Step[][] = [[]]
  const all: Step[][] = []
  for (let i = 0; i < length; i++) {
    last = last.flatMap((before) => STEPS.map((step) => [...before, step]))
    for (const one of last) all.push(one)
  }
  return all
}

function numbered(): () => string {
  let made = 0
  return () => `n${++made}`
}

/** Does `steps` as far as they can be done, which is all of them or none that count. */
function perform(world: World, person: Person, steps: Step[], fresh = numbered()): boolean {
  return steps.every(([name, at]) => {
    const note = read(person.store.spaceDoc)
    const list = note.blocks.get("note")!.children
    const [id, other] = [list[at], list[1 - at]]
    if (!id) return false
    const length = note.blocks.get(id)!.text!.length
    const otherLength = other ? note.blocks.get(other)!.text!.length : 0
    const op = EDITS[name]({ id, other, length, otherLength, fresh })
    if (op) run(world, person, op)
    return !!op
  })
}

const HOW: How[] = ["action", "unmarked", "change"]

function sequenceRound(steps: Step[], how: How): void {
  const world = openWorld(library, [paragraph("a", "ABCD"), paragraph("b", "EFGH", 1)])
  try {
    const [person] = world.people
    const before = whole(world)
    let possible = false
    const record = change(world, person, how, () => (possible = perform(world, person, steps)))
    if (possible && !findBreaks(world.server).length) thereAndBack(world, [record], [before, whole(world)])
  } finally {
    closeWorld(world)
  }
}

type Key = "letter" | "bold" | "turn"
const KEYS: Key[] = ["letter", "bold", "turn"]
/** Which text it lands in, counted from the top, and whether at its start or its end. */
type Spot = [at: number, end: boolean]
const SPOTS: Spot[] = [[0, false], [0, true], [1, false], [1, true], [2, false], [2, true]]
type When = "before the redo" | "before the next undo"
const WHENS: When[] = ["before the redo", "before the next undo"]

/** The one key, on what `ben` sees, or null where there is nothing to press it on. */
function keyOp(world: World, ben: Person, key: Key, [at, end]: Spot): Op | null {
  receive(world, ben)
  const note = read(ben.store.spaceDoc)
  const texts = note.blocks.get("note")!.children.filter((id) => note.blocks.get(id)!.text)
  const id = texts[at % texts.length]
  if (!id) return null
  const { length } = note.blocks.get(id)!.text!
  if (key === "letter") return { kind: "type", id, at: end ? length : 0, text: "!" }
  if (key === "turn") return { kind: "turn", id, newId: "bens" }
  return length ? { kind: "bold", id, at: end ? length - 1 : 0, length: 1, on: true } : null
}

/** Every character in the note, each as often as it is there. */
const letters = (world: World): string[] => [...blocksIn(world).keys()].flatMap((id) => [...words(world, id)])

function missing(want: string[], got: string[]): string[] {
  const left = [...got]
  return want.filter((char) => {
    const at = left.indexOf(char)
    if (at >= 0) left.splice(at, 1)
    return at < 0
  })
}

interface Press {
  when: When
  key: Key
  spot: Spot
}

/**
 * A change, its undo, the redo and both again, with one key by somebody else along the way. Whatever each of
 * them can still do exactly, none may lose a character of what it goes back to, nor the key.
 */
function keyRound(steps: Step[], how: How, { when, key, spot }: Press): void {
  const world = openWorld(library, [paragraph("a", "ABCD"), paragraph("b", "EFGH", 1)])
  try {
    const [person, ben] = world.people
    const before = letters(world)
    let possible = false
    const record = change(world, person, how, () => (possible = perform(world, person, steps)))
    if (!possible || findBreaks(world.server).length) return
    const after = letters(world)
    const log = [record]
    const typed: string[] = []
    const back = (of: ChangeRecord, want: string[]): ChangeRecord => {
      const undone = undoChange(world.server, of, log.slice(log.indexOf(of) + 1), {})
      expect(missing([...want, ...typed], letters(world)), "characters lost").toEqual([])
      expect(findBreaks(world.server)).toEqual([])
      const made = stored(undone.record)
      log.push(made)
      return made
    }
    const press = (now: When) => {
      const op = now === when && keyOp(world, ben, key, spot)
      if (!op) return
      log.push(recording(world, ben, () => run(world, ben, op)))
      if (key === "letter") typed.push("!")
    }
    const undone = back(record, before)
    press("before the redo")
    const redone = back(undone, after)
    press("before the next undo")
    back(back(redone, before), after)
  } finally {
    closeWorld(world)
  }
}

const withoutBefore = ({ before: _, ...rest }: ChangeRecord): ChangeRecord => rest

/**
 * One change with an edit by somebody else in the middle of it, just before its last. Nothing they wrote, and
 * nothing that was there before, is lost by the undo unless they took it out themselves or the undo says so.
 */
function middleRound(steps: Step[], careful: boolean): void {
  const world = openWorld(library, [paragraph("a", "ABCD"), paragraph("b", "EFGH", 1), paragraph("c", "IJKL", 2)])
  try {
    const [person, ben] = world.people
    const fresh = numbered()
    let must = letters(world)
    const later: ChangeRecord[] = []
    let possible = true
    const act = (who: Person, some: Step[]) => {
      receive(world, who)
      possible &&= perform(world, who, some, fresh)
    }
    const taken = new Set<string>()
    const theirs = () => {
      const was = letters(world)
      const there = [...blocksIn(world).keys()]
      later.push(recording(world, ben, () => act(ben, steps.slice(-2, -1))))
      const now = letters(world)
      for (const id of there) if (!blocksIn(world).has(id)) taken.add(id)
      must = missing([...must, ...missing(now, was)], missing(was, now))
    }
    const record = recording(world, person, () => {
      act(person, steps.slice(0, -2))
      if (possible) theirs()
      if (possible) act(person, steps.slice(-1))
    })
    if (!possible || findBreaks(world.server).length) return
    const after = letters(world)
    const undone = undoChange(world.server, careful ? withoutBefore(record) : record, later, {})
    // Words have no home left only where the other person took out the block they came from.
    const said = undone.left.some(({ what, block }) => what === "gone" && taken.has(block))
    expect(said ? [] : missing(must, letters(world)), "characters lost").toEqual([])
    expect(findBreaks(world.server)).toEqual([])
    undoChange(world.server, stored(undone.record), [], {})
    expect(missing(after, letters(world)), "characters lost by undoing the undo").toEqual([])
  } finally {
    closeWorld(world)
  }
}

/** Enter, Backspace and a change of kind, one of each in any order: each copies what the one before copied. */
const copiedThrice = (): Step[][] => {
  const family = ([name]: Step) => ["split", "join", "turn"].find((one) => name.startsWith(one))
  const copying = STEPS.filter(family)
  return copying.flatMap((a) =>
    copying.flatMap((b) => copying.filter((c) => new Set([a, b, c].map(family)).size === 3).map((c) => [a, b, c])),
  )
}

/** Each sequence with a key: every kind at both moments, or one of those, in turn. */
function withKeys(sets: Step[][], all: boolean): void {
  sets.forEach((steps, i) => {
    const spot = SPOTS[(i >> 2) % SPOTS.length]
    const presses = WHENS.flatMap((when) => KEYS.map((key): Press => ({ when, key, spot })))
    for (const press of all ? presses : [presses[i % presses.length]]) {
      const how = HOW[i % HOW.length]
      try {
        keyRound(steps, how, press)
      } catch (error) {
        const said = `${how}: ${steps.map((step) => step.join(" ")).join(", ")}; ${JSON.stringify(press)}`
        throw new Error(`${said}: ${(error as Error).message}`, { cause: error })
      }
    }
  })
}

/** Some edit of any kind, on what `person` sees. */
function anyEdit(world: World, person: Person, rng: Random, kinds: Kind[]): void {
  receive(world, person)
  const view = read(person.store.spaceDoc)
  const op = makeOp(rng.pick(kinds), view, rng)
  if (!op) return
  run(world, person, op)
  applyOp(view, op)
}

const EVERY: Kind[] = [...KINDS, "regret", ...WRITES]

/** One person, anything they can do: merged into one change or one change each, marked or not. */
function aloneRound(seed: number): void {
  const rng = random(seed)
  const world = openWorld(library, seedOps(rng), seed)
  try {
    const [person] = world.people
    const how = rng.pick(HOW)
    const actions = 1 + rng.below(12)
    const act = () => anyEdit(world, person, rng, EVERY)
    const states: unknown[] = [whole(world)]
    const records: ChangeRecord[] = []
    const one = (times: number) => () => Array.from({ length: times }, act)
    const apiece = rng.chance(0.3)
    for (let i = 0; i < (apiece ? actions : 1); i++) {
      records.push(change(world, person, how, one(apiece ? 1 : actions)))
      states.push(whole(world))
      if (findBreaks(world.server).length) return
    }
    if (rng.chance(0.3)) reload(world)
    thereAndBack(world, records, states)
  } finally {
    closeWorld(world)
  }
}

/** The kinds of edit that leave alone the content of blocks other than the one they name. */
const BESIDE: Kind[] = ["add", "delete", "move", "nest", "unnest", "text", "prop", "turn"]

/** Somebody else edits blocks whose content the change did not alter. */
function editBeside(world: World, person: Person, rng: Random, altered: Set<string>): void {
  receive(world, person)
  const op = makeOp(rng.pick(BESIDE), read(person.store.spaceDoc), rng)
  if (op && (op.kind === "add" || !altered.has(op.id))) run(world, person, op)
}

/** What a block holds besides its children. */
const content = (block: Record<string, unknown> | undefined): unknown => block && { ...block, "sys:children": null }

/** Answers whether the undo could put things back exactly, having checked what that gave if it could. */
function besideRound(seed: number): boolean {
  const rng = random(seed)
  const world = openWorld(library, seedOps(rng), seed)
  try {
    const [person, ben] = world.people
    const before = whole(world)
    const act = () => Array.from({ length: 1 + rng.below(4) }, () => anyEdit(world, person, rng, KINDS))
    const record = change(world, person, rng.pick(HOW), act)
    const altered = new Set(record.before?.blocks.map((block) => block.id))
    const mine = whole(world)
    const later = Array.from({ length: 1 + rng.below(3) }, () =>
      recording(world, ben, () => editBeside(world, ben, rng, altered)),
    )
    const theirs = whole(world)
    if (findBreaks(world.server).length) return false
    const { exact } = undoChange(world.server, stored(record), later, {})
    expect(findBreaks(world.server)).toEqual([])
    if (!exact) return false
    const got = whole(world)
    for (const id of altered) expect(content(got[id]), `${id} of the change`).toEqual(content(before[id]))
    for (const id of Object.keys({ ...mine, ...theirs })) {
      if (!altered.has(id)) expect(content(got[id]), `${id}, not of the change`).toEqual(content(theirs[id]))
    }
    return true
  } finally {
    closeWorld(world)
  }
}

/** Runs rounds, naming the seed of the first that fails, and answers with how many answered true. */
function rounds(one: (seed: number) => unknown, base: number): number {
  const seeds = SEED ? [Number(SEED)] : Array.from({ length: ROUNDS }, (_, i) => base + i)
  return seeds.filter((seed) => {
    try {
      return one(seed) === true
    } catch (error) {
      throw new Error(`failed with HUNDREDFOLD_NOTES_UNDO_SEED=${seed}: ${(error as Error).message}`, { cause: error })
    }
  }).length
}

describe("undoing what nobody else has touched", () => {
  it(
    `is exact after every sequence of up to ${LENGTH} edits, and so is undoing that`,
    () => sequences(LENGTH).forEach((steps, i) => {
      try {
        sequenceRound(steps, HOW[i % HOW.length])
      } catch (error) {
        const said = steps.map((step) => step.join(" ")).join(", ")
        throw new Error(`${HOW[i % HOW.length]}: ${said}: ${(error as Error).message}`, { cause: error })
      }
    }),
    TIMEOUT,
  )

  it(
    "loses no words when somebody else presses one key between an undo and its undo",
    () => {
      if (LENGTH > 2) return withKeys(sequences(3), true)
      withKeys(sequences(LENGTH), false)
      withKeys(copiedThrice(), true)
    },
    TIMEOUT,
  )

  it(
    "loses no words when somebody else edits in the middle of a change, just before its last edit",
    () => {
      // Those of three, and for the long run all of them both ways and as many of those of four.
      const all = sequences(3).filter((steps) => steps.length === 3)
      const first = (i: number): Step => STEPS[(i + Math.floor(i / STEPS.length)) % STEPS.length]
      const some = LENGTH > 2 ? [...all, ...all, ...all.map((steps, i) => [first(i), ...steps])] : all.filter((_, i) => i % 5 === 0)
      const failed = some.flatMap((steps, i) => {
        try {
          middleRound(steps, i % 2 === 1)
          return []
        } catch (error) {
          return [`${steps.map((step) => step.join(" ")).join(", ")}: ${(error as Error).message}`]
        }
      })
      expect(failed).toEqual([])
    },
    TIMEOUT,
  )

  it("is exact after random edits of every kind, merged or one change each", () => void rounds(aloneRound, 90e6), TIMEOUT)

  // Blocks moved, converted and taken back by the editor's undo in one change, past each other.
  it("is exact in rounds that once put blocks back out of order", () =>
    [90000089, 90000121, 90000623, 90007213, 201001987, 202007884, 203000395, 204002222, 205005034].forEach(aloneRound))

  it(
    "is exact while others edit the blocks it did not alter",
    () => {
      const exact = rounds(besideRound, 91e6)
      // Others can still move what the change moved, or put something in a block it made.
      if (!SEED) expect(exact).toBeGreaterThan(ROUNDS * 0.6)
    },
    TIMEOUT,
  )
})

/** A note of two paragraphs and three people, for one case. */
function inCase(seed: Op[], then: (world: World, person: Person, ben: Person) => void): void {
  const world = openWorld(library, seed)
  try {
    then(world, world.people[0], world.people[1])
  } finally {
    closeWorld(world)
  }
}

const TWO = [paragraph("a", "Plan for the party"), paragraph("z", "end", 1)]
const type = (id: string, at: number, text: string): Op => ({ kind: "type", id, at, text })
const erase = (id: string, at: number, length: number): Op => ({ kind: "erase", id, at, length })
const split = (id: string, at: number, newId: string): Op => ({ kind: "split", id, at, newId })
const undo = (world: World, record: ChangeRecord, later: ChangeRecord[] = []): Undone =>
  undoChange(world.server, record, later, {})

/** Enter, then Backspace, then a change of kind: the text is copied three times over. */
describe("undoing an undo after the text was copied again and again", () => {
  const theirs: [string, Op, string][] = [
    ["types at the end", { kind: "type", id: "a", at: 18, text: "!" }, "Plan for the party!"],
    ["makes a word bold", { kind: "bold", id: "a", at: 0, length: 4, on: true }, "Plan for the party"],
    ["makes it a heading", { kind: "prop", id: "a", key: "type", value: "h1" }, "Plan for the party"],
  ]

  it("keeps the words of a block converted and then rewritten by code, once somebody types in it", () =>
    inCase(TWO, (world, person, ben) => {
      // Code moves the words out into a new paragraph, and they are joined back: same words, new characters.
      const record = did(
        world,
        person,
        { kind: "turn", id: "a", newId: "l" },
        { kind: "extract", id: "l", newId: "n" },
        { kind: "join", id: "n" },
      )
      const undone = undo(world, record)
      expect(undone.exact).toBe(true)
      receive(world, ben)
      const later = did(world, ben, type("a", 18, "!"))
      undo(world, stored(undone.record), [later])
      const texts = read(world.server).blocks.get("note")!.children.map((id) => words(world, id))
      expect(texts.join("")).toBe("Plan for the party!end")
    }))

  describe.each([0, 9])("with Enter at %i", (at) => {
    it.each(theirs)("keeps the words once somebody %s", (_, op, want) =>
      inCase(TWO, (world, person, ben) => {
        const record = did(world, person, split("a", at, "n"), { kind: "join", id: "n" }, {
          kind: "turn",
          id: "a",
          newId: "l",
        })
        const undone = undo(world, record)
        expect(undone.exact).toBe(true)
        receive(world, ben)
        const later = did(world, ben, op)
        undo(world, stored(undone.record), [later])
        const texts = read(world.server).blocks.get("note")!.children.map((id) => words(world, id))
        expect(texts.join("")).toBe(`${want}end`)
      }))
  })
})

describe("what counts as touched", () => {
  it("keeps what somebody is still typing when the undo runs", () =>
    inCase(TWO, (world, person, ben) => {
      const record = did(world, person, type("a", 0, "Big "), split("a", 8, "n"))
      receive(world, ben)
      ben.offline = true
      for (const op of [type("a", 0, "Ben: "), type("n", 0, "lost"), type("z", 0, "kept ")]) run(world, ben, op)
      expect(undo(world, record).exact).toBe(true)
      flush(world, ben)
      expect([words(world, "a"), words(world, "z")]).toEqual(["Ben: Plan for the party", "kept end"])
      // Typed into a block that the undo removed without having seen it.
      expect(blocksIn(world).has("n")).toBe(false)
    }))

  it("edits texts where they are, also where the change had replaced one", () =>
    inCase(TWO, (world, person, ben) => {
      const record = did(world, person, { kind: "replace", id: "a", text: "Other" })
      const text = blocksIn(world).get("a")!.get("prop:text")
      receive(world, ben)
      ben.offline = true
      run(world, ben, type("a", 5, "!"))
      expect(undo(world, record).exact).toBe(true)
      flush(world, ben)
      expect(blocksIn(world).get("a")!.get("prop:text")).toBe(text)
      expect(words(world, "a")).toContain("!")
      expect(words(world, "a").replace("!", "")).toBe("Plan for the party")
    }))

  it("takes the same words typed again by somebody else for theirs", () =>
    inCase(TWO, (world, person, ben) => {
      const record = did(world, person, type("a", 0, "cat "))
      const later = did(world, ben, erase("a", 0, 4), type("a", 0, "cat "))
      expect(undo(world, record, [later]).exact).toBe(false)
      expect(words(world, "a")).toBe("cat Plan for the party")
    }))

  it("lets somebody undo their own older change exactly, after an undo in the same block", () =>
    inCase(TWO, (world, person, ben) => {
      const first = whole(world)
      const theirs = did(world, ben, erase("a", 0, 5), type("a", 0, "A "))
      const second = whole(world)
      const mine = did(world, person, erase("a", 0, 8), split("a", 3, "n"))
      const undone = undo(world, mine)
      expect([undone.exact, whole(world)]).toEqual([true, second])
      expect(undo(world, theirs, [mine, undone.record]).exact).toBe(true)
      expect(whole(world)).toEqual(first)
    }))

  it("is not fooled by words somebody typed between two of the change's keys", () =>
    inCase([paragraph("a", "xx")], (world, person, ben) => {
      const record = recording(world, person, () => {
        run(world, person, type("a", 1, "1"))
        receive(world, ben)
        run(world, ben, type("a", 0, "B"))
        receive(world, person)
        run(world, person, type("a", 3, "2"))
      })
      expect(record.before).toBeUndefined()
      expect(undo(world, record).exact).toBe(false)
      expect(words(world, "a")).toBe("Bxx")
    }))

  it("leaves alone what others add, move and remove beside it, and their settings of blocks it only listed", () =>
    inCase([...TWO, paragraph("y", "why", 2)], (world, person, ben) => {
      const record = did(world, person, split("a", 4, "n"))
      const later = did(world, ben, { kind: "delete", id: "z" }, paragraph("q", "theirs", 1), {
        kind: "move",
        id: "y",
        parent: "note",
        index: 0,
      })
      blocksIn(world).get("note")!.set("prop:hidden", true)
      expect(undo(world, record, [later]).exact).toBe(true)
      expect(read(world.server).blocks.get("note")!.children).toEqual(["y", "a", "q"])
      expect(blocksIn(world).get("note")!.get("prop:hidden")).toBe(true)
    }))

  it("turns a block back where the new one stands, whatever others have put beside it", () =>
    inCase([paragraph("y", "why"), paragraph("x", "ex", 1)], (world, person, ben) => {
      const record = did(world, person, { kind: "turn", id: "x", newId: "n" })
      const later = did(world, ben, paragraph("q", "theirs", 1))
      expect(undo(world, record, [later]).exact).toBe(true)
      expect(read(world.server).blocks.get("note")!.children).toEqual(["y", "q", "x"])
    }))

  it.each([
    ["formats part of a block it wrote in", { kind: "bold", id: "a", at: 0, length: 2, on: true }],
    ["puts a block in one it made", { kind: "move", id: "z", parent: "n", index: 0 }],
    ["moves a block it made", { kind: "move", id: "n", parent: "note", index: 2 }],
  ] as [string, Op][])("goes the careful way once somebody %s", (_, theirs) =>
    inCase(TWO, (world, person, ben) => {
      const record = did(world, person, split("a", 4, "n"))
      const later = did(world, ben, theirs)
      expect(undo(world, record, [later]).exact).toBe(false)
      expect(findBreaks(world.server)).toEqual([])
    }))

  it("is not put off by a setting somebody else makes on a block it only wrote words in", () =>
    inCase(TWO, (world, person, ben) => {
      const record = did(world, person, split("a", 4, "n"))
      const later = did(world, ben, { kind: "prop", id: "a", key: "type", value: "h1" })
      expect(undo(world, record, [later]).exact).toBe(true)
      expect([words(world, "a"), blocksIn(world).get("a")!.get("prop:type")]).toEqual(["Plan for the party", "h1"])
    }))

  it("does not put a block back inside itself", () =>
    inCase([paragraph("y", "outer"), paragraph("x", "inner", 0, "y")], (world, person, ben) => {
      const record = did(world, person, { kind: "unnest", id: "x" })
      const later = did(world, ben, { kind: "nest", id: "x" }, { kind: "unnest", id: "x" }, {
        kind: "move",
        id: "y",
        parent: "x",
        index: 0,
      })
      expect(undo(world, record, [later]).exact).toBe(false)
      expect(findBreaks(world.server)).toEqual([])
    }))

  it("puts back a cut in pieces where part of it is there already, when somebody else is there too", () =>
    inCase(TWO, (world, person, ben) => {
      const record = did(world, person, split("a", 0, "n"), { kind: "join", id: "n" }, split("a", 4, "m"))
      const later = did(world, ben, type("a", 0, "BEN "))
      expect(undo(world, record, [later]).exact).toBe(false)
      expect(words(world, "a")).toBe("BEN Plan for the party")
    }))
})

describe("what somebody else wrote in the middle of a change that then took it out", () => {
  const HOME = [paragraph("a", "First. "), paragraph("b", "Second. ", 1), paragraph("z", "end", 2)]
  const join = (id: string): Op => ({ kind: "join", id })
  const turn = (id: string, newId: string): Op => ({ kind: "turn", id, newId })
  const cases: [string, Op[], Op, Op][] = [
    ["Enter, and Backspace again", [split("a", 7, "n")], type("n", 0, "BEN"), join("n")],
    ["Enter inside the words, and Backspace again", [split("a", 3, "n")], type("n", 4, "BEN"), join("n")],
    ["a line added and deleted", [paragraph("n", "", 1)], type("n", 0, "BEN"), { kind: "delete", id: "n" }],
    ["made a list item and text again", [turn("b", "l")], type("l", 8, "BEN"), turn("l", "q")],
    ["made a list item and joined up", [turn("b", "l")], type("l", 8, "BEN"), join("l")],
    ["a letter typed and erased", [type("b", 0, "Q"), erase("b", 0, 1)], type("b", 8, "BEN"), erase("b", 8, 3)],
    ["a block of theirs joined onto one it made", [turn("b", "l")], join("z"), join("l")],
    ["words moved out by code, joined back and deleted", [{ kind: "extract", id: "b", newId: "n" }], join("n"), {
      kind: "delete",
      id: "b",
    }],
  ]

  it.each(cases.flatMap(([name, ...rest]) => [false, true].map((careful) => [name, careful, ...rest] as const)))(
    "stays when the change is undone: %s (the careful way asked for: %s)",
    (_, careful, first, theirs, last) =>
      inCase(HOME, (world, person, ben) => {
        const must = letters(world)
        const later: ChangeRecord[] = []
        const record = recording(world, person, () => {
          for (const op of first) run(world, person, op)
          later.push(did(world, ben, theirs))
          receive(world, person)
          run(world, person, last)
        })
        const undone = undo(world, careful ? withoutBefore(record) : record, later)
        expect(undone.exact).toBe(false)
        const typed = theirs.kind === "type" ? [..."BEN"] : []
        expect(missing([...must, ...typed], letters(world))).toEqual([])
      }),
  )
})

/** One change being recorded on the gateway's own copy, and somebody else writing there, each by hand. */
function watched(
  then: (at: {
    doc: Y.Doc
    recorder: ChangeRecorder
    write: (origin: "mine" | "theirs" | "observer", id: string, work: (text: Y.Text) => void) => void
    text: (id: string) => Y.Text
  }) => void,
): void {
  inCase(TWO, (world) => {
    const doc = world.server
    const recorder = new ChangeRecorder()
    const text = (id: string) => blocksIn(world).get(id)!.get("prop:text") as Y.Text
    const write = (origin: string, id: string, work: (of: Y.Text) => void) => doc.transact(() => work(text(id)), origin)
    then({ doc, recorder, write, text })
  })
}

/** Calls `add` for the change's own transactions, as the gateway does, from the moment it is called. */
function listening(doc: Y.Doc, recorder: ChangeRecorder): void {
  doc.on("afterTransaction", (tr) => {
    if (tr.origin === "mine") recorder.add(tr)
  })
}

const big = (text: Y.Text): void => text.insert(0, "Big ")
const ben = (text: Y.Text): void => text.insert(0, "BEN ")

describe("a change closed or read wherever the caller happens to be", () => {
  /** Ann's change is made; Ben then writes in the same block, and the change is closed at that moment. */
  type Moment = (at: Parameters<Parameters<typeof watched>[0]>[0], close: () => void) => () => void
  const moments: [string, Moment][] = [
    ["from a listener that hears the edit", ({ doc, write }, close) => {
      doc.on("afterTransaction", (tr) => tr.origin === "theirs" && close())
      return () => write("theirs", "a", ben)
    }],
    ["from inside the edit", ({ doc, write }, close) => () => doc.transact(() => {
      write("theirs", "a", ben)
      close()
    }, "theirs")],
    ["from an observer of the text", ({ write, text }, close) => {
      text("a").observe(close)
      return () => write("theirs", "a", ben)
    }],
    ["once an observer has written, before anybody is told", ({ write, text }, close) => {
      text("z").observe(() => {
        write("observer", "a", ben)
        close()
      })
      return () => write("theirs", "z", ben)
    }],
    ["after record() was called from such a listener", ({ doc, recorder, write }, close) => {
      doc.on("afterTransaction", (tr) => tr.origin === "theirs" && recorder.record())
      return () => {
        write("theirs", "a", ben)
        close()
      }
    }],
  ]

  it.each(moments)("keeps the other's words, closed %s", (_, moment) =>
    watched((at) => {
      const { doc, recorder, write, text } = at
      listening(doc, recorder)
      write("mine", "a", big)
      let record: ChangeRecord | undefined
      moment(at, () => (record ??= stored(recorder.close())))()
      expect(record?.before).toBeUndefined()
      expect(undoChange(doc, record!, [], {}).exact).toBe(false)
      expect(String(text("a"))).toBe("BEN Plan for the party")
    }))

  it("keeps the other's words, closed by a listener told before the recorder is", () =>
    watched(({ doc, recorder, write, text }) => {
      let record: ChangeRecord | undefined
      doc.on("beforeObserverCalls", (tr) => {
        if (tr.origin === "theirs") record = stored(recorder.close())
      })
      listening(doc, recorder)
      write("mine", "a", big)
      write("theirs", "a", ben)
      undoChange(doc, record!, [], {})
      expect(String(text("a"))).toBe("BEN Plan for the party")
    }))

  it("stays exact where record() is called before the change's own transaction is handed over", () =>
    watched(({ doc, recorder, write, text }) => {
      doc.on("afterTransaction", (tr) => tr.origin === "mine" && recorder.record())
      listening(doc, recorder)
      write("mine", "a", big)
      write("mine", "a", big)
      const undone = undoChange(doc, stored(recorder.close()), [], {})
      expect([undone.exact, String(text("a"))]).toEqual([true, "Plan for the party"])
    }))

  it("is exact for a change an observer began, whatever was written just before", () =>
    watched(({ doc, recorder, write, text }) => {
      listening(doc, recorder)
      text("z").observe((_, tr) => tr.origin === "theirs" && write("mine", "a", big))
      write("theirs", "z", ben)
      const undone = undoChange(doc, stored(recorder.close()), [], {})
      expect([undone.exact, String(text("a"))]).toEqual([true, "Plan for the party"])
    }))

  const writing: [string, (text: Y.Text) => void, string][] = [
    ["adds words", ben, "BEN Plan for the party"],
    ["takes words out", (text) => text.delete(text.length - 5, 5), "Plan for the "],
    ["formats words", (text) => text.format(0, 8, { bold: true }), "Plan for the party"],
  ]

  it.each(writing)("does not take for its own what an observer of the change %s", (_, work, want) =>
    watched(({ doc, recorder, write, text }) => {
      listening(doc, recorder)
      text("a").observe((_, tr) => tr.origin === "mine" && write("observer", "a", work))
      write("mine", "a", big)
      undoChange(doc, stored(recorder.close()), [], {})
      expect(String(text("a"))).toBe(want)
    }))

  it("does not take for its own a setting an observer of the change makes", () =>
    watched(({ doc, recorder, text }) => {
      const block = doc.getMap<Y.Map<unknown>>("blocks").get("a")!
      listening(doc, recorder)
      text("a").observe((_, tr) => tr.origin === "mine" && doc.transact(() => block.set("prop:type", "h1"), "observer"))
      doc.transact(() => {
        big(text("a"))
        block.set("prop:type", "quote")
      }, "mine")
      undoChange(doc, stored(recorder.close()), [], {})
      expect([String(text("a")), block.get("prop:type")]).toEqual(["Plan for the party", "h1"])
    }))

  it("does not take for its own a block an observer of the change adds", () =>
    watched(({ doc, recorder, text }) => {
      const blocks = doc.getMap<Y.Map<unknown>>("blocks")
      const children = blocks.get("note")!.get("sys:children") as Y.Array<string>
      const made = new Y.Map<unknown>([["sys:id", "q"], ["sys:flavour", "affine:paragraph"], ["sys:children", new Y.Array()]])
      listening(doc, recorder)
      text("a").observe((_, tr) => {
        if (tr.origin !== "mine") return
        doc.transact(() => {
          blocks.set("q", made)
          children.push(["q"])
        }, "observer")
      })
      doc.transact(() => {
        big(text("a"))
        children.delete(1, 1)
      }, "mine")
      undoChange(doc, stored(recorder.close()), [], {})
      expect([String(text("a")), children.toArray()]).toEqual(["Plan for the party", ["a", "z", "q"]])
    }))

  it("says that a change cannot be undone while an edit is still being told of", () =>
    watched(({ doc, recorder, write }) => {
      listening(doc, recorder)
      write("mine", "a", big)
      const record = stored(recorder.close())
      doc.on("afterTransaction", (tr) => {
        if (tr.origin !== "theirs") return
        expect(() => undoChange(doc, record, [], {})).toThrow("cannot be undone")
      })
      write("theirs", "z", ben)
      expect.assertions(1)
    }))
})
