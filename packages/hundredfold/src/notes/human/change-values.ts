/** Reading Yjs values with the ids in them, building them again, and comparing them. */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"
import type { Attributes, Copy, Run, Snap, Span, UnitId } from "./change-types.js"

export type Sequence = Y.Text | Y.Array<unknown>
export type Visible = (item: Y.Item) => boolean

export interface Unit {
  client: number
  clock: number
  value: unknown
  attributes: Attributes
}

export const live: Visible = (item) => !item.deleted

export const unitKey = (id: UnitId): string => `${id[0]}:${id[1]}`

export function createdBefore(item: Y.Item, tr: Y.Transaction): boolean {
  return item.id.clock < (tr.beforeState.get(item.id.client) ?? 0)
}

/**
 * The transactions that have written since `tr` did, as its observers may while it is closing. Yjs holds their
 * events back until `tr` has had all of its own.
 */
export function writtenSince(tr: Y.Transaction): Y.Transaction[] {
  const queued = tr.doc._transactionCleanups
  const at = queued.indexOf(tr)
  return at < 0 ? [] : queued.slice(at + 1)
}

/** Read off the ranges one by one: a transaction that is still open has not sorted them yet. */
const deletedIn = ({ deleteSet }: Y.Transaction, { id: { client, clock } }: Y.Item): boolean =>
  !!deleteSet.clients.get(client)?.some((range) => range.clock <= clock && clock < range.clock + range.len)

/** What could be seen before `tr`. Only right while `tr` is closing, before Yjs drops what it deleted. */
export function visibleBefore(tr: Y.Transaction): Visible {
  const since = writtenSince(tr)
  return (item) => {
    if (!createdBefore(item, tr)) return false
    return !item.deleted || Y.isDeleted(tr.deleteSet, item.id) || since.some((one) => deletedIn(one, item))
  }
}

/** What could be seen when `tr` had written and nobody since. Right as long as `visibleBefore` is. */
export function visibleAfter(tr: Y.Transaction): Visible {
  const since = writtenSince(tr)
  if (!since.length) return live
  return (item) => createdBefore(item, since[0]) && (!item.deleted || since.some((one) => deletedIn(one, item)))
}

/** A map entry's value, which is the last one its item holds. */
export const itemValue = (item: Y.Item): unknown => item.content.getContent()[item.length - 1]

/** The mark `key`, or null. Only one that is there: a mark's name can be that of something every object has. */
export const markOn = (attributes: Attributes, key: string): unknown =>
  (Object.hasOwn(attributes, key) ? attributes[key] : null) ?? null

/** `attributes` as Yjs is handed them: with no prototype, so that a mark's name only ever means the mark. */
export const bare = (attributes: Attributes): Attributes => Object.assign(Object.create(null) as Attributes, attributes)

/** `attributes` once `format` has had its say. */
export function formatted(attributes: Attributes, format: Y.ContentFormat): Attributes {
  // A computed key is the object's own whatever the mark is called; assigning `__proto__` would set the prototype.
  const next = { ...attributes, [format.key]: format.value }
  if (format.value === null) delete next[format.key]
  return next
}

export function* units(type: Sequence, visible: Visible): Generator<Unit> {
  let attributes: Attributes = {}
  for (let item = type._start; item; item = item.right) {
    if (!visible(item)) continue
    if (item.content instanceof Y.ContentFormat) attributes = formatted(attributes, item.content)
    if (!item.countable) continue
    const content = item.content.getContent()
    for (let i = 0; i < content.length; i++) {
      yield { client: item.id.client, clock: item.id.clock + i, value: content[i], attributes }
    }
  }
}

function extendsRun(run: Run, unit: Unit, asText: boolean): boolean {
  if (run[0] !== unit.client || run[1] + run[2].length !== unit.clock) return false
  if ((typeof run[2] === "string") !== asText) return false
  // Neighbours mostly share one object, and comparing two for every character of a long text adds up.
  if (run[3] === unit.attributes) return true
  return isDeepStrictEqual(run[3] ?? {}, unit.attributes)
}

