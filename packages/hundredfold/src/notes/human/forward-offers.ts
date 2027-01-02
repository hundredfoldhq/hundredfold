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
import { isPlanned, type Places } from "./forward-places.js"
import { IdRanges } from "./id-ranges.js"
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
  const last = lastOfTwo(places, given, going, erased, told)
  const offered = notBrought(given, [...told, ...last], last, () => takenAway(places, given, [...again, ...erased]))
  const waits = ({ id }: Unit): boolean =>
    going.has(unitKey(id)) || !!places.other(id, (other) => going.has(unitKey(other)) && !!places.inView(other))
  return { offered: offered.filter((unit) => !waits(unit)), onceOut: offered.filter(waits) }
}

/** What an update takes out, what of that its list names, what it writes, and what the gateway takes out for it. */
type Sets = Record<"gone" | "named" | "added" | "going", IdRanges>

const rangesOf = (spans: Iterable<readonly [client: number, clock: number, length: number]>): IdRanges => {
  const ranges = new IdRanges()
  for (const [client, clock, length] of spans) ranges.add([client, clock], length)
  return ranges
}

const namesOf = (deletes: Deletes): IdRanges =>
  rangesOf([...deletes].flatMap(([client, ranges]) => ranges.map(({ clock, len }): Span => [client, clock, len])))

/** The one of a letter's copies it is looked at from, so that it is looked at once: the first unnamed, or written. */
function startsFrom({ gone, named, added }: Sets, copies: UnitId[]): UnitId | undefined {
  const first = (some: UnitId[]): UnitId | undefined => some.sort((a, b) => a[0] - b[0] || a[1] - b[1])[0]
  return first(copies.filter((id) => gone.has(id) && !named.has(id))) ?? first(copies.filter((id) => added.has(id)))
}

/** What of one letter's copies stood twice before the update and is taken out by it, each with one that stands still. */
function twiceOf(places: Places, { gone, added, going }: Sets, copies: UnitId[]): [UnitId, UnitId][] {
  const there = copies.filter((id) => !going.has(id) && (isPlanned(id) || !!places.inView(id)))
  // Seen before this update: there still and none of its writing, or taken out by it.
  const seen = copies.filter((id) => !added.has(id) && !isPlanned(id) && (there.includes(id) || gone.has(id)))
  return copies.filter((id) => gone.has(id) && seen.some((other) => other !== id))
    .flatMap((id): [UnitId, UnitId][] => there.filter((other) => other !== id).slice(0, 1).map((stays) => [id, stays]))
}

/**
 * The pairs among the copies of the stretch from `start` on, and how long it is: as far as all that is asked of the
 * copies is the same. A paragraph that changes kind is one stretch, and is not gone through letter by letter.
 */
function pairsFrom(places: Places, sets: Sets, start: UnitId, pairs: Copy[]): number {
  const copies = [start]
  places.other(start, (other) => void copies.push(other) as unknown as boolean)
  let length = Infinity
  for (const id of copies) {
    length = Math.min(length, places.alike(id))
    for (const set of Object.values(sets) as IdRanges[]) length = set.alike(id, length)
  }
  // Looked at from one of its copies only, whichever of them it was found by.
  const from = startsFrom(sets, copies)
  if (!from || unitKey(from) !== unitKey(start)) return length
  for (const [id, stays] of twiceOf(places, sets, copies)) {
    for (let i = 0; i < length; i++) addCopy(pairs, [id[0], id[1] + i], [stays[0], stays[1] + i])
  }
  return length
}

/**
 * Of what the update took out without erasing it (with a block it had not seen into, or to write it elsewhere), the
 * letters that stood twice before it and stand still, each with where: whoever saw both may erase either. With the second
 * copies the gateway takes out itself (`erasingWrite`), these are the pairs the change's record keeps.
 *
 * One the update takes out without naming it may be such, and of those it names only one it moved, as the rest it erased:
 * those are found from what it brings. Nothing was copied from or to the others, and none of them is looked up.
 */
export function leftOfTwo(places: Places, { deletes, added, taken }: Erasing, goes: readonly UnitId[]): Copy[] {
  const words = (taken.words ?? []).flatMap(({ id, text }): Span[] => (typeof text === "string" ? [[...id, text.length]] : []))
  if (!words.length) return []
  const sets: Sets = {
    gone: rangesOf(words), named: namesOf(deletes), added: rangesOf(added),
    going: rangesOf(goes.map(([client, clock]): Span => [client, clock, 1])),
  }
  const unnamed = words.flatMap(([client, clock, length]) =>
    sets.named.without([client, clock], length).map(([from, to]): Span => [client, from, to - from]))
  const listed = words.some(([client, clock, length]) => sets.named.within([client, clock], length).length > 0)
  const pairs: Copy[] = []
  for (const [client, clock, size] of [...unnamed, ...(listed ? added : [])]) {
    const end = clock + size
    for (let at = places.linked(client, clock, end); at !== undefined; ) {
      at = places.linked(client, at + pairsFrom(places, sets, [client, at], pairs), end)
    }
  }
  return pairs
}

