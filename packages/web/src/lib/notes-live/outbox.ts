/**
 * The updates a page keeps until the gateway says they are saved, oldest first, each with its mark, and the numbering of
 * what each connection has sent (`human-note-frames.ts`, "What is saved").
 */
export interface Kept {
  entry: number
  bytes: Uint8Array
  marked: boolean
}

export class Outbox {
  private kept: Kept[] = []
  private last = 0
  /** For each frame of this connection that carried an update, the entry it was, or the one before it. */
  private sent: number[] = []
  /** By frame number, what a step 2 took over: the gateway has it once that frame is confirmed. */
  private readonly carried = new Map<number, Uint8Array>()

  get size(): number {
    return this.kept.length
  }

  /** The number the next one kept will have. */
  get next(): number {
    return this.last + 1
  }

  add(bytes: Uint8Array, marked: boolean): Kept {
    const kept = { entry: ++this.last, bytes, marked }
    this.kept.push(kept)
    return kept
  }

  all(): readonly Kept[] {
    return this.kept
  }

  /** A new connection counts from 1 again. */
  reconnected(): void {
    this.sent = []
    this.carried.clear()
  }

  /** Notes that a frame went: a kept one, or one that carries nothing of its own, as a sync step 2. */
  counted(kept?: Kept, carries?: Uint8Array): void {
    this.sent.push(kept?.entry ?? this.sent.at(-1) ?? 0)
    if (carries) this.carried.set(this.sent.length, carries)
  }

  /** Drops what `saved { upTo }` covers, and answers with the last entry it covers, or 0, and what was dropped. */
  saved(upTo: number): { entry: number; updates: Uint8Array[] } {
    const entry = this.sent[Math.min(upTo, this.sent.length) - 1] ?? 0
    const updates = this.kept.filter((kept) => kept.entry <= entry).map(({ bytes }) => bytes)
    this.kept = this.kept.filter((kept) => kept.entry > entry)
    for (const [frame, update] of this.carried) {
      if (frame > upTo) continue
      updates.push(update)
      this.carried.delete(frame)
    }
    return { entry, updates }
  }

  clear(): void {
    this.kept = []
    this.sent = []
    this.carried.clear()
  }
}