export function runsOf(list: Iterable<Unit>, isText: boolean, visible: Visible): Run[] {
  const runs: Run[] = []
  for (const unit of list) {
    const asText = isText && typeof unit.value === "string"
    const items = asText ? (unit.value as string) : [snapshot(unit.value, visible)]
    const last = runs.at(-1)
    if (last && extendsRun(last, unit, asText)) {
      if (asText) last[2] = (last[2] as string) + (items as string)
      else append(last[2] as Snap[], items as Snap[])
    } else {
      const run: Run = [unit.client, unit.clock, items]
      if (Object.keys(unit.attributes).length) run[3] = unit.attributes
      runs.push(run)
    }
  }
  return runs
}

export function snapshot(value: unknown, visible: Visible): Snap {
  if (value instanceof Y.Text) return { kind: "text", runs: runsOf(units(value, visible), true, visible) }
  if (value instanceof Y.Array) return { kind: "list", runs: runsOf(units(value, visible), false, visible) }
  if (value instanceof Y.Map) return { kind: "map", entries: entriesOf(value, visible) }
  if (value instanceof Y.AbstractType || value instanceof Y.Doc || value instanceof Uint8Array) {
    throw new Error("A note document holds only maps, lists, text and JSON values")
  }
  return value === undefined ? { kind: "json" } : { kind: "json", value: structuredClone(value) }
}

/** The item that held `key` at the time `visible` describes. */
export function entry(map: Y.Map<unknown>, key: string, visible: Visible, tr?: Y.Transaction): Y.Item | null {
  let item = map._map.get(key) ?? null
  while (item && tr && !createdBefore(item, tr)) item = item.left
  return item && visible(item) ? item : null
}

function entriesOf(map: Y.Map<unknown>, visible: Visible): [string, Snap][] {
  const out: [string, Snap][] = []
  for (const key of map._map.keys()) {
    let item = map._map.get(key) ?? null
    while (item && !visible(item)) item = item.left
    // A key's older items are all deleted, so the first visible one from the newest is its value.
    if (item) out.push([key, snapshot(itemValue(item), visible)])
  }
  return out
}

export function unitsIn(snap: Snap): { id: UnitId; value: string | Snap; attributes: Attributes }[] {
  if (snap.kind !== "text" && snap.kind !== "list") return []
  return snap.runs.flatMap(([client, clock, items, attributes]) =>
    Array.from({ length: items.length }, (_, i) => ({
      id: [client, clock + i] as UnitId,
      value: items[i],
      attributes: attributes ?? {},
    })),
  )
}

/** Every unit id in `snap`, nested ones included. */
export function idsIn(snap: Snap): UnitId[] {
  if (snap.kind === "map") return snap.entries.flatMap(([, value]) => idsIn(value))
  return unitsIn(snap).flatMap((unit) =>
    typeof unit.value === "string" ? [unit.id] : [unit.id, ...idsIn(unit.value)],
  )
}

/** The characters of every text in `snap`, however deep. */
export function charsIn(snap: Snap): { id: UnitId; value: string }[] {
  if (snap.kind === "map") return snap.entries.flatMap(([, value]) => charsIn(value))
  return unitsIn(snap).flatMap(({ id, value }) => (typeof value === "string" ? [{ id, value }] : charsIn(value)))
}

/**
 * Every unit id of a block's own content. Its list of children is not content: where a child is listed is a
 * matter for the block tree, and an undo takes nothing out of it as typing.
 */
export function contentIds(snap: Snap): UnitId[] {
  if (snap.kind !== "map") return idsIn(snap)
  return snap.entries.flatMap(([key, value]) => (key === "sys:children" ? [] : idsIn(value)))
}

/** Like `push(...from)`, which runs out of stack on a long text. */
export function append<T>(into: T[], from: Iterable<T>): void {
  for (const one of from) into.push(one)
}

export function addSpan(spans: Span[], [client, clock]: UnitId, length = 1): void {
  const last = spans.at(-1)
  if (last && last[0] === client && last[1] + last[2] === clock) last[2] += length
  else spans.push([client, clock, length])
}

export function spanIds(spans: Span[]): UnitId[] {
  return spans.flatMap(([client, clock, length]) =>
    Array.from({ length }, (_, i) => [client, clock + i] as UnitId),
  )
}

/** `spans` without the ids that are keys of `ids`. */
export function without(spans: Span[], ids: Map<string, unknown>): Span[] {
  const left: Span[] = []
  for (const id of spanIds(spans)) if (!ids.has(unitKey(id))) addSpan(left, id)
  return left
}

