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
 * Late words have the marks their typist saw on them (`forward-marks.ts`).
 *
 * What it cannot do (the figures are from random rounds with three people, short texts and many erasures):
 * - Where somebody undoes or redoes after another has split, joined or moved that text, nothing they wrote may show that
 *   they had seen it. Their words then follow the copy, by a write their page's undo does not reach.
 * - Where somebody erased a letter of a block while a change of kind or a join of it was on its way, the record finds
 *   no copy, and every word the sender had not seen in it is reported. About one late replacement in nine.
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
 *   cut stay in the first half, and are not reported. Where they typed beside the cut, no copy is linked either, so late
 *   typing into the moved part is not carried on, and undoing the split, with a later join or split of the halves,
 *   can bring erased text back. The undo says that it may be.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Stated } from "./change-record.js"
import type { ChangeRecord, Copy, GoneText, Span, UnitId } from "./change-types.js"
import { addCopy, addSpan, append, spanIds, unitKey } from "./change-values.js"
import { giveMarks, marksSeen, type Given } from "./forward-marks.js"
import { destination, isPlanned, itemAt, Places, type Move, type Spot } from "./forward-places.js"
import { seenBy } from "./forward-seen.js"
import { IdRanges } from "./id-ranges.js"
import { isPlainId } from "./live-refs.js"
import type { Aftermath, Arrived, Author, Recorded, Unplaced } from "./live-types.js"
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

