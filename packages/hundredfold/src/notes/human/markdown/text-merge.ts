/**
 * Applies what a writer changed in a text to the text as it is now, a character range at a time. The change was
 * made against what they read, so it is carried to the same characters by their ids, wherever they have got to.
 */
import * as Y from "yjs"
import { type Hunk, positions, textDiff } from "./diff.js"
import type { ReadText } from "./read.js"
import { type Delta, MARK_KEYS, type Marks, marksByUnit, plain, sliceDelta } from "./types.js"
import { idRuns, unitKeys } from "./ytext.js"

export interface Place {
  text: Y.Text
  index: number
}

/** A text now, with the id each of its characters was read by. */
export interface Target {
  text: Y.Text
  keys: string[]
}

export const target = (text: Y.Text, keys = unitKeys(idRuns(text))): Target => ({ text, keys })

export interface TextChange {
  /** The words as what was read says them, and as what was sent says them. */
  before: Delta
  after: Delta
  read: ReadText
  into: Target
  /** Where a run of characters that is gone may be found again. */
  find?: (words: string) => Y.Text | null
}

/** Where each character that was read is now: by its id, or else where its block's words have gone. */
function locate({ read, into, find }: TextChange): (Place | null)[] {
  const here = new Map(into.keys.map((key, index) => [key, { text: into.text, index }]))
  const found = unitKeys(read.runs).map((key) => here.get(key) ?? null)
  let from = 0
  while (from < found.length) {
    let to = from
    while (to < found.length && !found[to]) to++
    const text = find && to > from ? find(read.text.slice(from, to)) : null
    if (text) for (let i = from; i < to; i++) found[i] = { text, index: i - from }
    from = to + 1
  }
  return found
}

type Attributes = Record<string, unknown>

const attributesByUnit = (text: Y.Text): Attributes[] =>
  (text.toDelta() as { insert: unknown; attributes?: Attributes }[]).flatMap(({ insert, attributes }) =>
    Array.from({ length: typeof insert === "string" ? insert.length : 1 }, () => attributes ?? {}),
  )

/** What Markdown cannot say, which words put in beside or in place of others keep. */
const beyondMarkdown = (attributes: Attributes = {}): Attributes =>
  Object.fromEntries(Object.entries(attributes).filter(([key]) => !(MARK_KEYS as readonly string[]).includes(key)))

/**
 * Places that follow on from one another, taken together. Yjs ruins both halves of a character written as two
 * units if it is asked to change one of them alone.
 */
function stretches<T extends Place>(places: T[], alike: (a: T, b: T) => boolean = () => true): (T & { length: number })[] {
  const out: (T & { length: number })[] = []
  for (const place of places) {
    const last = out.at(-1)
    if (last && last.text === place.text && last.index + last.length === place.index && alike(last, place)) last.length++
    else out.push({ ...place, length: 1 })
  }
  return out
}

interface Edit extends Place {
  remove: number
  put?: Delta
  like?: Attributes
  order: number
}

interface Plan {
  change: TextChange
  found: (Place | null)[]
  /** Where each unit of `before` is in what was read. */
  stored: number[]
  /** Every character's formatting in a text, read once: nothing is changed until every edit is known. */
  attributes: (text: Y.Text) => Attributes[]
}

/** Where in what was read something put before unit `p` of `before` belongs. */
function storedPoint({ stored }: Plan, p: number): number {
  for (let i = p - 1; i >= 0; i--) if (stored[i] >= 0) return stored[i] + 1
  return 0
}

/**
 * Before the next surviving character, so after anything typed there meanwhile; with none left, at the end of the
 * text that holds the one before.
 */
function anchor(plan: Plan, p: number): Place {
  const point = storedPoint(plan, p)
  const next = plan.found.slice(point).find(Boolean)
  if (next) return next
  const last = plan.found.slice(0, point).filter(Boolean).at(-1)
  const text = last?.text ?? plan.change.into.text
  return { text, index: text.length }
}

