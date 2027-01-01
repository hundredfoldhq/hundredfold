/** What one undo knows as it goes: where things are now, and what it has put back under new ids. */
import * as Y from "yjs"
import type { ChangeRecord, Copy, Left, Path, Snap, UnitId, ValueChange } from "./change-types.js"
import type { Copied } from "./changes.js"
import { addCopy, append, idsIn, spanIds, unitKey, units, live, type Sequence, type Unit } from "./change-values.js"
import { blocksOf, type Blocks } from "./change-tree.js"
import { addedThings, finishingOf, thingFinder, type Added, type Finishing } from "./change-hanging.js"

export interface Found {
  seq: Sequence
  index: number
  value: unknown
  attributes: Record<string, unknown>
}

const idOfKey = (key: string): UnitId => key.split(":").map(Number) as UnitId

export function expand(copies: Copy[], into: Map<string, UnitId>): void {
  for (const [client, clock, toClient, toClock, length] of copies) {
    for (let i = 0; i < length; i++) into.set(unitKey([client, clock + i]), [toClient, toClock + i])
  }
}

/** What `id` is called now, by what each copy made of it. `each` is told every id on the way, the last too. */
export function followIn(copies: Map<string, UnitId>, id: UnitId, each?: (key: string) => void): UnitId {
  let current = id
  each?.(unitKey(id))
  // A stored record is data from outside this run: a loop in it must not hang the gateway.
  const seen = new Set<string>()
  for (let next = copies.get(unitKey(current)); next; next = copies.get(unitKey(current))) {
    if (seen.has(unitKey(next))) break
    seen.add(unitKey(current))
    current = next
    each?.(unitKey(current))
  }
  return current
}

export class UndoContext {
  readonly blocks: Blocks
  /** Ids this undo gave to content it put back, for later undos to follow. */
  readonly made: Copy[] = []
  /** What the change added inside blocks that were there, and of those the ones to take out at the end. */
  readonly things: Added[]
  readonly thingAt: (change: ValueChange) => Added | undefined
  readonly going = new Set<Added>()
  readonly finishing: Finishing
  /** The places of the texts that the change took others' words out of, once that has been asked. */
  wordsTaken?: Set<string>
  /** Blocks this undo put in place of others: old id, new id. */
  readonly swapped: [string, string][] = []
  /** By a block's former id, the one it has now: kinds changed since, or changed back by this undo. */
  readonly renames = new Map<string, string>()
  /**
   * Older content the change moved to new ids: by the new id, the old one. The copy goes only once the
   * original is back, so that text whose old home is gone is not lost.
   */
  readonly movedByChange = new Map<string, UnitId>()
  /**
   * Older content that this undo brings back from where it was first taken. A copy of it that the change also
   * took out must not bring it back a second time.
   */
  readonly restoring = new Set<string>()
  /**
   * What the change took out that is in the note again, by a restore or an undo: by the id it was taken out under, the
   * one it stands there as. It is not brought back.
   */
  readonly standing: Map<string, UnitId>
  /** Text that did not move in the end: what it is called now, and what it was called on the way. */
  readonly stayed: Set<string>
  readonly passed: Set<string>
  /** What the change itself typed: losing it is not losing anything that was there before. */
  readonly typed: Set<string>
  /** Everything the change itself removed, or replaced along with the text that held it. */
  readonly taken: Set<string>
  /**
   * What the change put in and did not move, one entry for each character: by what it is called before this undo
   * touches anything, every id it was put in under. Typed and then split off, it has two.
   */
  readonly own: ReadonlyMap<string, UnitId[]>
  /**
   * Every id one of those has ever had, through each copy and as this undo puts them back. Kept up rather than worked
   * out when asked: that would take the number of texts asked about times all the change typed.
   */
  readonly everOwn = new Set<string>()
  /** Ids of characters of the change's own that stay where they are, so that nothing brings them back elsewhere. */
  readonly kept = new Set<string>()
  private readonly unfinished = new Map<string, Left>()
  /** Blocks the change made. One that stays keeps the settings the change left it with. */
  readonly added: Set<string>
  /** By the id something had, the one this undo put it back under. */
  readonly back = new Map<string, UnitId>()
  private readonly copies = new Map<string, UnitId>()
  private copiesNow?: Map<string, Found>
  /**
   * For every unit the change copied: the copy as it was before the undo started, or null if somebody
   * has removed it since. Such a unit comes back only as its copy is now.
   */
  readonly copiedByChange = new Map<string, Found | null>()

