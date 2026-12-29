import type { SnapshotReport } from "./snapshot.js";
import type { Gap } from "./survey.js";

const MOST_NAMED = 20;

/** Enough names to act on. `--json` and the manifest have them all. */
export function listed(names: readonly string[]): string {
  const more = names.length > MOST_NAMED ? `, and ${names.length - MOST_NAMED} more` : "";
  return names.slice(0, MOST_NAMED).join(", ") + more;
}

export const listedGaps = (gaps: readonly Gap[]): string => listed(gaps.map(({ path, reason }) => `${path} (${reason})`));

/** What makes a snapshot incomplete, a line for each kind. */
export function gapLines({ couldNotSave, maybeDamaged }: Pick<SnapshotReport, "couldNotSave" | "maybeDamaged">): string[] {
  return [
    ...(couldNotSave ? [`could not be saved: ${listedGaps(couldNotSave)}`] : []),
    ...(maybeDamaged ? [`kept changing while being saved, so may be damaged in the snapshot: ${listed(maybeDamaged)}`] : []),
  ];
}
