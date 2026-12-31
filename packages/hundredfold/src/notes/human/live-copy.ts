/** A note's content written afresh, which is the way out for one that can take no more writers. */
import type * as Y from "yjs"

/**
 * Writes what `from` holds now into `to`, an empty document, as new: none of what was deleted and none of the writers it
 * has had. Block and element ids stay, so that what refers to them still does.
 */
export function copyContent(from: Y.Doc, to: Y.Doc): void {
  const blocks = to.getMap<Y.Map<unknown>>("blocks")
  to.transact(() => {
    for (const [id, block] of from.getMap<Y.Map<unknown>>("blocks")) blocks.set(id, block.clone())
  })
}