  constructor(
    readonly doc: Y.Doc,
    readonly record: ChangeRecord,
    later: readonly ChangeRecord[],
    earlier: readonly Copied[] = [],
  ) {
    this.blocks = blocksOf(doc)
    this.things = addedThings(record)
    this.thingAt = thingFinder(this.things)
    this.finishing = finishingOf(record, this.things)
    this.stayed = new Set(spanIds(record.returned.ids).map(unitKey))
    this.passed = new Set(spanIds(record.returned.was).map(unitKey))
    this.added = new Set(record.steps.flatMap((step) => step.added.map((block) => block.id)))
    for (const change of [record, ...later]) {
      expand(change.copies, this.copies)
      // The write that made these states them too: this is for a caller whose `later` leaves it out.
      expand(change.carried ?? [], this.copies)
      for (const [old, fresh] of change.replaced) if (change !== record) this.renames.set(old, fresh)
    }
    this.taken = takenBy(record)
    this.rememberCopies(this.taken)
    this.rememberMoves(this.taken)
    this.standing = this.foundStanding([...earlier, ...later])
    const puts = record.steps.flatMap((step) => spanIds(step.puts))
    const own = puts.filter((id) => !this.movedByChange.has(unitKey(id)) && !this.stayed.has(unitKey(id)))
    this.typed = new Set(own.map(unitKey))
    this.own = this.byWhatTheyAreNow(own)
    for (const step of record.steps) {
      for (const { kind, runs } of step.cuts) this.willRestore(idsIn({ kind, runs }))
    }
  }

  private byWhatTheyAreNow(ids: UnitId[]): Map<string, UnitId[]> {
    const chars = new Map<string, UnitId[]>()
    for (const id of ids) {
      const now = unitKey(followIn(this.copies, id, (one) => this.everOwn.add(one)))
      const under = chars.get(now)
      if (under) under.push(id)
      else chars.set(now, [id])
    }
    return chars
  }

  /** Notes that part of the change in `block` stays undone. */
  leave(block: string, what: Left["what"]): void {
    const id = this.block(block)
    this.unfinished.set(JSON.stringify([id, what]), { block: id, what })
  }

  get left(): Left[] {
    return [...this.unfinished.values()]
  }

  /** The block that holds `type`. */
  blockOf(type: Y.AbstractType<unknown>): string {
    let current = type
    while (current._item && current._item.parent !== (this.blocks as unknown)) {
      current = current._item.parent as Y.AbstractType<unknown>
    }
    return current._item?.parentSub ?? ""
  }

  willRestore(ids: UnitId[]): void {
    for (const id of ids) {
      const key = unitKey(id)
      if (!this.movedByChange.has(key) && !this.passed.has(key) && !this.standing.has(key)) this.restoring.add(key)
    }
  }

  follow(id: UnitId): UnitId {
    return followIn(this.copies, id)
  }

  /** `from` is back as `to`. */
  restored = (from: UnitId, to: UnitId): void => {
    addCopy(this.made, from, to)
    this.back.set(unitKey(from), to)
    if (this.everOwn.has(unitKey(from))) this.everOwn.add(unitKey(to))
    // Putting back a copy puts back what it was a copy of.
    const original = this.movedByChange.get(unitKey(from))
    if (original) this.back.set(unitKey(original), to)
    this.copies.set(unitKey(from), to)
  }

