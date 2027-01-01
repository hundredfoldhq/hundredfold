/**
 * What one action of a page moved, where the gateway can no longer see both halves of it. A split, a join and a change
 * of kind take characters out and write them again under new ids. Where somebody else has replaced the text meanwhile,
 * the record of the update finds no copy: what was taken out had gone already, or what was written has nowhere to go.
 * The update still names every character it took out, and their order is kept, so the halves are put together from that.
 *
 * Only in an update marked as one action, and only as the editor moves text (`endToEnd`). Only characters that can be
 * read on both sides and are equal are taken for the same: one that cannot be read any more is not, one that differs rules
 * the pair out, and where more than one pair fits, none is taken. What is not taken for the same is written or reported,
 * which can show a word twice and never leaves one out.
 */
import * as Y from "yjs"
import type { Copy, UnitId } from "./change-types.js"
import { addCopy, unitKey } from "./change-values.js"
import { itemAt, type Places } from "./forward-places.js"
import { IdRanges } from "./id-ranges.js"
import type { Sequenced } from "./kept-order.js"
import type { Watched } from "./live-types.js"
import { charIn, embedSign, hasId, inText, type Deletes, type Taken, type Unit } from "./taken-out.js"

/** Characters in their order, each with what it is where that is still known. */
interface Stretch {
  /** The text they are or were in. */
  text: UnitId | undefined
  /** For what was taken out: its text went with it. For what was written: its text came with it. */
  whole: boolean
  /** For what was written: nothing stands after it. */
  end?: boolean
  /** What it was written in front of. */
  right?: UnitId
  /** For what was written: it can be seen where it is. */
  inView?: boolean
  ids: UnitId[]
  chars: (string | undefined)[]
}

/** What the characters are that the update took out of the note, and those reported to its sender, whose own words they are. */
function wordsKnown({ words = [] }: Taken, watch: readonly Watched[]): (id: UnitId) => string | undefined {
  const reported = watch.flatMap(({ units, text }) => {
    let at = 0
    return text === undefined ? [] : units.map(([client, clock, length]) => ({ id: [client, clock] as UnitId, text: text.slice(at, (at += length)) }))
  })
  const byWriter = new Map<number, { clock: number; text: ArrayLike<string> }[]>()
  for (const { id: [client, clock], text } of [...words, ...reported]) {
    const list = byWriter.get(client)
    if (list) list.push({ clock, text })
    else byWriter.set(client, [{ clock, text }])
  }
  for (const list of byWriter.values()) list.sort((a, b) => a.clock - b.clock)
  return ([client, clock]) => {
    const list = byWriter.get(client) ?? []
    let low = 0
    for (let high = list.length; low < high; ) {
      const middle = (low + high) >> 1
      if (list[middle].clock <= clock) low = middle + 1
      else high = middle
    }
    const one = list[low - 1]
    return one && one.text[clock - one.clock]
  }
}

/** What of a text, in its order, `reads` says something of, or says is to be left out (`null`). */
function stretchOf(
  places: Places, of: Pick<Stretch, "text" | "whole">, ids: Iterable<UnitId>, reads: (id: UnitId) => string | undefined | null,
): Stretch {
  const stretch: Stretch = { ...of, ids: [], chars: [] }
  for (const id of ids) {
    places.look()
    const char = reads(id)
    if (char === null) continue
    stretch.ids.push(id)
    stretch.chars.push(char)
  }
  return stretch
}

interface Took {
  deletes: Deletes
  taken: Taken
  watch: readonly Watched[]
  linked: IdRanges
}

