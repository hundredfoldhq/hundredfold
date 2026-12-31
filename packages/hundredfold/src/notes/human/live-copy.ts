/** A note's content written afresh, which is the way out for one that can take no more writers. */
import * as Y from "yjs"

/** Entries added to a list at a time: all at once, a very long one is more arguments than a call takes. */
const AT_ONCE = 10_000

/** A new shared type or the same plain value. Not `clone`, which adds a whole list at once. Types go only so deep. */
function again(value: unknown): unknown {
  if (value instanceof Y.Text) return value.clone()
  if (value instanceof Y.Map) return new Y.Map([...value].map(([key, inner]) => [key, again(inner)]))
  if (!(value instanceof Y.Array)) return value
  const list = new Y.Array<unknown>()
  const entries = value.toArray().map(again)
  for (let from = 0; from < entries.length; from += AT_ONCE) list.push(entries.slice(from, from + AT_ONCE))
  return list
}

/**
 * Writes what `from` holds now into `to`, an empty document, as new: none of what was deleted and none of the writers it
 * has had. Block and element ids stay, so that what refers to them still does.
 */
export function copyContent(from: Y.Doc, to: Y.Doc): void {
  const blocks = to.getMap<unknown>("blocks")
  to.transact(() => {
    for (const [id, block] of from.getMap("blocks")) blocks.set(id, again(block))
  })
}
