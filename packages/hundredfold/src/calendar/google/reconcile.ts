import { commitChangeSet } from "../changes.js";
import { deleteBlock, insertBlock, readBlock, updateBlock, type WorkBlock } from "../placement-store.js";
import { DAY_MS, MINUTE_MS } from "../time.js";
import type { GoogleEvent, GoogleLiveEvent } from "./client.js";
import {
  applyTodoTime, applyTodoTitle, flagTodo, GOOGLE_ACTOR, recordConflict, todoChangedAt, type SyncContext, type TimeSpan,
} from "./context.js";
import { deleteSyncRow, ownRowByEvent, saveSyncRow, type SyncRow } from "./events-store.js";
import { MARKER } from "./push.js";
import { merged, onGrid, sameTime, sameTitle, shapeOf, type EventShape } from "./shape.js";
import { wantedEvents, wantedKey, type OwnKind, type Wanted } from "./wanted.js";

/**
 * What the user did in Google to Hundredfold's own events (FR-064): a work block moved is pinned where it went and
 * one removed is placed elsewhere; a fixed time's event moves or renames its Todo, and removed clears it. When
 * Hundredfold changed the same thing too, the later change stands and the other is kept in the Todo's history.
 */

const GOOGLE = { actor: GOOGLE_ACTOR, source: "sync" as const };
const MOVED = "Moved in Google Calendar";
const REMOVED = "Removed in Google Calendar";

/** Which of an event's changes reach Hundredfold: a block's time, a fixed time's title and time, a deadline's none. */
const FOLLOWS: Readonly<Record<OwnKind, { title: boolean; time: boolean }>> = {
  block: { title: false, time: true },
  fixed: { title: true, time: true },
  deadline: { title: false, time: false },
};

const wantedNow = (context: SyncContext, row: SyncRow): Wanted | undefined =>
  wantedEvents({ db: context.db, owner: context.owner, now: context.now, hideTitles: context.hideTitles })
    .get(wantedKey(row.kind, row.ref));

/** A work block is at most a day, on the 5-minute grid. */
function blockSpan(shape: EventShape): TimeSpan {
  const span = onGrid(shape.start, shape.end);
  const latest = Date.parse(span.start) + DAY_MS;
  return Date.parse(span.end) > latest ? { start: span.start, end: new Date(latest).toISOString() } : span;
}

function moveBlock(context: SyncContext, block: WorkBlock, shape: EventShape): void {
  const { start, end } = blockSpan(shape);
  const doneMin = Math.min(block.doneMin, (Date.parse(end) - Date.parse(start)) / MINUTE_MS);
  commitChangeSet(context.db, context.owner, GOOGLE, (set) =>
    updateBlock(context.db, set, block, { ...block, start, end, doneMin, source: "google", pinned: true, reason: MOVED, runId: null }));
}

function apply(context: SyncContext, row: SyncRow, incoming: EventShape, take: { title: boolean; time: boolean }): void {
  if (row.kind === "block") {
    const block = readBlock(context.db, row.ref);
    if (block && take.time) moveBlock(context, block, incoming);
    return;
  }
  if (take.title) applyTodoTitle(context, row.ref, incoming.title);
  if (take.time) applyTodoTime(context, row.ref, onGrid(incoming.start, incoming.end), MOVED);
}

/** When Hundredfold's side of this event last changed. */
function changedAt(context: SyncContext, row: SyncRow): number {
  if (row.kind !== "block") return todoChangedAt(context.db, row.ref);
  const at = context.db.prepare("SELECT updated_at FROM calendar_work_blocks WHERE id = ?").pluck().get(row.ref) as string | undefined;
  return at ? Date.parse(at) : 0;
}

/** Google's losing change goes on the calendar's record too, so it can be taken after all. */
function keepGoogleSide(context: SyncContext, row: SyncRow, field: "title" | "time", lost: object, kept: object): void {
  const entity = row.kind === "block" ? "block" : "todo_schedule";
  commitChangeSet(context.db, context.owner, GOOGLE, (set) =>
    set.record(entity, row.ref, lost, kept, `Changed here after Google: the ${field} was kept`));
}

const valueOf = (shape: EventShape, field: "title" | "time"): unknown =>
  (field === "title" ? { title: shape.title } : { start: shape.start, end: shape.end });

interface Edit {
  row: SyncRow;
  incoming: EventShape;
  want: Wanted;
  ours: { title: boolean; time: boolean };
  theirs: { title: boolean; time: boolean };
  oursLater: boolean;
}

