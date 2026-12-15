import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import type { HookActor } from "../../board-hooks/types.js";
import { logger } from "../../shared/logger.js";
import { writeAutoStartRow } from "../../work-items/auto-start.js";
import { notifyTodoChanged } from "../../work-items/live-events.js";
import { memberIdentity, memberSourceRef } from "../../work-items/member-identity.js";
import { createWorkItem, getWorkItem, type CreateWorkItemInput, type WorkItem } from "../../work-items/store.js";
import { googleOf } from "../hooks/actor.js";
import { DAY_MS } from "../time.js";
import type { ScheduleWriteContext } from "../schedule-patch.js";
import { readScheduleFields, writeScheduleFields } from "../todo-schedule.js";
import type { GoogleEventDetail, GoogleEventWrite } from "./client.js";
import {
  applyTodoTime, applyTodoTitle, asGoogle, flagTodo, recordConflict, todoChangedAt, todoShape, type SyncContext,
} from "./context.js";
import {
  linkRowOf, listEvents, listSyncRows, readEvent, saveSyncRow, setLinkedTodo, type StoredEvent, type SyncRow,
} from "./events-store.js";
import { writableBoard } from "./boards.js";
import { GoogleError } from "./http.js";
import { linkRef, merged, onGrid, sameTime, sameTitle, shapeOf, type EventShape } from "./shape.js";

/**
 * External events turned into Todos (FR-064). The Todo takes the event's title and time, and the two follow each
 * other where the user may edit the event: they organise it, nobody else is invited and it is on a calendar of
 * theirs. Otherwise the Todo's time only follows Google. Nothing here makes, removes or invites anyone to an event,
 * and only its title and time are ever written.
 */

/** Rules make Todos of events starting within this, the placement horizon. */
const RULE_HORIZON_MS = 14 * DAY_MS;

export interface TodoRules {
  /** Every event on these calendars. */
  calendars: string[];
  /** Or any event whose title carries this. */
  titleTag: string | null;
  board: string | null;
}

export function readTodoRules(stored: Record<string, unknown>): TodoRules {
  const { calendars, titleTag, board } = stored as Partial<TodoRules>;
  return {
    calendars: Array.isArray(calendars) ? calendars : [],
    titleTag: typeof titleTag === "string" ? titleTag : null,
    board: typeof board === "string" ? board : null,
  };
}

export interface NewLink {
  db: DatabaseType;
  owner: string;
  event: StoredEvent;
  detail: GoogleEventDetail;
  board: string | null;
  context: SyncContext;
  /** Who asked for it: the person or session that did, or for a rule the one whose Google it is. */
  by: HookActor;
  /** How they write the Todo's time, and why; a rule's is Google's own. */
  write?: { as: (expectedVersion: number) => ScheduleWriteContext; reason?: string };
}

/** Who a Todo made from an event is recorded as made by, as their own creates are: a member, a session, or the operator. */
function creditFor({ kind, member, employee, sessionId }: HookActor): Pick<CreateWorkItemInput, "source" | "sourceRef" | "createdBy"> {
  if (kind === "member") return { source: "connector", sourceRef: memberSourceRef(member!), createdBy: memberIdentity(member!) };
  if (sessionId) return { source: "session", sourceRef: `session:${sessionId}:event:${randomUUID()}`, createdBy: employee ?? `session:${sessionId}` };
  return { source: "human" };
}

const bodyOf = ({ description, attendees }: GoogleEventDetail): string =>
  [description.trim(), attendees.length > 0 ? `Invited: ${attendees.join(", ")}` : ""].filter(Boolean).join("\n\n");

