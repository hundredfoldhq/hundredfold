/**
 * Words that arrive for text that has since been replaced (specs/025-notes-canvas, FR-007). A page that has not seen a
 * change of kind or a join types beside characters that have new ids by now, in a block that may be gone, where Yjs
 * drops the content. So the words are read from the update itself and put beside the copies the change records name,
 * each as their typist's. It works the other way round too: where the replacement is what arrives late, the words it
 * took out without having seen them are put beside its copies. Nothing is guessed from likeness: what no link leads
 * anywhere is reported, so that the page can offer it back, and so is what arrives for a table's row or a shape that
 * is gone (`stranded.ts`).
 *
 * `forwardLate` is the live document's step after a page's update. It reads the note and answers with what to write;
 * each write then says what it copied, so that undo follows it. Where the sender's typing or erasing is what arrived
 * late, what carries it over is part of their change, and is undone with it. Where the replacement did, the words it
 * carries are somebody else's, and are written apart from any change.
 *
 * A deletion is carried once. A page's answer to a sync names all that was ever deleted, so what is known to have been
 * erased, from the order kept of a text or from an earlier change, deletes no copy again, and nothing that an undo, a
 * restore or the gateway's mending brought back is deleted by the name it had before.
 *
 * Words are late only where their sender cannot be shown to have seen the replacement (`forward-seen.ts`): an undo puts
 * words back in front of what its own split moved, and they are where it put them. This holds only for words that can be
 * seen where they were typed, so that it keeps them there and loses none.
 *
 * What the gateway takes out of the note is one of two things. It is the other copy of a word, and then it goes only if the
 * first can be seen in the note once all else is written, and is the same. Or its sender erased it, without having seen where
 * it had gone: an action says so itself, and a page's answer to a sync only where nothing that page had heard of explains
 * that it names the word. What goes by such an answer is offered to whoever typed it. In all else the note is left as it is:
 * a word can be there twice by that, and is not lost.
 *
 * Somebody who saw a word twice may erase one copy after the gateway has taken out the other, and so lose both. Each such
 * pair is kept in the change's record, and an erasure that takes the last of what stayed is offered to its typist too,
 * where it may be that: in a page's answer on coming back, or just after the other copy went.
 *
 * Late words have the marks their typist saw on them (`forward-marks.ts`).
 *
 * A word is written once. A split, a join or a change of kind takes characters out and writes them again under new ids,
 * and either half may meet a text that has gone. The halves are put together (`forward-moves.ts`), so that what was moved
 * is known to be what the note has already and is not written again. What an action took out is erased from its other copies
 * too, as any erasure is, if what it wrote can be seen in the note; if not, the copy that is there stands for it. Where the
 * gateway had written late words again before their typist's own move of them came, its copy goes. What is in the note is what
 * somebody looking at it can see: not what only hangs in a block that nothing lists, or in a cell of no row.
 *
 * What it cannot do (the figures are from random rounds with three people, short texts and many erasures):
 * - Where somebody undoes or redoes after another has split, joined or moved that text, nothing they wrote may show that
 *   they had seen it. Their words then follow the copy, by a write their page's undo does not reach.
 * - Where somebody erased a letter of a block while a change of kind or a join of it was on its way, the letter is back
 *   with the copy. Where all that the sender saw in it was erased, nothing can be read to tell that the copy is of it, and
 *   every word the sender had not seen in it is reported. About one late replacement in fifty.
 * - Words typed into a block that was joined away when it had none are reported: nothing took its place. So are words
 *   typed into a block that was simply removed.
 * - An erasure of a whole stretch that a split moved, made by somebody who had not seen the split, is not carried to
 *   the copy: the letters stay. Their list of deletions reads the same as that of somebody who had seen it. About one
 *   erased letter in eight, in rounds with splits.
 * - An erasure that is first named after the replacement was undone is not carried to what the undo brought back: the
 *   letter stays.
 * - Words typed where a split cut a paragraph, or at its very end, stay at the end of the first half: somebody who had
 *   seen the split writes the very same. Those typed at the cut can lose a mark there, or take one.
 * - A split that arrives late takes with it only what its sender had seen: words somebody else typed anywhere after the
 *   cut stay in the first half, and are not reported. Where they typed beside the cut, the change has no copy in its
 *   record, and undoing the split, with a later join or split of the halves, can bring erased text back. The undo says
 *   that it may be.
 * - Characters are the same only where both can be read and are equal. Where several changes cross, what was taken out may
 *   be gone by then wherever it was: its copy is then a new word, and may stand beside another of it, or a report of it
 *   stays. The same goes for what nothing ties to what it was: letters an undo puts back that somebody had erased, and all that
 *   a page did whose updates were lost with it, which comes as one answer to a sync. In random rounds with two people, lost
 *   connections and restarts, about one word in 4,000 stands twice by this. With both connected and nothing stopped, none in
 *   95,000.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Stated } from "./change-record.js"
import type { ChangeRecord, Copy, GoneText, Span, UnitId } from "./change-types.js"
import { addCopy, addSpan, append, spanIds, unitKey } from "./change-values.js"
import { giveMarks, marksSeen } from "./forward-marks.js"
import { destination, isPlanned, itemAt, Places, type Move, type Spot } from "./forward-places.js"
import { movedIn } from "./forward-moves.js"
import { seenBy } from "./forward-seen.js"
import { IdRanges, type Range } from "./id-ranges.js"
import { isPlainId } from "./live-refs.js"
import type { Aftermath, Arrived, Author, Recorded, Unplaced, Watched } from "./live-types.js"
import { stranded, type Authors } from "./stranded.js"
import { decodedOnce, deletesIn, hasId, inText, unitsOfItem, type Deletes, type Marks, type Unit } from "./taken-out.js"

/** The parts of `item` that are among the units the update added. */
function addedUnits(item: Y.Item, added: Span[], deletes: Deletes): Unit[] {
  const { client, clock } = item.id
  return added.flatMap(([by, start, length]) => {
    const from = Math.max(0, start - clock)
    const to = Math.min(item.length, start + length - clock)
    if (by !== client || from >= to) return []
    return unitsOfItem(item, from)
      .slice(0, to - from)
      .map((unit) => ({ ...unit, erased: item.content instanceof Y.ContentDeleted || hasId(deletes, unit.id) }))
  })
}

