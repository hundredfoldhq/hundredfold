import type { Database as DatabaseType } from "better-sqlite3";
import { calendarOn } from "../shared/calendar-config.js";
import type { HookActor } from "../board-hooks/types.js";
import { announceDeadlineChanges, commitChangeSet, type ChangeAuthor, type ChangeSet, type DeadlineMove } from "./changes.js";
import { recordTurns } from "./orders/turns.js";
import { deleteBlock, insertBlock, readBlock, updateBlock } from "./placement-store.js";
import { placeSince, type OpenTime } from "./placer/place.js";
import type { DeadlineStatus, PlaceMode, PlacerResult } from "./placer/types.js";
import { buildPlanningSnapshot } from "./snapshot.js";
import { readCalendarOwner, type CalendarConfigSource } from "./store.js";

/** Run the placer over one calendar and write what it says as one change set (plan §2). */

export const PLACER: ChangeAuthor = { actor: "placer", source: "placer" };

export interface BlockMoves { added: number; moved: number; removed: number }

export interface Applied extends BlockMoves {
  result: PlacerResult;
  /** What nothing holds now, for the next repair to tell what has opened since. */
  open: OpenTime;
}

function applyBlocks(db: DatabaseType, set: ChangeSet, result: PlacerResult, moved: ReadonlySet<string>): void {
  for (const remove of result.removes) {
    const block = readBlock(db, remove.blockId);
    if (block) deleteBlock(db, set, block, moved.has(remove.todoId) ? "Moved to another calendar" : remove.reason);
  }
  for (const move of result.moves) {
    const block = readBlock(db, move.blockId);
    if (block) updateBlock(db, set, block, { ...block, start: move.start, end: move.end, reason: move.reason, runId: null }, move.reason);
  }
  for (const add of result.adds) {
    insertBlock(db, set, { ...add, pinned: add.source === "fixed", doneMin: 0, runId: null });
  }
}

/** The states as the placer now has them. What the owner was told is forgotten once a Todo is back on track. */
function saveDeadlineStates(db: DatabaseType, owner: string, states: readonly DeadlineStatus[], at: string): void {
  const save = db.prepare(
    `INSERT INTO calendar_deadline_states (todo_id, owner, state, shortfall_min, why, since) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(todo_id) DO UPDATE SET owner = excluded.owner, state = excluded.state,
       shortfall_min = excluded.shortfall_min, why = excluded.why,
       since = CASE WHEN state = excluded.state THEN since ELSE excluded.since END,
       told_state = CASE WHEN excluded.state = 'on_track' OR owner <> excluded.owner THEN NULL ELSE told_state END`,
  );
  for (const state of states) save.run(state.todoId, owner, state.state, state.shortfallMin, state.why?.text ?? null, at);
  const kept = JSON.stringify(states.map((state) => state.todoId));
  db.prepare("DELETE FROM calendar_deadline_states WHERE owner = ? AND todo_id NOT IN (SELECT value FROM json_each(?))").run(owner, kept);
}

const LISTED = new Set(["at_risk", "will_miss"]);
const listed = (state: string | undefined): "at_risk" | "will_miss" | null => (state !== undefined && LISTED.has(state) ? (state as "at_risk" | "will_miss") : null);

/** The Todos whose place in the at-risk list differs between two readings of a calendar's deadline states. */
function deadlineMoves(before: ReadonlyMap<string, string>, states: readonly DeadlineStatus[]): DeadlineMove[] {
  const after = new Map(states.map((state) => [state.todoId, state.state as string]));
  const moves: DeadlineMove[] = [];
  for (const todoId of new Set([...before.keys(), ...after.keys()])) {
    const from = listed(before.get(todoId));
    const to = listed(after.get(todoId));
    if (from !== to) moves.push({ todoId, from, to });
  }
  return moves;
}

export interface RepairOptions {
  /** Whoever's changes this settles (causes.ts). */
  causes?: readonly HookActor[];
  config: CalendarConfigSource;
  now: number;
  /** `replan` reshuffles the movable blocks: only for a change a person asked the placer to plan again. */
  mode?: PlaceMode;
  /** What was open once it was last placed: work slides forward into what has opened since. Absent, none does. */
  openBefore?: OpenTime;
}

/** Whether this calendar is one the placer keeps: the instance's switch and the owner's are both on. */
export function isPlaced(db: DatabaseType, owner: string, config: CalendarConfigSource): boolean {
  return calendarOn(config) && readCalendarOwner(db, owner)?.enabled === true;
}

/** Undefined for a calendar that is not turned on: nothing places it. */
export function repairCalendar(db: DatabaseType, owner: string, options: RepairOptions): Applied | undefined {
  if (!isPlaced(db, owner, options.config)) return undefined;
  let moves: DeadlineMove[] = [];
  const applied = commitChangeSet(db, owner, PLACER, (set) => {
    // Before the snapshot, which reads them: a block that ended unworked is let go by this placement.
    recordTurns(db, owner, options.now);
    const { snapshot, moved } = buildPlanningSnapshot(db, owner, options.config, options.now, options.mode ?? "repair");
    const { open, ...result } = placeSince(snapshot, new Date(options.now).toISOString(), options.mode ?? "repair", options.openBefore);
    const before = new Map((db.prepare("SELECT todo_id AS todoId, state FROM calendar_deadline_states WHERE owner = ?").all(owner) as
      Array<{ todoId: string; state: string }>).map((row) => [row.todoId, row.state]));
    applyBlocks(db, set, result, moved);
    saveDeadlineStates(db, owner, result.deadlines, new Date(options.now).toISOString());
    moves = deadlineMoves(before, result.deadlines);
    return { result, open, added: result.adds.length, moved: result.moves.length, removed: result.removes.length };
  });
  announceDeadlineChanges(db, owner, moves, options.causes);
  return applied;
}
