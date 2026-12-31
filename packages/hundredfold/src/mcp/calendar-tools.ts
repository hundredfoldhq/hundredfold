import { busyTitle, calendarText, minutesText, restOfDay, scheduleText, type CalendarReply } from "./calendar-text.js";
import { changeHours, HOURS_ARGS, hoursText, type HoursReply } from "./calendar-hours.js";
import { changes } from "./calendar-changes.js";
import { repeat } from "./calendar-repeat.js";
import { changedText, settingsText, type SettingsReply } from "./calendar-settings-text.js";
import { gatewayRequest, HundredfoldMcpToolError, type HundredfoldMcpContext, type HundredfoldMcpTool } from "./toolkit.js";
import { assertIdentity, gatewayFailure } from "./work-item-result.js";

/**
 * `calendar`: one compact tool over the calendar's routes (specs/013-todo-calendar/contracts/mcp-calendar.md), on the
 * belt unless `calendar.enabled` is false. Each op is the HTTP call a person's app makes, with the session's caller
 * headers, so whose calendar it may use, private boards, marks and the record are the gateway's to decide. What an op's
 * `args` hold is in the shipped skill `calendar`; the gateway checks them and its refusal names the field.
 */

export type Fields = Record<string, unknown>;

export interface Call {
  ctx: HundredfoldMcpContext;
  /** `args` with the tool's own fields over them: a field means the same in either place. */
  fields: Fields;
}

type Method = Parameters<typeof gatewayRequest>[1];

/** A scheduler run reads Google first, which may take it longer than any other call waits. */
const RUN_TIMEOUT_MS = 150_000;

export async function send({ ctx }: Call, what: string, method: Method, path: string, body?: Fields): Promise<Fields> {
  const reply = await gatewayRequest(ctx, method, path, body);
  if (reply.status >= 400) throw gatewayFailure(what, reply.status, reply.body);
  return (reply.body ?? {}) as Fields;
}

/** One segment of a path. A `.` or `..` would be resolved away and name another route. */
export function segment(fields: Fields, name: string, op: string): string {
  const value = fields[name];
  if (typeof value !== "string" || value.trim() === "" || /^\.{1,2}$/.test(value.trim())) {
    throw new HundredfoldMcpToolError(`${op} needs ${name}`);
  }
  return encodeURIComponent(value.trim());
}

export const without = (fields: Fields, ...names: string[]): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([name]) => !names.includes(name)));

/** Whether the op takes the thing away, which needs to know which. */
function removes(fields: Fields, op: string): boolean {
  if (fields.remove === undefined || fields.remove === false) return false;
  if (fields.remove !== true) throw new HundredfoldMcpToolError("remove must be true");
  if (fields.id === undefined) throw new HundredfoldMcpToolError(`${op} needs id to remove one`);
  return true;
}

export function query(fields: Fields, ...names: string[]): string {
  const params = new URLSearchParams();
  for (const name of names) if (fields[name] !== undefined) params.set(name, String(fields[name]));
  return params.toString();
}

async function read(call: Call): Promise<string> {
  const view = await send(call, "reading the calendar", "GET", `/api/calendar?${query(call.fields, "owner", "from", "to")}`);
  return calendarText(view as unknown as CalendarReply);
}

/** The body of a schedule write: `confirm` accepts the estimate, and `schedule` is the Todo's `scheduleId`. */
function scheduleBody(fields: Fields): Fields {
  const { confirm, schedule, ...rest } = without(fields, "todoId", "owner");
  if (confirm !== undefined && confirm !== true) throw new HundredfoldMcpToolError("confirm must be true: it confirms the estimate");
  return { ...rest, ...(confirm ? { estimateKind: "confirmed" } : {}), ...(schedule === undefined ? {} : { scheduleId: schedule }) };
}

async function setTodo(call: Call): Promise<string> {
  const { fields, ctx } = call;
  const todo = segment(fields, "todoId", "set_todo");
  const path = `/api/work-items/${todo}/schedule`;
  const what = `scheduling ${decodeURIComponent(todo)}`;
  const body = scheduleBody(fields);
  // The Todo and nothing else is a read. Anything more, a reason or a misspelt field too, is a change for the gateway to judge.
  const reading = Object.keys(without(fields, "todoId", "owner")).length === 0;
  // The version is read here, and once more if somebody wrote between, so an agent never handles one.
  for (let attempt = 0; ; attempt++) {
    const current = await send(call, what, "GET", path);
    // `owner` on this route would move the Todo to that calendar, which this op does not do.
    if (fields.owner !== undefined && fields.owner !== current.owner) {
      throw new HundredfoldMcpToolError(`${current.todoId} is on the calendar of ${current.owner}: leave owner out`);
    }
    if (reading) return scheduleText(current);
    const reply = await gatewayRequest(ctx, "PATCH", path, { ...body, expectedVersion: current.version });
    if (attempt === 0 && reply.status === 409 && (reply.body as Fields | null)?.code === "todo_version_conflict") continue;
    if (reply.status >= 400) throw gatewayFailure(what, reply.status, reply.body);
    return scheduleText(reply.body as Fields);
  }
}

