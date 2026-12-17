import fs from "node:fs";
import { writeTokens } from "../google/token-files.js";
import { writeConfigText } from "../runs/config.js";
import { updateOwnerSettings } from "../store.js";
import { at, MONDAY } from "./placement-harness.js";
import { slot, type Rig } from "./bring-over-harness.js";

/** What a person may have typed on the own-name calendar, one function for each kind, and the words they carry. */

export const WORDS = { title: "zebrafish dentist", note: "zebrafish crown", reason: "zebrafish holiday", file: "zebrafish rules" } as const;
export const SECRET = { refreshToken: "SECRET-refresh-token", accessToken: "SECRET-access-token", expiresAt: "2027-01-04T09:00:00.000Z" };

let seq = 0;
const stamp = at(MONDAY, "08:00");

/** The own-name calendar, turned on in `zone`, as it is while something typed keeps it. */
export function turnOnOwn(rig: Rig, zone = "Europe/London"): void {
  updateOwnerSettings(rig.db, slot(rig.ana), { enabled: true, timeZone: zone }, rig.h.context.getConfig());
}

export interface BusyFields { id?: string; title?: string | null; allDay?: boolean; start?: string; end?: string; repeat?: object; kind?: "block" | "event" | "unavailable"; note?: string | null }

export function busy(rig: Rig, owner: string, fields: BusyFields = {}): string {
  const id = fields.id ?? `bsy_t${++seq}`;
  rig.db.prepare(
    `INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, repeat, created_by, reason, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'x', ?, ?, ?)`,
  ).run(id, owner, fields.title === undefined ? WORDS.title : fields.title, fields.start ?? at(MONDAY, "12:00"), fields.end ?? at(MONDAY, "13:00"),
    fields.allDay ? 1 : 0, fields.repeat ? JSON.stringify(fields.repeat) : null, fields.note === undefined ? null : fields.note, stamp, stamp);
  if (fields.kind) rig.db.prepare("INSERT INTO calendar_busy_kinds (busy_id, kind) VALUES (?, ?)").run(id, fields.kind);
  return id;
}

export function override(rig: Rig, owner: string, date: string, reason: string | null = WORDS.reason): void {
  rig.db.prepare("INSERT INTO calendar_day_overrides (owner, date, kind, ranges, reason, created_by, created_at) VALUES (?, ?, 'off', '[]', ?, 'x', ?)")
    .run(owner, date, reason, stamp);
}

export function schedule(rig: Rig, owner: string, name: string, weekly: object, own: { id?: string; zone?: string } = {}): string {
  const id = own.id ?? `sch_t${++seq}`;
  const zone = own.zone ?? null;
  rig.db.prepare("INSERT INTO calendar_schedules (id, owner, name, time_zone, weekly, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, owner, name, zone, JSON.stringify(weekly), stamp, stamp);
  return id;
}

export function block(rig: Rig, owner: string, fields: { id?: string; source?: string; pinned?: boolean; doneMin?: number; reason?: string; todoId?: string; runId?: string | null } = {}): string {
  const id = fields.id ?? `blk_t${++seq}`;
  rig.db.prepare(
    `INSERT INTO calendar_work_blocks (id, todo_id, owner, "start", "end", source, pinned, done_min, run_id, reason, google_event_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'gev', ?, ?)`,
  ).run(id, fields.todoId ?? "TST-1", owner, at(MONDAY, "15:00"), at(MONDAY, "16:00"), fields.source ?? "person", fields.pinned === false ? 0 : 1,
    fields.doneMin ?? 0, fields.runId ?? null, fields.reason ?? `${WORDS.reason} old reason`, stamp, stamp);
  return id;
}

export function series(rig: Rig, owner: string, id = `ser_t${++seq}`): string {
  rig.db.prepare(
    `INSERT INTO calendar_series (id, owner, board, template, rule, kind, starts_on, owed_from, created_by, created_at, updated_at)
     VALUES (?, ?, 'general', '{"title":"Water the plants"}', '{"freq":"daily","interval":1}', 'must_do', ?, ?, 'x', ?, ?)`,
  ).run(id, owner, MONDAY, MONDAY, stamp, stamp);
  rig.db.prepare("INSERT INTO calendar_occurrences (series_id, period_start, todo_id, due_at, kind) VALUES (?, ?, 'TST-9', ?, 'must_do')")
    .run(id, MONDAY, at(MONDAY, "17:00"));
  rig.db.prepare("INSERT INTO calendar_causes (scope, owner, cause, noted_at) VALUES (?, ?, '{\"kind\":\"person\"}', ?)").run(`series:${id}`, owner, stamp);
  return id;
}

/** A Google account on a calendar, with an event read, one written, and the token file a connection has. */
export function connect(rig: Rig, owner: string, account = "a@example.test"): void {
  rig.db.prepare("INSERT INTO calendar_connections (owner, provider, account, status, dedicated_calendar_id) VALUES (?, 'google', ?, 'ok', 'made-1')").run(owner, account);
  rig.db.prepare(
    `INSERT INTO calendar_external_events (owner, calendar_id, event_id, title, "start", "end", all_day, busy, organizer_self, attendee_count, editable, etag, updated)
     VALUES (?, 'primary', 'e1', 'Call', ?, ?, 0, 1, 1, 0, 1, 'x', ?)`,
  ).run(owner, at(MONDAY, "10:00"), at(MONDAY, "11:00"), stamp);
  rig.db.prepare("INSERT INTO calendar_google_events (owner, kind, ref, calendar_id, event_id, wanted, seen) VALUES (?, 'block', 'blk_x', 'made-1', 'g1', '{\"title\":\"a\",\"start\":\"a\",\"end\":\"a\",\"allDay\":false}', '{\"title\":\"a\",\"start\":\"a\",\"end\":\"a\",\"allDay\":false}')")
    .run(owner);
  writeTokens(rig.home, owner, SECRET);
}

export const calendarText = (extra = ""): string => `---\nruns:\n  enabled: true\n  hourly: false\n---\n${WORDS.file}\n${extra}`;
export const putFile = (rig: Rig, owner: string, text = calendarText()): void => writeConfigText(owner, text, rig.home);

/** Every table of the calendar as one string per table, to tell that nothing changed. */
export function dump(rig: Rig, tables: readonly string[] = ALL): Record<string, string> {
  return Object.fromEntries(tables.map((table) => [table, JSON.stringify(rig.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())]));
}

const ALL = [
  "calendar_owners", "calendar_schedules", "calendar_day_overrides", "calendar_busy_blocks", "calendar_busy_kinds", "calendar_work_blocks",
  "calendar_deadline_states", "calendar_series", "calendar_occurrences", "calendar_connections", "calendar_external_events",
  "calendar_google_events", "calendar_private_words", "calendar_runs", "calendar_changes", "calendar_causes", "calendar_operator_account", "todo_schedule",
] as const;

export const files = (rig: Rig): string[] => {
  const walk = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]) : []);
  return [...walk(`${rig.home}/calendar`), ...walk(`${rig.home}/secrets/calendar`), ...walk(`${rig.home}/state/calendar`)].sort();
};
