/**
 * What a connection has sent that carries an update, numbered from 1 as the page numbers it too, and how far all of it is
 * committed (`human-note-frames.ts`, "What is saved"). The live note numbers what it accepts by its own count, `seq`.
 */
export interface Receipt {
  readonly number: number
  /** The note's own number for it, once it has been applied. One that waits has none, and holds back what follows. */
  seq?: number
}

export class Receipts {
  private readonly open: Receipt[] = []
  private count = 0
  /** The note's number that the database has everything up to. */
  private committed = -1

  /** For the next frame, as it arrives. */
  add(): Receipt {
    const receipt = { number: ++this.count }
    this.open.push(receipt)
    return receipt
  }

  /** The note says it has committed everything up to `seq`. */
  savedThrough(seq: number): void {
    this.committed = Math.max(this.committed, seq)
  }

  /** The number to tell the page, if more can be said to be saved than was last asked. */
  upTo(): number | undefined {
    let upTo: number | undefined
    while (this.open[0]?.seq !== undefined && this.open[0].seq <= this.committed) upTo = this.open.shift()!.number
    return upTo
  }
}
