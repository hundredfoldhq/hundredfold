/**
 * The history of one note as the helper has it: the recorders of the changes still being typed, and what late words read
 * of the changes that are over. It makes records and hands them to the gateway, which keeps them.
 */
import { deflateRawSync, inflateRawSync } from "node:zlib"
import { ChangeRecorder, type Stated } from "./change-record.js"
import type { ChangeRecord } from "./change-types.js"
import type { Kept, Traced } from "./helper-protocol.js"
import type { Log, Recorder, Recording } from "./helper-note.js"
import type { Author, Recorded } from "./live-types.js"
import { blocksIn, hasSteps, pack, traceOf, unpack } from "./record-codec.js"

/** A version as it is kept, and as it comes back. */
export const compress = (state: Uint8Array): Uint8Array => deflateRawSync(state, { level: 1 })
export const uncompress = (kept: Uint8Array): Uint8Array => inflateRawSync(kept)

export function keptOf(record: ChangeRecord): Kept {
  const { data, size } = pack(record)
  return {
    record: data, trace: pack(traceOf(record)).data, size, blocks: blocksIn(record), shown: hasSteps(record),
  }
}

/** Whether there is anything in the record worth keeping. */
const says = ({ steps, copies, gone, carried }: ChangeRecord): boolean =>
  steps.length > 0 || copies.length > 0 || !!gone?.length || !!carried?.length

/**
 * The record of one update, without what it altered as it was, which only the record of the whole change holds. Its blocks
 * are read before that is taken off.
 */
function small(record: ChangeRecord): Kept | undefined {
  if (!says(record)) return undefined
  const blocks = blocksIn(record)
  delete record.before
  return { ...keptOf(record), blocks }
}

interface Open {
  by: Author
  recorder: ChangeRecorder
}

/** Records one update, both by itself and as part of the change it belongs to. */
class OfUpdate implements Recorder {
  private readonly part = new ChangeRecorder()
  failed = false
  /** Its record before anything found out about late words was added to it. */
  plain?: ChangeRecord

  constructor(private readonly change: ChangeRecorder) {}

  private both(work: (recorder: ChangeRecorder) => void): void {
    try {
      work(this.change)
      work(this.part)
    } catch (error) {
      this.failed = true
      throw error
    }
  }

  add(...args: Parameters<ChangeRecorder["add"]>): void {
    this.both((recorder) => recorder.add(...args))
  }

  complete(completion: Parameters<ChangeRecorder["complete"]>[0]): void {
    this.plain = this.part.record()
    this.both((recorder) => recorder.complete(completion))
  }

  /** The change as it stands, which is what late words are told of it. */
  record(): ChangeRecord {
    return this.change.record()
  }

  /** This update is over. The change may not be. */
  close(): ChangeRecord {
    return this.part.close()
  }
}

export class NoteHistory {
  private readonly open = new Map<string, Open>()
  private past?: Recorded[]

  constructor(private readonly traces: Traced[], private readonly log: Log) {}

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

  /** What an update of this author's, part of the change `id`, is recorded by. */
  recording(id: string, by: Author): Recording & { of: OfUpdate } {
    const change = this.open.get(id) ?? { by, recorder: new ChangeRecorder() }
    this.open.set(id, change)
    const of = new OfUpdate(change.recorder)
    return {
      of,
      recorder: of,
      aside: (writer: Author, stated: Stated) => {
        const recorder = new ChangeRecorder(stated)
        return { recorder, kept: () => this.asideKept(writer, recorder) }
      },
      earlier: () => [
        ...this.over(),
        ...[...this.open].flatMap(([other, { by: theirs, recorder }]) =>
          other === id ? [] : [{ by: theirs, record: recorder.record() }]),
      ],
    }
  }

  /** What the update left, once it is in. A recorder that failed is not gone on with. */
  took(id: string, of: OfUpdate): { history?: Kept | { failed: true }; plain?: Kept } {
    if (!of.failed) {
      try {
        const history = small(of.close())
        return { history, plain: of.plain && small(of.plain) }
      } catch (error) {
        this.log(`An update could not be recorded: ${String(error)}`)
      }
    }
    this.open.delete(id)
    return { history: { failed: true } }
  }

  /** The record of a write kept out of the history. */
  private asideKept(by: Author, recorder: ChangeRecorder): Kept | undefined {
    try {
      const record = recorder.close()
      if (!says(record)) return undefined
      const kept = keptOf(record)
      this.remember(kept, by)
      return kept
    } catch (error) {
      this.log(`A write of late words could not be recorded: ${String(error)}`)
      return undefined
    }
  }

  /** A change code made, whole as it is written. */
  made(record: ChangeRecord, by: Author | undefined, restores?: true): Kept | undefined {
    if (!says(record)) return undefined
    const kept = keptOf(record)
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
