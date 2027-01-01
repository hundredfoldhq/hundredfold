/**
 * What is offered back of the words an erasure takes out, whether the sender's own list names them or the gateway takes
 * them out for it (`forward.ts`).
 *
 * Somebody who saw a word twice may erase one copy after the other has gone, and so lose both. Each such pair is kept in
 * the change's record, and an erasure that takes the last of what stayed is offered to its typist, where it may be that:
 * in a page's answer on coming back, or just after the other copy went.
 */
import * as Y from "yjs"
import type { Copy, Span, UnitId } from "./change-types.js"
import { addCopy, unitKey } from "./change-values.js"
import { isPlanned, itemAt, type Places } from "./forward-places.js"
import type { Arrived } from "./live-types.js"
import { decodedOnce, hasId, type Deletes, type Unit } from "./taken-out.js"

export type Erasing = Pick<Arrived, "added" | "sent" | "oneAction" | "returning" | "taken"> & { deletes: Deletes }

export const within = (spans: Span[], [client, clock]: UnitId): boolean =>
  spans.some(([by, start, length]) => by === client && clock >= start && clock < start + length)

/**
 * What of an erasure is offered to its typists: `told`, which only an answer to a sync says was erased, and the last of
 * two. Apart from what the update brings as well; and what goes only by the write that takes `goes` out waits for it.
 */
export function toOffer(
  places: Places, given: Erasing, { again, erased }: Record<"again" | "erased", UnitId[]>, told: Unit[],
): Record<"offered" | "onceOut", Unit[]> {
  const going = new Set([...again, ...erased].map(unitKey))
  const offered = notBrought(given, [...told, ...lastOfTwo(places, given, going, erased, told)])
  const waits = ({ id }: Unit): boolean =>
    going.has(unitKey(id)) || !!places.other(id, (other) => going.has(unitKey(other)) && !!places.inView(other))
  return { offered: offered.filter((unit) => !waits(unit)), onceOut: offered.filter(waits) }
}

/**
 * Of what the update took out without erasing it (with a block it had not seen into, or to write it elsewhere), the
 * letters that stood twice before it and stand still, each with where: whoever saw both may erase either. With the second
 * copies the gateway takes out itself (`erasingWrite`), these are the pairs the change's record keeps.
 */
export function leftOfTwo(places: Places, { deletes, added, taken }: Erasing, goes: readonly UnitId[]): Copy[] {
  const going = new Set(goes.map(unitKey))
  const out = (taken.words ?? []).flatMap(({ id: [client, clock], text }) =>
    typeof text === "string" ? Array.from({ length: text.length }, (_, i): UnitId => [client, clock + i]) : [])
  const gone = new Set(out.map(unitKey))
  const pairs: Copy[] = []
  for (const id of out) {
    let stays: UnitId | undefined
    let moved = false
    let twice = false
    places.other(id, (other) => {
      const fresh = within(added, other)
      const there = !going.has(unitKey(other)) && (isPlanned(other) || !!places.inView(other))
      moved ||= fresh
      if (there) stays ??= other
      // Seen before this update: there still and none of its writing, or taken out by it.
      twice ||= !fresh && !isPlanned(other) && (there || gone.has(unitKey(other)))
      return false
    })
    if (stays && twice && (moved || !hasId(deletes, id))) addCopy(pairs, id, stays)
  }
  return pairs
}

/** Those of the pairs whose first is out of the note as it is now. `real` is the id a write has given a planned one. */
export function pairsIn(note: Y.Doc, pairs: readonly Copy[], real: (id: UnitId) => UnitId | undefined): Copy[] {
  const found: Copy[] = []
  for (const [client, clock, toClient, toClock, length] of pairs) {
    for (let i = 0; i < length; i++) {
      const to = real([toClient, toClock + i])
      if (to && itemAt(note, [client, clock + i])?.deleted !== false) addCopy(found, [client, clock + i], to)
    }
  }
  return found
}

/** For this long after a second copy is out, an erasure may be by somebody who still saw both. */
export const TWICE_MS = 5_000

/**
 * The characters of which this erasure, by the sender's own list or by what the gateway takes out for them, leaves
 * nothing, and that are what stayed of two (or were copied from it). Their eraser may have meant the one that was a second.
 * `told` are offered already.
 */