/** A Todo for an event, linked to it; the one it already has when it is linked. */
export function createLinkedTodo({ db, owner, event, detail, board, context, by, write }: NewLink): string {
  return db.transaction(() => {
    const existing = linkRowOf(db, owner, event.calendarId, event.eventId);
    if (existing && !existing.dismissed && existing.todoId && getWorkItem(existing.todoId)) return existing.todoId;
    const item = createWorkItem({
      title: event.title.trim() || "(No title)", body: bodyOf(detail), ...creditFor(by),
      // The title, description and guests are the owner's to read: never the company board for want of a choice.
      // A board the owner may no longer write to (a role taken away, a board made private without them) is not used.
      department: writableBoard(db, owner, board) ?? context.personalBoard(),
    });
    const at = new Date().toISOString();
    // A meeting is not work to hand out: nothing starts it by itself, and nothing plans time for it. A new Todo on a
    // personal board is auto-scheduled as it is created, so that is taken back before the meeting's time is set.
    writeAutoStartRow(db, item.id, false, at);
    writeScheduleFields(db, item.id, {
      ...readScheduleFields(db, item.id), owner, autoSchedule: false, estimateMin: null, estimateKind: null,
    }, at);
    const as = (version: number): ScheduleWriteContext => ({ ...(write?.as ?? asGoogle(context))(version), fromEvent: true });
    applyTodoTime(context, item.id, onGrid(event.start, event.end), write?.reason, as);
    saveSyncRow(db, {
      owner, kind: "link", ref: linkRef(event.calendarId, event.eventId), calendarId: event.calendarId,
      eventId: event.eventId, todoId: item.id, wanted: todoShape(db, getWorkItem(item.id)!)!, seen: shapeOf(event),
      dismissed: false,
    });
    setLinkedTodo(db, owner, event.calendarId, event.eventId, item.id);
    notifyTodoChanged(getWorkItem(item.id)!, "created");
    return item.id;
  }).immediate();
}

/** Cut the tie, keeping the row so a rule does not make the Todo again. False when there was none. */
export function unlinkEvent(db: DatabaseType, owner: string, calendarId: string, eventId: string): boolean {
  const row = linkRowOf(db, owner, calendarId, eventId);
  if (!row || row.dismissed) return false;
  db.transaction(() => {
    saveSyncRow(db, { ...row, dismissed: true });
    setLinkedTodo(db, owner, calendarId, eventId, null);
  }).immediate();
  return true;
}

const unlink = (context: SyncContext, row: SyncRow): void =>
  context.ifStillConnected((db) => void unlinkEvent(db, context.owner, row.calendarId, row.eventId));

interface Sides { title: boolean; time: boolean }

interface Pair {
  row: SyncRow;
  event: StoredEvent;
  item: WorkItem;
  todo: EventShape;
  theirs: Sides;
  ours: Sides;
  oursLater: boolean;
}

/** The user's own event: each field goes the way of its later change. */
function editableDirections({ event, theirs, ours, oursLater }: Pair): { toTodo: Sides; toGoogle: Sides } {
  const wins = (field: keyof Sides) => theirs[field] && !(ours[field] && oursLater);
  const toTodo = { title: wins("title"), time: !event.allDay && wins("time") };
  return { toTodo, toGoogle: { title: ours.title && !toTodo.title, time: ours.time && !toTodo.time } };
}

/** Which fields go which way. Where the event is not the user's to change, its time is Google's whatever was done here. */
function directions(pair: Pair): { toTodo: Sides; toGoogle: Sides } {
  const { event, theirs, ours } = pair;
  if (event.editable) return editableDirections(pair);
  const toTodo = { title: theirs.title, time: !event.allDay && (theirs.time || ours.time) };
  return { toTodo, toGoogle: { title: false, time: false } };
}

function noteConflicts(context: SyncContext, { event, item, todo, theirs, ours }: Pair, toTodo: Sides): void {
  for (const field of ["title", "time"] as const) {
    if (!theirs[field] || !ours[field]) continue;
    const pick = (shape: EventShape) => (field === "title" ? { title: shape.title } : { start: shape.start, end: shape.end });
    recordConflict(context, item.id, { field, kept: toTodo[field] ? "google" : "hundredfold", google: pick(event), hundredfold: pick(todo) });
  }
}

/** Title and time alone: nothing else of the user's event is Hundredfold's to change. */
export function linkedPatch(todo: EventShape, send: Sides): GoogleEventWrite {
  return {
    ...(send.title ? { summary: todo.title } : {}),
    ...(send.time ? { start: { dateTime: todo.start }, end: { dateTime: todo.end } } : {}),
  };
}

