import type { Database as DatabaseType } from "better-sqlite3";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { commitChangeSet, type CalendarChange, type ChangeAuthor, type ChangeSet } from "./changes.js";
import {
  deleteBlock, deleteBusy, deleteOverride, deleteScheduleRow, insertBlock, readBlock, readBusy, readOverride,
  readScheduleRow, updateBlock, writeBusy, writeOverride, writeScheduleRow,
  type BusyBlock, type DayOverride, type ScheduleRow, type WorkBlock,
} from "./placement-store.js";
import { addProgress } from "./progress.js";
import { CalendarError } from "./request.js";
import { writeSchedule, type SchedulePatch, type ScheduleWrite, type ScheduleWriteContext } from "./schedule-patch.js";
import { refuseTakenName, refuseUsedSchedule } from "./schedule-rules.js";
import { readScheduleFields, scheduleOwnerOf } from "./todo-schedule.js";

/**
 * Taking one recorded change back (FR-072): what it changed is put as it was before, while it is still as the change
 * left it. Who undid it is a change of its own. A run's changes go back together (runs/undo.ts), and what the placer
 * or Google did is theirs to work out again.
 */

type Image = Record<string, unknown>;

interface Undo {
  db: DatabaseType;
  set: ChangeSet;
  change: CalendarChange;
  /** The Todo's event actor. */
  actor: string;
}

/** The Todo a change is about; undefined for one about the calendar itself. */
export function todoOfChange(change: CalendarChange): string | undefined {
  if (change.entity === "todo_schedule") return change.entityId;
  const image = change.after ?? change.before;
  return change.entity === "block" ? String(image?.todoId) : undefined;
}

const UNDONE = "Undone";
const BY_HAND: ReadonlySet<string> = new Set(["web", "tool", "api"]);

/** Why a change cannot be taken back now. */
const refusal = (change: CalendarChange): CalendarError => (BY_HAND.has(change.source)
  ? new CalendarError(409, "calendar_change_superseded", "What it changed has moved on since, so there is nothing to put back")
  : new CalendarError(409, "calendar_change_not_undoable", "Only a person's or an employee's change is taken back on its own: undo a scheduler run whole"));

/** Whether what is stored is still what the image says; a block's reason is only a note on it. */
const isStill = (stored: object | undefined, image: Image | null): boolean =>
  (image === null
    ? stored === undefined
    : stored !== undefined && Object.entries(image).every(([key, value]) =>
      key === "reason" || JSON.stringify((stored as Image)[key] ?? null) === JSON.stringify(value ?? null)));

interface Entity {
  read(db: DatabaseType, change: CalendarChange): object | undefined;
  restore(undo: Undo): void;
}

const overrideDate = (change: CalendarChange): string => change.entityId.slice(change.owner.length + 1);

/** A block goes back only while its Todo is open and on this calendar. A fixed one is its Todo's time, not its own. */
function blockMayReturn(db: DatabaseType, change: CalendarChange): boolean {
  if (change.before?.source === "fixed" || change.after?.source === "fixed") return false;
  const item = getWorkItem(todoOfChange(change)!);
  if (!item || item.status === "done" || item.status === "cancelled") return false;
  return scheduleOwnerOf(readScheduleFields(db, item.id), item) === change.owner;
}

function restoreBlock({ db, set, change, actor }: Undo): void {
  const before = change.before as Omit<WorkBlock, "id" | "owner" | "version" | "runId"> | null;
  const block = readBlock(db, change.entityId);
  if (!before) return deleteBlock(db, set, block!, UNDONE);
  // The block is no run's any more: who put it back is on the record.
  if (!block) return void insertBlock(db, set, { ...before, runId: null });
  updateBlock(db, set, block, { ...block, ...before }, UNDONE);
  addProgress(db, set, block.todoId, before.doneMin - block.doneMin, actor);
}