function lastOfTwo(
  places: Places, { deletes, added, returning, taken }: Erasing, going: ReadonlySet<string>, erased: UnitId[], told: Unit[],
): Unit[] {
  const kept = places.keptOfTwo(returning ? 0 : Date.now() - TWICE_MS)
  if (kept.none) return []
  const named = (taken.words ?? []).flatMap(({ id: [client, clock], text }) =>
    Array.from({ length: text.length }, (_, i) => ({ ...unitAt(places, [client, clock + i], text[i]) })))
    .filter(({ id }) => hasId(deletes, id) && !within(added, id))
  const done = new Set<string>()
  const offer = (id: UnitId): void => {
    done.add(unitKey(id))
    places.other(id, (other) => void done.add(unitKey(other)) as unknown as boolean)
  }
  told.forEach(({ id }) => offer(id))
  const stays = (id: UnitId): boolean => !going.has(unitKey(id)) && (isPlanned(id) || !!places.inView(id))
  return [...named, ...erased.map((id) => unitAt(places, id))].filter(({ id, char }) => {
    if (char?.length !== 1 || done.has(unitKey(id)) || !places.isFrom(kept, id)) return false
    if (stays(id) || places.other(id, stays)) return false
    offer(id)
    return true
  })
}

/** What the update puts in the note: each stretch written as one, and how many there are of each whole character. */
function broughtBy({ added, sent }: Erasing): { stretches: string[]; letters: Map<string, number> } {
  const stretches = (added.length ? decodedOnce(sent).structs : []).flatMap((one) =>
    one instanceof Y.Item && one.content instanceof Y.ContentString && within(added, [one.id.client, one.id.clock])
      ? [one.content.str] : [])
  const letters = new Map<string, number>()
  // Half of a character stands for nothing, so they are counted whole.
  for (const stretch of stretches) for (const char of stretch) letters.set(char, (letters.get(char) ?? 0) + 1)
  return { stretches, letters }
}

/** The units in words, each with the space after it: those typed one after another, and no space between them. */
function wordsAmong(units: Unit[]): Unit[][] {
  const words: Unit[][] = []
  for (const unit of [...units].sort((a, b) => a.id[0] - b.id[0] || a.id[1] - b.id[1])) {
    const word = words.at(-1)
    const last = word?.at(-1)
    const follows = last && last.id[0] === unit.id[0] && last.id[1] + 1 === unit.id[1]
    if (follows && !(/\s/.test(last.char!) && !/\s/.test(unit.char!))) word!.push(unit)
    else words.push([unit])
  }
  return words
}

/** Takes all the letters of `word` from `letters`, or none where one of them is not to be had. */
function takeAll(letters: Map<string, number>, word: string): boolean {
  const wanted = new Map<string, number>()
  for (const char of word.trim() || word) wanted.set(char, (wanted.get(char) ?? 0) + 1)
  if ([...wanted].some(([char, count]) => (letters.get(char) ?? 0) < count)) return false
  for (const [char, count] of wanted) letters.set(char, letters.get(char)! - count)
  return true
}

/** Without a stretch of two letters or more that the update brings and that is a piece of `word`: it was moved from it. */
function withoutMoved(word: Unit[], { stretches, letters }: ReturnType<typeof broughtBy>): Unit[] {
  let left = word
  for (let i = 0; i < stretches.length && left.length > 1; i++) {
    const piece = stretches[i]
    const at = piece.length > 1 ? left.map(({ char }) => char).join("").indexOf(piece) : -1
    if (at < 0) continue
    left = [...left.slice(0, at), ...left.slice(at + piece.length)]
    takeAll(letters, piece)
    stretches[i] = ""
  }
  return left
}

/**
 * Without what the update brings as well, once each: nothing ties those to these, and they may be the same. Beside what
 * was moved, a word goes if all its letters are brought, and is offered whole otherwise: a few of them turning up in
 * other words leaves no stump of it.
 */
function notBrought(given: Erasing, units: Unit[]): Unit[] {
  if (!units.length) return units
  const brought = broughtBy(given)
  return wordsAmong(units).flatMap((word) => {
    const left = withoutMoved(word, brought)
    const said = left.map(({ char }) => char).join("")
    // A space is nothing to offer beside a word that was moved.
    if (left.length < word.length && !said.trim()) return []
    return takeAll(brought.letters, said) ? [] : left
  })
}

export const unitAt = (places: Places, id: UnitId, char = places.charOf(id, () => undefined)): Unit =>
  ({ id, origin: null, right: null, parent: null, char, erased: false })
