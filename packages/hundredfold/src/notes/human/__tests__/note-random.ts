/** Seeded random notes and edits. */
import { parentOf, within, type Block, type Note, type Op } from "./note-model.js"

export type Kind =
  | "add"
  | "delete"
  | "move"
  | "nest"
  | "unnest"
  | "split"
  | "join"
  | "turn"
  | "prop"
  | "text"
  | "regret"
  | "replace"
  | "extract"
  | "drag"

/** The writes from code. */
export const WRITES: Kind[] = ["replace", "extract", "drag"]

/** The kinds of edit anybody makes on a page. */
export const KINDS: Kind[] = ["add", "delete", "move", "nest", "unnest", "split", "join", "turn", "prop", "text"]

/**
 * Kinds only the change to be undone makes. Text somebody else brings back with their editor's undo is new text
 * to the module, so there is nothing for the model to say about it.
 */
export const OWN_KINDS: Kind[] = [...KINDS, "regret"]

export interface Random {
  below(n: number): number
  pick<T>(list: T[]): T
  chance(share: number): boolean
  /** `length` characters nobody has used yet in this round, or that many words or letters. */
  text(length: number): string
  id(): string
}

/**
 * Characters that are all different show where each one went. Ordinary words and two letters and a space say
 * the same things over and over, which is how a copy could be seen where there is none.
 */
export type Alphabet = "unique" | "words" | "letters"

const SAID: Record<Exclude<Alphabet, "unique">, string[]> = {
  words: ["the ", "report ", "is ", "set ", "and ", "code ", "to ", "a ", "done", "ok "],
  letters: ["a", "b", " "],
}

