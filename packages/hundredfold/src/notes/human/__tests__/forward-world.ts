/**
 * A note world whose gateway takes a page's update as the live document does around `forwardLate`: it waits for what
 * it needs, is trimmed to what is new, is asked what it took out unseen, and its writes are made on a copy. It keeps
 * the records, as the history does.
 */
import * as Y from "yjs"
import { ChangeRecorder, type ChangeRecord } from "../changes.js"
import type { Stated } from "../change-record.js"
import type { Span } from "../change-types.js"
import { forwardLate } from "../forward.js"
import { fitOf } from "../live-check.js"
import { traceOf } from "../record-codec.js"
import type { Aftermath, Author, Recorded, Unplaced } from "../live-types.js"
import { deletesIn, takenOut, type Taken } from "../taken-out.js"
import { recording, type Person, type World } from "./note-world.js"

export interface Gateway {
  world: World
  history: Recorded[]
  unplaced: Unplaced[]
  /** Updates that need something the note does not have yet, with what to call once they are in. */
  waiting: { person: Person; update: Uint8Array; applied: () => void }[]
  writer: number
  /** A change still being made: the updates that arrive meanwhile are all of it, as one record. */
  open?: { recorder: ChangeRecorder; at?: number }
}

export const openGateway = (world: World): Gateway => ({ world, history: [], unplaced: [], waiting: [], writer: 9001 })

export const authorOf = (person: Person): Author => ({ person: person.name })

const stored = (record: ChangeRecord): ChangeRecord => JSON.parse(JSON.stringify(record)) as ChangeRecord

/** A change that reaches the gateway without the step for late words: code's, or a page's that was up to date. */
export function change(gateway: Gateway, person: Person, work: () => void): number {
  const record = stored(recording(gateway.world, person, work))
  gateway.history.push({ by: authorOf(person), record })
  return gateway.history.length - 1
}

const spansAdded = (tr: Y.Transaction): Span[] =>
  [...tr.afterState].flatMap(([client, end]): Span[] => {
    const start = tr.beforeState.get(client) ?? 0
    return end > start ? [[client, start, end - start]] : []
  })

/** A write made on a copy, as `partOf` the record of a change or with a record of its own. */
function commit(gateway: Gateway, by: Author, write: (copy: Y.Doc) => Stated, partOf?: ChangeRecorder): void {
  const doc = gateway.world.server
  const copy = new Y.Doc()
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc))
  copy.getMap("blocks")
  copy.clientID = gateway.writer
  const made: Uint8Array[] = []
  copy.on("update", (part: Uint8Array) => made.push(part))
  const stated = write(copy)
  if (!made.length) return
  const recorder = partOf ?? new ChangeRecorder(stated)
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === "forward") recorder.add(tr, partOf && { copied: stated.copies })
  }
  doc.on("afterTransaction", listen)
  Y.applyUpdate(doc, Y.mergeUpdates(made), "forward")
  doc.off("afterTransaction", listen)
  if (!partOf) gateway.history.push({ by, record: stored(recorder.close()) })
}

export interface Arrived {
  /** Where the update's own record is in the history, and those of the writes made for it. */
  own: number
  writes: number[]
  done?: Aftermath
}

/** One page update that needs nothing more. */
function admit(gateway: Gateway, person: Person, raw: Uint8Array): Arrived | undefined {
  const doc = gateway.world.server
  const by = authorOf(person)
  const update = Y.diffUpdate(raw, Y.encodeStateVector(doc))
  const recorder = gateway.open?.recorder ?? new ChangeRecorder()
  let taken: Taken = { late: [], unseen: new Set() }
  let added: Span[] = []
  let changed = false
  const listen = (tr: Y.Transaction) => {
    if (tr.origin !== person.name) return
    // As the live document has it: whether the document would tell of the transaction.
    changed ||= tr.deleteSet.clients.size > 0 || spansAdded(tr).length > 0
    taken = takenOut(tr, update)
    added = spansAdded(tr)
    recorder.add(tr, { oneAction: true, unseen: taken.unseen })
  }
  doc.on("afterTransaction", listen)
  Y.applyUpdate(doc, update, person.name)
  doc.off("afterTransaction", listen)
  if (!changed && !deletesIn(update).size) return undefined
  const own = gateway.open?.at ?? gateway.history.length
  if (gateway.open) gateway.open.at = own
  gateway.history[own] = { by, record: stored(recorder.record()) }
  // As the live document has it: of what is over, only the traces.
  const before = gateway.history.filter((_, i) => i !== own).map((one) => ({ ...one, record: traceOf(one.record) }))
  const records = () => [...before, { by, record: stored(recorder.record()) }]
  const oneAction = gateway.world.actions.has(raw)
  const done = forwardLate({ noteId: "note", doc, update, sent: raw, added, taken, by, oneAction, records })
  for (const { by: writer, write, own: theirs } of done?.writes ?? []) {
    commit(gateway, writer, write, theirs && recorder)
  }
  if (done?.complete) recorder.complete(done.complete(doc))
  gateway.history[own] = { by, record: stored(gateway.open ? recorder.record() : recorder.close()) }
  gateway.unplaced.push(...(done?.unplaced ?? []))
  return { own, writes: gateway.history.map((_, i) => i).slice(own + 1), done }
}

/** A page's update reaches the gateway. It, and whatever was waiting for it, is applied if it can be. */
export function arrive(gateway: Gateway, person: Person, update: Uint8Array, applied = () => {}): Arrived | undefined {
  if (fitOf(gateway.world.server, Y.decodeUpdate(update)) === "waits") {
    gateway.waiting.push({ person, update, applied })
    return undefined
  }
  const arrived = admit(gateway, person, update)
  applied()
  const next = gateway.waiting.findIndex((held) => fitOf(gateway.world.server, Y.decodeUpdate(held.update)) !== "waits")
  if (next >= 0) {
    const [held] = gateway.waiting.splice(next, 1)
    arrive(gateway, held.person, held.update, held.applied)
  }
  return arrived
}