  /**
   * The copies this undo made that are still there when it ends, each from what it was copied from to where it
   * ended up: this undo may copy something and then move the copy on. One it made and removed again must not
   * read, to a later undo, as a copy that somebody else has deleted.
   */
  lasting(): Copy[] {
    const made = this.made.flatMap(([client, clock, toClient, toClock, length]) =>
      Array.from({ length }, (_, i) => [[client, clock + i], [toClient, toClock + i]] as [UnitId, UnitId]),
    )
    const onward = new Map(made.map(([from, to]) => [unitKey(from), to]))
    const end = (id: UnitId): UnitId => {
      let current = id
      const seen = new Set<string>()
      for (let next = onward.get(unitKey(current)); next; next = onward.get(unitKey(current))) {
        if (seen.has(unitKey(next))) break
        seen.add(unitKey(current))
        current = next
      }
      return current
    }
    const pairs = made.map(([from, to]) => [from, end(to)] as const)
    const found = this.locate(pairs.map(([, to]) => to))
    const copies: Copy[] = []
    for (const [from, to] of pairs) if (found.has(unitKey(to))) addCopy(copies, from, to)
    return copies
  }

  block(id: string): string {
    const seen = new Set<string>()
    let current = id
    while (!this.blocks.has(current) && this.renames.has(current) && !seen.has(current)) {
      seen.add(current)
      current = this.renames.get(current) as string
    }
    return current
  }

  /** The item holding `id`, deleted or not, if the sequence it is in still belongs to a block. */
  item(id: UnitId): Y.Item | null {
    if (Y.getState(this.doc.store, id[0]) <= id[1]) return null
    const item: unknown = Y.getItem(this.doc.store, Y.createID(id[0], id[1]))
    return item instanceof Y.Item && this.attached(item.parent as Y.AbstractType<unknown>) ? item : null
  }

  private attached(type: Y.AbstractType<unknown>): boolean {
    let current = type
    while (current !== (this.blocks as unknown)) {
      const item = current._item
      if (!item || item.deleted) return false
      current = item.parent as Y.AbstractType<unknown>
    }
    return true
  }

  /** Where the units that can still be seen are now, by the id asked for. */
  locate(ids: UnitId[]): Map<string, Found> {
    const wanted = new Map<Sequence, Set<string>>()
    for (const id of ids) {
      const item = this.item(id)
      if (!item || item.deleted) continue
      const seq = item.parent as Sequence
      const set = wanted.get(seq) ?? new Set<string>()
      wanted.set(seq, set.add(unitKey(id)))
    }
    const found = new Map<string, Found>()
    for (const [seq, set] of wanted) collect(seq, set, found)
    return found
  }

  find(id: UnitId): Found | undefined {
    return this.locate([id]).get(unitKey(id))
  }

  /**
   * The copy of `id` as it is once formatting has gone back, or nothing if this undo has moved it on since.
   * All copies are found at the first asking: one search for each character would take a long text's length
   * squared.
   */
  copyOf(id: UnitId): Found | undefined {
    this.copiesNow ??= this.locate([...this.copiedByChange.keys()].map((key) => this.follow(idOfKey(key))))
    return this.copiesNow.get(unitKey(this.follow(id)))
  }

  /** What `path` names now. */
  resolve(path: Path): unknown {
    let node: unknown = this.blocks.get(this.block(path[0]))
    for (const step of path.slice(1)) {
      if (typeof step !== "string") node = this.find(this.follow(step))?.value
      else node = node instanceof Y.Map ? node.get(step) : undefined
    }
    return node
  }

  /**
   * A copy of what the change took out, which is in the note, and did not get there by way of the change's own copy:
   * that one is the words where the change put them. What was restored twice has two copies, neither made from the
   * other, so each is looked for from what it was first copied from.
   */
  private foundStanding(others: readonly Copied[]): Map<string, UnitId> {
    const links = copyLinks(this.record, others)
    const own = new Set(allCopies(this.record).flatMap(([, , client, clock, length]) =>
      Array.from({ length }, (_, i) => unitKey([client, clock + i]))))
    const firstOf = new Map(links.map(([from, to]) => [unitKey(to), from]))
    const onward = byWhatTheyWereCopiedFrom(links)
    const taken = [...this.taken].map((key): [string, UnitId[]] => {
      const family = reached(onward, followIn(firstOf, idOfKey(key)), own)
      return [key, family.filter((id) => unitKey(id) !== key)]
    })
    // All at once: a search for each character would take a long text's length squared.
    const there = this.locate(taken.flatMap(([, family]) => family))
    const standing = new Map<string, UnitId>()
    for (const [key, family] of taken) {
      const id = family.find((one) => there.has(unitKey(one)))
      if (id) standing.set(key, id)
    }
    return standing
  }

