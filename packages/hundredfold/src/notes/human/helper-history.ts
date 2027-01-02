/**
 * The history of one note as the helper has it: the recorders of the changes still being typed, and what late words read
 * of the changes that are over. It makes records and hands them to the gateway, which keeps them.
 */
import { deflateRawSync } from "node:zlib"
import * as Y from "yjs"
import { ChangeRecorder, type Stated } from "./change-record.js"
import { thingsOf } from "./change-things.js"
import type { Blocks } from "./change-tree.js"
import type { ChangeRecord } from "./change-types.js"
import type { Kept, Traced } from "./helper-protocol.js"
import type { Log, Recorder, Recording } from "./helper-note.js"
import type { Author, Recorded } from "./live-types.js"
import { blocksIn, effectOf, hasSteps, pack, partsOf, traceOf, unpack, UNRECORDED } from "./record-codec.js"

/** A version as it is kept, and as it comes back. */
export const compress = (state: Uint8Array): Uint8Array => deflateRawSync(state, { level: 1 })
export function uncompress(kept: Uint8Array, lengths?: readonly number[]): Uint8Array {
  const parts = partsOf(kept, lengths)
  return parts.length === 1 ? parts[0] : Y.mergeUpdates(parts)
}

export function keptOf(record: ChangeRecord, note: Blocks, blocks = blocksIn(record)): Kept {
  const { data, size } = pack(record)
  return {
    record: data, trace: pack(traceOf(record)).data, size, blocks, shown: hasSteps(record), effect: effectOf(record),
    things: thingsOf(record, blocks, note),
  }
}

/** Whether there is anything in the record worth keeping. */
const says = ({ steps, copies, gone, carried, moved, same }: ChangeRecord): boolean =>
  steps.length > 0 || copies.length > 0 || !!gone?.length || !!carried?.length || !!moved?.length || !!same?.length

/**
 * The record of one update, without what it altered as it was, which only the record of the whole change holds. Its blocks
 * are read before that is taken off.
 */
function small(record: ChangeRecord, note: Blocks): Kept | undefined {
  if (!says(record)) return undefined
  const blocks = blocksIn(record)
  delete record.before
  return keptOf(record, note, blocks)
}

/**
 * A recorder that remembers it has failed. Whatever catches the fault goes on, and the record would then be of part of
 * what was done, which is never kept.
 */
export class Watched implements Recorder {
  failed = false
  private readonly recorder: ChangeRecorder

  constructor(stated?: Stated) {
    this.recorder = new ChangeRecorder(stated)
  }

  private tried<T>(work: () => T): T {
    try {
      return work()
    } catch (error) {
      this.failed = true
      throw error
    }
  }

  add(...args: Parameters<ChangeRecorder["add"]>): void {
    this.tried(() => this.recorder.add(...args))
  }

  complete(completion: Parameters<ChangeRecorder["complete"]>[0]): void {
    this.tried(() => this.recorder.complete(completion))
  }

  lose(): void {
    this.failed = true
  }

  record(): ChangeRecord {
    return this.tried(() => this.recorder.record())
  }

  standing(): ChangeRecord {
    return this.tried(() => this.recorder.standing())
  }

  close(): ChangeRecord {
    return this.tried(() => this.recorder.close())
  }
}

interface Open {
  by: Author
  recorder: ChangeRecorder
}

/**
 * Records one update, both by itself and as part of the change it belongs to. A change's first update is the whole of it
 * so far, and is recorded once: a large one takes long enough as it is.
 */
class OfUpdate implements Recorder {
  /** Nothing for the first update of a change, whose own recorder then stands for both. */
  private readonly part?: ChangeRecorder
  private readonly change: ChangeRecorder
  failed = false
  /** Its record as it was before anything was written for late words, or found out about them. Unset if neither was. */
  plain?: ChangeRecord
  private keepPlain = false

  constructor(readonly of: Open, first: boolean) {
    this.change = of.recorder
    if (!first) this.part = new ChangeRecorder()
  }

  private get own(): ChangeRecorder {
    return this.part ?? this.change
  }

  lose(): void {
    this.failed = true
  }

  beforeLate(): void {
    this.keepPlain = true
  }

  private both(work: (recorder: ChangeRecorder) => void): void {
    try {
      // A copy, made only now that it is about to be altered: an open record shares the recorder's own lists.
      if (this.keepPlain) this.plain ??= this.own.record()
      work(this.change)
      if (this.part) work(this.part)
    } catch (error) {
      this.failed = true
      throw error
    }
  }

