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
