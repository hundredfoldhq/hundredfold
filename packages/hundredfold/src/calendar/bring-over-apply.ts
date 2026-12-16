import type { Database as DatabaseType } from "better-sqlite3";
import { deleteConnectionData } from "./google/connections.js";
import { BROUGHT_OVER_REASON } from "./privacy/calendar-words.js";
import { setLiveWords } from "./privacy/words.js";
import { overrideId } from "./placement-store.js";
import { updateOwnerSettings, type CalendarConfigSource } from "./store.js";
import type { ChangeSet } from "./changes.js";
import { BRING_OVER_ENTITY_ID } from "./bring-over-record.js";
import { wordsIn } from "./bring-over-plan.js";
import type { BusyStep, OverrideStep, Plan } from "./bring-over-types.js";

/**
 * Applies a plan: every row it names, in the order it names them, and nothing it does not (call C80). It runs inside the
 * transaction that works the plan out again, so what it finds is what the person was shown. Words never leave a row as
 * text unless they are put in `calendar_private_words` in the same step.
 */

const unique = (boards: readonly string[]): string[] => [...new Set(boards)];

/** A word, from text the calendar's owner typed: private to the operator's personal board, so others read "Busy". */
function addWord(db: DatabaseType, plan: Plan, thing: { entity: string; id: string }, field: string, words: string): void {
  setLiveWords(db, { owner: plan.to, ...thing }, new Map([[field, { words, boards: [plan.board!] }]]));
}

/** Words that were private already go with what they are about, and keep the boards they had besides the personal one. */
function carryWords(db: DatabaseType, plan: Plan, entity: string, from: string, to: string): void {
  const rows = db.prepare("SELECT field, boards FROM calendar_private_words WHERE side = 'live' AND entity = ? AND entity_id = ?")
    .all(entity, from) as Array<{ field: string; boards: string }>;
  for (const row of rows) {
    const boards = unique([...(JSON.parse(row.boards) as string[]), plan.board!]);
    db.prepare("UPDATE calendar_private_words SET owner = ?, entity_id = ?, boards = ? WHERE side = 'live' AND entity = ? AND entity_id = ? AND field = ?")
      .run(plan.to, to, JSON.stringify(boards), entity, from, row.field);
  }
}

/* ── The other calendar's rows ──────────────────────────────────────────────── */

/** `@operator`'s calendar, when it was off or never on, is turned on, and takes the zone it had. */
function takeOver(db: DatabaseType, plan: Plan, config: CalendarConfigSource): void {
  if (!plan.target.turnOn) return;
  updateOwnerSettings(db, plan.to, { enabled: true, ...(plan.target.zone ? { timeZone: plan.target.zone } : {}) }, config);
}

/** What a schedule that is not moved is pointed at: the one of its name on `@operator`'s calendar, or else its default. */
function pointedAt(db: DatabaseType, plan: Plan, name: string): string | null {
  const same = db.prepare("SELECT id FROM calendar_schedules WHERE owner = ? AND name = ?").pluck().get(plan.to, name) as string | undefined;
  return same ?? (db.prepare("SELECT default_schedule_id FROM calendar_owners WHERE owner = ?").pluck().get(plan.to) as string | null);
}

function moveSchedules(db: DatabaseType, plan: Plan, at: string): void {
  for (const merge of plan.schedules.merged) {
    db.prepare("UPDATE todo_schedule SET schedule_id = ? WHERE schedule_id = ?").run(pointedAt(db, plan, merge.name), merge.id);
  }
  for (const move of plan.schedules.moved) {
    db.prepare("UPDATE calendar_schedules SET owner = ?, name = ?, updated_at = ? WHERE id = ?").run(plan.to, move.as, at, move.id);
  }
  const wanted = plan.target.defaultSchedule ?? (plan.target.defaultNamed && pointedAt(db, plan, plan.target.defaultNamed));
  if (wanted) db.prepare("UPDATE calendar_owners SET default_schedule_id = ? WHERE owner = ?").run(wanted, plan.to);
  for (const merge of plan.schedules.merged) db.prepare("DELETE FROM calendar_schedules WHERE id = ?").run(merge.id);
}

function moveOverride(db: DatabaseType, plan: Plan, step: OverrideStep): void {
  const text = db.prepare("SELECT reason FROM calendar_day_overrides WHERE owner = ? AND date = ?").pluck().get(plan.from, step.date) as string | null;
  const asWords = step.reason || (step.held && text !== null && text.trim() !== "");
  db.prepare("UPDATE calendar_day_overrides SET owner = ?, reason = ? WHERE owner = ? AND date = ?")
    .run(plan.to, asWords ? null : text, plan.from, step.date);
  if (step.held) carryWords(db, plan, "override", overrideId(plan.from, step.date), overrideId(plan.to, step.date));
  if (step.reason && text !== null) addWord(db, plan, { entity: "override", id: overrideId(plan.to, step.date) }, "reason", text);
}

