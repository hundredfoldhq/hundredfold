/**
 * What a note's document, and one update to it, may be made of, by size and shape, so that everything taken is something
 * later work can do. Each bound is far past what the editor makes. Asked of an update before any of it is applied.
 */
import { isDeepStrictEqual } from "node:util"
import * as Y from "yjs"

/** A writer's id is 32 bits, and no writer's count of what it has written comes near this either. */
const MAX_NUMBER = 2 ** 32
/** Of a page's update, in bytes. */
export const MAX_UPDATE_BYTES = 4 * 1024 * 1024
/** Of pieces of lists in one update, each going on where the one before stopped. */
export const MAX_JOINED_PIECES = 5_000
/** Of structs in a page's update that say what they stand after or before. A paste of ten thousand blocks has ten thousand. */
export const MAX_PLACED = 20_000
/** A page writes as one, and may send back a few others that the gateway lost. */
export const MAX_NEW_WRITERS = 32
/** Of shared types in one another, and of the lists and objects in a plain value. The editor goes a handful deep. */
export const MAX_DEPTH = 64
/** Everybody who has ever written to the note: one for each time a page or the gateway loaded it and typed. */
export const MAX_WRITERS = 20_000
/** From here on it is said in the log. */
export const NEARLY_WORN = MAX_WRITERS * 0.75

export type Decoded = ReturnType<typeof Y.decodeUpdate>

/** The plain values an item holds, which are encoded and read by recursion. */
function plainValues({ content }: Y.Item): unknown[] {
  if (content instanceof Y.ContentAny || content instanceof Y.ContentJSON) return content.arr
  if (content instanceof Y.ContentEmbed) return [content.embed]
  return content instanceof Y.ContentFormat ? [content.value] : []
}

const holds = (value: unknown): value is object => !!value && typeof value === "object" && !ArrayBuffer.isView(value)

const valuesIn = (value: object): unknown[] => (Array.isArray(value) ? value : Object.values(value))

/** Walked with no recursion, of course. Only what can hold something is kept to be walked. */
function isShallow(item: Y.Item): boolean {
  const left: [object, number][] = plainValues(item).filter(holds).map((value) => [value, 1])
  while (left.length) {
    const [value, depth] = left.pop()!
    if (depth > MAX_DEPTH) return false
    for (const inner of valuesIn(value)) if (holds(inner)) left.push([inner, depth + 1])
  }
  return true
}

/** A map read from an update whose entry was named for its prototype is not the plain map it was sent as. */
const isOdd = (value: unknown): boolean =>
  typeof value === "bigint" || ArrayBuffer.isView(value) ||
  (holds(value) && !Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)

/** Formats and embeds are kept as JSON, so they have to be what JSON gives back. */
const isAltered = (value: unknown): boolean => !isDeepStrictEqual(value, JSON.parse(JSON.stringify(value)))

/**
 * What is written again, by a copy or by what takes a change back, has to come out as it was. A value in a map or a list
 * is written as what its kind says it is: a list has no `undefined`, and a map with a `constructor` of its own says it is
 * something else. An embed is a map, and no format is named for a prototype.
 */
function isUnwritable({ content, parentSub }: Y.Item): boolean {
  if (content instanceof Y.ContentEmbed) return !holds(content.embed) || isAltered(content.embed)
  if (content instanceof Y.ContentFormat) return content.key === "__proto__" || isAltered(content.value)
  if (!(content instanceof Y.ContentAny)) return false
  return content.arr.some((value) =>
    (value === undefined && parentSub === null) || (holds(value) && Object.hasOwn(value, "constructor")))
}

/**
 * Whether an item holds what the editor does not write and later work could not: bytes, a big integer, a map with a
 * prototype of its own, or what cannot be written again. `undefined`, which the editor does write as a map's value, and
 * the infinities, which a number typed into a database can be, are taken.
 */
export function holdsOddValues(item: Y.Item): boolean {
  if (item.content instanceof Y.ContentBinary || isUnwritable(item)) return true
  const left: unknown[][] = [plainValues(item)]
  while (left.length) {
    for (const value of left.pop()!) {
      if (isOdd(value)) return true
      if (holds(value)) left.push(valuesIn(value))
    }
  }
  return false
}

const isSmall = (id: unknown): boolean => !(id instanceof Y.ID) || (id.client <= MAX_NUMBER && id.clock <= MAX_NUMBER)

/** Every number that says who wrote what, wherever an update puts one, and how long each thing is. */
function isStruct(struct: Decoded["structs"][number]): boolean {
  const { id, length } = struct
  if (!isSmall(id) || length < 1 || id.clock + length > MAX_NUMBER) return false
  if (!(struct instanceof Y.Item)) return true
  return isSmall(struct.origin) && isSmall(struct.rightOrigin) && isSmall(struct.parent) && isShallow(struct)
}

function isBounded({ structs, ds }: Decoded): boolean {
  return structs.every(isStruct) && [...ds.clients].every(([client, ranges]) =>
    client <= MAX_NUMBER && ranges.every(({ clock, len }) => clock + len <= MAX_NUMBER))
}

/** The update's parts. Throws for what is not an update, and for one past the bounds. */
export function decodeBounded(update: Uint8Array): Decoded {
  const decoded = Y.decodeUpdate(update)
  if (!isBounded(decoded)) throw new Error("An update past what a note may be made of")
  return decoded
}

/**
 * Whether the item is a piece of a list that goes on from the one before: the same writer's next, standing right after
 * it. Pieces with anything written between them, as those of a paste, do not.
 */
const joins = ({ id, origin, content }: Y.Item): boolean =>
  origin?.client === id.client && origin.clock === id.clock - 1 &&
  (content instanceof Y.ContentAny || content instanceof Y.ContentJSON)

/** Whether the update brings more such pieces than one may. */
export function isPiecemeal({ structs }: Decoded): boolean {
  let pieces = 0
  return structs.some((struct) => struct instanceof Y.Item && joins(struct) && ++pieces > MAX_JOINED_PIECES)
}

/** Whether more structs are put beside others than one update may. */
export function isCrowded({ structs }: Decoded): boolean {
  let placed = 0
  return structs.some((struct) =>
    struct instanceof Y.Item && !!(struct.origin || struct.rightOrigin) && ++placed > MAX_PLACED)
}

/** How many writers the update would add to the document. */
export function newWriters(doc: Y.Doc, { structs }: Decoded): number {
  const fresh = new Set<number>()
  for (const { id } of structs) if (!doc.store.clients.has(id.client)) fresh.add(id.client)
  return fresh.size
}
