import { whyText } from "../calendar/not-scheduled.js";
import { ANY_TIME_FLEX } from "../calendar/preferred-time.js";
import type { EndRef, OrdersReply } from "../calendar/orders/view.js";
import { endWords, ordersText } from "./calendar-orders-text.js";

/** A calendar as an agent reads it: one line per item, in the calendar's own time zone (contracts/mcp-calendar.md). */

type Row = Record<string, unknown>;

export interface CalendarReply {
  owner: string;
  /** Whether its owner has turned it on. */
  enabled: boolean;
  timeZone: string;
  from: string;
  to: string;
  schedules: Row[];
  overrides: Row[];
  busy: Row[];
  external: Row[];
  blocks: Row[];
  deadlines: Row[];
  /** The occurrences of repeating Todos still to come, which are not Todos yet. */
  previews?: Row[];
  unscheduled: Row[];
  atRisk: Row[];
  sync: Row;
}

/** A title on one line, so nothing in it can pass for another item. */
const oneLine = (value: unknown, none = "(untitled)"): string =>
  (typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim() : none);

export function minutesText(min: unknown): string {
  const total = Number(min);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return [hours > 0 ? `${hours}h` : "", rest > 0 || hours === 0 ? `${rest}m` : ""].filter(Boolean).join(" ");
}

interface Local { day: string; weekday: string; time: string }

type Clock = (instant: unknown) => Local;