/** The pairs with the ids a write has given those that were only planned, where it was made. */
export function pairsIn(pairs: readonly Copy[], real: (id: UnitId) => UnitId | undefined): Copy[] {
  const found: Copy[] = []
  for (const [client, clock, toClient, toClock, length] of pairs) {
    for (let i = 0; i < length; i++) {
      const to = real([toClient, toClock + i])
      if (to) addCopy(found, [client, clock + i], to)
    }
  }
  return found
}

/** For this long after a second copy is out, an erasure may be by somebody who still saw both. */
export const TWICE_MS = 5_000

/** The characters the update takes out by the sender's own list, that were still to be read. */
function namedBy(places: Places, { deletes, added, taken }: Pick<Erasing, "deletes" | "added" | "taken">): Unit[] {
  return (taken.words ?? []).flatMap(({ id: [client, clock], text }) =>
    Array.from({ length: text.length }, (_, i) => unitAt(places, [client, clock + i], text[i])))
    .filter(({ id }) => hasId(deletes, id) && !within(added, id))
}

/** How many there are of each whole character. Half of a character stands for nothing. */
function counted(words: Iterable<string>): Map<string, number> {
  const letters = new Map<string, number>()
  for (const word of words) for (const char of word) letters.set(char, (letters.get(char) ?? 0) + 1)
  return letters
}

/** The letters the update takes out: by the sender's own list, and what the gateway takes out for them. */
function takenAway(places: Places, given: Erasing, goes: UnitId[]): Map<string, number> {
  const units = new Map([...namedBy(places, given), ...goes.map((id) => unitAt(places, id))].map((unit) => [unitKey(unit.id), unit]))
  // Put together first: a character may be held in two halves.
  return counted(wordsAmong([...units.values()].filter(({ char }) => char?.length === 1)).map(said))
}

/**
 * The characters of which this erasure, by the sender's own list or by what the gateway takes out for them, leaves
 * nothing, and that are what stayed of two (or were copied from it). Their eraser may have meant the one that was a second.
 * `told` are offered already.
 */
