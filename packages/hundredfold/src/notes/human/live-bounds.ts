/**
 * What a note's document may be made of, by size and shape, so that nothing is taken that later work could not do: a
 * number too large to be encoded again, nesting that a fresh process has no stack for, or so many writers that every
 * change after them is slow. Asked of an update before any of it is applied.
 */
import * as Y from "yjs"

/** No writer's count of what it has written comes near this in a note of the size one may be. */
const MAX_CLOCK = 2 ** 32
/** Of shared types in one another, and of the lists and objects in a plain value. The editor goes a handful deep. */
export const MAX_DEPTH = 64
/** Everybody who has ever written to the note: one for each time a page or the gateway loaded it and typed. */
export const MAX_WRITERS = 20_000
/** From here on it is said in the log. */
export const NEARLY_WORN = MAX_WRITERS * 0.75

type Decoded = ReturnType<typeof Y.decodeUpdate>

/** The plain values an item holds, which are encoded and read by recursion. */
function plainValues({ content }: Y.Item): unknown[] {
  if (content instanceof Y.ContentAny || content instanceof Y.ContentJSON) return content.arr
  if (content instanceof Y.ContentEmbed) return [content.embed]
  return content instanceof Y.ContentFormat ? [content.value] : []
}

const holds = (value: unknown): value is object => !!value && typeof value === "object" && !ArrayBuffer.isView(value)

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
 * Whether an item holds bytes or a big integer. The editor writes neither, and a change's record could not keep them.
 * `undefined`, which it does write, and the infinities, which a number typed into a database can be, are taken.
 */
export function holdsOddValues(item: Y.Item): boolean {
  if (item.content instanceof Y.ContentBinary) return true
  for (const [value] of within(plainValues(item))) if (typeof value === "bigint" || ArrayBuffer.isView(value)) return true
  return false
}

function isBounded({ structs, ds }: Decoded): boolean {
  for (const struct of structs) {
    if (struct.id.clock + struct.length > MAX_CLOCK) return false
    if (struct instanceof Y.Item && !isShallow(struct)) return false
  }
  return [...ds.clients.values()].every((ranges) => ranges.every(({ clock, len }) => clock + len <= MAX_CLOCK))
}

const known = new WeakMap<Uint8Array, Decoded>()

/** The update's parts, read once. Throws for what is not an update, and for one past the bounds. */
export function decodeBounded(update: Uint8Array): Decoded {
  let decoded = known.get(update)
  if (decoded) return decoded
  decoded = Y.decodeUpdate(update)
  if (!isBounded(decoded)) throw new Error("An update past what a note may be made of")
  known.set(update, decoded)
  return decoded
}

/** Whether the update would give the document more writers than a note may have. */
export function crowds(doc: Y.Doc, update: Uint8Array): boolean {
  const fresh = new Set<number>()
  for (const { id } of decodeBounded(update).structs) if (!doc.store.clients.has(id.client)) fresh.add(id.client)
  return fresh.size > 0 && doc.store.clients.size + fresh.size > MAX_WRITERS
}
