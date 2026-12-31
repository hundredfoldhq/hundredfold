/**
 * The changes of one note still being typed, one for each person typing, and when each is over (specs/025-notes-canvas:
 * plan.md P5): after 5 quiet minutes; after 30 minutes, at the next pause; and at once when its records are so large that
 * taking all of it back would be heavy. Whatever else ends one, the live note says so.
 */
import type { Kept } from "./helper-protocol.js"
import { newId, type HistoryWrite } from "./history-store.js"
import type { Author } from "./live-types.js"

const QUIET_MS = 5 * 60_000
const LONG_MS = 30 * 60_000
const PAUSE_MS = 3_000
/** Records of one change past this, unpacked, end it: about 30,000 keys, undone in a second or so of processor time. */
export const MAX_CHANGE_BYTES = 8 * 1024 * 1024

interface Open {
  id: string
  by: Author
  started: number
  bytes: number
  timer?: NodeJS.Timeout
}

const keyOf = (by: Author): string => JSON.stringify("person" in by ? [by.person] : [by.agent, by.sessionId])

export class OpenChanges {
  private readonly open = new Map<string, Open>()

  /** `over` is told of a change whose time has come. It ends it and says `forget`, or says `again`. */
  constructor(private readonly over: (id: string) => void) {}

  /** The change an update of this author's is part of: the open one, or the one it would begin. */
  idFor(by: Author): string {
    return this.open.get(keyOf(by))?.id ?? newId()
  }

  /** An accepted update left `kept` in the change `id`: answers with what to write of it. */
  took(by: Author, id: string, { blocks, shown, record, trace, size }: Kept): HistoryWrite {
    const key = keyOf(by)
    let change = this.open.get(key)
    if (change?.id !== id) {
      clearTimeout(change?.timer)
      change = { id, by, started: Date.now(), bytes: 0 }
      this.open.set(key, change)
    }
    change.bytes += size
    this.arm(change, change.bytes > MAX_CHANGE_BYTES ? 0 : Date.now() - change.started < LONG_MS ? QUIET_MS : PAUSE_MS)
    const startedAt = new Date(change.started).toISOString()
    return { change: { id, by, kind: "edit", startedAt }, blocks, shown, record, trace, size }
  }

  private arm(change: Open, after: number): void {
    clearTimeout(change.timer)
    change.timer = setTimeout(() => this.over(change.id), after)
    change.timer.unref()
  }

  /** Not yet: asked again after `after`. */
  again(id: string, after: number): void {
    for (const change of this.open.values()) if (change.id === id) this.arm(change, after)
  }

  /** The open changes, all of them or those of the authors picked. */
  ids(picked: (by: Author) => boolean = () => true): string[] {
    return [...this.open.values()].filter((change) => picked(change.by)).map((change) => change.id)
  }

  has(id: string): boolean {
    return this.ids().includes(id)
  }

  forget(ids: readonly string[]): void {
    for (const [key, change] of this.open) {
      if (!ids.includes(change.id)) continue
      clearTimeout(change.timer)
      this.open.delete(key)
    }
  }
}