/** The unit among `units` that `id` names, or else the one that says where `id` stands now. */
function among(places: Places, units: Map<string, Unit>, id: UnitId): Unit | undefined {
  const next = units.get(unitKey(id)) ?? places.next(id)
  return Array.isArray(next) ? units.get(unitKey(next)) : next
}

/** Those of `units` that `unit` was typed between. */
const besides = (places: Places, units: Map<string, Unit>, { origin, right }: Unit): (Unit | null | undefined)[] =>
  [origin && units.get(unitKey(origin)), right && among(places, units, right)]

/** Units in an order in which each follows those it was typed beside. */
function inOrder(places: Places, units: Map<string, Unit>): Unit[] {
  const done = new Set<string>()
  const order: Unit[] = []
  let last: Unit | undefined
  for (const start of units.values()) {
    // The next of one stretch waits for nothing that the one before it did not: a large paste is one.
    if (last && goesWith(start, last) && !done.has(unitKey(start.id))) {
      done.add(unitKey(start.id))
      order.push(start)
      last = start
      continue
    }
    const stack = [start]
    while (stack.length) {
      const unit = stack.at(-1)!
      const waiting = besides(places, units, unit).find((other) => other && !done.has(unitKey(other.id)))
      if (waiting && stack.length <= units.size) {
        stack.push(waiting)
        continue
      }
      stack.pop()
      if (done.has(unitKey(unit.id))) continue
      done.add(unitKey(unit.id))
      order.push(unit)
      last = unit
    }
  }
  return order
}

/**
 * Whether all that `item` put in can be seen where it was typed. An ordinary key and a paste can, and need nothing: a
 * large one is not to be gone through a character at a time.
 */
function inPlace(places: Places, { id: { client, clock }, length, rightOrigin }: Y.Item): boolean {
  const right = rightOrigin && places.next([rightOrigin.client, rightOrigin.clock])
  if (right && places.dropped(right)) return false
  for (let at = clock; at < clock + length; ) {
    const item = places.shown([client, at])
    if (!item) return false
    at = item.id.clock + item.length
  }
  return true
}

/** The characters the update added, from its bytes: what went into something removed is nowhere else. */
function arrivedUnits(places: Places, update: Uint8Array, added: Span[], deletes: Deletes): Map<string, Unit> {
  const units = new Map<string, Unit>()
  const take = (struct: Y.Item): void => {
    for (const unit of addedUnits(struct, added, deletes)) units.set(unitKey(unit.id), unit)
  }
  const here: Y.Item[] = []
  for (const struct of decodedOnce(update).structs) {
    // Deleted content still links a chain.
    if (!(struct instanceof Y.Item) || !(inText(struct.content) || struct.content instanceof Y.ContentDeleted)) continue
    if (inPlace(places, struct)) here.push(struct)
    else take(struct)
  }
  // What was typed in front of a word of the sender's own that is not in its place goes where that word goes, though
  // it can be seen where it was typed: one update holds both, as an answer to a sync does.
  const waits = ({ id, rightOrigin }: Y.Item): boolean =>
    !units.has(unitKey([id.client, id.clock])) &&
    !!rightOrigin &&
    !!among(places, units, [rightOrigin.client, rightOrigin.clock])
  for (let held = -1; held !== units.size; ) {
    held = units.size
    for (const struct of here) if (waits(struct)) take(struct)
  }
  return units
}

const goesWith = (unit: Unit, before: Unit): boolean =>
  !unit.taken &&
  !before.taken &&
  // Typed words, or what was erased again before it got here.
  (unit.erased ? before.erased : !before.erased && unit.char !== undefined && before.char !== undefined) &&
  unit.id[0] === before.id[0] &&
  !!unit.origin &&
  unitKey(unit.origin) === unitKey(before.id) &&
  String(unit.right) === String(before.right)

/** What was typed in one stretch, which goes to one place. */
function runsIn(units: Unit[]): Unit[][] {
  const runs: Unit[][] = []
  for (const unit of units) {
    const run = runs.at(-1)
    const last = run?.at(-1)
    if (last && goesWith(unit, last)) run!.push(unit)
    else runs.push([unit])
  }
  return runs
}

/** Ranges of ids, each with something said of them. */
type Said<T> = Map<number, { clock: number; length: number; value: T }[]>

function say<T>(said: Said<T>, [client, clock]: UnitId, length: number, value: T): void {
  const list = said.get(client)
  if (list) list.push({ clock, length, value })
  else said.set(client, [{ clock, length, value }])
}

/** `left`: how many ids from `id` on the same range says it of. */
function saidOf<T>(said: Said<T>, [client, clock]: UnitId): { value: T; offset: number; left: number } | undefined {
  const range = said.get(client)?.find((one) => clock >= one.clock && clock < one.clock + one.length)
  return range && { value: range.value, offset: clock - range.clock, left: range.clock + range.length - clock }
}