function lastOfTwo(
  places: Places, { deletes, added, returning, taken }: Erasing, going: ReadonlySet<string>, erased: UnitId[], told: Unit[],
): Unit[] {
  // An ordinary key takes nothing out, and is to look nothing up.
  if (!deletes.size && !erased.length) return []
  const kept = places.keptOfTwo(returning ? 0 : Date.now() - TWICE_MS)
  if (kept.none) return []
  const named = namedBy(places, { deletes, added, taken })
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

/** Each stretch the update writes as one. */
function broughtBy({ added, sent }: Erasing): string[] {
  return (added.length ? decodedOnce(sent).structs : []).flatMap((one) =>
    one instanceof Y.Item && one.content instanceof Y.ContentString && within(added, [one.id.client, one.id.clock])
      ? [one.content.str] : [])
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

const said = (word: Unit[]): string => word.map(({ char }) => char).join("")

/** Takes all of `wanted` from `letters`, or none where one of them is not to be had. */
function takeAll(letters: Map<string, number>, wanted: string): boolean {
  const needed = counted([wanted.trim() || wanted])
  if ([...needed].some(([char, count]) => (letters.get(char) ?? 0) < count)) return false
  for (const [char, count] of needed) letters.set(char, letters.get(char)! - count)
  return true
}

/** What the update brings, as it is used up: one stretch, or one letter of it, accounts for one thing only. */
interface Brought {
  stretches: string[]
  letters: Map<string, number>
  /** Which stretches say what, without the spaces at their ends. */
  whole: Map<string, number[]>
}

function toUse(stretches: string[]): Brought {
  const whole = new Map<string, number[]>()
  stretches.forEach((stretch, at) => {
    const words = stretch.trim()
    const same = whole.get(words)
    if (same) same.push(at)
    else whole.set(words, [at])
  })
  return { stretches, letters: counted(stretches), whole }
}

/** Whether a stretch is this word and no more. If one is, it is used up. */
function movedWhole(word: Unit[], { stretches, letters, whole }: Brought): boolean {
  const wanted = said(word).trim()
  const at = wanted ? whole.get(wanted)?.pop() : undefined
  if (at === undefined) return false
  stretches[at] = ""
  takeAll(letters, wanted)
  return true
}

/** Without a stretch of two letters or more that the update brings and that is a piece of `word`: it was moved from it. */
function withoutMoved(word: Unit[], { stretches, letters }: Brought): Unit[] {
  let left = word
  for (let i = 0; i < stretches.length && left.length > 1; i++) {
    const piece = stretches[i]
    const at = piece.length > 1 ? said(left).indexOf(piece) : -1
    if (at < 0) continue
    left = [...left.slice(0, at), ...left.slice(at + piece.length)]
    takeAll(letters, piece)
    stretches[i] = ""
  }
  return left
}

/** Used in a stretch already. */
const USED = "\u0000"

/**
 * Whether the word was moved in among others: a stretch that is made only of what the update takes out holds it, or, where
 * something was typed into the middle of it since, one such ends with its start and another starts with the rest. Words
 * typed anew that happen to have its letters are not.
 */
function movedAmong(word: Unit[], { stretches }: Brought, fromTaken: (at: number) => boolean): boolean {
  const wanted = said(word).trim()
  if (!wanted) return false
  const find = (holds: (stretch: string) => boolean, but = -1): number =>
    stretches.findIndex((stretch, at) => at !== but && holds(stretch) && fromTaken(at))
  const within = find((stretch) => stretch.includes(wanted))
  if (within >= 0) {
    stretches[within] = stretches[within].replace(wanted, USED)
    return true
  }
  for (let cut = 1; cut < wanted.length; cut++) {
    const first = find((stretch) => stretch.endsWith(wanted.slice(0, cut)))
    const second = first < 0 ? -1 : find((stretch) => stretch.startsWith(wanted.slice(cut)), first)
    if (second < 0) continue
    stretches[first] = stretches[first].slice(0, -cut) + USED
    stretches[second] = USED + stretches[second].slice(wanted.length - cut)
    return true
  }
  return false
}

/** Whether a stretch, by its place, is made only of what the update takes out. Each is gone through once. */
function madeOf(stretches: string[], taken: () => Map<string, number>): (at: number) => boolean {
  let out: Map<string, number> | undefined
  const known = new Map<number, boolean>()
  return (at) => {
    let made = known.get(at)
    if (made === undefined) {
      out ??= taken()
      made = [...counted([stretches[at].replaceAll(USED, "")])].every(([char, count]) => (out!.get(char) ?? 0) >= count)
      known.set(at, made)
    }
    return made
  }
}

/**
 * How many letters offered times characters brought are still compared one with another. Past it, which only a very large update is,
 * nothing is taken for moved but a word brought as it stood: more is then offered, and never less.
 */
const COMPARED = 20_000_000

/**
 * Without what the update brings as well, once each: nothing ties those to these, and they may be the same. Beside what
 * was moved, a word goes if all of it is brought, and is offered whole otherwise: a few of its letters turning up in
 * other words leaves no stump of it. Of `last`, the last of two, nobody meant to erase anything: letters that turn up in
 * other words are not enough for those, which go only where the word itself was moved.
 */
function notBrought(given: Erasing, units: Unit[], last: Unit[], taken: () => Map<string, number>): Unit[] {
  if (!units.length) return units
  const stretches = broughtBy(given)
  const brought = toUse(stretches)
  const fromTaken = madeOf(stretches, taken)
  const lastOnes = new Set(last.map(({ id }) => unitKey(id)))
  const words = wordsAmong(units)
  const few = units.length * stretches.reduce((sum, { length }) => sum + length, 0) <= COMPARED
  // Whole words first: one may not use up the letters of another that was moved as it stood.
  return words
    .filter((word) => !movedWhole(word, brought))
    .map((word) => ({ word, left: few ? withoutMoved(word, brought) : word }))
    .flatMap(({ word, left }) => {
      // A space is nothing to offer beside a word that was moved.
      if (left.length < word.length && !said(left).trim()) return []
      const gone = word.some(({ id }) => lastOnes.has(unitKey(id)))
        ? few && movedAmong(left, brought, fromTaken)
        : takeAll(brought.letters, said(left))
      return gone ? [] : left
    })
}

export const unitAt = (places: Places, id: UnitId, char = places.charOf(id, () => undefined)): Unit =>
  ({ id, origin: null, right: null, parent: null, char, erased: false })
