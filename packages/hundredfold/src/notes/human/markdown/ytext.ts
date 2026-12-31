/**
 * Which character of a note is which. Yjs gives every UTF-16 unit of a text an id that stays with it however
 * much is typed round it, and a change is applied to those very characters.
 */
import type * as Y from "yjs"

/** Characters with consecutive ids: the client, the first clock and how many. */
export type IdRun = [client: number, clock: number, length: number]

interface Item {
  id: { client: number; clock: number }
  length: number
  deleted: boolean
  countable: boolean
  right: Item | null
}

/** The ids of a text's characters, in the order they stand. */
export function idRuns(text: Y.Text): IdRun[] {
  const runs: IdRun[] = []
  for (let item = (text as unknown as { _start: Item | null })._start; item; item = item.right) {
    if (item.deleted || !item.countable) continue
    const last = runs.at(-1)
    if (last && last[0] === item.id.client && last[1] + last[2] === item.id.clock) last[2] += item.length
    else runs.push([item.id.client, item.id.clock, item.length])
  }
  return runs
}

export const unitKeys = (runs: IdRun[]): string[] =>
  runs.flatMap(([client, clock, length]) => Array.from({ length }, (_, i) => `${client}:${clock + i}`))

/** One entry of a list of ids, or a run of entries taken out of it, by the id Yjs gave the first. */
export type Entry = { id: [client: number, clock: number] } & ({ value: string } | { gone: number })

/** A list in order, with where entries have been taken out of it. */
export function entries(list: Y.Array<string>): Entry[] {
  const found: Entry[] = []
  type Held = Item & { content: { getContent: () => string[] } }
  for (let item = (list as unknown as { _start: Held | null })._start; item; item = item.right as Held | null) {
    const { client, clock } = item.id
    if (item.deleted) found.push({ id: [client, clock], gone: item.length })
    else if (item.countable) found.push(...item.content.getContent().map((value, i): Entry => ({ id: [client, clock + i], value })))
  }
  return found
}