const spanText = (item: Fields): string => `${item.start} to ${item.end}`;

/** What a kind of busy time is called in a reply: Unavailable is the plain one (plan call C68). */
const KIND_WORDS: Readonly<Record<string, string>> = { block: "Block time", event: "Fixed event" };

const kindWord = (row: Fields): string => (row.allDay === true ? "Days off" : KIND_WORDS[String(row.kind)] ?? "Unavailable");

async function busy(call: Call): Promise<string> {
  const { fields } = call;
  if (removes(fields, "busy")) {
    await send(call, "removing busy time", "DELETE", `/api/calendar/busy/${segment(fields, "id", "busy")}`, { reason: fields.reason });
    return `Removed busy time ${fields.id}.`;
  }
  const body = without(fields, "id", "remove");
  const reply = fields.id === undefined
    ? await send(call, "adding busy time", "POST", "/api/calendar/busy", body)
    : await send(call, "changing busy time", "PATCH", `/api/calendar/busy/${segment(fields, "id", "busy")}`, body);
  const row = reply.busy as Fields;
  const note = typeof row.note === "string" && row.note ? ` Note: ${row.note}.` : "";
  return `${fields.id === undefined ? "Added" : "Changed"} ${kindWord(row)} ${row.id}: ${busyTitle(row)}, ${spanText(row)}${row.repeat ? ", repeating" : ""}.${note}`;
}

async function timeOff(call: Call): Promise<string> {
  const row = (await send(call, "marking days off", "POST", "/api/calendar/time-off", call.fields)).busy as Fields;
  return `Marked days off ${row.id}, ${call.fields.from} to ${call.fields.to}. To unmark them: op busy, args { id, remove: true }.`;
}

