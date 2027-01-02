/**
 * How a change record is kept (specs/025-notes-canvas/data-model.md "History"): a number for its shape, then the deflated
 * bytes of the value, which keep `undefined`, `NaN`, the infinities and `-0` as an undo has to find them. And its trace:
 * the same record with every word and value taken out, which is all that words arriving late read of an old one.
 */
import { deserialize, serialize } from "node:v8"
import { deflateRawSync, inflateRawSync } from "node:zlib"
import type { ChangeRecord, Snap, Span, Step, ValueChange } from "./change-types.js"
import type { Kept } from "./helper-protocol.js"

/** What a change did, as bits: something put in, set or moved, and something taken away. */
export const PUT_IN = 1
export const TAKEN_OUT = 2

const putsIn = ({ puts, added, moves, marks, elements, values }: Step): boolean =>
  puts.length + added.length + moves.length + marks.length + elements.length > 0 || values.some(({ after }) => after !== undefined)

/** A value set to nothing is how a shape, a table's row and the like are taken away. */
const takesOut = ({ cuts, removed, values }: Step): boolean =>
  cuts.length + removed.length > 0 || values.some(({ before, after }) => before !== undefined && after === undefined)

/** Worked out where the record is made, and kept beside it, so that listing a history unpacks none. */
export const effectOf = ({ steps }: ChangeRecord): number =>
  (steps.some(putsIn) ? PUT_IN : 0) | (steps.some(takesOut) ? TAKEN_OUT : 0)

/** Goes up when a record changes shape in a way an earlier gateway cannot read. The first byte of everything packed. */
export const FORMAT = 1

export interface Packed {
  data: Uint8Array
  /** Bytes unpacked: what reading it costs goes by this. */
  size: number
}

export function pack(value: unknown): Packed {
  const bytes = serialize(value)
  const deflated = deflateRawSync(bytes, { level: 1 })
  const data = new Uint8Array(deflated.length + 1)
  data[0] = FORMAT
  data.set(deflated, 1)
  return { data, size: bytes.length }
}

/** Nothing for what this gateway cannot read, as what a newer one wrote. */
export function unpack<T = ChangeRecord>(data: Uint8Array): T | undefined {
  if (data[0] !== FORMAT) return undefined
  try {
    return deserialize(inflateRawSync(data.subarray(1))) as T
  } catch {
    return undefined
  }
}

/** What stands where a record could not be made. No packed record, of any shape, starts with 0. */
export const UNRECORDED: Kept = {
  // What was done is not known, so it is not said to have only taken out.
  record: Uint8Array.of(0), trace: Uint8Array.of(0), size: 0, blocks: [], shown: true, effect: PUT_IN,
}

export const isUnrecorded = ({ record }: Pick<Kept, "record">): boolean => record[0] === 0

/**
 * The updates a kept version is made of. `lengths` is set for one that holds several, as the stored bytes are; without
 * it the version is one update.
 */
export function partsOf(state: Uint8Array, lengths?: readonly number[]): Uint8Array[] {
  const bytes = inflateRawSync(state)
  if (!lengths) return [bytes]
  let from = 0
  return lengths.map((length) => bytes.subarray(from, from += length))
}

/** Every stretch of ids in what a snapshot holds, however deep. */
function idsOf(snap: Snap, taken: Span[]): void {
  if (snap.kind === "json") return
  if (snap.kind === "map") return snap.entries.forEach(([, value]) => idsOf(value, taken))
  for (const [client, clock, items] of snap.runs) {
    taken.push([client, clock, items.length])
    if (typeof items !== "string") items.forEach((item) => idsOf(item, taken))
  }
}

/** The ids of everything a step took out, replaced or removed. */
function takenBy({ cuts, removed, values }: Step, taken: Span[]): void {
  for (const { kind, runs } of cuts) idsOf({ kind, runs }, taken)
  for (const { snap } of removed) idsOf(snap, taken)
  for (const { before } of values) if (before) idsOf(before, taken)
}

/** Whether a value set is an element newly on the canvas. */
const drawn = ({ path, before }: ValueChange): boolean =>
  !before && path.length === 3 && path[1] === "prop:elements" && path[2] === "value"

/**
 * `record` with only what says who typed which ids, what was taken out, which elements were drawn, where copies went and
 * in what order gone texts stood. It is a record, read as one, whose taken text is all one letter.
 */
export function traceOf({ steps, copies, replaced, gone, carried, moved, same, forwarded, twins, stated }: ChangeRecord): ChangeRecord {
  const taken: Span[] = []
  for (const step of steps) takenBy(step, taken)
  const trace: Step = {
    oneAction: false,
    removed: [],
    added: [],
    moves: [],
    values: steps.flatMap((step) => step.values.filter(drawn).map(({ path, key }) => ({ path, key }))),
    cuts: taken.length
      ? [{ path: [""], kind: "text", runs: taken.map(([client, clock, length]) => [client, clock, "x".repeat(length)]) }]
      : [],
    puts: steps.flatMap((step) => step.puts),
    elements: [],
    marks: [],
  }
  return {
    version: 1, steps: [trace], copies, replaced, returned: { ids: [], was: [] },
    ...(gone && { gone }), ...(carried && { carried }), ...(moved && { moved }), ...(same && { same }), ...(forwarded && { forwarded }),
    ...(twins && { twins }),
    ...(stated && { stated }),
  }
}


/** The blocks a record says something of. */
export function blocksIn({ steps, before }: ChangeRecord): string[] {
  const ids = new Set(before?.blocks.map((block) => block.id))
  for (const { cuts, values, added, removed, moves } of steps) {
    for (const { path } of [...cuts, ...values]) ids.add(path[0])
    for (const { id } of [...added, ...removed, ...moves]) ids.add(id)
  }
  ids.delete("")
  return [...ids]
}

/** Whether the record holds something to show in the history and undo: not only what was found out about it since. */
export const hasSteps = ({ steps }: ChangeRecord): boolean => steps.length > 0