interface Authorship {
  puts: Said<Author>
  from: Said<UnitId>
  /** What the gateway wrote for late words, each put in by the record of whoever it wrote it for. */
  forwarded: IdRanges
  /** How many copies `from` holds, which no chain of them can be longer than. */
  copies: number
  /** By surface and element id, who added it to the canvas. */
  drawn: Map<string, Author>
}

const nothingRecorded = (): Authorship => ({ puts: new Map(), from: new Map(), forwarded: new IdRanges(), copies: 0, drawn: new Map() })

/** How many ids from `id` on it is before `said` says something of one. */
const unsaid = (said: Said<unknown>, [client, clock]: UnitId): number =>
  (said.get(client) ?? []).reduce((least, one) => (one.clock > clock ? Math.min(least, one.clock - clock) : least), Infinity)

/** The canvas elements one record added: entries of the surface's `prop:elements` map. */
function drawnIn({ steps }: ChangeRecord): string[] {
  return steps.flatMap((step) => step.values).flatMap(({ path, key, before }) => {
    const [surface, box, value] = path
    const element = !before && path.length === 3 && box === "prop:elements" && value === "value"
    return element ? [JSON.stringify([surface, key])] : []
  })
}

function authorship(records: readonly Recorded[]): Authorship {
  const found = nothingRecorded()
  for (const { by, record } of records) {
    const puts = by ? record.steps.flatMap((step) => step.puts) : []
    for (const [client, clock, length] of puts) say(found.puts, [client, clock], length, by!)
    for (const [client, clock, length] of record.forwarded ?? []) found.forwarded.add([client, clock], length)
    for (const element of by ? drawnIn(record) : []) found.drawn.set(element, by!)
    for (const [client, clock, toClient, toClock, length] of [...record.copies, ...(record.carried ?? [])]) {
      say(found.from, [toClient, toClock], length, [client, clock])
      found.copies++
    }
  }
  return found
}

/**
 * Who wrote an id: whoever's record put it in, under this id or one it was copied from. A move puts its copies in, so
 * they are its mover's writing.
 */
function writer(index: Authorship, id: UnitId): Author | undefined {
  let current = id
  for (let step = 0; step <= index.copies; step++) {
    const put = saidOf(index.puts, current)
    if (put) return put.value
    const copied = saidOf(index.from, current)
    if (!copied) return undefined
    current = [copied.value[0], copied.value[1] + copied.offset]
  }
  return undefined
}

/**
 * Who typed a character, which no copy of it changes: whoever's record put in the first it was copied from. With that
 * first id, and how many characters from `id` on all of this holds for.
 */
function typist(index: Authorship, id: UnitId): { by?: Author; first: UnitId; length: number } {
  let current = id
  let copy: UnitId | undefined
  let length = Infinity
  // A record is data from outside this run: a loop in it must not hang the gateway.
  for (let step = 0; step <= index.copies; step++) {
    const copied = saidOf(index.from, current)
    if (!copied) break
    length = Math.min(length, copied.left)
    copy = current
    current = [copied.value[0], copied.value[1] + copied.offset]
  }
  length = Math.min(length, unsaid(index.from, current))
  // What was typed in a text that had gone was never in the note itself: whoever the gateway wrote it again for.
  const typed = saidOf(index.puts, current) ?? (copy && index.forwarded.has(copy) ? saidOf(index.puts, copy) : undefined)
  return { by: typed?.value, first: current, length: Math.min(length, typed?.left ?? unsaid(index.puts, current)) }
}

/** Whether the update brought `id`, and how many ids from it on that stays so. */
function bringing(added: Span[], [client, clock]: UnitId): [brought: boolean, length: number] {
  let next = Infinity
  for (const [by, start, length] of added) {
    if (by !== client) continue
    if (clock >= start && clock < start + length) return [true, start + length - clock]
    if (start > clock) next = Math.min(next, start - clock)
  }
  return [false, next]
}

function authorsBy(records: () => readonly Recorded[], sender: Author, added: Span[]): Authors {
  let index: Authorship | undefined
  // Records that cannot be read cost the name, never the report, and are tried once.
  const read = (): Authorship => {
    if (index) return index
    try {
      return (index = authorship(records()))
    } catch {
      return (index = nothingRecorded())
    }
  }
  const stretch: Authors["stretch"] = (id) => {
    const found = typist(read(), id)
    if (found.by) return [found.by, found.length, true]
    // What the update brought is its sender's, whether or not the records say so yet.
    const [brought, length] = bringing(added, found.first)
    return [sender, Math.min(found.length, length), brought]
  }
  return {
    stretch,
    wrote: (id) => writer(read(), id) ?? sender,
    drew: (surface, element) => read().drawn.get(JSON.stringify([surface, element])) ?? sender,
    sender,
  }
}

/** A run of late words and where it is to go. `stands` are the placeholders its copies have until written. */
interface Planned {
  by: Author
  units: Unit[]
  text: UnitId
  spot: Spot
  stands: UnitId[]
  /** The sender's words, which their change being made put where they are. */
  own: boolean
  /** What the copies are to have on them, for words and embeds. */
  marks?: Marks
}

interface Plan {
  places: Places
  /** Whether the change being made put `id` in the note, by this update or one before it. */
  wrote: (id: UnitId) => boolean
  marks: (unit: Unit) => Marks
  authors: Authors
  writes: Planned[]
  unplaced: Unplaced[]
  gone: GoneText[]
  /** What the update moved, by what it says itself. */
  moved: Copy[]
  /** Words not written again, each with the id under which the note has it. */
  same: Copy[]
  /** The late marks that are on such words: those the note has are formatted as they have been since. */
  spare: ReadonlySet<string>
}