export function addCopy(copies: Copy[], from: UnitId, to: UnitId): void {
  const last = copies.at(-1)
  if (last && follows(last, from, to)) last[4] += 1
  else copies.push([from[0], from[1], to[0], to[1], 1])
}

function follows([client, clock, toClient, toClock, length]: Copy, from: UnitId, to: UnitId): boolean {
  return client === from[0] && clock + length === from[1] && toClient === to[0] && toClock + length === to[1]
}

/** The content of `snap` without any ids, for comparing two values. */
export function plain(snap: Snap): unknown {
  if (snap.kind === "json") return snap.value
  if (snap.kind === "map") return Object.fromEntries(snap.entries.map(([key, value]) => [key, plain(value)]))
  return unitsIn(snap).map((unit) => [
    typeof unit.value === "string" ? unit.value : plain(unit.value),
    unit.attributes,
  ])
}

/** `snap` with every sequence in it emptied. */
function emptied(snap: Snap): Snap {
  if (snap.kind === "json") return snap
  if (snap.kind === "map") {
    return { kind: "map", entries: snap.entries.map(([key, value]) => [key, emptied(value)]) }
  }
  return { kind: snap.kind, runs: [] }
}

/** True when `value` holds nothing but what it was made with, once the text and entries it came with are gone. */
export function untouched(value: unknown, initial: Snap): boolean {
  const now = snapshot(value, live)
  return idsIn(now).length === 0 && isDeepStrictEqual(plain(now), plain(emptied(initial)))
}

/** `snap` with only the units `keep` answers for, with the value and formatting it gives. */
export function filtered(snap: Snap, keep: (id: UnitId, run: Run) => Run | null): Snap {
  if (snap.kind === "json") return snap
  if (snap.kind === "map") {
    return { kind: "map", entries: snap.entries.map(([key, value]) => [key, filtered(value, keep)]) }
  }
  const runs: Run[] = []
  for (const unit of unitsIn(snap)) {
    const items = typeof unit.value === "string" ? unit.value : [filtered(unit.value, keep)]
    const kept = keep(unit.id, [unit.id[0], unit.id[1], items, unit.attributes])
    if (kept) runs.push(kept)
  }
  return { kind: snap.kind, runs }
}

export function build(snap: Snap): unknown {
  if (snap.kind === "json") return structuredClone(snap.value)
  if (snap.kind === "map") {
    return new Y.Map(snap.entries.map(([key, value]) => [key, build(value)]))
  }
  if (snap.kind === "list") {
    const list = new Y.Array<unknown>()
    list.push(unitsIn(snap).map((unit) => build(unit.value as Snap)))
    return list
  }
  const text = new Y.Text()
  text.applyDelta(
    snap.runs.map(([, , items, attributes]) => ({
      insert: typeof items === "string" ? items : (build(items[0]) as object),
      attributes: attributes ?? {},
    })),
  )
  return text
}

/** Puts characters and embeds into `text` at `index`, each with exactly the formatting it says. */
export function insertText(text: Y.Text, index: number, items: { value: unknown; attributes: Attributes }[]): void {
  let at = index
  for (let i = 0; i < items.length; ) {
    const { value, attributes } = items[i]
    if (typeof value !== "string") {
      text.insertEmbed(at, build(value as Snap) as object, bare(attributes))
      at++
      i++
      continue
    }
    let chunk = ""
    while (i < items.length && typeof items[i].value === "string" && isDeepStrictEqual(items[i].attributes, attributes)) {
      chunk += items[i++].value as string
    }
    text.insert(at, chunk, bare(attributes))
    at += chunk.length
  }
}

/** Notes which new id stands for each old one, after `snap` was built as `made`. */
export function linkCopies(snap: Snap, made: unknown, link: (from: UnitId, to: UnitId) => void): void {
  if (snap.kind === "map") {
    for (const [key, value] of snap.entries) linkCopies(value, (made as Y.Map<unknown>).get(key), link)
    return
  }
  if (snap.kind === "json") return
  const fresh = [...units(made as Sequence, live)]
  unitsIn(snap).forEach((unit, i) => {
    link(unit.id, [fresh[i].client, fresh[i].clock])
    if (typeof unit.value !== "string") linkCopies(unit.value, fresh[i].value, link)
  })
}