/** False when the event changed under us, so the next sync must look again. */
async function sendToGoogle(context: SyncContext, { event, todo }: Pair, send: Sides): Promise<boolean> {
  if (!send.title && !send.time) return true;
  try {
    await context.client.patchEvent(event.calendarId, event.eventId, linkedPatch(todo, send), event.etag);
    return true;
  } catch (err) {
    if (!(err instanceof GoogleError && err.status === 412)) throw err;
    return false;
  }
}

async function follow(context: SyncContext, row: SyncRow, item: WorkItem, event: StoredEvent): Promise<void> {
  const todo = todoShape(context.db, item);
  // Its fixed time was cleared here, and an event is never removed: the tie is what goes.
  if (!todo) return unlink(context, row);
  const theirs = { title: !sameTitle(event, row.seen), time: !sameTime(event, row.seen) };
  const ours = { title: !sameTitle(todo, row.wanted), time: !sameTime(todo, row.wanted) };
  if (!theirs.title && !theirs.time && !ours.title && !ours.time) return;
  const oursLater = todoChangedAt(context.db, item.id) > Date.parse(event.updated);
  const pair = { row, event, item, todo, theirs, ours, oursLater };
  const { toTodo, toGoogle } = directions(pair);
  if (!(await sendToGoogle(context, pair, toGoogle))) return;
  noteConflicts(context, pair, toTodo);
  if (toTodo.title) applyTodoTitle(context, item.id, event.title);
  if (toTodo.time) applyTodoTime(context, item.id, onGrid(event.start, event.end), "Changed in Google Calendar");
  const wanted = todoShape(context.db, getWorkItem(item.id)!) ?? todo;
  const seen = merged(shapeOf(event), todo, toGoogle);
  context.ifStillConnected((db) => saveSyncRow(db, { ...row, wanted, seen }));
}

/** A meeting deleted or declined: the Todo stays open, loses its time and link, and is flagged. */
function lost(context: SyncContext, row: SyncRow, item: WorkItem): void {
  unlink(context, row);
  if (item.status === "done" || item.status === "cancelled") return;
  applyTodoTime(context, item.id, null, "Its Google Calendar event is gone");
  flagTodo(context, item.id, "Its event was deleted or declined in Google Calendar");
}

/** Bring every linked pair together. `gone` names the events this read found deleted or declined. */
export async function reconcileLinks(context: SyncContext, gone: ReadonlySet<string>): Promise<void> {
  const links = listSyncRows(context.db, context.owner).filter((row) => row.kind === "link" && !row.dismissed);
  for (const row of links) {
    const item = row.todoId ? getWorkItem(row.todoId) : undefined;
    // No event where the calendar is not read just now: the link waits.
    const event = readEvent(context.db, context.owner, row.calendarId, row.eventId);
    if (!item) unlink(context, row);
    else if (gone.has(row.ref)) lost(context, row, item);
    else if (event && item.status !== "done" && item.status !== "cancelled") await follow(context, row, item, event);
  }
}

function matches(rules: TodoRules, event: StoredEvent): boolean {
  if (rules.calendars.includes(event.calendarId)) return true;
  return rules.titleTag !== null && event.title.toLowerCase().includes(rules.titleTag.toLowerCase());
}

/** Events a rule asks a Todo for and that have never had one. */
function ruleCandidates(context: SyncContext, rules: TodoRules): StoredEvent[] {
  if (rules.calendars.length === 0 && rules.titleTag === null) return [];
  const from = new Date(context.now).toISOString();
  const to = new Date(context.now + RULE_HORIZON_MS).toISOString();
  return listEvents(context.db, context.owner).filter((event) => !event.allDay && !event.linkedTodoId
    && event.end > from && event.start < to && matches(rules, event)
    && !linkRowOf(context.db, context.owner, event.calendarId, event.eventId));
}

export async function createRuleTodos(context: SyncContext, stored: Record<string, unknown>): Promise<void> {
  const rules = readTodoRules(stored);
  for (const event of ruleCandidates(context, rules)) {
    const detail = await context.client.eventDetail(event.calendarId, event.eventId);
    const { db, owner } = context;
    // The account may have gone while Google answered: then this is no longer the owner's event.
    context.ifStillConnected(() => {
      const todoId = createLinkedTodo({ db, owner, event, detail, board: rules.board, context, by: googleOf(owner) });
      logger.info(`[calendar] a rule made ${todoId} from a calendar event`);
    });
  }
}
