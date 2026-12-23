import { json } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import { readChange } from "./change-log.js";
import type { ChangeSource } from "./changes.js";
import { readInteger } from "./input.js";
import { runNotice } from "./privacy/calendar-replies.js";
import { mayReadChange, recentChanges } from "./recent-changes.js";
import { authorOf, invalid, missing, ownerFor, type CalendarRequest, type CalendarRoute } from "./request.js";
import { scheduleWriteFor } from "./schedule-access.js";
import { todoOfChange, undoChange } from "./undo-change.js";

/** The owner's "recent changes" and taking one back (FR-072, contracts/calendar-api.md). */

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const SOURCES: readonly ChangeSource[] = ["web", "tool", "api", "sync", "placer", "run"];

function readSince(raw: string | null): string | null {
  if (raw === null) return null;
  const at = Date.parse(raw);
  if (Number.isNaN(at)) throw invalid("since must be an ISO 8601 date and time");
  return new Date(at).toISOString();
}

function readSource(raw: string | null): ChangeSource | null {
  if (raw !== null && !SOURCES.includes(raw as ChangeSource)) throw invalid(`source must be one of ${SOURCES.join(", ")}`);
  return raw as ChangeSource | null;
}

function listChanges(r: CalendarRequest): void {
  const caller = r.deps.caller();
  const query = r.route.url.searchParams;
  const owner = caller && ownerFor(r, caller, query.get("owner") ?? undefined);
  if (!owner) return;
  const raw = query.get("limit");
  const limit = raw === null ? DEFAULT_LIMIT : readInteger(Number(raw), "limit", 1, MAX_LIMIT);
  const db = initDb();
  const heard = new Set<string>();
  const changes = recentChanges(db, r.deps.visibility(),
    { owner, limit, since: readSince(query.get("since")), source: readSource(query.get("source")) }, heard);
  json(r.res, { ...runNotice(db, heard), owner, changes });
}

function undo(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const db = initDb();
  const change = readChange(db, r.params.id!);
  // One about a Todo the caller may not read is answered as one that does not exist (FR-073).
  if (!change || !mayReadChange(db, r.deps.visibility(), change)) throw missing("change");
  if (!ownerFor(r, caller, change.owner)) return;
  const todoId = todoOfChange(change);
  if (todoId !== undefined && r.deps.refuseDetached(todoId)) return;
  const { item, fills } = undoChange(db, change, {
    author: authorOf(caller, change.owner), actor: caller.actor, placing: { config: r.deps.getConfig(), now: Date.now() },
    schedule: (version) => scheduleWriteFor(db, r.deps.getConfig(), caller, version),
  });
  // An undo mostly says where work goes, and the time it gives up is not filled again.
  if (fills) r.deps.repair().run(change.owner);
  else r.deps.repair().settle(change.owner);
  if (item) r.deps.announce(item);
  json(r.res, { undone: true, id: change.id, entity: change.entity, entityId: change.entityId });
}

export const CHANGE_ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar/changes", run: listChanges },
  { method: "POST", pattern: "/api/calendar/changes/:id/undo", run: undo },
];