const WALL_RANGE = /^((?:[01]\d|2[0-3]):[0-5]\d)\s*[-–]\s*((?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;

type WallRanges = Array<[string, string]>;

/** The hours each kind may take out of a day. The gateway's own refusals speak of the hours that stay open. */
const TAKEN_OUT: Readonly<Record<string, readonly [(ranges: WallRanges) => boolean, string]>> = {
  start_later: [(ranges) => ranges.length === 1 && ranges[0]![0] === "00:00", 'from midnight to the new start, such as ["00:00-11:00"]'],
  stop_early: [(ranges) => ranges.length === 1 && ranges[0]![1] === "24:00", 'from the new stop to midnight, such as ["15:00-24:00"]'],
  block: [() => true, 'apart from each other, such as ["13:00-15:00"]'],
};

/** The hours a day keeps once `ranges` are taken out of it, which is what the gateway stores. */
function openHours(kind: string, ranges: unknown): WallRanges {
  const [fits, wanted] = TAKEN_OUT[kind]!;
  const read = Array.isArray(ranges) ? ranges.map((range) => (typeof range === "string" ? WALL_RANGE.exec(range.trim()) : null)) : [];
  const closed = read.flatMap((range): WallRanges => (range ? [[range[1]!, range[2]!]] : [])).sort((a, b) => a[0].localeCompare(b[0]));
  const apart = closed.every(([from, to], index) => from < to && (index === 0 || closed[index - 1]![1] <= from));
  if (closed.length === 0 || closed.length !== read.length || !apart || !fits(closed)) {
    throw new HundredfoldMcpToolError(`ranges must name the hours to take out of the day: ${wanted}`);
  }
  const open = restOfDay(closed);
  if (open.length === 0) throw new HundredfoldMcpToolError("that is the whole day: use kind off");
  return open;
}

async function override(call: Call): Promise<string> {
  const { fields } = call;
  const path = `/api/calendar/overrides/${segment(fields, "day", "override")}`;
  const { owner, reason, kind } = fields;
  if (kind === "reset") {
    await send(call, "resetting the day", "DELETE", path, { owner, reason });
    return `${fields.day} is back to its usual hours.`;
  }
  // The page's "Move lowest-priority work" on a day that holds more than it has time for: not a change to the day's hours.
  if (kind === "lighten") {
    const done = await send(call, "lightening the day", "POST", `/api/calendar/day-load/${segment(fields, "day", "override")}/defer`, { owner, reason });
    const moved = (done.moved as unknown[] | undefined)?.length ?? 0;
    return moved === 0 ? `No block needed to move off ${fields.day}.` : `Moved ${moved} blocks off ${fields.day}.`;
  }
  const ranges = Object.hasOwn(TAKEN_OUT, String(kind)) ? openHours(String(kind), fields.ranges) : fields.ranges;
  await send(call, "changing the day", "PUT", path, { ...without(fields, "day"), ranges });
  return kind === "off" ? `${fields.day} is a day off.` : `${fields.day} has no work in ${(fields.ranges as string[]).join(", ")}.`;
}

async function workBlock(call: Call): Promise<string> {
  const { fields } = call;
  if (removes(fields, "work_block")) {
    await send(call, "removing the work block", "DELETE", `/api/calendar/blocks/${segment(fields, "id", "work_block")}`, { reason: fields.reason });
    return `Removed work block ${fields.id}.`;
  }
  // A stored block is on its own Todo and calendar, and the gateway checks those.
  const reply = fields.id === undefined
    ? await send(call, "placing a work block", "POST", "/api/calendar/blocks", without(fields, "remove"))
    : await send(call, "changing the work block", "PATCH", `/api/calendar/blocks/${segment(fields, "id", "work_block")}`, without(fields, "id", "remove", "owner"));
  const block = reply.block as Fields;
  if (reply.removed === true) {
    return `Marked work block ${block.id} for ${block.todoId} done, ${minutesText(block.doneMin)}. It had not begun, so it is off the calendar, and later work may move up into its time.`;
  }
  const done = Number(block.doneMin) > 0 ? `, ${minutesText(block.doneMin)} done` : "";
  return `${fields.id === undefined ? "Placed" : "Changed"} work block ${block.id} for ${block.todoId}: ${spanText(block)}, ${block.pinned ? "pinned" : "not pinned"}${done}.`;
}

async function linkEvent(call: Call): Promise<string> {
  const { fields } = call;
  const path = `/api/calendar/events/${segment(fields, "calendarId", "link_event")}/${segment(fields, "eventId", "link_event")}`;
  const { owner, board, unlink, ignore, reason } = fields;
  if (ignore !== undefined) {
    const { ignored } = await send(call, "ignoring the event", "PATCH", path, { owner, reason, ignored: ignore });
    return ignored ? "The event no longer takes up time when work is planned." : "The event takes up time again when work is planned.";
  }
  if (unlink === true) {
    const { todoId } = await send(call, "unlinking the event", "DELETE", `${path}/todo`, { owner, reason });
    return `The event and ${todoId} no longer follow each other.`;
  }
  const { todoId } = await send(call, "turning the event into a Todo", "POST", `${path}/todo`, { owner, reason, board });
  return `The event is ${todoId}.`;
}

/** The gateway decides what may not be skipped, and its reason is the agent's answer (plan call C39). */
async function skip(call: Call): Promise<string> {
  const todo = segment(call.fields, "todoId", "skip");
  const what = `skipping ${decodeURIComponent(todo)}`;
  const { todoId, periodStart } = await send(call, what, "POST", `/api/calendar/occurrences/${todo}/skip`, { reason: call.fields.reason });
  return `Skipped ${todoId}, the one for ${periodStart}: that Todo is cancelled, and the next one comes as usual.`;
}

async function run(call: Call): Promise<string> {
  const { timeoutMs } = call.ctx;
  const patient = { ...call, ctx: { ...call.ctx, timeoutMs: timeoutMs ?? RUN_TIMEOUT_MS } };
  const reply = await send(patient, "starting a scheduler run", "POST", "/api/calendar/runs", call.fields);
  if (reply.skipped === "runs_off") return "No run started: AI runs are switched off for this calendar (settings, runs.enabled).";
  if (reply.skipped) return `No run started: ${String(reply.skipped).replace(/_/g, " ")}.`;
  return reply.followUp ? "A run is already going; another follows it." : `Scheduler run ${reply.runId} started.`;
}

async function replanFromNow(call: Call): Promise<string> {
  const reply = await send(call, "planning again from now", "POST", "/api/calendar/replan-from-now", call.fields);
  return `Planned again from now: ${(reply.released as unknown[]).length} unfinished blocks let go, ${reply.added} added, ${reply.moved} moved, ${reply.removed} removed.`;
}

/** What `settings` takes. Anything else is refused: a change sent outside `set` or `limits` would otherwise read as a read. */
const SETTINGS_ARGS = ["owner", "set", "limits", ...HOURS_ARGS];

/**
 * `settings`: read a calendar's settings, or change them. A change is the form's own write, so the file's comments, unknown
 * keys and rules stay and a file with a mistake is refused; the version is read here, and once more if somebody wrote in between.
 * `limits` are the instance's, in config.yaml, which the gateway lets only the operator write (plan call 12). A call changes
 * one or the other, never both: one that failed half way would leave the agent told of one and not the other.
 */
async function settings(call: Call): Promise<string> {
  const { set, limits, owner } = call.fields;
  const stray = Object.keys(call.fields).filter((name) => !SETTINGS_ARGS.includes(name));
  if (stray.length > 0) {
    throw new HundredfoldMcpToolError(
      `settings does not take ${stray.join(", ")}. To change a calendar's settings send set: { "runs.enabled": false }; to change the instance's limits send limits: { monthlyUsd: 20 }; to read them send neither.`,
    );
  }
  const hours = HOURS_ARGS.some((name) => call.fields[name] !== undefined);
  if (set === undefined && limits === undefined && !hours) return await readAll(call);
  if ([set !== undefined, limits !== undefined, hours].filter(Boolean).length > 1) {
    throw new HundredfoldMcpToolError(
      "settings changes one of set (the calendar's settings), limits (the instance's) or timeZone, defaultSchedule and schedule (its hours) in a call, not both of two; send one call for each.",
    );
  }
  if (hours) return changeHours(call);
  if (limits !== undefined) await send(call, "changing the instance's limits", "PATCH", "/api/calendar/limits", { set: limits });
  else await changeSettings(call, set);
  return changedText(owner === undefined ? undefined : String(owner), set as Fields | undefined, limits as Fields | undefined);
}

/** The file's settings, then the zone and hours that are kept beside it. */
async function readAll(call: Call): Promise<string> {
  const file = await readSettings(call);
  const hours = await send(call, "the calendar's time zone and schedules", "GET", `/api/calendar/settings?${query(call.fields, "owner")}`);
  return settingsText(file) + hoursText(hours as unknown as HoursReply, file.may?.changeSettings === true);
}

const readSettings = async (call: Call): Promise<SettingsReply> =>
  await send(call, "the calendar's settings", "GET", `/api/calendar/config?${query(call.fields, "owner")}`) as unknown as SettingsReply;

interface Issue { message?: string; key?: string | null; line?: number | null }

/**
 * A refusal of a change to the file: why, then each problem with its line where there is one. The gateway says whether the
 * value was the fault or the file already was, and an agent that is told which knows whether to try another value or to
 * hand the file to its owner.
 */
function refusedChange(status: number, body: unknown): HundredfoldMcpToolError {
  const reply = (body && typeof body === "object" ? body : {}) as { error?: string; problems?: string[]; issues?: Issue[] };
  const found = Array.isArray(reply.issues) && reply.issues.length > 0
    ? reply.issues.map((issue) => `${issue.line ? `line ${issue.line}: ` : ""}${issue.message ?? issue.key ?? "a problem"}`)
    : Array.isArray(reply.problems) ? reply.problems : [];
  if (status !== 422 || found.length === 0) return gatewayFailure("changing the settings", status, body);
  return new HundredfoldMcpToolError(`changing the settings refused (422): ${reply.error ?? "the file would have problems"}. ${found.join("; ")}.`);
}

async function changeSettings(call: Call, set: unknown): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const current = await readSettings(call);
    const reply = await gatewayRequest(call.ctx, "PATCH", "/api/calendar/config", { owner: call.fields.owner, set, expectedVersion: current.version });
    if (attempt === 0 && reply.status === 409 && (reply.body as Fields | null)?.code === "version_conflict") continue;
    if (reply.status >= 400) throw refusedChange(reply.status, reply.body);
    return;
  }
}

