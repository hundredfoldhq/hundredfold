/**
 * The note as the gateway is known to have it: what it has sent, and each of this page's updates once it says they are
 * saved. Nothing here is ever shown or sent.
 */
import * as Y from 'yjs'

export class GatewayNote {
  private doc = new Y.Doc()
  /** By writer, how much the gateway said it had when this connection opened. */
  private there = new Map<number, number>()

  /** Its step 1. A new connection knows nothing of what it has beyond this page's confirmed updates until then. */
  has(stateVector?: Uint8Array): void {
    this.there = stateVector ? Y.decodeStateVector(stateVector) : new Map()
  }

  /** What it sends of the document. */
  sent(update: Uint8Array): void {
    Y.applyUpdate(this.doc, update)
  }

  saved(updates: Uint8Array[]): void {
    for (const update of updates) Y.applyUpdate(this.doc, update)
  }

  /** What a block holds as a plain value, as far as is known. */
  plain(block: string, key: string): unknown {
    return this.doc.getMap<Y.Map<unknown>>('blocks').get(block)?.get(key)
  }

  /**
   * Whether it has ever had what has had these ids, which may since have been taken out. From then on the gateway
   * answers for it: it is in the note, was in it, or is told in `unplaced`. It commits what it accepted before it
   * closes, so what it had when this connection opened counts too, confirmed or not.
   */
  holds(ids: readonly string[]): boolean {
    return ids.some((id) => {
      const [client, clock] = id.split(':').map(Number) as [number, number]
      return clock < Math.max(Y.getState(this.doc.store, client), this.there.get(client) ?? 0)
    })
  }

  destroy(): void {
    this.doc.destroy()
    this.doc = new Y.Doc()
    this.has()
  }
}