/** Units in an order in which each follows those it was typed beside. */
function inOrder(places: Places, units: Map<string, Unit>): Unit[] {
  const done = new Set<string>()
  const order: Unit[] = []
  for (const start of units.values()) {
    const stack = [start]
    while (stack.length) {
      const unit = stack.at(-1)!
      const waiting = [unit.origin && units.get(unitKey(unit.origin)), unit.right && among(places, units, unit.right)]
        .find((other) => other && !done.has(unitKey(other.id)))
      if (waiting && stack.length <= units.size) {
        stack.push(waiting)
        continue
      }
      stack.pop()
      if (done.has(unitKey(unit.id))) continue
      done.add(unitKey(unit.id))
      order.push(unit)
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

/** Where in `list`, which is in the order of the ids, the first range that starts past `clock` stands. */
function past<T>(list: { clock: number; length: number; value: T }[], clock: number): number {
  let low = 0
  for (let high = list.length; low < high; ) {
    const middle = (low + high) >> 1
    if (list[middle].clock <= clock) low = middle + 1
    else high = middle
  }
  return low
}

/** `left`: how many ids from `id` on the same range says it of. */
function saidOf<T>(said: Said<T>, [client, clock]: UnitId): { value: T; offset: number; left: number } | undefined {
  const list = said.get(client) ?? []
  const range = list[past(list, clock) - 1]
  if (!range || clock >= range.clock + range.length) return undefined
  return { value: range.value, offset: clock - range.clock, left: range.clock + range.length - clock }
}

/** Puts each client's ranges in the order of their ids, which is how they are looked up: a long past has very many. */
function inIdOrder(said: Said<unknown>): void {
  for (const list of said.values()) list.sort((a, b) => a.clock - b.clock)
}

interface Authorship {
  puts: Said<Author>
  from: Said<UnitId>
  /** How many copies `from` holds, which no chain of them can be longer than. */
  copies: number
  /** By surface and element id, who added it to the canvas. */
  drawn: Map<string, Author>
}

const nothingRecorded = (): Authorship => ({ puts: new Map(), from: new Map(), copies: 0, drawn: new Map() })

/** How many ids from `id` on it is before `said` says something of one. */
const unsaid = (said: Said<unknown>, [client, clock]: UnitId): number => {
  const list = said.get(client) ?? []
  const next = list[past(list, clock)]
  return next ? next.clock - clock : Infinity
}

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
    for (const element of by ? drawnIn(record) : []) found.drawn.set(element, by!)
    for (const [client, clock, toClient, toClock, length] of [...record.copies, ...(record.carried ?? [])]) {
      say(found.from, [toClient, toClock], length, [client, clock])
      found.copies++
    }
  }
  inIdOrder(found.puts)
  inIdOrder(found.from)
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
  let length = Infinity
  // A record is data from outside this run: a loop in it must not hang the gateway.
  for (let step = 0; step <= index.copies; step++) {
    const copied = saidOf(index.from, current)
    if (!copied) break
    length = Math.min(length, copied.left)
    current = [copied.value[0], copied.value[1] + copied.offset]
  }
  length = Math.min(length, unsaid(index.from, current))
  const typed = saidOf(index.puts, current)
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

function planRun(plan: Plan, run: Unit[]): void {
  const { places } = plan
  const [first] = run
  if (first.erased) return void places.extend(run, plan.gone)
  if (untouched(places, first) || places.copiesOf(first.id).length) return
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
function writeRun(tr: Y.Transaction, planned: Planned, made: Made, marked: Map<Y.Text, Given[]>): void {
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
  if (!planned.marks) return
  const given = marked.get(text) ?? []
  marked.set(text, given)
  given.push({ clock, length: copy.length, marks: planned.marks })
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
 * names all that it took, so there it counts only where the list names part of a moved stretch and not all of it.
 */
function erasedUnseen(places: Places, deletes: Deletes, named: IdRanges, { from: [client, clock], length }: Move): UnitId[] {
  const hits = named.within([client, clock], length)
  const whole = hits.reduce((sum, [from, to]) => sum + to - from, 0) === length
  return hits
    .flatMap(([from, to]) => places.unerased([client, from], to - from))
    .flatMap(([from, to]) => places.holders([client, from], to - from))
    .filter(({ gone }) => (gone ? !hasId(deletes, gone.text) : !whole))
    .flatMap(({ from, to }) => spanIds([[client, from, to - from]]))
}

/**
 * The copies, still to be seen, of what the update erased without its sender having seen it moved. A deletion counts
 * once: what is known to be erased already deletes nothing again, however often it is named.
 */
function erasedCopies(places: Places, deletes: Deletes, added: Span[]): UnitId[] {
  if (!deletes.size) return []
  const named = new IdRanges()
  for (const [client, ranges] of deletes) for (const { clock, len } of ranges) named.add([client, clock], len)
  const found = new Map<string, UnitId>()
  for (const move of places.allMoves()) {
    // A copy this very update wrote was moved there by its sender, as a split does, and not erased.
    if (within(added, move.to)) continue
    for (const id of erasedUnseen(places, deletes, named, move)) {
      const to: UnitId = [move.to[0], move.to[1] + id[1] - move.from[1]]
      for (const copy of standing(places, { ...move, to })) found.set(unitKey(copy), copy)
    }
  }
  return [...found.values()]
}

/** Whether a run is a mark, which is nobody's words. */
const isMark = ({ units }: Planned): boolean => !!units[0].format

/** The run whose writer a group is written as: its first of words, if it has any. */
const leading = (group: Planned[]): Planned => group.find((planned) => !isMark(planned)) ?? group[0]

/**
 * One write for each stretch of one writer's runs that are alike in being the sender's own, in the order planned: a
 * later one may stand beside an earlier. A mark goes with the words beside it: nothing says who set it, and a write
 * for each mark and each stretch between two copies the whole note over and over.
 */
function byWriter(writes: Planned[]): Planned[][] {
  const groups: { runs: Planned[]; lead?: Planned }[] = []
  for (const planned of writes) {
    const group = groups.at(-1)
    const lead = isMark(planned) ? undefined : planned
    const joins = group && (!lead || !group.lead ||
      (group.lead.own === lead.own && isDeepStrictEqual(group.lead.by, lead.by)))
    if (joins) {
      group.runs.push(planned)
      group.lead ??= lead
    } else groups.push({ runs: [planned], lead })
  }
  return groups.map(({ runs }) => runs)
}

function forwardingWrite(group: Planned[], made: Made): (copy: Y.Doc) => Stated {
  return (copy) => {
    const copies: Copy[] = []
    copy.transact((tr) => {
      // Marks go on once all the words are in.
      const marked = new Map<Y.Text, Given[]>()
      for (const planned of group) {
        writeRun(tr, planned, made, marked)
        planned.units.forEach((unit, i) => addCopy(copies, unit.id, made.get(unitKey(planned.stands[i]))!))
      }
      for (const [text, given] of marked) giveMarks(text, tr.doc.clientID, given)
    })
    return { copies, replaced: [] }
  }
}

function erasingWrite(ids: UnitId[], made: Made): (copy: Y.Doc) => Stated {
  return (copy) => {
    copy.transact((tr) => {
      for (const stand of ids) {
        const id = real(made, stand)
        if (id) takeOut(tr, id)
      }
    })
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

function planAll(plan: Plan, runs: Unit[][]): void {
  for (const run of runs) {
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
  report(into, authors, group.filter((planned) => !isMark(planned)).flatMap(({ units }) => units), null)
  return into.filter(({ text }) => text).map(({ units: _units, ...said }) => said)
}

/**
 * How much one update may bring that needs a place: characters, embeds and marks, the runs that what was typed makes,
 * and the writes placing them takes. Past any of these, nothing is moved: the step would hold everybody up, or end the
 * helper. What is limited is counted, so that the same update is answered alike on every machine.
 */
const LATE_UNITS = 100_000
const LATE_RUNS = 30_000
const LATE_WRITES = 100

/** What is to be placed, in runs and in order: nothing where it is more than one step places. */
function toPlace(places: Places, takenOut: Unit[], typed: Map<string, Unit>): Unit[][] | undefined {
  if (takenOut.length + typed.size > LATE_UNITS) return undefined
  const runs = runsIn(inOrder(places, typed))
  // What the update took out unseen is in the order it stood in.
  return runs.length > LATE_RUNS ? undefined : [...runsIn(takenOut), ...runs]
}

/** Whether a text of the note holds the unit, or a record says where it was copied: nothing to offer back. */
function accounted(places: Places, { id }: Unit): boolean {
  try {
    return !!itemAt(places.doc, id) || places.copiesOf(id).length > 0
  } catch {
    return false
  }
}

/** `erasedCopies`, or none where a record cannot be read: that leaves an erased letter standing, and costs no more. */
function erasedIfRead(...given: Parameters<typeof erasedCopies>): UnitId[] {
  try {
    return erasedCopies(...given)
  } catch {
    return []
  }
}

/**
 * Past a limit: late words stay where they are, and those the note does not hold are reported. What the update erased is
 * taken out of the copies all the same.
 */
function moveNothing(plan: Plan, { doc, update, added, taken, by }: Arrived, units: Unit[]): Aftermath | undefined {
  const { places } = plan
  const lost = units.filter((unit) => !unit.erased && !accounted(places, unit))
  for (const run of runsIn(lost)) lose(plan, run, undefined)
  append(plan.unplaced, stranded(doc, { added, taken }, plan.authors))
  const erased = erasedIfRead(places, deletesIn(update), added)
  const writes: Aftermath["writes"] = erased.length ? [{ by, write: erasingWrite(erased, new Map()), own: true }] : []
  return writes.length || plan.unplaced.length ? { writes, unplaced: plan.unplaced } : undefined
}

/** The step the live document runs after a page's update that changed something, or names something deleted. */
export function forwardLate(arrived: Arrived): Aftermath | undefined {
  const { doc, update, added, taken, by, oneAction, records } = arrived
  const recorded = once(records)
  const places = new Places(doc, recorded)
  const deletes = deletesIn(update)
  const units = arrivedUnits(places, update, added, deletes)
  places.typed = units
  places.seen = seenBy(doc, update, oneAction ? deletes : undefined)
  const marks = marksSeen(places, units)
  const plan: Plan = {
    places, wrote: writtenBy(recorded), marks, authors: authorsBy(recorded, by, added), writes: [], unplaced: [], gone: [],
  }
  const runs = toPlace(places, taken.late as Unit[], units)
  if (runs) planAll(plan, runs)
  const groups = byWriter(plan.writes)
  if (!runs || groups.length > LATE_WRITES) {
    // Planning leaves its marks on the places it was done with: these have none.
    const afresh: Plan = { ...plan, places: new Places(doc, recorded), writes: [], unplaced: [], gone: [] }
    return moveNothing(afresh, arrived, [...(taken.late as Unit[]), ...units.values()])
  }
  const erased = erasedIfRead(places, deletes, added)
  append(plan.unplaced, stranded(doc, { added, taken }, plan.authors))

  const made: Made = new Map()
  const writes: Aftermath["writes"] = groups.map((group) => {
    const { by, own } = leading(group)
    return { by, write: forwardingWrite(group, made), otherwise: wordsOf(group, plan.authors), ...(own && { own }) }
  })
  if (erased.length) writes.push({ by, write: erasingWrite(erased, made), own: true })
  if (!writes.length && !plan.unplaced.length && !plan.gone.length) return undefined
  return {
    writes,
    unplaced: plan.unplaced,
    complete: (note) => ({ copies: carried(note, plan.writes, made, taken.unseen), gone: plan.gone }),
  }
}