function hunkEdits(plan: Plan, hunk: Hunk, order: number): Edit[] {
  const gone = plan.stored.slice(hunk.a0, hunk.a1).flatMap((s) => (s >= 0 && plan.found[s] ? [plan.found[s]!] : []))
  const edits: Edit[] = stretches(gone).map(({ length, ...place }) => ({ ...place, remove: length, order }))
  if (hunk.b1 > hunk.b0) {
    const at = gone[0] ?? anchor(plan, hunk.a0)
    const units = plan.attributes(at.text)
    const like = beyondMarkdown(gone.length ? units[at.index] : (units[at.index - 1] ?? units[at.index]))
    const put = sliceDelta(plan.change.after, hunk.b0, hunk.b1)
    // What it was to replace is already gone, so it goes beside whatever took its place, not onto its end.
    const fused = !gone.length && hunk.a1 > hunk.a0 && /\S$/.test(at.text.toString().slice(0, at.index))
    edits.push({ ...at, remove: 0, put: fused && /^\S/.test(plain(put)) ? [{ insert: " " }, ...put] : put, like, order })
  }
  return edits
}

const formatting = (was: Marks | undefined, is: Marks | undefined): Attributes | null => {
  const changed = MARK_KEYS.filter((key) => was?.[key] !== is?.[key])
  return changed.length ? Object.fromEntries(changed.map((key) => [key, is?.[key] ?? null])) : null
}

/** Formatting the writer changed on words they kept. */
function reformat(plan: Plan, hunks: Hunk[]): void {
  const [was, is] = [marksByUnit(plan.change.before), marksByUnit(plan.change.after)]
  const units: (Place & { attributes: Attributes; said: string })[] = []
  let [a, b] = [0, 0]
  for (const hunk of [...hunks, { a0: was.length, a1: was.length, b0: is.length, b1: is.length }]) {
    for (; a < hunk.a0; a++, b++) {
      const attributes = formatting(was[a], is[b])
      const place = attributes && plan.stored[a] >= 0 ? plan.found[plan.stored[a]] : null
      if (place) units.push({ ...place, attributes: attributes!, said: JSON.stringify(attributes) })
    }
    ;[a, b] = [hunk.a1, hunk.b1]
  }
  for (const { text, index, length, attributes } of stretches(units, (x, y) => x.said === y.said)) {
    text.format(index, length, attributes)
  }
}

function apply(edit: Edit): void {
  if (edit.remove) edit.text.delete(edit.index, edit.remove)
  let at = edit.index
  for (const run of edit.put ?? []) {
    edit.text.insert(at, run.insert, { ...edit.like, ...run.attributes })
    at += run.insert.length
  }
}

function attributesOnce(): Plan["attributes"] {
  const read = new Map<Y.Text, Attributes[]>()
  return (text) => {
    const units = read.get(text) ?? attributesByUnit(text)
    read.set(text, units)
    return units
  }
}

/** Inside a transaction. */
export function mergeText(change: TextChange): void {
  const [was, is] = [plain(change.before), plain(change.after)]
  const plan: Plan = { change, found: locate(change), stored: positions(was, change.read.text), attributes: attributesOnce() }
  const hunks = textDiff(was, is)
  const edits = hunks.flatMap((hunk, order) => hunkEdits(plan, hunk, order))
  reformat(plan, hunks)
  // From the back, so that no edit moves the ones still to be made; at one place, out before in.
  edits.sort((a, b) => b.index - a.index || b.remove - a.remove || b.order - a.order).forEach(apply)
}

/**
 * Puts words in a text that had none when it was read, after whatever somebody has put there since. Inside a
 * transaction.
 */
export function addWords(text: Y.Text, words: Delta): void {
  if (!plain(words) || text.toString() === plain(words)) return
  let at = text.length
  for (const run of at ? [{ insert: " " }, ...words] : words) {
    text.insert(at, run.insert, { ...("attributes" in run ? run.attributes : {}) })
    at += run.insert.length
  }
}

/** Whether anybody has put a character in this text since it was read. */
export function writtenSince(text: Y.Text | null, was: ReadText | undefined): boolean {
  if (!text || text.length === 0) return false
  if (!was) return true
  const known = new Set(unitKeys(was.runs))
  return unitKeys(idRuns(text)).some((key) => !known.has(key))
}

/**
 * A plain property, such as a caption or a file's name, that the writer changed from `before` to `after` and that
 * is `current` now: both changes are kept, as they are in a block's words.
 */
export function mergeString(before: string, current: string, after: string): string {
  if (current === before) return after
  const text = new Y.Doc().getText()
  text.insert(0, before)
  const read = { text: before, runs: idRuns(text) }
  // Somebody else's change first, as it happened first.
  for (const hunk of textDiff(before, current).reverse()) {
    text.delete(hunk.a0, hunk.a1 - hunk.a0)
    text.insert(hunk.a0, current.slice(hunk.b0, hunk.b1))
  }
  mergeText({ before: [{ insert: before }], after: [{ insert: after }], read, into: target(text) })
  return text.toString()
}
