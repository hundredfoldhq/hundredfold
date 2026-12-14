import { randomUUID } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import type { CalendarConfig } from "../shared/calendar-config.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { canonicalTimeZone, hostTimeZone, parseWeekly, type Weekly } from "./time.js";

/** Reads and writes of `calendar_owners` and `calendar_schedules`: a person's calendar settings. */

/** The slice of config the calendar reads. */
export type CalendarConfigSource = { calendar?: CalendarConfig };

export interface CalendarOwner {
  owner: string;
  enabled: boolean;
  timeZone: string | null;
  defaultScheduleId: string | null;
}

export interface CalendarSchedule {
  id: string;
  name: string;
  /** Null: the owner's zone. */
  timeZone: string | null;
  weekly: Weekly;
}

/** The zone of a person who has set none. */
export function instanceTimeZone(config: CalendarConfigSource): string {
  return canonicalTimeZone(config.calendar?.timeZone) ?? hostTimeZone();
}

export function readCalendarOwner(db: DatabaseType, owner: string): CalendarOwner | undefined {
  const row = db.prepare("SELECT owner, enabled, time_zone, default_schedule_id FROM calendar_owners WHERE owner = ?").get(owner) as
    { owner: string; enabled: number; time_zone: string | null; default_schedule_id: string | null } | undefined;
  return row && { owner: row.owner, enabled: row.enabled === 1, timeZone: row.time_zone, defaultScheduleId: row.default_schedule_id };
}

export function ownerTimeZone(db: DatabaseType, owner: string, config: CalendarConfigSource): string {
  return readCalendarOwner(db, owner)?.timeZone ?? instanceTimeZone(config);
}

/** A person's row, made (turned off) on the first write that needs it. */
function ensureOwner(db: DatabaseType, owner: string, at: string): void {
  db.prepare("INSERT OR IGNORE INTO calendar_owners (owner, enabled, created_at, updated_at) VALUES (?, 0, ?, ?)").run(owner, at, at);
}

/** Set (a canonical IANA name) or clear (null) a person's zone. */
export function setOwnerTimeZone(db: DatabaseType, owner: string, timeZone: string | null, at = new Date().toISOString()): void {
  ensureOwner(db, owner, at);
  db.prepare("UPDATE calendar_owners SET time_zone = ?, updated_at = ? WHERE owner = ?").run(timeZone, at, owner);
}

export function listSchedules(db: DatabaseType, owner: string): CalendarSchedule[] {
  const rows = db.prepare("SELECT id, name, time_zone, weekly FROM calendar_schedules WHERE owner = ? ORDER BY rowid").all(owner) as
    Array<{ id: string; name: string; time_zone: string | null; weekly: string }>;
  return rows.map((row) => ({ id: row.id, name: row.name, timeZone: row.time_zone, weekly: parseWeekly(row.weekly) ?? {} }));
}

export function ownsSchedule(db: DatabaseType, owner: string, scheduleId: string): boolean {
  return db.prepare("SELECT 1 FROM calendar_schedules WHERE id = ? AND owner = ?").get(scheduleId, owner) !== undefined;
}

const everyDay = (days: ReadonlyArray<keyof Weekly>, from: string, to: string): Weekly =>
  Object.fromEntries(days.map((day) => [day, [[from, to]]])) as Weekly;

/** The schedules a calendar starts with; the first is its default. */
const SEEDED_SCHEDULES: ReadonlyArray<{ name: string; weekly: Weekly }> = [
  { name: "Work hours", weekly: everyDay(["mon", "tue", "wed", "thu", "fri"], "09:00", "17:30") },
  { name: "Any time", weekly: everyDay(["mon", "tue", "wed", "thu", "fri", "sat", "sun"], "07:00", "22:00") },
];

/** Give a calendar with no schedules the two it starts with, and a default when it has none. */
function seedSchedules(db: DatabaseType, owner: string, at: string): void {
  if (listSchedules(db, owner).length === 0) {
    const insert = db.prepare("INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)");
    for (const schedule of SEEDED_SCHEDULES) {
      insert.run(`sch_${randomUUID().replace(/-/g, "").slice(0, 12)}`, owner, schedule.name, JSON.stringify(schedule.weekly), at, at);
    }
  }
  db.prepare("UPDATE calendar_owners SET default_schedule_id = ? WHERE owner = ? AND default_schedule_id IS NULL")
    .run(listSchedules(db, owner)[0]!.id, owner);
}

export interface OwnerSettingsPatch {
  enabled?: boolean;
  /** A canonical IANA name, or null for the instance default. */
  timeZone?: string | null;
  /** One of the owner's schedules. */
  defaultScheduleId?: string;
}

/** A default schedule that is not the owner's. */
export class UnknownScheduleError extends Error {
  constructor(scheduleId: string) {
    super(`schedule ${scheduleId} is not one of this calendar's schedules`);
    this.name = "UnknownScheduleError";
  }
}

/**
 * Change a calendar's settings in one transaction. Turning it on seeds the two default schedules and, when no
 * zone is set or given, records the instance's, so the calendar keeps its zone if the instance's changes.
 */
export function updateOwnerSettings(db: DatabaseType, owner: string, patch: OwnerSettingsPatch, config: CalendarConfigSource): void {
  const at = new Date().toISOString();
  db.transaction(() => {
    ensureOwner(db, owner, at);
    if (patch.timeZone !== undefined) setOwnerTimeZone(db, owner, patch.timeZone, at);
    if (patch.enabled !== undefined) {
      db.prepare("UPDATE calendar_owners SET enabled = ?, updated_at = ? WHERE owner = ?").run(patch.enabled ? 1 : 0, at, owner);
    }
    if (patch.enabled === true) {
      seedSchedules(db, owner, at);
      if (patch.timeZone === undefined) setOwnerTimeZone(db, owner, ownerTimeZone(db, owner, config), at);
    }
    if (patch.defaultScheduleId !== undefined) {
      if (!ownsSchedule(db, owner, patch.defaultScheduleId)) throw new UnknownScheduleError(patch.defaultScheduleId);
      db.prepare("UPDATE calendar_owners SET default_schedule_id = ?, updated_at = ? WHERE owner = ?").run(patch.defaultScheduleId, at, owner);
    }
  }).immediate();
}

/** The config file of a calendar, relative to the instance home (contracts/config-file.md). */
export function configPathOf(owner: string): string {
  return `calendar/${owner === OPERATOR_ASSIGNEE ? "operator" : owner.replace(":", "-")}.md`;
}
