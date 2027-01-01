/**
 * What a page's update took out that its sender had not seen, asked while the words are still there: from the
 * `afterTransaction` of that update, before Yjs drops what was deleted. `forward.ts` places what this finds.
 */
import * as Y from "yjs"
import type { Span, UnitId } from "./change-types.js"
import { append, unitKey } from "./change-values.js"
import { IdRanges } from "./id-ranges.js"

/** The formatting on a character, by name. */
export type Marks = Record<string, unknown>

/** One character, embed or format mark, as an update or a document holds it. */
export interface Unit {
  id: UnitId
  /** What it was typed after, and before. */
  origin: UnitId | null
  right: UnitId | null
  /** The id of the text it was put in, where the update says: an insert into an empty text names nothing else. */
  parent: UnitId | null
  char?: string
  embed?: object
  format?: [key: string, value: unknown]
  /** Its sender removed it again before it got here. */
  erased: boolean
  /** It was in the note, and the update took its text out. */
  taken?: boolean
  /** For one that was: what was on it. */
  marks?: Marks
}

/** A table's row or column, a canvas element or a block that the update removed. */
export type Gone =
  | { kind: "line"; block: string; axis: "rows" | "columns"; id: string }
  | { kind: "named"; id: string }

export interface Taken {
  /** The `Unit`s of the texts the update took out that its sender had not seen, in the order they stood. */
  late: unknown[]
  /** Everything it wrote beside or took out unseen: the record of the change is not to count it. */
  unseen: Set<string>
  /** Rows, columns, elements and blocks that went: what others may have hung on them is looked for. */
  removed?: Gone[]
  /** The words it took out, each embed by what it holds, and the marks. */
  words?: { id: UnitId; text: ArrayLike<string> }[]
  marks?: UnitId[]
  /** The blocks it brings, or brings back. */
  brought?: string[]
}

export type Deletes = Map<number, { clock: number; len: number }[]>

/** `update` decoded, once for all that reads it: a large one is not decoded for each question asked of it. */
const read = new WeakMap<Uint8Array, ReturnType<typeof Y.decodeUpdate>>()
export function decodedOnce(update: Uint8Array): ReturnType<typeof Y.decodeUpdate> {
  let decoded = read.get(update)
  if (!decoded) read.set(update, (decoded = Y.decodeUpdate(update)))
  return decoded
}

/** An update's list of deletions, each client's ranges in order and apart: a page's answer to a sync lists thousands. */
export function deletesIn(update: Uint8Array): Deletes {
  const listed = decodedOnce(update).ds.clients as Deletes
  const sorted: Deletes = new Map()
  for (const [client, ranges] of listed) {
    const apart: { clock: number; len: number }[] = []
    for (const { clock, len } of [...ranges].sort((a, b) => a.clock - b.clock)) {
      const last = apart.at(-1)
      if (last && clock <= last.clock + last.len) last.len = Math.max(last.len, clock + len - last.clock)
      else apart.push({ clock, len })
    }
    sorted.set(client, apart)
  }
  return sorted
}

/** The stretches of `spans` that the update names as deleted. */
export function namedAmong(update: Uint8Array, spans: readonly Span[]): Span[] {
  const named = new IdRanges()
  for (const [client, ranges] of deletesIn(update)) for (const { clock, len } of ranges) named.add([client, clock], len)
  return spans.flatMap(([client, clock, length]) =>
    named.within([client, clock], length).map(([from, to]): Span => [client, from, to - from]))
}

export function hasId(deletes: Deletes, [client, clock]: UnitId): boolean {
  const ranges = deletes.get(client)
  if (!ranges) return false
  // To the last range that starts no later than `clock`.
  let low = 0
  for (let high = ranges.length; low < high; ) {
    const middle = (low + high) >> 1
    if (ranges[middle].clock <= clock) low = middle + 1
    else high = middle
  }
  return !!low && clock < ranges[low - 1].clock + ranges[low - 1].len
}

const idOf = (id: Y.ID | null): UnitId | null => (id ? [id.client, id.clock] : null)

/** What a text can hold. A string never stands in a map, so these three say an item is in a text. */
export function inText(content: Y.Item["content"]): boolean {
  return content instanceof Y.ContentString || content instanceof Y.ContentEmbed || content instanceof Y.ContentFormat
}

function held(content: Y.Item["content"], at: number): Pick<Unit, "char" | "embed" | "format"> {
  if (content instanceof Y.ContentString) return { char: content.str[at] }
  if (content instanceof Y.ContentEmbed) return { embed: content.embed as object }
  if (content instanceof Y.ContentFormat) return { format: [content.key, content.value] }
  return {}
}

/** What an embed is compared by, which no character is equal to. */
export const embedSign = (embed: object): string => `embed ${JSON.stringify(embed)}`

/** What stands in a text at one place of an item, as it is compared, or nothing for a mark and for what has gone. */
export function charIn(content: Y.Item["content"], at: number): string | undefined {
  if (content instanceof Y.ContentString) return content.str[at]
  return content instanceof Y.ContentEmbed ? embedSign(content.embed as object) : undefined
}

