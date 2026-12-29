import { initDb } from "../shared/db.js";
import { writeCard } from "./cards.js";
import type { DecisionRow } from "./types.js";
import { toWire } from "./wire.js";

/** Put a decision's card, resolved or open again, into the asker's chat once its row is committed: the operator's view of it, at the row's version. */
export function announceDecision(row: DecisionRow): void {
  writeCard("patch", toWire(initDb(), row, { kind: "operator" }), row.version);
}
