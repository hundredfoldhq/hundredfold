/**
 * Finding words again by their text, when their block was split or changed kind and their characters' ids went with
 * it. A wrong answer changes somebody else's words and a missed one only leaves something extra, so there is no
 * likeness and no best guess. Changes recorded as they are made can say where words went, and take this over.
 */
import * as Y from "yjs"
import { blocksOf, childIds, flavourOf, textOf } from "./note.js"
import type { NoteRead } from "./read.js"
import type { Tree } from "./tree.js"
import { type Entry, entries } from "./ytext.js"

/** Shorter words could well be written twice by chance. */
const LONG = 16

export interface Since {
  tree: Tree
  /** The blocks there were when it was read. */
  known: Set<string>
  /** Where each block was listed when it was read. */
  listed: NoteRead["listed"]
  /** Every text as it was read, and every one there is now, each kept apart from the next. */
  read: string
  now: string
  /** Each block made since the read that has words of its own, by those words. */
  made: Map<string, { id: string; text: Y.Text }>
}

const apart = (texts: string[]): string => ["", ...texts, ""].join("\u0000")

export function madeSince(tree: Tree, read: NoteRead): Since {
  const known = new Set(read.blocks)
  const made: Since["made"] = new Map()
  const now: string[] = []
  for (const [id, block] of blocksOf(tree.doc)) {
    for (const value of block.values()) if (value instanceof Y.Text) now.push(value.toString())
    const text = textOf(block)
    if (text && !known.has(id)) made.set(text.toString(), { id, text })
  }
  const was = apart(Object.values(read.texts).map(({ text }) => text))
  return { tree, known, listed: read.listed, read: was, now: apart(now), made }
}

/**
 * Which way the words went: from a block that is there still, whose tail they were, or with a whole block that is
 * gone, which was of the flavour given.
 */
export type From = { split: string } | { gone: string; flavour: string }

const holds = (entry: Entry | undefined, [client, clock]: [number, number]): boolean | null => {
  if (!entry || !("gone" in entry)) return null
  return entry.id[0] === client && clock >= entry.id[1] && clock < entry.id[1] + entry.gone
}

/**
 * Whether, going one way from `at`, the entry `mark` is reached with nothing between but what was taken out and blocks
 * made since the read: turn two neighbours, and the second's new block lands between the first's and its old entry.
 */
function beside(list: Entry[], at: number, step: 1 | -1, mark: [number, number], known: Set<string>): boolean {
  for (let i = at + step; ; i += step) {
    const entry = list[i]
    if (entry && "value" in entry && !known.has(entry.value)) continue
    const found = holds(entry, mark)
    if (found !== false) return found === true
  }
}

/** Whether a split's tail is where the editor would have put it: straight after what it was split from, or first in it. */
function afterSplit({ tree }: Since, id: string, split: string): boolean {
  const parent = tree.parentOf(id)
  if (parent === undefined) return false
  const siblings = childIds(tree.block(parent)!).toArray()
  const at = siblings.indexOf(id)
  return at > 0 ? siblings[at - 1] === split : parent === split
}

/** Whether a turned block stands just where the one it replaces was listed. */
function inPlace({ tree, known, listed }: Since, id: string, gone: string): boolean {
  const [parent, mark] = [tree.parentOf(id), listed[gone]]
  if (parent === undefined || mark === undefined) return false
  const list = entries(childIds(tree.block(parent)!))
  const at = list.findIndex((entry) => "value" in entry && entry.value === id)
  return ([-1, 1] as const).some((step) => beside(list, at, step, mark, known))
}

const once = (all: string, words: string): boolean => all.indexOf(words) === all.lastIndexOf(words)

/** A block made since with just these words, of another kind: the same one is a line somebody wrote again. */
function otherKind({ tree, made }: Since, words: string, flavour: string): { id: string; text: Y.Text } | undefined {
  const found = words ? made.get(words) : undefined
  // This save may have taken it out again.
  const block = found && tree.parentOf(found.id) !== undefined ? tree.block(found.id) : undefined
  return block && flavourOf(block) !== flavour ? found : undefined
}

/**
 * The block somebody has turned a gone one into. `anywhere` is for what may follow it where it was moved since: then no
 * other text may say the same, at the read or now. Otherwise it has to stand where the gone one did.
 */
export function turnedInto(since: Since, words: string, from: { gone: string; flavour: string }, anywhere: boolean): string | undefined {
  const found = otherKind(since, words, from.flavour)
  if (!found) return undefined
  const alone = () => once(since.read, apart([words])) && once(since.now, apart([words]))
  return inPlace(since, found.id, from.gone) || (anywhere && alone()) ? found.id : undefined
}

/**
 * The block made since the read that `words` have gone to: all of its text and exactly these words, long enough not
 * to be chance, read once and standing once in the note. A split's tail also has to be where the editor puts one. What
 * a gone block was turned into may stand anywhere: its list is not there to look in once what held it was turned too.
 */
export function findCopy(since: Since, words: string, from: From): Y.Text | null {
  if (words.length < LONG || !once(since.read, words) || !once(since.now, words)) return null
  if ("gone" in from) return otherKind(since, words, from.flavour)?.text ?? null
  const found = since.made.get(words)
  return found && afterSplit(since, found.id, from.split) ? found.text : null
}
