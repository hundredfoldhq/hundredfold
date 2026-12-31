/**
 * Where the module for words that arrive late asks a page's update what it took out that its sender had not seen,
 * before Yjs drops it. Until that module is here the answer is nothing.
 */
import type * as Y from "yjs"

export interface Taken {
  /** The characters themselves, for that module to place. Only it says what one is. */
  late: unknown[]
  /** Everything the update wrote beside or took out unseen: the record of the change is not to count it. */
  unseen: Set<string>
}

export const takenOut: (tr: Y.Transaction, update: Uint8Array) => Taken = () => ({ late: [], unseen: new Set() })