  private rememberMoves(taken: Set<string>): void {
    const putIn = new Set(this.record.steps.flatMap((step) => spanIds(step.puts).map(unitKey)))
    // By each copy of something the change took out, what it was made of.
    const sources = new Map<string, UnitId>()
    for (const [client, clock, toClient, toClock, length] of allCopies(this.record)) {
      for (let i = 0; i < length; i++) {
        const from: UnitId = [client, clock + i]
        const to = unitKey([toClient, toClock + i])
        if (!this.stayed.has(to) && taken.has(unitKey(from))) sources.set(to, from)
      }
    }
    // A copy of a copy is still the older text: split twice, or converted twice, in one change. It is followed back in
    // whatever order the copies are listed: one made afterwards (`carried`) can be what the change moved on.
    for (const [to, from] of sources) {
      const original = followIn(sources, from)
      if (!putIn.has(unitKey(original))) this.movedByChange.set(to, original)
    }
  }

  private rememberCopies(taken: Set<string>): void {
    const originals: UnitId[] = []
    for (const [client, clock, , , length] of allCopies(this.record)) {
      append(originals, spanIds([[client, clock, length]]))
    }
    const found = this.locate(originals.map((id) => this.follow(id)))
    for (const id of originals) {
      const copy = this.follow(id)
      // A copy the change removed again is not one that others deleted.
      if (!taken.has(unitKey(copy))) this.copiedByChange.set(unitKey(id), found.get(unitKey(copy)) ?? null)
    }
  }
}

/** Every copy of one unit that the change, and what was recorded before and after it, state. */
function copyLinks(record: ChangeRecord, others: readonly Copied[]): [UnitId, UnitId][] {
  const links: [UnitId, UnitId][] = []
  for (const copies of [allCopies(record), ...others.flatMap((one) => [one.copies, one.carried ?? []])]) {
    for (const [client, clock, toClient, toClock, length] of copies) {
      for (let i = 0; i < length; i++) links.push([[client, clock + i], [toClient, toClock + i]])
    }
  }
  return links
}

function byWhatTheyWereCopiedFrom(links: [UnitId, UnitId][]): Map<string, UnitId[]> {
  const onward = new Map<string, UnitId[]>()
  for (const [from, to] of links) {
    const made = onward.get(unitKey(from))
    if (made) made.push(to)
    else onward.set(unitKey(from), [to])
  }
  return onward
}

/** `first` and every copy of it, and of those, but for what is reached only through `stop`. */
function reached(onward: Map<string, UnitId[]>, first: UnitId, stop: ReadonlySet<string>): UnitId[] {
  const found = [first]
  const seen = new Set([unitKey(first)])
  // The list grows as it is gone through.
  for (let i = 0; i < found.length; i++) {
    for (const next of onward.get(unitKey(found[i])) ?? []) {
      const key = unitKey(next)
      if (seen.has(key) || stop.has(key)) continue
      seen.add(key)
      found.push(next)
    }
  }
  return found
}

/** The copies the change made, and those made since of what it took out unseen. */
const allCopies = ({ copies, carried }: ChangeRecord): Copy[] => (carried ? [...copies, ...carried] : copies)

/** Everything the change removed from a sequence, whether by itself or with its block. */
function takenBy(record: ChangeRecord): Set<string> {
  const taken = new Set<string>()
  const take = (snap: Snap): void => {
    for (const id of idsIn(snap)) taken.add(unitKey(id))
  }
  for (const step of record.steps) {
    for (const { kind, runs } of step.cuts) take({ kind, runs })
    for (const { snap } of step.removed) take(snap)
    // A copy that went with the text it was in was not deleted by somebody else.
    for (const { before } of step.values) if (before) take(before)
  }
  return taken
}

function collect(seq: Sequence, wanted: Set<string>, found: Map<string, Found>): void {
  let index = 0
  for (const unit of units(seq, live) as Generator<Unit>) {
    const key = unitKey([unit.client, unit.clock])
    if (wanted.has(key)) {
      found.set(key, { seq, index, value: unit.value, attributes: unit.attributes })
    }
    index++
  }
}