const ENTITIES: Partial<Record<CalendarChange["entity"], Entity>> = {
  block: { read: (db, change) => readBlock(db, change.entityId), restore: restoreBlock },
  busy: {
    read: (db, change) => readBusy(db, change.entityId),
    restore: ({ db, set, change }) => {
      const stored = readBusy(db, change.entityId);
      if (!change.before) return void deleteBusy(db, set, stored!);
      const fresh = { id: change.entityId, owner: change.owner, createdBy: set.actor, reason: null };
      writeBusy(db, set, { ...(stored ?? fresh), ...change.before } as BusyBlock);
    },
  },
  override: {
    read: (db, change) => readOverride(db, change.owner, overrideDate(change)),
    restore: ({ db, set, change }) => {
      const stored = readOverride(db, change.owner, overrideDate(change));
      if (!change.before) return void deleteOverride(db, set, stored!);
      writeOverride(db, set, { owner: change.owner, reason: UNDONE, createdBy: set.actor, ...change.before } as DayOverride);
    },
  },
  schedule: {
    read: (db, change) => readScheduleRow(db, change.entityId),
    restore: ({ db, set, change }) => {
      const stored = readScheduleRow(db, change.entityId);
      if (!change.before) {
        refuseUsedSchedule(db, stored!);
        return void deleteScheduleRow(db, set, stored!);
      }
      const schedule = { id: change.entityId, owner: change.owner, ...change.before } as ScheduleRow;
      refuseTakenName(db, schedule);
      writeScheduleRow(db, set, schedule);
    },
  },
};

/** A Todo's scheduling fields as they were; its repeating series is not one a person sets. */
function schedulePatch(db: DatabaseType, change: CalendarChange): SchedulePatch | undefined {
  if (!change.before || "seriesId" in change.before) return undefined;
  // Given back with its mark, or the estimate would take a new one from whoever undoes.
  const kind = "estimateMin" in change.before ? { estimateKind: readScheduleFields(db, change.entityId).estimateKind } : {};
  return { ...kind, ...change.before, reason: UNDONE } as SchedulePatch;
}

/** Whether a person's or an employee's change can be taken back now. */
export function isUndoable(db: DatabaseType, change: CalendarChange): boolean {
  if (!BY_HAND.has(change.source)) return false;
  if (change.entity === "todo_schedule") {
    const item = getWorkItem(change.entityId);
    return !!item && schedulePatch(db, change) !== undefined && isStill(readScheduleFields(db, item.id), change.after);
  }
  const entity = ENTITIES[change.entity];
  return !!entity && isStill(entity.read(db, change), change.after) && (change.entity !== "block" || blockMayReturn(db, change));
}

export interface UndoContext {
  /** Who is undoing it, as the calendar records them and as the Todo's events do. */
  author: ChangeAuthor;
  actor: string;
  /** How they may write a Todo's scheduling fields, given its version. */
  schedule(expectedVersion: number): ScheduleWriteContext;
}

/** Put it back, or throw why not. Answers the Todo whose own fields that changed. */
export function undoChange(db: DatabaseType, change: CalendarChange, { author, actor, schedule }: UndoContext): WorkItem | undefined {
  return db.transaction(() => {
    if (!isUndoable(db, change)) throw refusal(change);
    if (change.entity === "todo_schedule") return restoreFields(db, change, schedule(getWorkItem(change.entityId)!.version));
    const todoId = todoOfChange(change);
    const before = todoId && getWorkItem(todoId);
    commitChangeSet(db, change.owner, { ...author, reason: UNDONE }, (set) => ENTITIES[change.entity]!.restore({ db, set, change, actor }));
    const after = todoId && getWorkItem(todoId);
    return before && after && after.version !== before.version ? after : undefined;
  }).immediate();
}

function restoreFields(db: DatabaseType, change: CalendarChange, context: ScheduleWriteContext): WorkItem {
  const written: ScheduleWrite = writeSchedule(db, change.entityId, schedulePatch(db, change)!, context);
  if (!written.ok) throw new CalendarError(written.status, written.code, written.error);
  return written.item;
}