/** The texts that held what the update names as deleted and is not linked: those in the note, and those that have gone. */
function textsTaken(places: Places, { deletes, linked }: Took): Set<Y.Text | Sequenced> {
  const texts = new Set<Y.Text | Sequenced>()
  const inNote = (client: number, from: number, to: number): void => {
    for (let at = from; at < to; ) {
      places.look()
      const item = itemAt(places.doc, [client, at])
      if (item) texts.add(item.parent as Y.Text)
      at = item ? item.id.clock + item.length : at + 1
    }
  }
  for (const [client, ranges] of deletes) {
    const held = ranges
      .flatMap(({ clock, len }) => linked.without([client, clock], len))
      .flatMap(([from, to]) => places.holders([client, from], to - from))
    for (const { from, to, gone } of held) {
      if (gone) texts.add(gone)
      else inNote(client, from, to)
    }
  }
  return texts
}

/**
 * The characters the update names as deleted, those of each text together and in their order, and those of a block it
 * brings back, as an undo of a join does, which may have nothing left to take out.
 */
function takenFrom(places: Places, took: Took): Stretch[] {
  const wordAt = wordsKnown(took.taken, took.watch)
  const marks = new IdRanges()
  for (const id of took.taken.marks ?? []) marks.add(id)
  const read = (id: UnitId): string | undefined | null =>
    (marks.has(id) || places.marksGone.has(id) ? null : places.charOf(id, wordAt))
  const named = (id: UnitId): string | undefined | null => (hasId(took.deletes, id) ? read(id) : null)
  const texts = textsTaken(places, took)
  const found = [...texts].map((text) => {
    const id = textId(text)
    const of = { text: id, whole: !!id && hasId(took.deletes, id) }
    return stretchOf(places, of, text instanceof Y.Text ? idsOf(text) : text.ids.all(), named)
  })
  for (const block of took.taken.brought ?? []) {
    const gone = places.lastOf(block)
    if (!gone || texts.has(gone)) continue
    found.push(stretchOf(places, { text: gone.text, whole: true }, gone.ids.all(), (id) => (places.erasedFirst.has(id) ? null : read(id))))
  }
  return found.filter(({ ids }) => ids.length)
}

function textId(text: Y.Text | Sequenced): UnitId | undefined {
  if (!(text instanceof Y.Text)) return text.text
  const id = text._item?.id
  return id && [id.client, id.clock]
}

function* idsOf(text: Y.Text): Generator<UnitId> {
  for (let item = text._start; item; item = item.right) {
    for (let i = 0; i < item.length; i++) yield [item.id.client, item.id.clock + i]
  }
}

interface Wrote {
  structs: readonly unknown[]
  deletes: Deletes
  fresh: (id: UnitId) => boolean
  late: readonly Unit[]
  linked: IdRanges
}

/** What of a text in the note the update put there and can be seen. */
function writtenIn(places: Places, text: Y.Text, fresh: Wrote["fresh"]): Stretch {
  const id = textId(text)
  const stretch: Stretch = { text: id, whole: !!id && fresh(id), ids: [], chars: [] }
  for (let item = text._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue
    places.look(item.length)
    for (let i = 0; i < item.length; i++) {
      const at: UnitId = [item.id.client, item.id.clock + i]
      if (!fresh(at)) {
        // What its sender had after it, if it was written in front of something.
        stretch.end &&= !stretch.right
        continue
      }
      stretch.end = true
      stretch.right = item.rightOrigin ? [item.rightOrigin.client, item.rightOrigin.clock] : undefined
      stretch.ids.push(at)
      stretch.chars.push(charIn(item.content, i))
    }
  }
  return { ...stretch, inView: !!stretch.ids.length && !!places.inView(stretch.ids[0]) }
}

/**
 * What `unit`, the last of its stretch, was written in front of in a text that has gone, and whether it was at the end as the
 * sender had it: in front of nothing, or of what had all been taken out.
 */
function placed(places: Places, text: Sequenced, { right }: Unit, deletes: Deletes): Pick<Stretch, "end" | "right"> {
  if (!right) return { end: true }
  for (const one of text.ids.from(right, 1)) {
    places.look()
    const out = places.erasedFirst.has(one) || places.marksGone.has(one) || hasId(deletes, one) || places.away(one)
    if (!out) return { end: false, right }
  }
  return { end: true, right }
}

