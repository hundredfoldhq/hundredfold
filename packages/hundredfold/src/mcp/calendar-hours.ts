import { HundredfoldMcpToolError } from "./toolkit.js";
import { send, segment, type Call, type Fields } from "./calendar-tools.js";

/**
 * `calendar` op `settings`, for the settings that are not in a calendar's file: its time zone, its default schedule and its
 * work-hour schedules (`/api/calendar/settings`, `/api/calendar/schedules/:id`). They are written under the same rule as the
 * file: its owner, or a session acting for them (call 12). The gateway decides, and says why when it refuses.
 */

type Row = Record<string, unknown>;

export const HOURS_ARGS = ["timeZone", "defaultSchedule", "schedule"] as const;

export interface HoursReply {
  owner: string;
  timeZone: string;
  defaultScheduleId: string | null;
  schedules: Array<{ id: string; name: string; timeZone: string | null; weekly: Record<string, Array<[string, string]>> }>;
}

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/** A week's hours in words, days with the same hours together: "mon, tue, wed, thu, fri 09:00-17:00". */
function weeklyText(weekly: HoursReply["schedules"][number]["weekly"]): string {
  const groups = new Map<string, string[]>();
  for (const day of DAYS) {
    const ranges = (weekly[day] ?? []).map(([from, to]) => `${from}-${to}`).join(", ");
    if (ranges) groups.set(ranges, [...(groups.get(ranges) ?? []), day]);
  }
  return groups.size === 0 ? "no hours" : [...groups].map(([ranges, days]) => `${days.join(", ")} ${ranges}`).join("; ");
}

/** What a read of the settings adds: the zone, the default schedule and every schedule with its hours. */
export function hoursText(reply: HoursReply, mayChange: boolean): string {
  return [
    "",
    `Time zone: ${reply.timeZone}. Default schedule: ${reply.schedules.find((row) => row.id === reply.defaultScheduleId)?.name ?? "none"}${reply.defaultScheduleId ? ` [${reply.defaultScheduleId}]` : ""}.`,
    "Work-hour schedules, which say when work may be planned (a Todo can name one, a schedule may have a zone of its own):",
    ...reply.schedules.map((row) => `- ${row.name} [${row.id}]${row.timeZone ? ` in ${row.timeZone}` : ""}: ${weeklyText(row.weekly)}.`),
    mayChange
      ? 'To change them send op "settings" with args { timeZone, defaultSchedule } or { schedule: { id, name, timeZone, weekly: { mon: [["09:00","17:00"]] } } } or { schedule: { id, remove: true } }.'
      : "You may read these and not change them: only a session acting for the calendar's owner may.",
  ].join("\n");
}

const only = (fields: Fields, allowed: readonly string[], what: string): void => {
  const stray = Object.keys(fields).filter((name) => !allowed.includes(name));
  if (stray.length > 0) throw new HundredfoldMcpToolError(`${what} does not take ${stray.join(", ")}`);
};

/** `timeZone` and `defaultSchedule` together are one write; `schedule` is one schedule's. */
export async function changeHours(call: Call): Promise<string> {
  const { timeZone, defaultSchedule, schedule, owner } = call.fields;
  const who = owner === undefined ? "the calendar you act for" : `${String(owner)}'s calendar`;
  if (schedule !== undefined) {
    if (timeZone !== undefined || defaultSchedule !== undefined) {
      throw new HundredfoldMcpToolError("settings changes either a schedule or the time zone and default schedule, not both; send two calls.");
    }
    return changeSchedule(call, schedule, who);
  }
  const body: Fields = { owner };
  if (timeZone !== undefined) body.timeZone = timeZone;
  if (defaultSchedule !== undefined) body.defaultScheduleId = defaultSchedule;
  const reply = await send(call, "changing the settings", "PATCH", "/api/calendar/settings", body);
  const said = [
    timeZone !== undefined && `time zone ${String(reply.timeZone)}`,
    defaultSchedule !== undefined && `default schedule ${String(reply.defaultScheduleId)}`,
  ].filter(Boolean).join(" and ");
  return `Changed ${who}: ${said}. Work is planned again in it.`;
}

async function changeSchedule(call: Call, value: unknown, who: string): Promise<string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new HundredfoldMcpToolError("schedule must be an object with an id");
  const fields = value as Fields;
  const id = segment(fields, "id", "schedule");
  const { owner, reason } = call.fields;
  if (fields.remove !== undefined && fields.remove !== true) throw new HundredfoldMcpToolError("remove must be true");
  if (fields.remove === true) {
    only(fields, ["id", "remove"], "schedule with remove");
    await send(call, "removing the schedule", "DELETE", `/api/calendar/schedules/${id}`, { owner, reason });
    return `Removed schedule ${fields.id} from ${who}.`;
  }
  only(fields, ["id", "name", "timeZone", "weekly"], "schedule");
  const { id: _id, ...rest } = fields;
  const reply = await send(call, "saving the schedule", "PUT", `/api/calendar/schedules/${id}`, { ...rest, owner, reason });
  const row = reply.schedule as Row;
  return `Saved schedule ${row.name} [${row.id}] of ${who}: ${weeklyText(row.weekly as HoursReply["schedules"][number]["weekly"])}. Work is planned again in it.`;
}
