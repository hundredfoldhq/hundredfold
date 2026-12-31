import type { Database as DatabaseType } from "better-sqlite3";
import { endOfPreview } from "./coming.js";
import { boardsOfEnds, markHeard, type ReadsEnd } from "./readers.js";
import { orderWorld, type World } from "./states.js";
import { refOf, type EndRef } from "./view.js";

/**
 * How a reply about a calendar names an earlier end to one reader (contracts/http.md, "Reading"): by what it is, or not at all
 * to one who may not open it. A day to come that has no Todo yet is named by its repeat.
 */
export type TellEnd = (id: string) => EndRef | null;

export interface EndQuery {
  db: DatabaseType;
  now: number;
  reads: ReadsEnd;
  /** Set for a session, which is marked with the private boards whose titles it is told. */
  sessionId?: string;
}

export function endTeller({ db, now, reads, sessionId }: EndQuery): TellEnd {
  let world: World | undefined;
  return (id) => {
    const end = endOfPreview(id);
    if (!reads(end)) return null;
    const ref = refOf((world ??= orderWorld(db, now)), end);
    if (ref && sessionId) markHeard(db, sessionId, boardsOfEnds(db, [end]));
    return ref;
  };
}

/** "waiting for …", naming each earlier one the reader may open. */
export function waitingText(tell: TellEnd, waitsFor: readonly string[]): string {
  const names = waitsFor.map((id) => {
    const ref = tell(id);
    if (!ref) return "a Todo you can't open";
    return ref.type === "series" ? ref.title : `${ref.id} ${ref.title}`;
  });
  return `waiting for ${names.length > 0 ? [...new Set(names)].join(", ") : "another Todo"}`;
}
