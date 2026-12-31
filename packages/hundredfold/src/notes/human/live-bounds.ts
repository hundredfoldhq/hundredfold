/**
 * What a note's document, and one update to it, may be made of, by size and shape, so that everything taken is something
 * later work can do. Each bound is far past what the editor makes. Asked of an update before any of it is applied.
 */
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

/** A map read from an update whose entry was named for its prototype is not the plain map it was sent as. */
const isOdd = (value: unknown): boolean =>
  typeof value === "bigint" || ArrayBuffer.isView(value) ||
  (holds(value) && !Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype)

/** Each value in these and inside them, with how deep it lies. Walked with no recursion, of course. */
function* within(values: unknown[]): Generator<[unknown, number]> {
  const left: [unknown, number][] = values.map((value) => [value, 1])
  while (left.length) {
    const [value, depth] = left.pop()!
    yield [value, depth]
    if (holds(value)) for (const inner of Object.values(value)) left.push([inner, depth + 1])
  }
}

function isShallow(item: Y.Item): boolean {
  for (const [value, depth] of within(plainValues(item))) if (depth > MAX_DEPTH && holds(value)) return false
  return true
}

/**
 * Whether an item holds bytes, a big integer or a map with a prototype of its own. The editor writes none of them, and
 * a change's record could not keep them.
 * `undefined`, which it does write, and the infinities, which a number typed into a database can be, are taken.
 */
export function holdsOddValues(item: Y.Item): boolean {
  if (item.content instanceof Y.ContentBinary) return true
  for (const [value] of within(plainValues(item))) if (isOdd(value)) return true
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
