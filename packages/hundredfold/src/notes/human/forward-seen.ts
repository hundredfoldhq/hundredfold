/**
 * What the writer of a character had seen when they typed it, as far as the update and the note prove it: a Yjs writer
 * has always seen its own writes, and one that names something in what it wrote, or deletes it, has all that its author
 * wrote before that, which every document receives in order. No proof is not proof that they had not.
 */
import * as Y from "yjs"
import type { UnitId } from "./change-types.js"
import { decodedOnce, type Deletes } from "./taken-out.js"

/** Whether whoever typed `at` is known to have had `item` by then. */
export type Seen = (at: UnitId, item: UnitId) => boolean

/** By author, how far into their writes a writer had got, each time that grew: at which of the writer's clocks. */
type Reach = Map<number, { at: number; clock: number }[]>

/** What a struct names: what it was written after and before, and in. */
function named({ origin, rightOrigin, parent }: Y.Item): (Y.ID | null | undefined)[] {
  const inside = parent instanceof Y.ID ? parent : (parent as Y.AbstractType<unknown> | null)?._item?.id
  return [origin, rightOrigin, inside]
}

function reachOf(items: readonly Y.Item[]): Reach {
  const reach: Reach = new Map()
  for (const item of items) {
    for (const id of named(item)) {
      if (!id) continue
      const steps = reach.get(id.client)
      if (!steps) reach.set(id.client, [{ at: item.id.clock, clock: id.clock }])
      else if (id.clock > steps.at(-1)!.clock) steps.push({ at: item.id.clock, clock: id.clock })
    }
  }
  return reach
}

/**
 * `deletes` is what the update names as deleted, given only where it holds one thing a person did: an answer to a sync
 * names all that was ever deleted, and says nothing of when.
 */
export function seenBy(doc: Y.Doc, update: Uint8Array, deletes?: Deletes): Seen {
  const writers = new Map<number, Reach>()
  // What went into something removed is only in the update: the note has dropped what it named.
  const itemsOf = (writer: number): Y.Item[] =>
    [...(doc.store.clients.get(writer) ?? []), ...decodedOnce(update).structs.filter((one) => one.id.client === writer)]
      .filter((one): one is Y.Item => one instanceof Y.Item)
      .sort((a, b) => a.id.clock - b.id.clock)
  const reachedBy = ([writer, at]: UnitId, [author, clock]: UnitId): boolean => {
    let reach = writers.get(writer)
    if (!reach) writers.set(writer, (reach = reachOf(itemsOf(writer))))
    return !!reach.get(author)?.some((step) => step.at <= at && step.clock >= clock)
  }
  return (at, item) =>
    at[0] === item[0] ||
    !!deletes?.get(item[0])?.some(({ clock, len }) => clock + len > item[1]) ||
    reachedBy(at, item)
}
