// The words a search was for, handed from a result to the note's page so that it opens where they are. They are kept
// here and nowhere else: not in the address, in history or in storage, since they are close to being the note's own words
// (FR-032). A reload opens the note at the top.
import * as Y from "yjs"

/** A result pressed long ago no longer moves the page. */
const KEPT_MS = 60_000

/** The words of a search, or the block a link is to. */
export type Sought = { words: string } | { block: string }

let asked: { note: string; sought: Sought; at: number } | undefined
const listeners = new Set<() => void>()

function ask(note: string, sought: Sought | undefined): void {
  asked = sought && { note, sought, at: Date.now() }
  for (const listener of listeners) listener()
}

/** Asks the page of a person's note to show the first of these words, now or when it has drawn the note. */
export const findInNote = (note: string, words: string): void => ask(note, words.trim() ? { words } : undefined)

/** The same for one block of the note, which a link is to. */
export const findBlockInNote = (note: string, block: string): void => ask(note, { block })

/** What is asked of this note's page, given once. */
export function takeAsked(note: string): Sought | undefined {
  if (asked?.note !== note) return undefined
  const { sought, at } = asked
  asked = undefined
  return Date.now() - at < KEPT_MS ? sought : undefined
}

export function onAsked(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/* ── Matching, as the gateway matches (G/notes/human/search.ts) ────────────── */

/** In lower case, without accents or other marks, and a sigma at a word's end as any other. */
const fold = (text: string): string => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/ς/g, "σ")

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const LETTERS = "[\\p{L}\\p{N}\\p{Co}]"
/** Written with no spaces between words, so a word is looked for anywhere in a run of them. */
const UNSPACED = /^[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}]/u
/** As many runs of letters as one search looks for. */
const PARTS_MAX = 32
/** As many letters as are looked for of a word that starts in a script written with no spaces. */
const UNSPACED_MAX = 32

/** Whether any of the words starts a word of a text. Undefined where none of them is a word. */
export function matcher(words: string): ((text: string) => boolean) | undefined {
  const patterns: string[] = []
  let count = 0
  for (const term of words.split(/\s+/)) {
    const parts = fold(term).match(new RegExp(`${LETTERS}+`, "gu"))
    if (!parts) continue
    count += parts.length
    if (count > PARTS_MAX) break
    const unspaced = UNSPACED.test(parts[0]!)
    const long = unspaced && [...parts[0]!].length > UNSPACED_MAX
    const looked = long ? [[...parts[0]!].slice(0, UNSPACED_MAX).join("")] : parts
    const start = unspaced ? "" : `(?<!${LETTERS})`
    patterns.push(`${start}${looked.map(escaped).join("[^\\p{L}\\p{N}\\p{Co}]+")}`)
  }
  if (!patterns.length) return undefined
  const any = new RegExp(patterns.join("|"), "u")
  return (text) => any.test(fold(text))
}

/* ── Where in a note they are ──────────────────────────────────────────────── */

/** Words a block holds as plain values. */
const PLAIN_WORDS = ["prop:caption", "prop:name"]

function textsUnder(value: unknown, into: string[]): void {
  const left = [value]
  while (left.length) {
    const next = left.pop()
    if (next instanceof Y.Text) into.push(next.toString())
    else if (next instanceof Y.Map) for (const inner of next.values()) left.push(inner)
    else if (next instanceof Y.Array) for (const inner of next.toArray()) left.push(inner)
  }
}

function wordsOf(block: Y.Map<unknown>): string[] {
  const words: string[] = []
  for (const [key, value] of block) {
    // The page's title is over the words, where a note opens anyway.
    if (key === "sys:children" || (key === "prop:title" && block.get("sys:flavour") === "affine:page")) continue
    if (PLAIN_WORDS.includes(key) && typeof value === "string") words.push(value)
    else textsUnder(value, words)
  }
  return words
}

/** Where the words are: in what the page draws, and in what only the canvas does. Each in reading order. */
export interface Places {
  page: string[]
  canvas: string[]
}

type Matches = (text: string) => boolean

/** The things drawn on the canvas itself (shapes, loose text, arrows' labels) that have a word. */
function elementsWith(surface: Y.Map<unknown>, matches: Matches): string[] {
  const boxed = surface.get("prop:elements")
  const elements = boxed instanceof Y.Map ? boxed.get("value") : undefined
  if (!(elements instanceof Y.Map)) return []
  return [...elements].flatMap(([id, element]) => {
    const words: string[] = []
    textsUnder(element, words)
    return words.some(matches) ? [id] : []
  })
}

interface Placed {
  id: string
  block: Y.Map<unknown>
  /** On the surface, or on a card of the canvas alone, or under one of those. */
  canvas: boolean
}

const onCanvasAlone = (block: Y.Map<unknown>): boolean => {
  const flavour = block.get("sys:flavour")
  return flavour === "affine:surface" || (flavour === "affine:note" && block.get("prop:displayMode") === "edgeless")
}

/** The blocks of the page's tree, in reading order. One that hangs from nowhere is drawn nowhere. */
function inReadingOrder(blocks: Y.Map<Y.Map<unknown>>): Placed[] {
  const root = [...blocks.keys()].sort().find((id) => blocks.get(id)!.get("sys:flavour") === "affine:page")
  const order = new Map<string, Placed>()
  // A stack: what is put on last is read first. With each, whether it is under something the page does not draw.
  const stack: Array<[string, boolean]> = root === undefined ? [] : [[root, false]]
  while (stack.length) {
    const [id, under] = stack.pop()!
    const block = blocks.get(id)
    if (!block || order.has(id)) continue
    const canvas = under || onCanvasAlone(block)
    order.set(id, { id, block, canvas })
    const children = block.get("sys:children")
    if (children instanceof Y.Array) for (const child of children.toArray().reverse()) stack.push([child as string, canvas])
  }
  return [...order.values()]
}

/** What of a block has a word: itself, or for the surface each thing drawn on it. */
function foundIn({ id, block }: Placed, matches: Matches): string[] {
  if (block.get("sys:flavour") === "affine:surface") return elementsWith(block, matches)
  return wordsOf(block).some(matches) ? [id] : []
}

/** Where one block is, if the note still has it. */
export function placeOfBlock(doc: Y.Doc, block: string): Places {
  const placed = inReadingOrder(doc.getMap<Y.Map<unknown>>("blocks")).find(({ id }) => id === block)
  return { page: placed && !placed.canvas ? [block] : [], canvas: placed?.canvas ? [block] : [] }
}

/** The blocks and the things on the canvas that any of the words is in. */
export function placesWith(doc: Y.Doc, words: string): Places {
  const places: Places = { page: [], canvas: [] }
  const matches = matcher(words)
  if (!matches) return places
  for (const placed of inReadingOrder(doc.getMap<Y.Map<unknown>>("blocks"))) {
    places[placed.canvas ? "canvas" : "page"].push(...foundIn(placed, matches))
  }
  return places
}