/** An ordinary key, seen where it was typed: nothing is looked up, the records least of all. */
function untouched(places: Places, unit: Unit): boolean {
  if (!places.shown(unit.id)) return false
  const right = unit.right && places.next(unit.right)
  return !right || !places.dropped(right)
}

/** Who typed an id, asked once for each stretch of them. */
function typists(authors: Authors): (id: UnitId) => { by: Author; known: boolean } {
  let held: { client: number; from: number; to: number; by: Author; known: boolean } | undefined
  return ([client, clock]) => {
    if (held?.client !== client || clock < held.from || clock >= held.to) {
      const [by, length, known] = authors.stretch([client, clock])
      held = { client, from: clock, to: clock + length, by, known }
    }
    return held
  }
}

/** Adds to the last report where that is of the same typist and place, and makes one otherwise. */
function addReport(into: Unplaced[], more: Unplaced): void {
  const last = into.at(-1)
  const alike = last && last.block === more.block && last.unknownTypist === more.unknownTypist
  if (!alike || !isDeepStrictEqual(last.by, more.by)) return void into.push(more)
  last.text += more.text
  for (const [client, clock, length] of more.units!) addSpan(last.units!, [client, clock], length)
}

/** Reports `units` to whoever typed each. */
function report(into: Unplaced[], authors: Authors, units: Unit[], block: string | null): void {
  const typistOf = typists(authors)
  for (const { id, char } of units) {
    const { by, known } = typistOf(id)
    const spans: Span[] = char === undefined ? [] : [[id[0], id[1], 1]]
    addReport(into, { by, block, text: char ?? "", units: spans, ...(!known && { unknownTypist: true as const }) })
  }
}

function lose(plan: Plan, run: Unit[], block: string | undefined): void {
  if (run[0].format) return
  report(plan.unplaced, plan.authors, run, isPlainId(block) ? block : null)
}

/** `run` in stretches, by whether the note has the character under another id. */
function bySight(places: Places, run: Unit[]): { part: Unit[]; seen: UnitId[] }[] {
  const parts: { part: Unit[]; seen: UnitId[] }[] = []
  for (const unit of run) {
    const seen = places.inSight(unit.id)
    const last = parts.at(-1)
    if (last && !seen === !last.seen.length) {
      last.part.push(unit)
      if (seen) last.seen.push(seen)
    } else parts.push({ part: [unit], seen: seen ? [seen] : [] })
  }
  return parts
}

/** Words the note has already, where what was late is not their typing but their move: nothing is written again. */
function keepLink(plan: Plan, run: Unit[], seen: UnitId[]): void {
  plan.places.extend(run, plan.gone)
  const links: Copy[] = []
  run.forEach((unit, i) => void (isPlanned(seen[i]) || addCopy(links, unit.id, seen[i])))
  plan.places.link(links)
  append(plan.same, links)
}

function planRun(plan: Plan, run: Unit[]): void {
  const { places } = plan
  const [first] = run
  if (first.erased) return void places.extend(run, plan.gone)
  if (untouched(places, first) || places.copiesOf(first.id).length) return
  if (plan.spare.has(unitKey(first.id))) return void places.extend(run, plan.gone)
  if (first.format) return placeRun(plan, run)
  for (const { part, seen } of bySight(places, run)) {
    // What can be seen where it was typed follows the words beside it, and is not left out for a copy.
    if (seen.length && !places.shown(part[0].id)) keepLink(plan, part, seen)
    else placeRun(plan, part)
  }
}

function placeRun(plan: Plan, run: Unit[]): void {
  const { places } = plan
  const [first] = run
  const home = places.extend(run, plan.gone)
  const spot = destination(places, first)
  if (spot === false) return
  if (!spot) return lose(plan, run, home?.block)
  const { client, clock } = spot.text._item!.id
  const by = plan.authors.wrote(first.id)
  // Read before the copies are planned, which would be found in their place.
  const marks = first.format ? undefined : plan.marks(first)
  const stands = places.plan(run.map((unit) => unit.id), spot)
  // Taken out unseen, they are part of the change all the same where the change itself had written them there.
  const own = isDeepStrictEqual(by, plan.authors.sender) && (!first.taken || plan.wrote(first.id))
  plan.writes.push({ by, units: run, text: [client, clock], spot, stands, own, marks })
}

/** Deletes `id`, if it can still be seen. */
function takeOut(tr: Y.Transaction, id: UnitId): void {
  if (itemAt(tr.doc, id)?.deleted === false) only(tr, id).delete(tr)
}

/** The item of exactly `id`, split off from those it was merged with. */
function only(tr: Y.Transaction, id: UnitId): Y.Item {
  const at = Y.createID(id[0], id[1])
  Y.getItemCleanStart(tr, at)
  return Y.getItemCleanEnd(tr, tr.doc.store, at) as Y.Item
}

function contentOf(run: Unit[]): Y.Item["content"] {
  const [{ format, embed }] = run
  if (format) return new Y.ContentFormat(format[0], format[1] as object)
  if (embed) return new Y.ContentEmbed(embed)
  return new Y.ContentString(run.map((unit) => unit.char).join(""))
}

/** The ids the writes have made so far, by the placeholders that stood for them. */
type Made = Map<string, UnitId>

const real = (made: Made, id: UnitId): UnitId | undefined => (isPlanned(id) ? made.get(unitKey(id)) : id)

/** What the new item goes between: beside `id`, or at the end of the text that `side` names. */
function around(tr: Y.Transaction, text: Y.Text, id: UnitId | undefined, side: Spot["side"]) {
  const beside = id && only(tr, id)
  let left: Y.Item | null = null
  if (beside) left = side === "after" ? beside : beside.left
  else if (side === "after") for (let item = text._start; item; item = item.right) left = item
  return { left, right: left ? left.right : text._start }
}