/** What the update wrote that has no place in the note, in the order kept of the text it was typed in. */
function writtenLate(places: Places, { late, linked, deletes }: Wrote): Stretch[] {
  const chars = new Map<string, string>()
  const units = new Map<string, Unit>()
  const texts = new Set<Sequenced>()
  for (const unit of late) {
    const { id, char, embed, erased } = unit
    const word = char ?? (embed && embedSign(embed))
    if (word === undefined || erased || linked.has(id) || itemAt(places.doc, id)) continue
    const text = places.goneHolding(id)
    if (!text) continue
    chars.set(unitKey(id), word)
    units.set(unitKey(id), unit)
    texts.add(text)
  }
  return [...texts].map((text) => {
    const stretch = stretchOf(places, { text: text.text, whole: false }, text.ids.all(), (id) => chars.get(unitKey(id)) ?? null)
    return { ...stretch, ...placed(places, text, units.get(unitKey(stretch.ids.at(-1)!))!, deletes) }
  })
}

/**
 * The characters the update wrote, those of each text together and in their order. `late` are those not in the note, which
 * have been put in the order kept of the text they were typed in. A text of which all that was written is `linked` already is
 * left out, as is one of which all that was taken is from `takenFrom`.
 */
function writtenTo(places: Places, wrote: Wrote): Stretch[] {
  const texts = new Set<Y.Text>()
  for (const struct of wrote.structs) {
    if (!(struct instanceof Y.Item) || !inText(struct.content) || !struct.countable) continue
    const id: UnitId = [struct.id.client, struct.id.clock]
    const item = wrote.linked.without(id, struct.length).length ? itemAt(places.doc, id) : null
    if (item) texts.add(item.parent as Y.Text)
  }
  return [...[...texts].map((text) => writtenIn(places, text, wrote.fresh)), ...writtenLate(places, wrote)].filter(({ ids }) => ids.length)
}

/**
 * Whether it can be a split, a join or a change of kind, which put the end of one text at the end of another: a split and a
 * change of kind make the one they write, a join and a change of kind take away the one they read. Words put elsewhere are
 * none of these. They are known for the same only where they can be seen: where they cannot, what was taken out is erased from
 * its other copies and what was written is placed beside its neighbours, as the sender had it.
 */
const endToEnd = (from: Stretch, to: Stretch): boolean =>
  String(from.text) !== String(to.text) && !!to.end && (from.whole || to.whole)

/** Whether an undo put them back: in front of what they had been copied from. */
function putBack(places: Places, from: Stretch, { right }: Stretch): boolean {
  if (!right || !from.whole) return false
  const ids = new Set(from.ids.map(unitKey))
  return !!places.other(right, (other) => ids.has(unitKey(other)))
}

/** By place from the end of `from`, how far behind it the end of `to` can be there, if everything that can be read is equal. */
function shifts(places: Places, from: Stretch, to: Stretch): number[][] | undefined {
  const found: number[][] = []
  let open = [0]
  for (let i = 1; i <= from.ids.length; i++) {
    places.look(open.length)
    const was = from.chars.at(-i)
    // What had gone before its text did was a letter, which the copy has again, or a mark, which takes no room there.
    const may = was === undefined ? [...new Set(open.flatMap((by) => [by, by + 1]))] : open
    const equal = was === undefined ? may : open.filter((by) => i - by <= to.ids.length && to.chars.at(by - i) === was)
    // Past the start of `to` it was taken out and not written again, where it cannot be one that was.
    const fits = equal.length ? equal : open.filter((by) => i - by > to.ids.length)
    if (!fits.length) return undefined
    found.push(was === undefined ? open : fits)
    open = fits
  }
  return found
}

/**
 * The characters of the end of one that are the end of the other, over all of the shorter: those known to be equal, and
 * none at all where one is known to differ. Where some cannot be read there can be more than one way to put the two side by
 * side, and then only what is the same in all of them counts.
 */
