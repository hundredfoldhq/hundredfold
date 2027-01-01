/**
 * Updates that need something the note does not have yet. They are kept here, in the gateway, as their bytes, each with
 * what it lacks, so that a helper that ends takes none of them with it.
 */
import * as Y from "yjs"
import type { Arrival, Author, Listener } from "./live-types.js"

/** Updates that wait for something are kept in memory alone, and only so many of one connection's. */
const MAX_WAITING = 256
const MAX_WAITING_BYTES = 4 * 1024 * 1024
/** One that lacks what more writers than this wrote is not held. */
const MAX_WAITED_FOR = 256

export interface Held {
  update: Uint8Array
  by: Author
  how: Arrival
  /** What it still lacks, as `[writer, how much of theirs]`. It is not looked at again until none is left. */
  lacks: [number, number][]
}

export class Waiting {
  private held: Held[] = []

  add({ update, by, how, lacks }: Held): void {
    const theirs = this.held.filter((one) => one.how.from === how.from)
    const size = theirs.reduce((sum, one) => sum + one.update.length, update.length)
    if (theirs.length >= MAX_WAITING || size > MAX_WAITING_BYTES || lacks.length > MAX_WAITED_FOR) return
    if (theirs.some((one) => Buffer.compare(one.update, update) === 0)) return
    this.held.push({ update, by, how, lacks })
  }

  forget(from: Listener | undefined): void {
    this.held = this.held.filter(({ how }) => how.from !== from)
  }

  clear(): void {
    this.held = []
  }

  /**
   * Takes out the first that now has what it needs. What has arrived stays, so what is met is struck off and not asked
   * again.
   */
  take(stateVector: Uint8Array): Held | undefined {
    if (!this.held.length) return undefined
    const states = Y.decodeStateVector(stateVector)
    const at = this.held.findIndex(({ lacks }) => {
      while (lacks.length && (states.get(lacks.at(-1)![0]) ?? 0) >= lacks.at(-1)![1]) lacks.pop()
      return !lacks.length
    })
    return at < 0 ? undefined : this.held.splice(at, 1)[0]
  }
}
