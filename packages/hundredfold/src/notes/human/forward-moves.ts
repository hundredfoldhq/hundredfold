/**
 * What one action of a page moved, where the gateway can no longer see both halves of it. A split, a join and a change
 * of kind take characters out and write them again under new ids. Where somebody else has replaced the text meanwhile,
 * the record of the update finds no copy: what was taken out had gone already, or what was written has nowhere to go.
 * The update still names every character it took out, and their order is kept, so the halves are put together from that.
 *
 * Only in an update marked as one action, and only as the editor moves text: the end of one text becomes the end of
 * another. Only characters that can be read on both sides and are equal are taken for the same: one that cannot be read
 * any more is not, one that differs rules the pair out, and where more than one pair fits, none is taken. What is not
 * taken for the same is written or reported, which can show a word twice and never leaves one out.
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
function stretchOf(places: Places, ids: Iterable<UnitId>, reads: (id: UnitId) => string | undefined | null): Stretch {
  const stretch: Stretch = { ids: [], chars: [] }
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
  const read = (id: UnitId): string | undefined | null => (marks.has(id) ? null : places.charOf(id, wordAt))
  const named = (id: UnitId): string | undefined | null => (hasId(took.deletes, id) ? read(id) : null)
  const texts = textsTaken(places, took)
  const found = [...texts].map((text) => stretchOf(places, text instanceof Y.Text ? idsOf(text) : text.ids.all(), named))
  for (const block of took.taken.brought ?? []) {
    const gone = places.lastOf(block)
    if (!gone || texts.has(gone)) continue
    found.push(stretchOf(places, gone.ids.all(), (id) => (places.erasedFirst.has(id) ? null : read(id))))
  }
  return found.filter(({ ids }) => ids.length)
}

function* idsOf(text: Y.Text): Generator<UnitId> {
  for (let item = text._start; item; item = item.right) {
    for (let i = 0; i < item.length; i++) yield [item.id.client, item.id.clock + i]
  }
}

interface Wrote {
  structs: readonly unknown[]
  fresh: (id: UnitId) => boolean
  late: readonly Unit[]
  linked: IdRanges
}

/** What of a text in the note the update put there and can be seen. */
function writtenIn(places: Places, text: Y.Text, fresh: Wrote["fresh"]): Stretch {
  const stretch: Stretch = { ids: [], chars: [] }
  for (let item = text._start; item; item = item.right) {
    if (item.deleted) continue
    places.look(item.length)
    for (let i = 0; i < item.length; i++) {
      const id: UnitId = [item.id.client, item.id.clock + i]
      const char = charIn(item.content, i)
      if (char === undefined || !fresh(id)) continue
      stretch.ids.push(id)
      stretch.chars.push(char)
    }
  }
  return stretch
}

/** What the update wrote that has no place in the note, in the order kept of the text it was typed in. */
function writtenLate(places: Places, { late, linked }: Wrote): Stretch[] {
  const chars = new Map<string, string>()
  const texts = new Set<Sequenced>()
  for (const { id, char, embed, erased } of late) {
    const word = char ?? (embed && embedSign(embed))
    if (word === undefined || erased || linked.has(id) || itemAt(places.doc, id)) continue
    const text = places.goneHolding(id)
    if (!text) continue
    chars.set(unitKey(id), word)
    texts.add(text)
  }
  return [...texts].map((text) => stretchOf(places, text.ids.all(), (id) => chars.get(unitKey(id)) ?? null))
}

/**
 * The characters the update wrote, those of each text together and in their order. `late` are those not in the note, which
 * have been put in the order kept of the text they were typed in. A text of which all that was written is `linked` already is
 * left out, as is one of which all that was taken is from `takenFrom`.
 */
function writtenTo(places: Places, wrote: Wrote): Stretch[] {
  const texts = new Set<Y.Text>()
  for (const struct of wrote.structs) {
    if (!(struct instanceof Y.Item) || !inText(struct.content)) continue
    const id: UnitId = [struct.id.client, struct.id.clock]
    const item = wrote.linked.without(id, struct.length).length ? itemAt(places.doc, id) : null
    if (item) texts.add(item.parent as Y.Text)
  }
  return [...[...texts].map((text) => writtenIn(places, text, wrote.fresh)), ...writtenLate(places, wrote)].filter(({ ids }) => ids.length)
}

/**
 * The characters of the end of one that are the end of the other, over all of the shorter: those known to be equal, and
 * none at all where one is known to differ.
 */
function equalEnd(places: Places, from: Stretch, to: Stretch): Copy[] {
  const length = Math.min(from.ids.length, to.ids.length)
  const copies: Copy[] = []
  for (let i = length; i >= 1; i--) {
    places.look()
    const [was, is] = [from.chars.at(-i), to.chars.at(-i)]
    if (was === undefined) continue
    if (was !== is) return []
    addCopy(copies, from.ids.at(-i)!, to.ids.at(-i)!)
  }
  return copies
}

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
  const tos = writtenTo(places, { structs, fresh, late, linked: to })
  const froms = tos.length ? takenFrom(places, { deletes, taken, watch, linked: from }) : []
  const pairs = froms
    .flatMap((from) => tos.map((to) => ({ from, to, copies: equalEnd(places, from, to) })))
    .filter(({ copies }) => copies.length)
  // One that is as long as the other is the better pair: a short text can be the end of any.
  const whole = alone(pairs.filter(({ from, to }) => from.ids.length === to.ids.length))
  const paired = new Set(whole.flatMap(({ from, to }) => [from, to]))
  const rest = alone(pairs.filter(({ from, to }) => !paired.has(from) && !paired.has(to)))
  return [...whole, ...rest].flatMap(({ copies }) => copies)
}
