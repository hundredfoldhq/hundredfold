// The words a search was for, handed from a result to the note's page so that it opens where they are. They are kept
// here and nowhere else: not in the address, in history or in storage, since they are close to being the note's own words
// (FR-032). A reload opens the note at the top.
import * as Y from "yjs"

/** A result pressed long ago no longer moves the page. */
const KEPT_MS = 60_000

let asked: { note: string; words: string; at: number } | undefined
const listeners = new Set<() => void>()

/** Asks the page of a person's note to show the first of these words, now or when it has drawn the note. */
export function findInNote(note: string, words: string): void {
  asked = words.trim() ? { note, words, at: Date.now() } : undefined
  for (const listener of listeners) listener()
}

/** The words asked of this note's page, given once. */
export function takeAsked(note: string): string | undefined {
  if (asked?.note !== note) return undefined
  const { words, at } = asked
  asked = undefined
  return Date.now() - at < KEPT_MS ? words : undefined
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

/** Every block, in the order the page's tree has them, and then whatever hangs from nowhere. */
function inReadingOrder(blocks: Y.Map<Y.Map<unknown>>): Array<[string, Y.Map<unknown>]> {
  const root = [...blocks.keys()].sort().find((id) => blocks.get(id)!.get("sys:flavour") === "affine:page")
  const order = new Map<string, Y.Map<unknown>>()
  // A stack: what is put on last is read first.
  const stack = [...[...blocks.keys()].reverse(), ...(root === undefined ? [] : [root])]
  while (stack.length) {
    const id = stack.pop()!
    const block = blocks.get(id)
    if (!block || order.has(id)) continue
    order.set(id, block)
    const children = block.get("sys:children")
    if (children instanceof Y.Array) for (const child of children.toArray().reverse()) stack.push(child as string)
  }
  return [...order]
}

/** The blocks any of the words is in, in reading order. */
export function blocksWith(doc: Y.Doc, words: string): string[] {
  const matches = matcher(words)
  if (!matches) return []
  return inReadingOrder(doc.getMap<Y.Map<unknown>>("blocks"))
    .flatMap(([id, block]) => (wordsOf(block).some(matches) ? [id] : []))
}