/**
 * Puts one run beside the neighbour its spot names, and takes the originals out of the text they are in, if they can
 * still be seen. By neighbour, not by index: an index cannot say on which side of an erased character.
 */
function writeRun(tr: Y.Transaction, planned: Planned, made: Made): void {
  const { units, spot, stands } = planned
  const item = Y.getItem(tr.doc.store, Y.createID(planned.text[0], planned.text[1])) as Y.Item
  const text = (item.content as Y.ContentType).type as Y.Text
  const { left, right } = around(tr, text, spot.id && real(made, spot.id), spot.side)
  const clock = Y.getState(tr.doc.store, tr.doc.clientID)
  const id = Y.createID(tr.doc.clientID, clock)
  const content = contentOf(units)
  const copy = new Y.Item(id, left, left?.lastId ?? null, right, right?.id ?? null, text, null, content)
  copy.integrate(tr, 0)
  // Indexes Yjs keeps for its own inserts know nothing of this one.
  if (text._searchMarker) text._searchMarker.length = 0
  stands.forEach((stand, i) => made.set(unitKey(stand), [tr.doc.clientID, clock + i]))
  for (const unit of units) takeOut(tr, unit.id)
  if (planned.marks) giveMarks(text, copy, planned.marks)
}

const within = (spans: Span[], [client, clock]: UnitId): boolean =>
  spans.some(([by, start, length]) => by === client && clock >= start && clock < start + length)

/**
 * The copies of `first` that can still be seen, or are about to be written. Not by a link that brought something back,
 * and no further than a copy that is known to have been erased.
 */
function standing(places: Places, first: Move): UnitId[] {
  const next = [first]
  const found: UnitId[] = []
  const seen = new Set<string>()
  for (let move = next.pop(); move; move = next.pop()) {
    const copy = move.to
    if (move.back || seen.has(unitKey(copy))) continue
    seen.add(unitKey(copy))
    if (isPlanned(copy) || places.shown(copy)) found.push(copy)
    else if (!places.erasedBefore(copy)) next.push(...places.movesOf(copy))
  }
  return found
}

/**
 * The ids of a moved stretch that being named as deleted says the sender removed without having seen them moved. A
 * page's answer to a sync lists all that was ever deleted, so being named proves nothing by itself, and what is known
 * to have been erased already is not erased again. Of what text a change took out, the list names the text too if the
 * sender saw it go: it was removed or replaced, not erased. Somebody who had seen a move out of a text that stayed
 * names all that it took, and `known` is what such moves took: another move of some of the same letters, which they have
 * not seen, makes no erasure of it. One action's own list is no such answer: who has the copy the gateway made has the
 * letter no more, and cannot erase it.
 */
function erasedUnseen(
  places: Places, { deletes, oneAction }: Erasing, { all, named, known }: Named, { from: [client, clock], length, to }: Move,
): UnitId[] {
  const hits = named.within([client, clock], length)
  const mine = oneAction && !(allOf(all, [client, clock], length) && !places.forwarded().has(to))
  return hits
    .flatMap(([start, end]) => places.unerased([client, start], end - start))
    .flatMap(([start, end]) => places.holders([client, start], end - start))
    .flatMap(({ from, to: end, gone }): Range[] => {
      if (gone ? !hasId(deletes, gone.text) : mine) return [[from, end]]
      return gone || oneAction ? [] : known.without([client, from], end - from)
    })
    .flatMap(([start, end]) => spanIds([[client, start, end - start]]))
}

/** What an update names as deleted. */
interface Named {
  all: IdRanges
  /** Without what is no erasure (`namedErased`). */
  named: IdRanges
  /** What the moves took of which it names everything, where it is an answer to a sync. */
  known: IdRanges
}

const allOf = (named: IdRanges, id: UnitId, length: number): boolean => !named.without(id, length).length

function namedBy(places: Places, given: Erasing): Named {
  const all = allNamed(given.deletes)
  const known = new IdRanges()
  for (const { from, length } of given.oneAction ? [] : places.allMoves()) if (allOf(all, from, length)) known.add(from, length)
  return { all, named: namedErased(places, given), known }
}

/**
 * Whether a page sends an action again that the note has: it brings words, and none that are new. What it took out was
 * answered when it first came, and what has been written since is nothing it can have meant.
 */
const sentAgain = ({ added, sent, oneAction }: Erasing): boolean =>
  !!oneAction && !added.length && decodedOnce(sent).structs.length > 0

/**
 * The copies the gateway wrote of what its sender has now written itself, by a move or by taking one back, where theirs
 * can be seen: the gateway's stood in for it. A page's copies are left alone.
 */
function standIns(places: Places, added: Span[]): UnitId[] {
  const forwarded = places.forwarded()
  if (forwarded.none) return []
  const found: UnitId[] = []
  for (const id of spanIds(added)) {
    if (!places.inView(id)) continue
    places.other(id, (other) => {
      if (forwarded.has(other) && !within(added, other) && places.shown(other)) found.push(other)
      return false
    })
  }
  return found
}

type Erasing = Pick<Arrived, "added" | "sent" | "oneAction" | "returning" | "taken"> & { deletes: Deletes }

/** Whether the update can be the move of something: it takes words out, or brings a block back, and writes. */
const mayMove = ({ oneAction, added, deletes, taken: { brought } }: Omit<Erasing, "sent" | "returning">): boolean =>
  !!oneAction && added.length > 0 && (deletes.size > 0 || !!brought?.length)

/** Whether all that an action took out is among the ids named, as it is for whoever has seen that action. */
const sawMove = (named: IdRanges, move: readonly Copy[]): boolean =>
  move.every(([client, clock, , , length]) => allOf(named, [client, clock], length))