const OPS: Readonly<Record<string, (call: Call) => Promise<string>>> = {
  read, set_todo: setTodo, busy, time_off: timeOff, override, work_block: workBlock, skip, link_event: linkEvent, run,
  replan_from_now: replanFromNow, settings, repeat,
  // Through a function, since this file and that one name each other and one is read first.
  changes: (call) => changes(call),
};

export function buildCalendarTools(): HundredfoldMcpTool[] {
  return [{
    name: "calendar",
    description: "Read or change a user's calendar. op read takes from/to; other ops take args (see calendar skill); busy needs no title unless kind is event; errors name missing fields.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: Object.keys(OPS) },
        owner: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        todoId: { type: "string" },
        args: {
          type: "object",
          properties: {
            ranges: {
              type: "array",
              items: { type: "string" },
              description: "override: the hours taken out of the day; 13:00-15:00 blocks early afternoon",
            },
          },
        },
        reason: { type: "string" },
      },
      required: ["op"],
    },
    handler: async ({ op, args, ...own }, ctx) => {
      assertIdentity(ctx);
      const handle = OPS[String(op)];
      if (!handle) throw new HundredfoldMcpToolError(`op must be one of ${Object.keys(OPS).join(", ")}`);
      return handle({ ctx, fields: { ...(args as Fields | undefined), ...own } });
    },
  }];
}
