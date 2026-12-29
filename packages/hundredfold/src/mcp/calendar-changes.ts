import { query, segment, send, type Call, type Fields } from "./calendar-tools.js";

/**
 * `changes`: why the calendar is as it is. With no `runId`, what changed on it lately (GET /api/calendar/changes); with one, that
 * run's record (GET /api/calendar/runs/:id): its summary, what it changed and why, what it was refused and what is at risk. It
 * adds no route and no right: each reader is told what those routes tell them, and where a reply holds no reason because the
 * reader may not have it, this says so plainly rather than leaving it to read as "no reason given".
 */

type Row = Record<string, unknown>;

const WITHHELD = "a reason is withheld: it may name something you may not read";

const one = (value: unknown): string => String(value ?? "").replace(/\s+/g, " ").trim();

const instant = (value: unknown): string => one(value).replace(/:\d\d(\.\d+)?Z$/, "Z");

/** A block's place, or a run's span, as `from to` in UTC. */
function spanOf(image: unknown): string | undefined {
  const { start, end } = (image ?? {}) as Row;
  return typeof start === "string" && typeof end === "string" ? `${instant(start)} to ${instant(end)}` : undefined;
}

/** What happened to a thing, from what it was and what it became: where it was, where it is. */
function movement(before: unknown, after: unknown): string {
  const was = spanOf(before);
  const now = spanOf(after);
  if (was && now) return was === now ? `stayed at ${now}` : `from ${was} to ${now}`;
  if (now) return `to ${now}`;
  return was ? `from ${was}` : "";
}

function verb(change: Row): string {
  if (change.before === null || change.before === undefined) return "added";
  if (change.after === null || change.after === undefined) return "removed";
  return "changed";
}

const sentence = (...parts: Array<string | false | undefined>): string => parts.filter(Boolean).join(" ");

function whoText(change: Row): string {
  if (typeof change.runId === "string") return `by run ${change.runId}`;
  return `by ${one(change.actor)} (${one(change.source)})`;
}

function reasonText(change: Row): string {
  // The gateway says when it holds a reason back, so that none given and none for this reader are not the same.
  if (change.reasonWithheld === true) return `Why: ${WITHHELD}.`;
  return typeof change.reason === "string" && change.reason.trim() ? `Why: ${one(change.reason)}` : "Why: none recorded.";
}

function changeLine(change: Row): string {
  const title = change.title ? ` "${one(change.title)}"` : "";
  const about = change.todoId ? ` [${one(change.todoId)}]` : "";
  const what = `${one(change.entity)} ${one(change.entityId)}${title}${about}`;
  return `- ${instant(change.at)} ${sentence(verb(change), what, movement(change.before, change.after), whoText(change))}. ${reasonText(change)}`;
}

async function recent(call: Call): Promise<string> {
  const reply = await send(call, "reading the changes", "GET", `/api/calendar/changes?${query(call.fields, "owner", "since", "source", "limit")}`);
  const changes = (reply.changes ?? []) as Row[];
  if (changes.length === 0) return `Nothing has changed lately on the calendar of ${reply.owner}, by anyone but its owner.`;
  return [`Changes to the calendar of ${reply.owner}, newest first, times in UTC:`, ...changes.map(changeLine)].join("\n");
}

function appliedLine(change: Row): string {
  const title = change.title ? ` "${one(change.title)}"` : "";
  const block = change.blockId ? ` block ${one(change.blockId)}` : "";
  const place = change.op === "estimate" ? estimateText(change) : movement(change.before, change.after);
  return `- ${sentence(one(change.op), `${one(change.todoId)}${title}${block}`, place)}. ${runWhy(change.why)}`;
}

function estimateText(change: Row): string {
  const minutes = (image: unknown): string => {
    const value = ((image ?? {}) as Row).estimateMin;
    return typeof value === "number" ? `${value} min` : "none";
  };
  return `estimate from ${minutes(change.before)} to ${minutes(change.after)}`;
}

/** The gateway blanks the words of a run this reader may not have, and a run always gives its reason, so none here is one withheld. */
const runWhy = (why: unknown): string => (one(why) ? `Why: ${one(why)}` : `Why: ${WITHHELD}.`);

function refusedLine(item: Row): string {
  const proposed = (item.change ?? {}) as Row;
  const title = item.title ? ` "${one(item.title)}"` : "";
  const span = proposed.start && proposed.end ? `${instant(proposed.start)} to ${instant(proposed.end)}` : undefined;
  return `- ${sentence(one(proposed.op), `${one(proposed.todoId)}${title}`, span)}: refused (${one(item.rule)}): ${one(item.reason)}. ${runWhy(proposed.why)}`;
}

function riskLine(item: Row): string {
  const title = item.title ? ` "${one(item.title)}"` : "";
  return `- ${one(item.todoId)}${title}: ${one(item.kind).replace(/_/g, " ")}`;
}

function section(heading: string, lines: string[]): string[] {
  return lines.length === 0 ? [] : ["", `${heading}:`, ...lines];
}

export function runHead(run: Row): string {
  const by = [run.employee, run.engine, run.model].filter(Boolean).map(one).join(", ");
  const ended = run.endedAt ? `, ended ${instant(run.endedAt)}` : "";
  // A skipped run that has words of its own (a member's allowance) gives its reason there, in the summary.
  const why = run.failReason ?? (run.status === "skipped" && run.summary ? null : run.skipReason);
  return `Run ${run.id} of ${run.owner}: ${one(run.status)}${why ? ` (${one(why).replace(/_/g, " ")})` : ""}, ${one(run.trigger)}, started ${instant(run.startedAt)}${ended}${by ? `, by ${by}` : ""}. Times in UTC.`;
}

function summaryText(run: Row, withheld: boolean): string[] {
  if (withheld) return [`Summary: ${WITHHELD}.`];
  return run.summary ? ["Summary:", String(run.summary).trim()] : ["Summary: none."];
}

async function oneRun(call: Call): Promise<string> {
  const run = await send(call, "reading the run", "GET", `/api/calendar/runs/${segment(call.fields, "runId", "changes")}`) as Fields;
  const withheld = run.reasonWithheld === true;
  const changes = (run.changes ?? []) as Row[];
  const refused = (run.rejected ?? []) as Row[];
  const atRisk = (run.atRisk ?? []) as Row[];
  const head = [runHead(run), ...summaryText(run, withheld)];
  const none = changes.length + refused.length === 0 ? ["", "It changed nothing."] : [];
  return [
    ...head, ...none,
    ...section("Changed", changes.map(appliedLine)),
    ...section("Refused", refused.map(refusedLine)),
    ...section("At risk", atRisk.map(riskLine)),
  ].join("\n");
}

export async function changes(call: Call): Promise<string> {
  return call.fields.runId === undefined ? recent(call) : oneRun(call);
}
