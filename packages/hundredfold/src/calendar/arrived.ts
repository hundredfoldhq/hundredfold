import type { Database as DatabaseType } from "better-sqlite3";
import { CHANGE_SELECT } from "./change-log.js";
import { parseChange, type CalendarChange, type ChangeEntity } from "./changes.js";
import { listEvents } from "./google/events-store.js";
import { externalId } from "./google/shape.js";
import type { WorkBlock } from "./placement-store.js";
import type { Commitment } from "./placer/free.js";

/**
 * What has come onto a calendar, or moved on it, since a point in its log. People may lay blocks over each other, over a meeting and
 * over time off, so what already overlapped then has taken nobody's time since.
 */

/** Where in the log something ended, and when. */
export interface Since { row: number; at: string }

export interface Arrived {
  block(block: Pick<WorkBlock, "id">): boolean;
  commitment(time: Pick<Commitment, "kind" | "id">): boolean;
}

/** What says which time a thing holds. A new title or note is not a new time. */
const HOLDS: Partial<Record<ChangeEntity, readonly string[]>> = {
  block: ["start", "end"], busy: ["start", "end", "allDay", "repeat"], override: ["ranges"], event: ["ignored"],
};

type Image = CalendarChange["before"];

/** Each thing changed since, as it was then and as it is now. */
function changedSince(db: DatabaseType, owner: string, { row }: Since): Map<string, { then: Image; now: Image }> {
  const changed = new Map<string, { then: Image; now: Image }>();
  for (const one of db.prepare(`${CHANGE_SELECT} WHERE owner = ? AND rowid > ? ORDER BY rowid`).iterate(owner, row)) {
    const { entity, entityId, before, after } = parseChange(one);
    const key = `${entity} ${entityId}`;
    changed.set(key, { then: changed.has(key) ? changed.get(key)!.then : before, now: after });
  }
  return changed;
}

export function arrivedSince(db: DatabaseType, owner: string, since: Since): Arrived {
  const changed = changedSince(db, owner, since);
  const holdsNewTime = (entity: ChangeEntity, id: string): boolean => {
    const change = changed.get(`${entity} ${id}`);
    if (!change) return false;
    const { then, now } = change;
    return !then || !now || HOLDS[entity]!.some((field) => JSON.stringify(then[field] ?? null) !== JSON.stringify(now[field] ?? null));
  };
  // A sync writes no change of its own: Google says when the event was last changed there.
  const synced = new Set(listEvents(db, owner).filter(({ updated }) => Date.parse(updated) > Date.parse(since.at))
    .map(({ calendarId, eventId }) => externalId(calendarId, eventId)));
  return {
    block: ({ id }) => holdsNewTime("block", id),
    commitment: ({ kind, id }) => {
      if (kind === "busy") return holdsNewTime("busy", id);
      if (kind === "override") return holdsNewTime("override", `${owner}/${id}`);
      return synced.has(id) || holdsNewTime("event", `${owner}:${id}`);
    },
  };
}