function moveBusy(db: DatabaseType, plan: Plan, step: BusyStep, at: string): void {
  const row = db.prepare(
    `SELECT b.title AS title, b.reason AS reason, k.kind IS NOT NULL AS noted FROM calendar_busy_blocks b
       LEFT JOIN calendar_busy_kinds k ON k.busy_id = b.id WHERE b.id = ?`,
  ).get(step.id) as { title: string | null; reason: string | null; noted: number };
  const hides = (field: "title" | "note"): boolean => step.words.includes(field) || step.held.includes(field);
  db.prepare('UPDATE calendar_busy_blocks SET owner = ?, title = ?, "start" = ?, "end" = ?, reason = ?, updated_at = ? WHERE id = ?')
    .run(plan.to, hides("title") ? null : row.title, step.start, step.end, row.noted === 1 && !hides("note") ? row.reason : null, at, step.id);
  if (step.held.length > 0) carryWords(db, plan, "busy", step.id, step.id);
  if (step.words.includes("title")) addWord(db, plan, { entity: "busy", id: step.id }, "title", row.title!);
  if (step.words.includes("note")) addWord(db, plan, { entity: "busy", id: step.id }, "note", row.reason!);
}

/** A moved block says one sentence of the calendar's own: its old reason has no field of private words, so it stays behind. */
function moveBlocks(db: DatabaseType, plan: Plan, at: string): void {
  const keepsEvent = plan.connection.kind === "move";
  const update = db.prepare(
    `UPDATE calendar_work_blocks SET owner = ?, reason = ?, run_id = NULL, google_event_id = CASE WHEN ? = 1 THEN google_event_id ELSE NULL END,
       version = version + 1, updated_at = ? WHERE id = ?`,
  );
  for (const id of plan.blocks) update.run(plan.to, BROUGHT_OVER_REASON, keepsEvent ? 1 : 0, at, id);
}

function moveSeries(db: DatabaseType, plan: Plan, at: string): void {
  for (const id of plan.series) db.prepare("UPDATE calendar_series SET owner = ?, updated_at = ? WHERE id = ?").run(plan.to, at, id);
  db.prepare("DELETE FROM calendar_causes WHERE owner = ? AND scope IN ('repair', 'owed')").run(plan.from);
  db.prepare("INSERT OR IGNORE INTO calendar_causes (scope, owner, cause, noted_at) SELECT scope, ?, cause, noted_at FROM calendar_causes WHERE owner = ? AND scope LIKE 'series:%'")
    .run(plan.to, plan.from);
  db.prepare("DELETE FROM calendar_causes WHERE owner = ? AND scope LIKE 'series:%'").run(plan.from);
}

/** The connection goes with its events and what was written to Google, or the other calendar is disconnected as it is when asked. */
function moveConnection(db: DatabaseType, plan: Plan): void {
  if (plan.connection.kind === "drop") return deleteConnectionData(db, plan.from);
  if (plan.connection.kind !== "move") return;
  // Nothing of a connection that is not there is kept: rows left from one would meet the ones arriving.
  for (const table of ["calendar_external_events", "calendar_google_events"]) db.prepare(`DELETE FROM ${table} WHERE owner = ?`).run(plan.to);
  for (const table of ["calendar_connections", "calendar_external_events", "calendar_google_events"]) {
    db.prepare(`UPDATE ${table} SET owner = ? WHERE owner = ?`).run(plan.to, plan.from);
  }
}

/** Off and empty, as a calendar is that was never turned on, and remembered as the choice turned it off, so ending the choice brings it back. */
function closeOther(db: DatabaseType, plan: Plan, at: string): void {
  db.prepare("UPDATE calendar_owners SET enabled = 0, time_zone = NULL, default_schedule_id = NULL, updated_at = ? WHERE owner = ?").run(at, plan.from);
  db.prepare("DELETE FROM calendar_deadline_states WHERE owner = ?").run(plan.from);
  db.prepare("UPDATE calendar_operator_account SET own_off_user_id = ? WHERE id = 1").run(plan.from.slice("user:".length));
}

/** What the one `config` change row says: ids and dates only, which are no words, so that it can be put back by hand. */
export function recordOf(plan: Plan): Record<string, unknown> {
  const { moved, left } = plan.overrides;
  return {
    from: plan.from,
    busy: plan.busy.map((step) => step.id),
    overrides: moved.map((step) => step.date),
    schedules: plan.schedules.moved.map((move) => move.id),
    mergedSchedules: plan.schedules.merged.map((merge) => merge.id),
    blocks: plan.blocks,
    series: plan.series,
    connection: plan.connection.kind,
    file: plan.file.kind,
    left: { overrides: left },
  };
}

/** Why this plan may not be applied, or undefined: words need the operator's personal board to go under. */
export function planRefusal(plan: Plan): { code: string; message: string } | undefined {
  const { made, held } = wordsIn(plan);
  if (plan.board === null && made + held > 0) {
    return { code: "no_personal_board", message: "What you typed has words, which would go under your personal board, and you have none yet. Nothing was moved" };
  }
  return undefined;
}

export function applyPlan(db: DatabaseType, plan: Plan, set: ChangeSet, config: CalendarConfigSource): void {
  takeOver(db, plan, config);
  moveSchedules(db, plan, set.at);
  for (const step of plan.overrides.moved) moveOverride(db, plan, step);
  for (const step of plan.busy) moveBusy(db, plan, step, set.at);
  moveBlocks(db, plan, set.at);
  moveSeries(db, plan, set.at);
  moveConnection(db, plan);
  closeOther(db, plan, set.at);
  set.record("config", BRING_OVER_ENTITY_ID, null, recordOf(plan), "Brought over from the other calendar");
}
