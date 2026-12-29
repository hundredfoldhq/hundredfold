import type { EntryRow } from "./entries.js";
import type { EntryKind } from "./types.js";

/**
 * How strong an entry is (plan M11): `strength_base × 2^(−days ÷ half-life)`, days since `strength_at`, the half-life
 * `H × min(1 + recalls, 8)` days. It is computed on read, so nothing is rewritten nightly. A clock that jumped back
 * reads as no time passed, never as more strength than the base.
 */
const HALF_LIFE_DAYS: Record<EntryKind, number> = { fact: 60, log: 14 };
const MAX_RECALL_FACTOR = 8;
const DAY_MS = 86_400_000;

/** Below this an unpinned entry is archived as faded. */
export const ARCHIVE_FLOOR = 0.05;

export function strengthAt(row: Pick<EntryRow, "kind" | "strength_base" | "strength_at" | "recall_count">, now: Date): number {
  const days = Math.max(0, (now.getTime() - Date.parse(row.strength_at)) / DAY_MS);
  return row.strength_base * 2 ** (-days / (HALF_LIFE_DAYS[row.kind] * Math.min(1 + row.recall_count, MAX_RECALL_FACTOR)));
}

/** {@link strengthAt} in SQL, over a row of `memory_entries`, with `@now` an ISO time. */
export const STRENGTH_SQL = `(strength_base * pow(2, -max(0, julianday(@now) - julianday(strength_at))
  / ((CASE kind WHEN 'log' THEN ${HALF_LIFE_DAYS.log} ELSE ${HALF_LIFE_DAYS.fact} END) * min(1 + recall_count, ${MAX_RECALL_FACTOR}))))`;