function allNamed(deletes: Deletes): IdRanges {
  const named = new IdRanges()
  for (const [client, ranges] of deletes) for (const { clock, len } of ranges) named.add([client, clock], len)
  return named
}

/**
 * What the update names as deleted, without what its sender took out to write elsewhere. That is settled when the action comes:
 * after it, its deletion erases nothing when a page that has seen it answers a sync, which lists all that was ever deleted.
 * Somebody who names only some of what it took out, or did it by an action of their own, had not seen it and erased them.
 */
function namedErased(places: Places, { deletes, oneAction }: Erasing): IdRanges {
  const named = allNamed(deletes)
  const settled = oneAction ? [] : places.movedAway().flatMap((move) => (sawMove(named, move) ? move : []))
  for (const [client, clock, , , length] of settled) named.remove([client, clock], length)
  return named
}

/** What is to go from the note. */
interface Leaving {
  /** It stands in the note elsewhere: it goes only if it does so once all else is written. */
  again: UnitId[]
  /** Its sender erased it. */
  erased: UnitId[]
  /** What is offered to its typist whatever becomes of the write that takes the copies out. */
  offered: Unit[]
  /** What is offered once that write is in the note: if it is not, these are still there. */
  onceOut: Unit[]
}

/** For each character the update names whose sender had not seen it moved: the copies still to be seen, but for its own. */
function* unseenCopies(places: Places, given: Erasing): Generator<{ id: UnitId; copies: UnitId[] }> {
  const { added } = given
  const named = namedBy(places, given)
  for (const move of places.allMoves()) {
    // A copy this very update wrote was moved there by its sender, as a split does, and not erased.
    if (within(added, move.to)) continue
    // What was found to be the same had been taken out before, and a page that had heard of that alone names it too.
    if (move.found && !given.oneAction) continue
    for (const id of erasedUnseen(places, given, named, move)) {
      const to: UnitId = [move.to[0], move.to[1] + id[1] - move.from[1]]
      yield { id, copies: standing(places, { ...move, to }).filter((one) => !within(added, one)) }
    }
  }
}

/** `first`: of each character that was erased, the copy by which it is offered to its typist. */
type Found = Record<"again" | "erased" | "first", Map<string, UnitId>>

function addUnseen({ again, erased, first }: Found, { places, moved }: Plan, given: Erasing): void {
  const elsewhere = new IdRanges()
  for (const [client, clock, , , length] of moved) elsewhere.add([client, clock], length)
  for (const { id, copies } of unseenCopies(places, given)) {
    for (const copy of copies.slice(0, 1)) first.set(unitKey(copy), copy)
    for (const copy of copies) (elsewhere.has(id) ? again : erased).set(unitKey(copy), copy)
  }
}

/**
 * The copies, still to be seen, of what the update erased without its sender having seen it moved, and of what it wrote
 * elsewhere. A deletion counts once: what is known to be erased already deletes nothing again, however often it is named.
 */
function leaving(plan: Plan, given: Erasing): Leaving {
  const { places } = plan
  // An ordinary key moves nothing and brings nothing back, and looks nothing up.
  const replaced = mayMove(given) ? standIns(places, given.added) : []
  const found: Found = { again: new Map(replaced.map((id) => [unitKey(id), id])), erased: new Map(), first: new Map() }
  if (given.deletes.size && !sentAgain(given)) addUnseen(found, plan, given)
  const goes = (id: UnitId): boolean => found.erased.has(unitKey(id)) && !found.again.has(unitKey(id))
  const again = [...found.again.values()]
  const erased = [...found.erased.values()].filter(goes)
  // Only an answer to a sync says of what that it was erased: an action's sender saw it.
  const told = given.oneAction ? [] : goneFrom(places, [...found.first.values()], goes)
  const going = new Set([...again, ...erased].map(unitKey))
  const offered = notBrought(given, [...told, ...lastOfTwo(places, given, going, erased, told)])
  const waits = ({ id }: Unit): boolean =>
    going.has(unitKey(id)) || !!places.other(id, (other) => going.has(unitKey(other)) && !!places.inView(other))
  return { again, erased, offered: offered.filter((unit) => !waits(unit)), onceOut: offered.filter(waits) }
}

/**
 * Of what the update took out without erasing it (with a block it had not seen into, or to write it elsewhere), the
 * letters that stood twice before it and stand still, each with where: whoever saw both may erase either. With the second
 * copies the gateway takes out itself (`erasingWrite`), these are the pairs the change's record keeps.
 */