/** The units of one item, from the `from`th on. */
export function unitsOfItem(item: Y.Item, from: number): Omit<Unit, "erased">[] {
  const { client, clock } = item.id
  const parent = item.parent instanceof Y.ID ? idOf(item.parent) : null
  return Array.from({ length: item.length - from }, (_, i) => {
    const at = from + i
    return {
      id: [client, clock + at] as UnitId,
      origin: at ? ([client, clock + at - 1] as UnitId) : idOf(item.origin),
      right: idOf(item.rightOrigin),
      parent,
      ...held(item.content, at),
    }
  })
}

/** The characters of a removed text that the update's own list of deletions does not name. */
function unseenIn(text: Y.Text, tr: Y.Transaction, named: Deletes, found: Set<string>): Unit[] {
  const late: Unit[] = []
  let marks: Marks = {}
  for (let item = text._start; item; item = item.right) {
    const { content } = item
    if (!inText(content) || !Y.isDeleted(tr.deleteSet, item.id)) continue
    if (content instanceof Y.ContentFormat) {
      const { [content.key]: _was, ...rest } = marks
      marks = content.value === null ? rest : { ...rest, [content.key]: content.value }
    }
    for (const unit of unitsOfItem(item, 0)) {
      if (hasId(named, unit.id)) continue
      found.add(unitKey(unit.id))
      late.push({ ...unit, origin: null, right: null, erased: false, taken: true, ...(!unit.format && { marks }) })
    }
  }
  return late
}

const LINE = /^prop:(rows|columns)\.([^.]+)\.(?:rowId|columnId)$/

/** What the removed map entry `item` was, if other things can hang on it. */
function goneThing(blocks: unknown, item: Y.Item): Gone | null {
  const key = item.parentSub
  if (key === null) return null
  const map = item.parent as Y.AbstractType<unknown>
  if (map === blocks) return { kind: "named", id: key }
  const at = map._item?.parentSub
  // The canvas keeps its elements one map down, under `value`.
  if (at === "value" && (map._item!.parent as Y.AbstractType<unknown>)._item?.parentSub === "prop:elements") {
    return { kind: "named", id: key }
  }
  const line = map._item?.parent === blocks && LINE.exec(key)
  return line ? { kind: "line", block: at!, axis: line[1] as "rows" | "columns", id: line[2] } : null
}

const freshIn = (tr: Y.Transaction, item: Y.Item): boolean => item.id.clock >= (tr.beforeState.get(item.id.client) ?? 0)

const covers = (item: Y.Item, id: Y.ID): boolean =>
  item.id.client === id.client && id.clock >= item.id.clock && id.clock < item.id.clock + item.length

/** The neighbour `item` was written beside, on one side. */
const writtenNextTo = (item: Y.Item, side: "left" | "right"): Y.ID | null =>
  side === "left" ? item.origin : item.rightOrigin

/**
 * What stands between the new `item` and the neighbour it was written beside, on one side. It goes no further than
 * another new item written beside the same one: from there on that one's own walk finds what there is.
 */
function between(tr: Y.Transaction, item: Y.Item, side: "left" | "right", found: Set<string>): void {
  const until = writtenNextTo(item, side)
  for (let one = item[side]; one && !(until && covers(one, until)); one = one[side]) {
    if (freshIn(tr, one)) {
      if (Y.compareIDs(writtenNextTo(one, side), until)) return
      continue
    }
    if (one.deleted) continue
    for (let i = 0; i < one.length; i++) found.add(unitKey([one.id.client, one.id.clock + i]))
  }
}

/** What stands between a new character and the neighbours it was written between, which its writer never saw. */
function writtenBeside(tr: Y.Transaction, found: Set<string>): void {
  for (const type of tr.changed.keys()) {
    if (!((type as unknown) instanceof Y.Text)) continue
    for (let item = (type as unknown as Y.Text)._start; item; item = item.right) {
      if (!freshIn(tr, item)) continue
      between(tr, item, "left", found)
      between(tr, item, "right", found)
    }
  }
}

/**
 * Call from the `afterTransaction` of a page's update, with its bytes. What a text lost that the update does not name
 * as deleted, its sender had not seen.
 */
export function takenOut(tr: Y.Transaction, update: Uint8Array): Taken {
  const named = deletesIn(update)
  const blocks = tr.doc.getMap("blocks") as unknown
  const late: Unit[] = []
  const taken: Required<Taken> = { late, unseen: new Set(), removed: [], words: [], marks: [], brought: [] }
  Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => {
    if (!(struct instanceof Y.Item)) return
    const id: UnitId = [struct.id.client, struct.id.clock]
    if (struct.content instanceof Y.ContentString) taken.words.push({ id, text: struct.content.str })
    if (struct.content instanceof Y.ContentEmbed) taken.words.push({ id, text: [embedSign(struct.content.embed)] })
    if (struct.content instanceof Y.ContentFormat) taken.marks.push(id)
    const thing = goneThing(blocks, struct)
    if (thing) taken.removed.push(thing)
    const type: unknown = struct.content instanceof Y.ContentType ? struct.content.type : null
    if (type instanceof Y.Text) append(late, unseenIn(type, tr, named, taken.unseen))
  })
  writtenBeside(tr, taken.unseen)
  for (const key of tr.changed.get(blocks as never) ?? []) {
    const item = key !== null && (blocks as Y.AbstractType<unknown>)._map.get(key)
    if (item && !item.deleted && freshIn(tr, item)) taken.brought.push(key!)
  }
  return taken
}
