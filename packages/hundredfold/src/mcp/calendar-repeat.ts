import { HundredfoldMcpToolError } from "./toolkit.js";
import { ANY_TIME_FLEX } from "../calendar/preferred-time.js";
import { send, segment, without, query, type Call } from "./calendar-tools.js";
import { flexText } from "./calendar-text.js";
import { ordersText } from "./calendar-orders-text.js";
import type { OrdersReply } from "../calendar/orders/view.js";

/**
 * `calendar` op `repeat`: a user's repeating Todos, over the routes the app's editor uses (`/api/calendar/series`). The
 * gateway decides what a rule may be and whose board a repeat may use, so a private board's repeat is refused or withheld
 * here exactly as it is there. What `args` hold is in the shipped skill `calendar`.
 */

type Row = Record<string, unknown>;

const oneLine = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

const UNITS: Readonly<Record<string, string>> = { daily: "day", weekly: "week", monthly: "month" };

/** A rule in words: "every 2 weeks on mon, thu". */
function ruleText(rule: Row): string {
  const interval = Number(rule.interval) || 1;
  const unit = UNITS[String(rule.freq)] ?? String(rule.freq);
  const every = interval === 1 ? (rule.freq === "daily" ? "every day" : `every ${unit}`) : `every ${interval} ${unit}s`;
  if (Array.isArray(rule.days)) return `${every} on ${rule.days.join(", ")}`;
  if (rule.monthDay !== undefined) return `${every} on day ${String(rule.monthDay)}`;
  return every;
}

/** What a repeat is doing: paused or not, how many Todos are open, and its next day. */
function standingText(series: Row): string {
  const open = Number(series.openCount) || 0;
  const late = Number(series.overdueCount) || 0;
  return [
    series.paused === true && "paused",
    `${plural(open, "open Todo")}${late > 0 ? `, ${late} overdue` : ""}`,
    series.nextPeriod ? `next ${String(series.nextPeriod)}` : "",
  ].filter(Boolean).join(", ");
}

/** What a repeat's Todos are made as: its length and whom they go to. */
function templateText(template: Row): string {
  return `${template.estimateMin ? `, ${String(template.estimateMin)} minutes each` : ""}${template.assignee ? `, handed to ${String(template.assignee)}` : ""}`;
}

/** When a repeat's Todos are made, after its rule: at a fixed time, or around a preferred one, or neither, and where its end is. */
function whenText(series: Row, template: Row): string {
  if (series.fixedTime) return ` at ${String(series.fixedTime)}`;
  if (!template.preferredTime) return "";
  return template.preferredFlexMin === ANY_TIME_FLEX ? ` ${flexText(ANY_TIME_FLEX)}` : ` around ${String(template.preferredTime)}, ${flexText(template.preferredFlexMin)}`;
}

/** What is wrong with a repeat: what stops it is said to, and a problem of its project, which does not, is only said. */
function troubleText(problem: Row | null | undefined): string {
  if (!problem?.message) return "";
  return String(problem.code).startsWith("project_") ? ` ${String(problem.message)}` : ` Stuck: ${String(problem.message)}`;
}

/** Where its Todos are made: the board, or the project on it, as `board` takes it. */
const placeText = (series: Row): string => String((series.project as Row | null | undefined)?.ref ?? series.board);

/** One repeat as an agent reads it: its line, then a line for each of its orders. */
export function seriesText(series: Row, after = ""): string {
  return `${seriesLine(series)}${after}${ordersText(series.orders as OrdersReply | undefined, "  ")}`;
}

/** Its id first, then what it makes and when, then what is wrong with it. */
function seriesLine(series: Row): string {
  const trouble = troubleText(series.problem as Row | null | undefined);
  const standing = standingText(series);
  if (series.private === true) {
    return `${String(series.id)} (a repeating Todo on a board you may not read; its words are withheld), ${ruleText(series.rule as Row)}: ${standing}.${trouble}`;
  }
  const template = (series.template ?? {}) as Row;
  const to = series.endsOn ? ` until ${String(series.endsOn)}` : "";
  const at = whenText(series, template);
  const kind = series.kind === "skippable" ? "skippable" : "must-do";
  const under = typeof series.parentId === "string" ? ` as sub-Todos of ${series.parentId}` : "";
  return `${String(series.id)} "${oneLine(template.title) || "(untitled)"}" on ${placeText(series)}${under}, ${ruleText(series.rule as Row)}${at} from ${String(series.startsOn)}${to}, ${kind}${templateText(template)}: ${standing}.${trouble}`;
}