export function random(seed: number, alphabet: Alphabet = "unique"): Random {
  let state = seed >>> 0
  let chars = 0
  let ids = 0
  const next = () => {
    // mulberry32
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const below = (n: number) => Math.floor(next() * n)
  return {
    below,
    pick: (list) => list[below(list.length)],
    chance: (share) => next() < share,
    text: (length) =>
      Array.from({ length }, () =>
        alphabet === "unique" ? String.fromCharCode(0x4e00 + chars++) : SAID[alphabet][below(SAID[alphabet].length)],
      ).join(""),
    id: () => `b${++ids}`,
  }
}

const CONTENT = new Set(["affine:paragraph", "affine:list", "affine:divider"])

const content = (note: Note): string[] => [...note.blocks.keys()].filter((id) => CONTENT.has(note.blocks.get(id)!.flavour))
const texts = (note: Note): string[] => content(note).filter((id) => note.blocks.get(id)!.text)
/** Blocks that may have children: a divider may not. */
const homes = (note: Note): string[] => ["note", ...texts(note)]

function siblings(note: Note, id: string): string[] {
  return note.blocks.get(parentOf(note, id) as string)!.children
}

/** A block near one the change touched, more often than not. */
function choose(rng: Random, from: string[], near: Set<string>): string | undefined {
  if (!from.length) return undefined
  const close = from.filter((id) => near.has(id))
  return rng.chance(0.7) && close.length ? rng.pick(close) : rng.pick(from)
}

type Make = (note: Note, rng: Random, near: Set<string>) => Op | null

/** Blocks with words in them. */
const written = (note: Note): string[] => texts(note).filter((id) => note.blocks.get(id)!.text!.length)

function typing(note: Note, rng: Random, near: Set<string>): Op | null {
  const id = choose(rng, texts(note), near)
  if (!id) return null
  const length = note.blocks.get(id)!.text!.length
  const roll = rng.below(length ? 4 : 2)
  if (roll < 2) return { kind: "type", id, at: rng.below(length + 1), text: rng.text(1 + rng.below(3)) }
  const at = rng.below(length)
  const span = 1 + rng.below(length - at)
  if (roll === 2) return { kind: "erase", id, at, length: span }
  return { kind: "bold", id, at, length: span, on: rng.chance(0.7) }
}

const makers: Record<Kind, Make> = {
  add(note, rng, near) {
    const parent = choose(rng, homes(note), near) as string
    const index = rng.below(note.blocks.get(parent)!.children.length + 1)
    const flavour = rng.pick(["affine:paragraph", "affine:paragraph", "affine:list", "affine:divider"])
    const text = flavour === "affine:divider" ? "" : rng.text(rng.below(4))
    return { kind: "add", id: rng.id(), parent, index, flavour, text }
  },
  delete(note, rng, near) {
    const id = choose(rng, content(note), near)
    return id ? { kind: "delete", id } : null
  },
  regret(note, rng, near) {
    const id = choose(rng, content(note), near)
    return id ? { kind: "regret", id } : null
  },
  move(note, rng, near) {
    const id = choose(rng, content(note), near)
    if (!id) return null
    const parent = choose(rng, homes(note).filter((home) => !within(note, home, id)), near) as string
    const others = note.blocks.get(parent)!.children.filter((child) => child !== id)
    return { kind: "move", id, parent, index: rng.below(others.length + 1) }
  },
  nest(note, rng, near) {
    const movable = content(note).filter((id) => {
      const list = siblings(note, id)
      const above = list[list.indexOf(id) - 1]
      return above !== undefined && note.blocks.get(above)!.text !== undefined
    })
    const id = choose(rng, movable, near)
    return id ? { kind: "nest", id } : null
  },
  unnest(note, rng, near) {
    const nested = content(note).filter((id) => {
      const parent = parentOf(note, id) as string
      const later = siblings(note, id).length - 1 > siblings(note, id).indexOf(id)
      // A divider cannot take in the siblings below it.
      return parent !== "note" && (!later || note.blocks.get(id)!.text !== undefined)
    })
    const id = choose(rng, nested, near)
    return id ? { kind: "unnest", id } : null
  },
  split(note, rng, near) {
    const id = choose(rng, texts(note), near)
    if (!id) return null
    return { kind: "split", id, at: rng.below(note.blocks.get(id)!.text!.length + 1), newId: rng.id() }
  },
  join(note, rng, near) {
    const joinable = texts(note).filter((id) => {
      const list = siblings(note, id)
      const above = list[list.indexOf(id) - 1]
      return above !== undefined && note.blocks.get(above)!.text !== undefined
    })
    const id = choose(rng, joinable, near)
    return id ? { kind: "join", id } : null
  },
  turn(note, rng, near) {
    const id = choose(rng, texts(note), near)
    return id ? { kind: "turn", id, newId: rng.id() } : null
  },
  prop(note, rng, near) {
    const id = choose(rng, texts(note), near)
    if (!id) return null
    const block = note.blocks.get(id) as Block
    if (block.flavour === "affine:list" && rng.chance(0.5)) {
      return { kind: "prop", id, key: "checked", value: !block.checked }
    }
    const types = block.flavour === "affine:list" ? ["bulleted", "numbered", "todo"] : ["text", "h1", "quote"]
    return { kind: "prop", id, key: "type", value: rng.pick(types.filter((type) => type !== block.type)) }
  },
  text: typing,
  replace(note, rng, near) {
    const id = choose(rng, texts(note), near)
    return id ? { kind: "replace", id, text: rng.text(rng.below(3)) } : null
  },
  extract(note, rng, near) {
    const id = choose(rng, written(note), near)
    return id ? { kind: "extract", id, newId: rng.id() } : null
  },
  drag(note, rng, near) {
    const id = choose(rng, written(note), near)
    const to = id && choose(rng, texts(note).filter((other) => other !== id), near)
    if (!id || !to) return null
    const length = note.blocks.get(id)!.text!.length
    const at = rng.below(length)
    const index = rng.below(note.blocks.get(to)!.text!.length + 1)
    return { kind: "drag", id, at, length: 1 + rng.below(length - at), to, index }
  },
}

export const makeOp = (kind: Kind, note: Note, rng: Random, near: Set<string> = new Set()): Op | null =>
  makers[kind](note, rng, near)

/** Blocks under the note block, some of them nested, some with text. */
export function seedOps(rng: Random): Op[] {
  const ops: Op[] = []
  const ids = ["note"]
  const count = 3 + rng.below(6)
  for (let i = 0; i < count; i++) {
    const parent = rng.chance(0.6) ? "note" : rng.pick(ids)
    const flavour = rng.pick(["affine:paragraph", "affine:paragraph", "affine:list"])
    const id = rng.id()
    const under = ops.filter((op) => op.kind === "add" && op.parent === parent).length
    ops.push({ kind: "add", id, parent, index: under, flavour, text: rng.text(rng.below(7)) })
    ids.push(id)
  }
  return ops
}

/** The blocks an edit touched, with their parents and neighbours. */
export function around(note: Note, op: Op): Set<string> {
  const ids = [op.id, ..."parent" in op ? [op.parent] : [], ..."newId" in op ? [op.newId] : []]
  const near = new Set<string>()
  for (const id of ids) {
    if (!note.blocks.has(id)) continue
    near.add(id)
    const parent = parentOf(note, id)
    if (!parent) continue
    near.add(parent)
    const list = note.blocks.get(parent)!.children
    for (const neighbour of list.slice(Math.max(0, list.indexOf(id) - 1), list.indexOf(id) + 2)) near.add(neighbour)
    for (const child of note.blocks.get(id)!.children) near.add(child)
  }
  return near
}

const textOf = (note: Note, id: string): string => note.blocks.get(id)!.text!.map((char) => char.c).join("")

/** What was taken out, the end of it, or something else. */
function echo(rng: Random, removed: string): string {
  if (rng.chance(0.4)) return rng.text(1 + rng.below(3))
  return rng.chance(0.6) ? removed : removed.slice(rng.below(removed.length))
}

/**
 * Text taken out and other text written beside it, often saying the same: the end of a block erased and a block
 * added after it, a block deleted and more typed on the one before, or a block replaced by a new one.
 */
export function rewriteOps(note: Note, rng: Random, apply: (op: Op) => void, near: Set<string> = new Set()): Op[] {
  const id = choose(rng, texts(note).filter((one) => textOf(note, one)), near)
  if (!id) return []
  const parent = parentOf(note, id) as string
  const list = siblings(note, id)
  const [index, above] = [list.indexOf(id), list[list.indexOf(id) - 1]]
  const { flavour, type } = note.blocks.get(id)!
  const text = textOf(note, id)
  const roll = rng.below(3)
  const ops: Op[] = []
  const then = (op: Op): void => {
    ops.push(op)
    apply(op)
  }
  if (roll === 0) {
    const at = rng.below(text.length)
    then({ kind: "erase", id, at, length: text.length - at })
    then({ kind: "add", id: rng.id(), parent, index: index + 1, flavour, text: echo(rng, text.slice(at)) })
  } else if (roll === 1 && above && note.blocks.get(above)!.text) {
    then({ kind: "delete", id })
    then({ kind: "type", id: above, at: textOf(note, above).length, text: echo(rng, text) })
  } else {
    // Of its own kind, so that it is not a change of kind.
    const plain = type === (flavour === "affine:list" ? "bulleted" : "text")
    then({ kind: "delete", id })
    then({ kind: "add", id: rng.id(), parent, index, flavour, text: plain ? echo(rng, text) : rng.text(2) })
  }
  return ops
}
