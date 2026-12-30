import { json } from "../gateway/route-helpers.js";
import type { Database as DatabaseType } from "better-sqlite3";
import { initDb } from "../shared/db.js";
import { holdLiveSignalsUntilCommit } from "../work-items/live-events.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import type { CalendarCaller } from "./caller.js";
import { readChange } from "./change-log.js";
import type { CalendarChange, ChangeSource } from "./changes.js";
import { readInteger } from "./input.js";
import { closedByMark, ownClose } from "./mark-close.js";
import { runNotice } from "./privacy/calendar-replies.js";
import { mayReadChange, recentChanges } from "./recent-changes.js";
import { authorOf, CalendarError, invalid, missing, ownerFor, type CalendarRequest, type CalendarRoute } from "./request.js";
import { scheduleWriteFor } from "./schedule-access.js";
import { leadOf, todoOfChange, undoChange } from "./undo-change.js";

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
  const { item, fills, reopened } = takeBack(r, db, caller, change, todoId);
  // An undo mostly says where work goes, and the time it gives up is not filled again.
  if (fills) r.deps.repair().run(change.owner);
  else r.deps.repair().settle(change.owner);
  announceUndone(r, item, reopened);
  json(r.res, { undone: true, id: change.id, entity: change.entity, entityId: change.entityId });
}

/** Take the change back, opening its Todo again where it was the mark that closed it, as one: refused, both stay as they were. */
function takeBack(r: CalendarRequest, db: DatabaseType, caller: CalendarCaller, change: CalendarChange, todoId: string | undefined) {
  return holdLiveSignalsUntilCommit(() => db.transaction(() => {
    const reopened = reopenForUndo(r, caller, todoId, leadOf(db, change));
    const undone = undoChange(db, change, {
      author: authorOf(caller, change.owner), actor: caller.actor, placing: { config: r.deps.getConfig(), now: Date.now() },
      schedule: (version) => scheduleWriteFor(db, r.deps.getConfig(), caller, version, r.deps.visibility()),
    });
    return { ...undone, reopened };
  }).immediate());
}

/**
 * Open the Todo the change's mark closed, before the mark is taken back, so that its time has somewhere to go back to. What
 * else the close took off the calendar is put back by the repair that follows.
 */
function reopenForUndo(r: CalendarRequest, caller: CalendarCaller, todoId: string | undefined, change: CalendarChange): string | undefined {
  if (todoId === undefined || caller.kind !== "person") return undefined;
  const from = closedByMark(initDb(), todoId, change.id);
  if (from === undefined) return undefined;
  const kept = (r.deps.markClose ?? ownClose(caller.actor)).reopen(todoId, from);
  if (kept !== undefined) throw new CalendarError(409, "calendar_todo_closed", kept);
  return todoId;
}

/** Tell of the Todo the undo changed: its fields, or else its status alone. */
function announceUndone(r: CalendarRequest, item: WorkItem | undefined, reopened: string | undefined): void {
  const changed = item ?? (reopened === undefined ? undefined : getWorkItem(reopened));
  if (changed) r.deps.announce(changed);
}

export const CHANGE_ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar/changes", run: listChanges },
  { method: "POST", pattern: "/api/calendar/changes/:id/undo", run: undo },
];