function leftOfTwo(places: Places, { deletes, added, taken }: Erasing, going: ReadonlySet<string>): Copy[] {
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

/** Those of the pairs whose first is out of the note as it is now, by the ids the writes have given. */
function pairsIn(note: Y.Doc, made: Made, pairs: readonly Copy[]): Copy[] {
  const found: Copy[] = []
  for (const [client, clock, toClient, toClock, length] of pairs) {
    for (let i = 0; i < length; i++) {
      const to = real(made, [toClient, toClock + i])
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

/** Those of `ids` that `goes` holds for and that are nowhere else in the note. */
const goneFrom = (places: Places, ids: UnitId[], goes: (id: UnitId) => boolean): Unit[] =>
  ids.filter((id) => goes(id) && !places.other(id, (other) => !goes(other) && !!places.inView(other))).map((id) => unitAt(places, id))
    // What an embed is compared by is nothing to offer anybody.
    .filter(({ char }) => char?.length === 1)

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

const unitAt = (places: Places, id: UnitId, char = places.charOf(id, () => undefined)): Unit =>
  ({ id, origin: null, right: null, parent: null, char, erased: false })

/**
 * One write for each stretch of one writer's runs that are alike in being the sender's own, in the order planned: a
 * later one may stand beside an earlier.
 */
function byWriter(writes: Planned[]): Planned[][] {
  const groups: Planned[][] = []
  for (const planned of writes) {
    const group = groups.at(-1)
    const [first] = group ?? []
    if (first && first.own === planned.own && isDeepStrictEqual(first.by, planned.by)) group!.push(planned)
    else groups.push([planned])
  }
  return groups
}

function forwardingWrite(group: Planned[], made: Made): (copy: Y.Doc) => Stated {
  return (copy) => {
    const copies: Copy[] = []
    copy.transact((tr) => {
      for (const planned of group) {
        writeRun(tr, planned, made)
        planned.units.forEach((unit, i) => addCopy(copies, unit.id, made.get(unitKey(planned.stands[i]))!))
      }
    })
    return { copies, replaced: [] }
  }
}

/** Another id under which `after` shows the character `id`, which does not go as well and is the same there. */
function staysElsewhere(
  places: Places, after: Places, id: UnitId, goes: ReadonlySet<string>, made: Made,
): UnitId | undefined {
  const char = after.charAt(id)
  if (char === undefined) return undefined
  const found = places.other(id, (other) => {
    const at = real(made, other)
    return !!at && !goes.has(unitKey(at)) && !!after.inView(at) && after.charAt(at) === char
  })
  return found && real(made, found)
}

/**
 * Takes the copies out, asked of the note as the writes before this one have left it. `pairs` is told of each second copy
 * it takes, and of the one that stays.
 */
function erasingWrite(places: Places, { again, erased }: Leaving, made: Made, pairs: Copy[]): (copy: Y.Doc) => Stated {
  return (copy) => {
    const ids = (from: UnitId[]): UnitId[] => from.map((id) => real(made, id)).filter((id) => !!id)
    const after = new Places(copy, () => [])
    const goes = new Set(ids([...again, ...erased]).map(unitKey))
    const twice = ids(again).filter((id) => {
      const stays = staysElsewhere(places, after, id, goes, made)
      if (stays) addCopy(pairs, id, stays)
      return !!stays
    })
    copy.transact((tr) => [...twice, ...ids(erased)].forEach((id) => takeOut(tr, id)))
    return { copies: [], replaced: [] }
  }
}

/**
 * The copies made of words that were taken out unseen, those that are in the note: the record of the replacement is told
 * of these.
 */
function carried(note: Y.Doc, writes: Planned[], made: Made, unseen: ReadonlySet<string>): Copy[] {
  const copies: Copy[] = []
  for (const { units, stands } of writes) {
    units.forEach((unit, i) => {
      const to = made.get(unitKey(stands[i]))
      if (to && unseen.has(unitKey(unit.id)) && Y.getState(note.store, to[0]) > to[1]) addCopy(copies, unit.id, to)
    })
  }
  return copies
}

/**
 * Reports what is nowhere: each word that came, or that was taken out unseen, is in the note, about to be written, or offered
 * to whoever typed it, whatever was decided of it before.
 */
function accountFor({ places, authors, unplaced, writes }: Plan, units: Unit[], { again, erased, onceOut }: Leaving): void {
  const goes = new Set([...again, ...erased].map(unitKey))
  const decided = new IdRanges()
  for (const [client, clock, length] of unplaced.flatMap((one) => one.units ?? [])) decided.add([client, clock], length)
  for (const { id } of [...writes.flatMap((one) => one.units), ...onceOut]) decided.add(id)
  const there = (id: UnitId): boolean => !goes.has(unitKey(id)) && (isPlanned(id) || !!places.inView(id))
  const nowhere = units.filter(({ id, char, erased: out }) =>
    char !== undefined && !out && !decided.has(id) && !places.shown(id) && !places.other(id, there))
  report(unplaced, authors, nowhere, null)
}

/** What the writes that are in the note made. */
function forwardedIn(note: Y.Doc, made: Made): Span[] {
  const spans: Span[] = []
  for (const id of made.values()) if (Y.getState(note.store, id[0]) > id[1]) addSpan(spans, id)
  return spans
}

function once<T>(read: () => T): () => T {
  let value: T | undefined
  return () => (value ??= read())
}

/** The ids the last record puts in the note: those of the change the update is part of. */
function writtenBy(records: () => readonly Recorded[]): Plan["wrote"] {
  const puts = once(() => {
    const ids = new IdRanges()
    for (const step of records().at(-1)?.record.steps ?? []) {
      for (const [client, clock, length] of step.puts) ids.add([client, clock], length)
    }
    return ids
  })
  return (id) => puts().has(id)
}

/** Of late marks, those beside words that were moved and that the note has already. */
function spareMarks({ places, moved }: Plan, units: Map<string, Unit>): Set<string> {
  const spare = new Set<string>()
  const kept = new IdRanges()
  for (const [, , client, clock, length] of moved) kept.add([client, clock], length)
  const after = new Map<string, Unit>()
  for (const unit of moved.length ? units.values() : []) if (unit.origin) after.set(unitKey(unit.origin), unit)
  /** The first on one side that is no mark. */
  const word = (from: Unit, next: (unit: Unit) => Unit | undefined): Unit | undefined => {
    let unit = next(from)
    for (let left = units.size; unit?.format && left > 0; left--) unit = next(unit)
    return unit
  }
  for (const unit of moved.length ? units.values() : []) {
    if (!unit.format) continue
    const beside = [
      word(unit, ({ origin }) => (origin ? units.get(unitKey(origin)) : undefined)), word(unit, ({ id }) => after.get(unitKey(id))),
    ]
    if (beside.some((one) => one && kept.has(one.id) && places.inSight(one.id))) spare.add(unitKey(unit.id))
  }
  return spare
}

function planAll(plan: Plan, units: Unit[]): void {
  for (const run of runsIn(units)) {
    try {
      planRun(plan, run)
    } catch {
      // A record that cannot be read costs the move, never the report.
      lose(plan, run, undefined)
    }
    plan.places.settle(run)
  }
}

/** The words of a writer's runs, to be reported to their typists if the write of them does not get in. */
function wordsOf(group: Planned[], authors: Authors): Unplaced[] {
  const into: Unplaced[] = []
  report(into, authors, group.flatMap(({ units }) => units), null)
  return into.filter(({ text }) => text).map(({ units: _units, ...said }) => said)
}

/** Which of the characters in `watch`, none of them in the note by that id, can be seen there under another. */
function foundIn(places: Places, watch: readonly Watched[], made: Made): Span[] {
  places.written()
  const found: Span[] = []
  const shown = (other: UnitId): boolean => {
    const id = real(made, other)
    return !!id && !!places.inView(id)
  }
  for (const { units } of watch) for (const id of spanIds(units)) if (places.other(id, shown)) addSpan(found, id)
  return found
}

/** The same after an undo or a restore, which can bring back what had been reported. */
export const inTheNote = (doc: Y.Doc, records: () => readonly Recorded[], watch: readonly Watched[]): Span[] =>
  foundIn(new Places(doc, once(records)), watch, new Map())

/** `leaving`, or nothing where a record cannot be read: that leaves an erased letter standing, and costs nothing else. */
function leavingIfRead(...given: Parameters<typeof leaving>): Leaving {
  try {
    return leaving(...given)
  } catch {
    return { again: [], erased: [], offered: [], onceOut: [] }
  }
}

/**
 * What the action moved (`movedIn`), which from now on is known to be the same. Nothing where a record cannot be read or there
 * is more to look up than one update may: a moved word is then taken for a new one.
 */
function putTogether(
  { places, gone }: Plan, units: Map<string, Unit>,
  { update, added, deletes, taken, watch }: Pick<Arrived, "update" | "added" | "taken" | "watch"> & { deletes: Deletes },
  recorded: () => readonly Recorded[],
): Copy[] {
  try {
    const late = inOrder(places, units)
    for (const run of runsIn(late)) places.extend(run, gone)
    const moved = movedIn(places, {
      structs: decodedOnce(update).structs, deletes, taken, fresh: (id) => within(added, id), late, watch,
      known: recorded().at(-1)?.record.copies ?? [],
    })
    places.link(moved)
    return moved
  } catch {
    return []
  }
}

/** The step the live document runs after a page's update that changed something, or names something deleted. */
export function forwardLate(arrived: Arrived): Aftermath | undefined {
  const { doc, update, sent, added, taken, by, watch, oneAction, returning, records } = arrived
  const recorded = once(records)
  const places = new Places(doc, recorded)
  const deletes = deletesIn(update)
  const units = arrivedUnits(places, update, added, deletes)
  places.typed = units
  places.writtenOnly = !oneAction
  places.seen = seenBy(doc, update, oneAction ? deletes : undefined)
  const marks = marksSeen(places, units)
  const plan: Plan = {
    places, wrote: writtenBy(recorded), marks, authors: authorsBy(recorded, by, added), writes: [], unplaced: [], gone: [], moved: [], same: [],
    spare: new Set(),
  }
  // An ordinary key takes nothing out and brings no block, and looks nothing up.
  if (mayMove({ oneAction, added, deletes, taken })) plan.moved = putTogether(plan, units, { update, added, deletes, taken, watch }, recorded)
  plan.spare = spareMarks(plan, units)
  // What the update took out unseen is in the order it stood in.
  planAll(plan, [...(taken.late as Unit[]), ...inOrder(places, units)])
  const goes = leavingIfRead(plan, { deletes, added, sent, oneAction, returning, taken })
  report(plan.unplaced, plan.authors, goes.offered, null)
  accountFor(plan, [...(taken.late as Unit[]), ...units.values()], goes)
  append(plan.unplaced, stranded(doc, { added, taken }, plan.authors))
  // Last, so that what it looks up leaves the rest its share.
  const pairs = leftOfTwo(places, { deletes, added, sent, oneAction, returning, taken }, new Set([...goes.again, ...goes.erased].map(unitKey)))

  const made: Made = new Map()
  const writes: Aftermath["writes"] = byWriter(plan.writes).map((group) => {
    const [{ by, own }] = group
    return { by, write: forwardingWrite(group, made), otherwise: wordsOf(group, plan.authors), ...(own && { own }) }
  })
  if (goes.again.length || goes.erased.length) {
    const onceWritten: Unplaced[] = []
    report(onceWritten, plan.authors, goes.onceOut, null)
    writes.push({ by, write: erasingWrite(places, goes, made, pairs), own: true, ...(onceWritten.length && { then: onceWritten }) })
  }
  if (![writes, plan.unplaced, plan.gone, plan.moved, plan.same, pairs].some((list) => list.length)) return undefined
  return {
    writes,
    unplaced: plan.unplaced,
    complete: (note) => ({
      copies: carried(note, plan.writes, made, taken.unseen), gone: plan.gone, moved: plan.moved.length ? [plan.moved] : [], same: plan.same,
      forwarded: forwardedIn(note, made),
      ...(pairs.length && { twins: [{ at: Date.now(), pairs: pairsIn(note, made, pairs) }] }),
    }),
    found: (watch) => foundIn(places, watch, made),
  }
}