function equalEnd(places: Places, from: Stretch, to: Stretch): Copy[] {
  if (!to.inView && !endToEnd(from, to) && !putBack(places, from, to)) return []
  return from.chars.includes(undefined) ? equalWays(places, from, to) : equalThroughout(places, from, to)
}

/** Where all can be read there is one way. */
function equalThroughout(places: Places, from: Stretch, to: Stretch): Copy[] {
  const length = Math.min(from.ids.length, to.ids.length)
  for (let i = 1; i <= length; i++) {
    places.look()
    if (from.chars.at(-i) !== to.chars.at(-i)) return []
  }
  const copies: Copy[] = []
  for (let i = length; i >= 1; i--) addCopy(copies, from.ids.at(-i)!, to.ids.at(-i)!)
  return copies
}

function equalWays(places: Places, from: Stretch, to: Stretch): Copy[] {
  const found = shifts(places, from, to)
  if (!found) return []
  const copies: Copy[] = []
  // Of the ways open at each place, those that led on to the start.
  let on = new Set(found.at(-1))
  const sure: [at: number, by: number][] = []
  for (let i = found.length; i >= 1; i--) {
    const read = from.chars.at(-i) !== undefined
    const here = found[i - 1].filter((by) => on.has(by) || (!read && on.has(by + 1)))
    if (read && here.length === 1 && i - here[0] <= to.ids.length) sure.push([i, here[0]])
    on = new Set(here)
  }
  for (const [at, by] of sure) addCopy(copies, from.ids.at(-at)!, to.ids.at(by - at)!)
  return copies
}

/** How many pairs are tried. Of more, as where hundreds of blocks are turned that somebody else had turned, none is taken. */
const TRIED = 10_000

interface Pair {
  from: Stretch
  to: Stretch
  copies: Copy[]
}

/** Those whose two halves are in no other pair. */
function alone(pairs: readonly Pair[]): Pair[] {
  const times = new Map<Stretch, number>()
  for (const { from, to } of pairs) for (const half of [from, to]) times.set(half, (times.get(half) ?? 0) + 1)
  return pairs.filter(({ from, to }) => times.get(from) === 1 && times.get(to) === 1)
}

/**
 * The characters the action moved: what each was called, and what it is called now. `late` are the characters it wrote
 * that are not in the note, in the order they were typed in, and `known` the copies its record has, which finds them
 * by itself only where the blocks stand as the page had them: a text that is all in those is not looked at.
 */
export function movedIn(
  places: Places,
  { structs, deletes, taken, fresh, late, watch = [], known }: {
    structs: readonly unknown[]
    deletes: Deletes
    taken: Taken
    fresh: (id: UnitId) => boolean
    late: readonly Unit[]
    watch?: readonly Watched[]
    known: readonly Copy[]
  },
): Copy[] {
  const [from, to] = [new IdRanges(), new IdRanges()]
  for (const [client, clock, toClient, toClock, length] of known) {
    if (!fresh([toClient, toClock])) continue
    from.add([client, clock], length)
    to.add([toClient, toClock], length)
  }
  // As a rule the record has found everything, and nothing is gone through a character at a time.
  const tos = writtenTo(places, { structs, deletes, fresh, late, linked: to })
  const froms = tos.length ? takenFrom(places, { deletes, taken, watch, linked: from }) : []
  if (froms.length * tos.length > TRIED) return []
  const pairs = froms
    .flatMap((from) => tos.map((to) => ({ from, to, copies: equalEnd(places, from, to) })))
    .filter(({ copies }) => copies.length)
  // One that is as long as the other is the better pair: a short text can be the end of any.
  const whole = alone(pairs.filter(({ from, to }) => from.ids.length === to.ids.length))
  const paired = new Set(whole.flatMap(({ from, to }) => [from, to]))
  const rest = alone(pairs.filter(({ from, to }) => !paired.has(from) && !paired.has(to)))
  return [...whole, ...rest].flatMap(({ copies }) => copies)
}
