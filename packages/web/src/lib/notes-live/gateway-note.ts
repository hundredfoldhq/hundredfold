/**
 * The note as the gateway is known to have it: what it has sent, and each of this page's updates once it says they are
 * saved. Nothing here is ever shown or sent.
 */
import * as Y from 'yjs'

type DeleteSet = ReturnType<typeof Y.decodeUpdate>['ds']

export class GatewayNote {
  private doc = new Y.Doc()
  /** By writer, how much the gateway said it had when this connection opened. */
  private there = new Map<number, number>()
  /** What it has taken out, as its step 2 and what followed said. */
  private taken: DeleteSet | undefined

  /** Its step 1. A new connection knows nothing of what it has beyond this page's confirmed updates until then. */
  has(stateVector?: Uint8Array): void {
    this.there = stateVector ? Y.decodeStateVector(stateVector) : new Map()
    this.taken = undefined
  }

  /** What it sends of the document: its step 2 first, and then each change. */
  sent(update: Uint8Array, step2: boolean): void {
    const { ds } = Y.decodeUpdate(update)
    if (step2) this.taken = ds
    else if (this.taken) this.taken = Y.mergeDeleteSets([this.taken, ds])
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
   * Whether a character that has had these ids is in the note. It commits what it accepted before it closes, so what it
   * had when this connection opened counts too, confirmed or not.
   */
  holds(ids: readonly string[]): boolean {
    return ids.some((id) => {
      const [client, clock] = id.split(':').map(Number) as [number, number]
      return this.stands(client, clock) || this.hadAtOpening(client, clock)
    })
  }

  private stands(client: number, clock: number): boolean {
    if (clock >= Y.getState(this.doc.store, client)) return false
    const item = Y.getItem(this.doc.store, Y.createID(client, clock))
    return item instanceof Y.Item && !item.deleted
  }

  /** Its step 1 is enough to say it has one: what it has taken out since its step 2 says, once that has come. */
  private hadAtOpening(client: number, clock: number): boolean {
    return clock < (this.there.get(client) ?? 0) && !(this.taken && Y.isDeleted(this.taken, Y.createID(client, clock)))
  }

  destroy(): void {
    this.doc.destroy()
    this.doc = new Y.Doc()
    this.has()
  }
}