/** An instant as the wall clock of a zone reads it. */
function clockOf(timeZone: string): Clock {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  return (instant) => {
    const parts = Object.fromEntries(format.formatToParts(new Date(instant as string | number)).map(({ type, value }) => [type, value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday!, time: `${parts.hour}:${parts.minute}` };
  };
}

const dayText = ({ weekday, day }: Local): string => `${weekday} ${day}`;

/** The last day an all-day item covers: its end is the midnight after. */
const lastDay = (clock: Clock, end: unknown): Local => clock(Date.parse(String(end)) - 1);

function whenText(clock: Clock, item: Row): string {
  const start = clock(item.start);
  if (item.allDay) {
    const last = lastDay(clock, item.end);
    return `${dayText(start)}${last.day === start.day ? "" : ` to ${dayText(last)}`} all day`;
  }
  const end = clock(item.end);
  if (end.day === start.day) return `${dayText(start)} ${start.time}–${end.time}`;
  const midnight = end.time === "00:00" && lastDay(clock, item.end).day === start.day;
  return `${dayText(start)} ${start.time}–${midnight ? "24:00" : `${end.time} ${dayText(end)}`}`;
}

const tags = (...parts: Array<string | false | undefined>): string => `[${parts.filter(Boolean).join(", ")}]`;

/** Several earlier ends, each said once. */
const endsText = (ends: unknown): string => [...new Set((ends as Array<EndRef | null>).map(endWords))].join(" and ");

/** What an order says of a block: what set where it is, and that it is not kept. */
const orderTags = ({ after, outOfOrder }: Row): Array<string | false> => [
  Array.isArray(after) && `after ${endsText(after)}`, outOfOrder === true && "out of order",
];

/** One whose Todo the reader may not read carries none: it is busy time, and there is nothing to do with it by id. */
function blockText(block: Row): string {
  if (!block.todoId) return `Busy ${tags("block")}`;
  return `${oneLine(block.title)} ${tags(
    `block ${block.id}`, String(block.todoId), block.source === "fixed" && "fixed time", block.source !== "fixed" && block.pinned === true && "pinned",
    Number(block.doneMin) > 0 && `${minutesText(block.doneMin)} done`, block.todoDone === true && "Todo done",
    !!block.deadlineState && block.deadlineState !== "on_track" && stateText(block.deadlineState), block.private === true && "private",
    ...orderTags(block),
  )}`;
}

/** What an untitled busy row is called, which is also what a reader who may not see its title is shown. */
const busyName = (busy: Row): string => (busy.kind === "block" ? "Block time" : "Busy");

/** Whole days are "Days off", whatever an older row's title says. */
export const busyTitle = (busy: Row): string => (busy.allDay === true && (busy.title === "Time off" || !busy.title) ? "Days off" : oneLine(busy.title, busyName(busy)));

function busyText(busy: Row): string {
  const note = typeof busy.note === "string" && busy.note.trim() ? ` (${oneLine(busy.note)})` : "";
  return `${busyTitle(busy)} ${tags(
    `busy ${busy.id}`, busy.kind === "event" && "fixed event", busy.kind === "block" && "block time", !!busy.repeat && "repeats",
  )}${note}`;
}

function eventText(event: Row): string {
  return `${oneLine(event.title, "Busy")} ${tags(
    "event", !!event.eventId && `calendarId ${event.calendarId}`, !!event.eventId && `eventId ${event.eventId}`,
    !!event.todoId && String(event.todoId), event.todoDone === true && "Todo done", event.busy === false && "free", event.ignored === true && "ignored",
  )}`;
}

const stateText = (state: unknown): string => String(state).replace(/_/g, " ");

const MINUTES = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** What a set of sorted ranges leaves of a day: the hours closed, given the hours open, and the other way round. */
export function restOfDay(ranges: ReadonlyArray<readonly [string, string]>): Array<[string, string]> {
  const rest: Array<[string, string]> = [];
  let at = "00:00";
  for (const [from, to] of ranges) {
    if (MINUTES(from) > MINUTES(at)) rest.push([at, from]);
    at = to;
  }
  if (MINUTES(at) < 24 * 60) rest.push([at, "24:00"]);
  return rest;
}

function overrideText(override: Row): string {
  const reason = override.reason ? ` (${oneLine(override.reason)})` : "";
  if (override.kind === "off") return `${override.date} day off${reason}`;
  const closed = restOfDay(override.ranges as Array<[string, string]>).map(([from, to]) => `${from}–${to}`);
  return `${override.date} no work ${closed.join(", ")}${reason}`;
}

function deadlineText(clock: Clock, deadline: Row): string {
  const due = clock(deadline.dueAt);
  // A date-only deadline is the UTC date of its instant, whatever the zone.
  const when = deadline.dateOnly ? String(deadline.dueAt).slice(0, 10) : `${dayText(due)} ${due.time}`;
  return `${when} ${oneLine(deadline.title)} ${tags(String(deadline.todoId), String(deadline.kind), !!deadline.state && stateText(deadline.state))}`;
}

/** A repeat's occurrence that is not a Todo yet: its day, its time if it has one, and that it has no number to act on. */
function previewText(clock: Clock, preview: Row): string {
  const title = preview.private === true ? "(a repeating Todo you may not read)" : oneLine(preview.title);
  const when = preview.start
    ? `${dayText(clock(preview.start))} ${clock(preview.start).time}–${clock(preview.end).time}`
    : `${String(preview.date)} any time`;
  return `${when} ${title} ${tags(`repeating ${String(preview.seriesId)}`, "not a Todo yet", preview.planned === true && "time chosen by the calendar")}`;
}

function riskText(item: Row): string {
  if (item.kind === "held") return `held: it waits for ${endWords(item.earlier as EndRef | null)}, which was cancelled, so a person has to choose`;
  if (item.kind === "out_of_order") return `out of order: it comes after ${endWords(item.earlier as EndRef | null)} but is planned to start before that ends`;
  if (item.kind === "deadline") return `${stateText(item.state)}, ${minutesText(item.shortfallMin)} short${item.reason ? `: ${oneLine(item.reason)}` : ""}`;
  if (item.kind === "unplaced") return `${minutesText(item.min)} not placed: ${whyText(item.why)}`;
  if (item.kind === "needs_estimate") return "needs an estimate";
  return `its block overlaps ${((item.with ?? {}) as Row).kind === "todo" ? `the block of ${((item.with ?? {}) as Row).id}` : "time that is taken"}`;
}

const section = (heading: string, lines: string[]): string[] => (lines.length > 0 ? [heading, ...lines.map((line) => `- ${line}`)] : []);

function syncText(clock: Clock, sync: Row): string[] {
  if (!sync.connected || !sync.lastError) return [];
  const last = sync.lastSyncAt ? clock(sync.lastSyncAt) : undefined;
  return [`Google Calendar is not syncing${last ? `, last read ${dayText(last)} ${last.time}` : ""}: ${oneLine(sync.lastError)}`];
}

/** What an agent must pass on about a calendar its owner has not turned on. */
const NOT_ON = "This calendar is not turned on, so nothing is planned on it until its owner turns it on in the app, under Calendar.";

/** Why a Todo has no time: one that waits for another names it, where the reader is told it. */
function unplannedText(row: Row): string {
  if (!row.reason) return "";
  return row.waitsFor ? `: waiting for ${endsText(row.waitsFor)}` : `: ${whyText(row.reason)}`;
}

export function calendarText(view: CalendarReply): string {
  const clock = clockOf(view.timeZone);
  const items = [
    ...view.blocks.map((row) => [row, blockText(row)] as const),
    ...view.busy.map((row) => [row, busyText(row)] as const),
    ...view.external.map((row) => [row, eventText(row)] as const),
  ].sort(([a], [b]) => Date.parse(String(a.start)) - Date.parse(String(b.start)));
  const first = dayText(clock(view.from));
  const last = dayText(lastDay(clock, view.to));
  return [
    `Calendar of ${view.owner}, ${first === last ? first : `${first} to ${last}`}, times in ${view.timeZone}`,
    ...(view.enabled ? [] : [NOT_ON]),
    ...(items.length > 0 ? items.map(([row, text]) => `${whenText(clock, row)} ${text}`) : ["Nothing on it in this range."]),
    ...section("Changed hours:", view.overrides.map(overrideText)),
    ...section("Deadlines:", view.deadlines.map((row) => deadlineText(clock, row))),
    ...section("Repeating Todos to come, not Todos yet:", (view.previews ?? []).map((row) => previewText(clock, row))),
    ...section("At risk:", view.atRisk.map((row) =>
      `${oneLine(row.title)} ${tags(row.todoId ? String(row.todoId) : `repeating ${String(row.seriesId)}`)} ${riskText(row)}`)),
    ...section("Not scheduled:", view.unscheduled.map((row) =>
      `${oneLine(row.title)} ${tags(String(row.todoId))}${row.remainingMin === null ? "" : ` ${minutesText(row.remainingMin)} left`}${unplannedText(row)}`)),
    ...section("Schedules:", view.schedules.map((row) => `${oneLine(row.name)} ${tags(String(row.id))}`)),
    ...syncText(clock, view.sync),
  ].join("\n");
}

function effortText(view: Row): Array<string | false> {
  return [
    view.estimateMin === null ? "no estimate" : `estimate ${minutesText(view.estimateMin)} (${view.estimateKind})`,
    Number(view.progressMin) > 0 && `${minutesText(view.progressMin)} done`,
    view.remainingMin !== null && `${minutesText(view.remainingMin)} left`,
  ];
}

/** One block of a Todo's Planned line, in the zone of the calendar it is on. */
function plannedBlockText(clock: Clock, block: Row): string {
  const start = clock(block.start);
  const end = clock(block.end);
  return `${dayText(start)} ${start.time}–${end.day === start.day ? end.time : `${end.time} ${dayText(end)}`}`;
}

/** Where a Todo is on the calendar, or why it is not: the Planned line of its page, as words (plan call C62). */
export function plannedText(planned: Row | null | undefined): string | undefined {
  if (!planned) return undefined;
  if (planned.state === "not_scheduled") return `Not scheduled: ${String(planned.text)}`;
  const clock = clockOf(String(planned.timeZone));
  const blocks = (planned.blocks as Row[]).map((block) => plannedBlockText(clock, block));
  const [next, ...more] = blocks;
  const rest = planned.rest as Row | undefined;
  return [
    `${planned.atFixedTime ? "At its fixed time" : "Planned"}: ${next}${more.length > 0 ? ` and ${more.length} more (${more.join(", ")})` : ""}`,
    rest ? `${minutesText(rest.min)} not placed: ${String(rest.text)}` : undefined,
    planned.preferredNote ? String(planned.preferredNote) : undefined,
  ].filter(Boolean).join(". ");
}

/** How far a preferred time may move, in words. */
export function flexText(flexMin: unknown): string {
  if (flexMin === 1440) return "any time that day";
  const min = Number(flexMin);
  return `give or take ${min % 60 === 0 ? `${min / 60} hour${min === 60 ? "" : "s"}` : `${min} minutes`}`;
}

/** A Todo's preferred time as one part of its line; false for a Todo with none. */
const preferredPart = (view: Row): string | false =>
  !!view.preferredTime && (view.preferredFlexMin === ANY_TIME_FLEX ? "preferred time any time that day" : `preferred time around ${view.preferredTime}, ${flexText(view.preferredFlexMin)}`);

/** A line with the Todo's orders after it, as a sentence of their own. */
function withOrders(line: string, orders: unknown): string {
  const said = ordersText(orders as OrdersReply | undefined);
  return said ? `${line.replace(/\.$/, "")}.${said}` : line;
}

/** A Todo's scheduling fields in one line. */
export function scheduleText(view: Row): string {
  const planned = plannedText(view.planned as Row | null | undefined);
  const line = `${view.todoId} on the calendar of ${view.owner}: ${[
    ...effortText(view),
    view.autoSchedule ? "auto-scheduled" : "not auto-scheduled",
    !!view.fixedStart && `fixed at ${view.fixedStart} for ${minutesText(view.fixedDurationMin)}`,
    preferredPart(view),
    view.noChunks ? "in one block" : !!view.minChunkMin && `blocks of at least ${minutesText(view.minChunkMin)}`,
    !!view.dailyCapMin && `at most ${minutesText(view.dailyCapMin)} a day`,
    !!view.scheduleId && `schedule ${view.scheduleId}`,
    `${view.deadlineKind} deadline`,
    !!view.deadlineState && stateText(view.deadlineState),
  ].filter(Boolean).join(", ")}${planned ? `. ${planned}` : ""}${view.calendarEnabled === false ? `. ${NOT_ON}` : ""}`;
  return withOrders(line, view.orders);
}
