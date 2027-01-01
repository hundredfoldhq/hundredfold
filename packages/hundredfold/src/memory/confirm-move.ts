/**
 * A move out of a private store shows the entry to the readers of where it goes, so it is asked for twice (contracts/
 * memory-api.md, "confirm_move"). They are named as far as the mover may be told of them, and the rest are counted.
 */
import { storeReaders } from "./access.js";
import { personName } from "./present.js";
import type { MemoryCall } from "./request.js";
import type { StoreId } from "./types.js";

export interface MoveReaders {
  readers: string[];
  /** Left out when there are none. */
  otherReaders?: number;
}

/** Who will be able to read any of these stores. */
export function moveReaders({ db, presenting }: MemoryCall, targets: readonly StoreId[]): MoveReaders {
  // Each store is asked once: this reads every account.
  const all = [...new Set([...new Set(targets)].flatMap((store) => storeReaders(db, store)))];
  const told = all.filter((identity) => presenting.viewer.toldAs(identity) === identity);
  const others = all.length - told.length;
  return { readers: told.map((identity) => personName(db, identity)).sort(), ...(others > 0 ? { otherReaders: others } : {}) };
}

/** The `409 confirm_move` body. `what` is what would move, as the sentence names it. */
export function confirmMoveBody(call: MemoryCall, targets: readonly StoreId[], what: { moving: string; them: string }) {
  return {
    error: `Moving ${what.moving} out of a private store lets everyone who reads the target store read it. Send confirm: true to move ${what.them}.`,
    code: "confirm_move",
    ...moveReaders(call, targets),
  };
}