function noteConflicts(context: SyncContext, { row, incoming, want, ours, theirs, oursLater }: Edit): void {
  for (const field of ["title", "time"] as const) {
    if (!ours[field] || !theirs[field] || !FOLLOWS[row.kind as OwnKind][field]) continue;
    const google = valueOf(incoming, field);
    const hundredfold = valueOf(want.shape, field);
    recordConflict(context, want.todoId, { field, kept: oursLater ? "hundredfold" : "google", google, hundredfold });
    if (oursLater) keepGoogleSide(context, row, field, google as object, hundredfold as object);
  }
}

/** The fields of Google's edit that are applied here: those this kind follows, unless ours is the later change. */
function taken({ row, incoming, ours, theirs, oursLater }: Edit): { title: boolean; time: boolean } {
  const follows = FOLLOWS[row.kind as OwnKind];
  const wins = (field: "title" | "time") => theirs[field] && follows[field] && !(ours[field] && oursLater);
  // An event made all-day says nothing about when the work is.
  return { title: wins("title"), time: wins("time") && !incoming.allDay };
}

function edited(context: SyncContext, row: SyncRow, event: GoogleLiveEvent): void {
  const incoming = shapeOf(event);
  const theirs = { title: !sameTitle(incoming, row.seen), time: !sameTime(incoming, row.seen) };
  const want = theirs.title || theirs.time ? wantedNow(context, row) : undefined;
  // Nothing new from Google, or nothing wanted any more: writing settles both.
  if (!want) return;
  const ours = { title: !sameTitle(want.shape, row.wanted), time: !sameTime(want.shape, row.wanted) };
  const edit = { row, incoming, want, ours, theirs, oursLater: changedAt(context, row) > Date.parse(event.updated) };
  const take = taken(edit);
  noteConflicts(context, edit);
  apply(context, row, incoming, take);
  const after = wantedNow(context, row)?.shape ?? want.shape;
  context.ifStillConnected((db) => saveSyncRow(db, { ...row, wanted: merged(row.wanted, after, take), seen: incoming }));
}

/** A block's event brought back in Google after it was removed there: the block comes back where it now is. */
function revived(context: SyncContext, row: SyncRow, event: GoogleLiveEvent): void {
  const incoming = shapeOf(event);
  if (row.kind !== "block" || incoming.allDay || !row.todoId) {
    context.ifStillConnected((db) => saveSyncRow(db, { ...row, dismissed: false, seen: incoming }));
    return;
  }
  const todoId = row.todoId;
  const block = commitChangeSet(context.db, context.owner, GOOGLE, (set) => insertBlock(context.db, set, {
    todoId, ...blockSpan(incoming), source: "google", pinned: true, doneMin: 0, runId: null, reason: MOVED,
  }));
  context.ifStillConnected((db) => {
    deleteSyncRow(db, row);
    const shape = { ...incoming, title: row.wanted.title, start: block.start, end: block.end };
    saveSyncRow(db, { ...row, ref: block.id, wanted: shape, seen: incoming, dismissed: false });
  });
}

function dropBlock(context: SyncContext, row: SyncRow): void {
  context.ifStillConnected((db) => {
    // Remembered before the block goes: the placement its removal sets off must already keep out of the slot.
    saveSyncRow(db, { ...row, dismissed: true });
    const block = readBlock(db, row.ref);
    if (block) commitChangeSet(db, context.owner, GOOGLE, (set) => deleteBlock(db, set, block, REMOVED));
  });
}

function removed(context: SyncContext, row: SyncRow): void {
  const want = row.dismissed ? undefined : wantedNow(context, row);
  if (!want) return;
  if (!sameTime(want.shape, row.wanted)) {
    // Moved here since it was written: that is the later word, so it is written again.
    context.ifStillConnected((db) => deleteSyncRow(db, row));
  } else if (row.kind === "block") dropBlock(context, row);
  else if (row.kind === "fixed") {
    applyTodoTime(context, row.ref, null, REMOVED);
    flagTodo(context, row.ref, "Its event was deleted in Google Calendar");
    context.ifStillConnected((db) => deleteSyncRow(db, row));
  } else context.ifStillConnected((db) => saveSyncRow(db, { ...row, dismissed: true }));
}

/** Apply what was read from Hundredfold's calendar. Returns marked events no row knows, for writing to settle. */
export function reconcileOwnEvents(context: SyncContext, calendarId: string, events: readonly GoogleEvent[]): string[] {
  const strays: string[] = [];
  for (const event of events) {
    const row = ownRowByEvent(context.db, context.owner, calendarId, event.id);
    if (!row) {
      if (!event.cancelled && event.private[MARKER]) strays.push(event.id);
    } else if (event.cancelled) removed(context, row);
    else if (row.dismissed) revived(context, row, event);
    else edited(context, row, event);
  }
  return strays;
}
