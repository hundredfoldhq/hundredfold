/**
 * Applies an update to a note with the splits it causes made first, from the middle outwards: where something in a piece
 * is deleted or something is put beside it. That keeps the time a long list takes in line with its length.
 */
import * as Y from "yjs"

type Decoded = ReturnType<typeof Y.decodeUpdate>
/** By writer, the clocks at which a piece is to begin. */
type Points = Map<number, number[]>

function add(points: Points, client: number, clock: number): void {
  const there = points.get(client)
  if (there) there.push(clock)
  else points.set(client, [clock])
}

/** Calls `visit` on the middle item, then on the middle of each half, and so on. */
function middleFirst<T>(items: T[], visit: (item: T) => void): void {
  const left: [number, number][] = [[0, items.length]]
  while (left.length) {
    const [from, to] = left.pop()!
    if (from >= to) continue
    const middle = (from + to) >> 1
    visit(items[middle])
    left.push([middle + 1, to], [from, middle])
  }
}

/** Splits what the document holds so that a piece begins at each point. */
export function splitAt(tr: Y.Transaction, points: Points): void {
  for (const [client, clocks] of points) {
    const state = Y.getState(tr.doc.store, client)
    const inside = [...new Set(clocks)].filter((clock) => clock > 0 && clock < state).sort((a, b) => a - b)
    middleFirst(inside, (clock) => void Y.getItemCleanStart(tr, Y.createID(client, clock)))
  }
}

/** Where the update's structs will be put: after one thing, before another. */
function linked(structs: Decoded["structs"]): Points {
  const points: Points = new Map()
  for (const struct of structs) {
    if (!(struct instanceof Y.Item)) continue
    if (struct.origin) add(points, struct.origin.client, struct.origin.clock + 1)
    if (struct.rightOrigin) add(points, struct.rightOrigin.client, struct.rightOrigin.clock)
  }
  return points
}

function deleted(ds: Decoded["ds"]): Points {
  const points: Points = new Map()
  for (const [client, ranges] of ds.clients) {
    for (const { clock, len } of ranges) {
      add(points, client, clock)
      add(points, client, clock + len)
    }
  }
  return points
}

const uint = (value: number): number[] =>
  value < 128 ? [value] : [(value % 128) + 128, ...uint(Math.floor(value / 128))]

/** The list of deletions that ends an update, as Yjs writes it. */
function encoded({ clients }: Decoded["ds"]): Uint8Array {
  const bytes = uint(clients.size)
  for (const [client, ranges] of clients) {
    bytes.push(...uint(client), ...uint(ranges.length))
    for (const { clock, len } of ranges) bytes.push(...uint(clock), ...uint(len))
  }
  return Uint8Array.from(bytes)
}

/**
 * As `Y.applyUpdate`, in one transaction: the structs, then, once what they add is there to be split, the deletions.
 * Throws for an update whose deletions are not written as Yjs writes them.
 */
export function applyUpdate(doc: Y.Doc, update: Uint8Array, { structs, ds }: Decoded = Y.decodeUpdate(update)): void {
  const deletions = encoded(ds)
  const cut = update.length - deletions.length
  if (Buffer.compare(update.subarray(cut), deletions) !== 0) throw new Error("Not an update as Yjs writes one")
  Y.transact(doc, (tr) => {
    splitAt(tr, linked(structs))
    Y.applyUpdate(doc, Buffer.concat([update.subarray(0, cut), Uint8Array.of(0)]))
    splitAt(tr, deleted(ds))
    Y.applyUpdate(doc, Buffer.concat([Uint8Array.of(0), deletions]))
  }, null, false)
}