async function list(call: Call): Promise<string> {
  const reply = await send(call, "reading the repeating Todos", "GET", `/api/calendar/series?${query(call.fields, "owner", "board", "parentId")}`);
  const series = (reply.series as Row[] | undefined) ?? [];
  if (series.length === 0) return `${String(reply.owner)} has no repeating Todos.`;
  return [`Repeating Todos of ${String(reply.owner)}:`, ...series.map((row) => `- ${seriesText(row)}`)].join("\n");
}

/** How many open Todos the repeat has made, as the list says (none for one the caller is not shown, which the gateway then answers). */
async function openTodosOf(call: Call): Promise<number> {
  const reply = await send(call, "reading the repeating Todos", "GET", `/api/calendar/series?${query(call.fields, "owner")}`);
  const found = ((reply.series as Row[] | undefined) ?? []).find((row) => row.id === call.fields.id);
  return Number(found?.openCount) || 0;
}

/** What ending a repeat does to the Todos it made, which the app asks its user before it deletes one. */
async function end(call: Call): Promise<string> {
  const { fields } = call;
  const id = segment(fields, "id", "repeat");
  const { closeOpen } = fields;
  if (closeOpen !== undefined && typeof closeOpen !== "boolean") throw new HundredfoldMcpToolError("closeOpen must be true or false");
  const open = closeOpen === undefined ? await openTodosOf(call) : 0;
  if (open > 0) {
    throw new HundredfoldMcpToolError(
      `${fields.id} has ${plural(open, "open Todo")}. Ending it stops it making Todos, and leaves them open (closeOpen: false) or closes them with it (closeOpen: true), except any with open sub-Todos, that somebody is working on or that are on a board you may not change. Say which.`,
    );
  }
  const reply = await send(call, "ending the repeating Todo", "DELETE", `/api/calendar/series/${id}`, {
    owner: fields.owner, reason: fields.reason, ...(closeOpen === undefined ? {} : { closeOpen }),
  });
  return `Ended repeating Todo ${fields.id}: it makes no more Todos.${endedText(Number(reply.closed) || 0, Number(reply.left) || 0, closeOpen === true)}`;
}

/** What became of the open Todos: how many were closed with it and how many stay open, and why when it was asked to close them. */
function endedText(closed: number, left: number, asked: boolean): string {
  const made = closed > 0 ? ` ${plural(closed, "open Todo")} closed with it.` : "";
  if (left === 0) return made;
  const [is, has] = left === 1 ? ["is", "has"] : ["are", "have"];
  if (asked) return `${made} ${plural(left, "open Todo")} could not be closed and stay open: ${has} open sub-Todos, ${is} being worked on or ${is} on a board you may not change.`;
  return `${made} ${plural(left, "open Todo")} stay${left === 1 ? "s" : ""} open as ${left === 1 ? "it is" : "they are"}.`;
}

/** What a change reaches: its orders at once, and everything else from the next Todo on. */
function reachText(body: Row): string {
  const orders = body.orders === undefined ? "" : " An order applies at once, to its open Todos too.";
  const other = Object.keys(without(body, "owner", "reason", "orders", "confirm")).length === 0 ? "" : " A change applies to the Todos it makes from now on, not to ones already made, except that a repeat that starts its agent also moves the ones not yet started to its new time, agent or switch. A change starts nobody at that moment.";
  return `${other}${orders}`;
}

/** Make (no `id`), change (`id`) or pause (`id`, `paused: true`) one. `reason` is the change record's. */
async function write(call: Call): Promise<string> {
  const { fields } = call;
  const body = without(fields, "id", "remove", "closeOpen");
  const creating = fields.id === undefined;
  const reply = creating
    ? await send(call, "making the repeating Todo", "POST", "/api/calendar/series", body)
    : await send(call, "changing the repeating Todo", "PATCH", `/api/calendar/series/${segment(fields, "id", "repeat")}`, without(body, "owner"));
  const series = reply.series as Row;
  const lead = creating ? "Made repeating Todo" : fields.paused === true ? "Paused repeating Todo" : "Changed repeating Todo";
  return `${lead} ${seriesText(series, creating ? "" : reachText(body))}`;
}

export async function repeat(call: Call): Promise<string> {
  const { fields } = call;
  if (fields.remove !== undefined && fields.remove !== true) throw new HundredfoldMcpToolError("remove must be true");
  if (fields.remove === true) return end(call);
  if (fields.id === undefined) {
    // A read is a call with nothing to make; `board` and `parentId` (a Todo) narrow it.
    return Object.keys(without(fields, "owner", "board", "parentId", "reason")).length === 0 ? list(call) : write(call);
  }
  if (Object.keys(without(fields, "id", "owner", "reason")).length === 0) {
    throw new HundredfoldMcpToolError("repeat with an id needs what to change, or remove: true to end it");
  }
  return write(call);
}