  add(...args: Parameters<ChangeRecorder["add"]>): void {
    this.both((recorder) => recorder.add(...args))
  }

  complete(completion: Parameters<ChangeRecorder["complete"]>[0]): void {
    this.both((recorder) => recorder.complete(completion))
  }

  /** The change as it stands, which is what late words are told of it. */
  record(): ChangeRecord {
    return this.change.record()
  }

  standing(): ChangeRecord {
    return this.change.standing()
  }

  /** This update is over, and the change may not be: its record, to be read at once. */
  close(): ChangeRecord {
    return this.part ? this.part.close() : this.change.standing()
  }
}

export class NoteHistory {
  private readonly open = new Map<string, Open>()
  private past?: Recorded[]

  /** `note` is the note's blocks as they now are, asked each time: its document can be replaced. */
  constructor(private readonly traces: Traced[], private readonly log: Log, private readonly note: () => Blocks) {}

  /** What late words read of the changes that are over. A trace this gateway cannot read is left out. */
  private over(): Recorded[] {
    this.past ??= this.traces.splice(0).flatMap(({ trace, by, restores }) => {
      const record = unpack(trace)
      return record ? [{ by, record, restores }] : []
    })
    return this.past
  }

  /** A change that is over, for late words to read from now on. */
  private remember({ trace }: Kept, by: Author | undefined, restores?: true): void {
    if (this.past) this.past.push({ by, restores, record: unpack(trace)! })
    else this.traces.push({ trace, by, restores })
  }

  /** Everything done to the note that is known, what is still being done too. */
  all(): Recorded[] {
    return [...this.over(), ...[...this.open.values()].map(({ by, recorder }) => ({ by, record: recorder.record() }))]
  }

  /** What an update of this author's, part of the change `id`, is recorded by. */
  recording(id: string, by: Author): Recording & { of: OfUpdate } {
    const held = this.open.get(id)
    const of = new OfUpdate(held ?? { by, recorder: new ChangeRecorder() }, !held)
    return {
      of,
      recorder: of,
      aside: (writer: Author, stated: Stated) => {
        const recorder = new Watched(stated)
        return { recorder, kept: () => this.written(recorder, writer) }
      },
      earlier: () => [
        ...this.over(),
        ...[...this.open].flatMap(([other, { by: theirs, recorder }]) =>
          other === id ? [] : [{ by: theirs, record: recorder.record() }]),
      ],
    }
  }

  /**
   * What the update left, once it is in. A change is held on to only once an update of it has left something: one that
   * was refused, waits or said nothing new leaves no recorder behind. A recorder that failed is not gone on with.
   */
  took(id: string, of: OfUpdate): { history?: Kept; plain?: Kept | null } {
    const held = this.open.get(id) === of.of
    if (!of.failed) {
      try {
        const history = small(of.close(), this.note())
        if (history) this.open.set(id, of.of)
        else if (!held) this.stop(of.of.recorder)
        return { history, plain: of.plain && (small(of.plain, this.note()) ?? null) }
      } catch (error) {
        this.log(`An update could not be recorded: ${String(error)}`)
      }
    }
    this.open.delete(id)
    this.stop(of.of.recorder)
    return { history: UNRECORDED }
  }

  /** Takes a recorder that is not to be gone on with off the document. */
  private stop(recorder: ChangeRecorder): void {
    try {
      recorder.close()
    } catch (error) {
      this.log(`A recorder could not be closed: ${String(error)}`)
    }
  }

  /** What a recorder of one write by code has of it, the write being in. */
  written(recorder: Watched, by: Author | undefined, restores?: true): Kept | undefined {
    if (recorder.failed) return UNRECORDED
    try {
      return this.made(recorder.close(), by, restores)
    } catch (error) {
      this.log(`A change could not be recorded: ${String(error)}`)
      return UNRECORDED
    }
  }

  /** A change code made, whole as it is written. */
  made(record: ChangeRecord, by: Author | undefined, restores?: true): Kept | undefined {
    if (!says(record)) return undefined
    const kept = keptOf(record, this.note())
    this.remember(kept, by, restores)
    return kept
  }

  /** These changes are over: the whole record of each that can be had. */
  close(ids: readonly string[]): [string, Kept][] {
    return ids.flatMap((id): [string, Kept][] => {
      const change = this.open.get(id)
      if (!change) return []
      this.open.delete(id)
      try {
        const kept = this.made(change.recorder.close(), change.by)
        return kept ? [[id, kept]] : []
      } catch (error) {
        this.log(`The record of a change could not be made: ${String(error)}`)
        return []
      }
    })
  }
}
