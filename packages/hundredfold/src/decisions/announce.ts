import { initDb } from "../shared/db.js";
import { writeCard } from "./cards.js";
import type { DecisionRow } from "./types.js";
import { toWire } from "./wire.js";

/** Put a resolved decision's card into the asker's chat once its row is committed: the operator's view of it, at the row's version. */
export function announceResolvedDecision(row: DecisionRow): void {
  writeCard("patch", toWire(initDb(), row, { kind: "operator" }), row.version);
}
