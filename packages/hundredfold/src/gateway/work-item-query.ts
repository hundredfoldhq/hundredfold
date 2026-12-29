import { normalizeLabelName } from "../work-items/labels.js";
import { parseTodoId } from "../work-items/id.js";
import { SPRINT_FILTER_ALL } from "../work-items/sprint-model.js";
import { stripControlChars } from "../shared/sanitize.js";
import type { SearchWorkItemsFilter, WorkItemSource, WorkItemStatus } from "../work-items/store.js";
import { addDays, canonicalTimeZone, hostTimeZone, isDate, isLocalDateTime, ISO_DATE_OR_INSTANT, localDate, readDateInput, startOfDay } from "../calendar/time.js";
import { MATCH_FIELDS, type DateFilter, type DateWindow, type MatchField, type MatchFilter } from "../work-items/list-match-filters.js";
import { listProjectsOf } from "./project-ref-request.js";

/**
 * Reading the Todo list/search surface off a URL: every query parameter the
 * `/api/work-items` routes accept, validated into a `SearchWorkItemsFilter`
 * before any of it reaches SQL.
 *
 * Split out of `api.ts` so the routes read as routes. The rule throughout is
 * that an unusable parameter is an explicit error, never a silently ignored
 * one — a filter the caller believes is applied but is not returns the wrong
 * Todos and looks like data loss.
 */

const WORK_ITEM_STATUSES: readonly WorkItemStatus[] = ['backlog', 'executing', 'in_review', 'done', 'blocked', 'cancelled'];
const WORK_ITEM_SOURCES: readonly WorkItemSource[] = ['human', 'delegation', 'cron', 'workflow', 'session', 'connector', 'goal'];

export interface WorkItemQueryParams {
  filter: SearchWorkItemsFilter;
  limit: number;
  offset: number;
}

/** Route-side cap for search query/text params (GRS-020a-fix finding 3). The
 *  MCP tools cap earlier with a friendlier error; this is the substrate
 *  backstop so a hostile curl gets a clean 400, never HTTP-parser noise. */
export const SEARCH_QUERY_ROUTE_CHAR_CAP = 1_024;
/** Read a query param with NUL/control bytes stripped (GRS-020a-fix finding 2)
 *  and whitespace trimmed; empty-after-cleaning collapses to null. */
export function readCleanSearchParam(url: URL, name: string): string | null {
  const raw = url.searchParams.get(name);
  if (raw === null) return null;
  const cleaned = stripControlChars(raw).trim();
  return cleaned || null;
}

function readWorkItemStatusParam(url: URL): WorkItemStatus | undefined | null {
  const status = readCleanSearchParam(url, 'status');
  if (!status) return undefined;
  if (!(WORK_ITEM_STATUSES as readonly string[]).includes(status)) return null;
  return status as WorkItemStatus;
}

function readWorkItemSourceParam(url: URL): WorkItemSource | undefined | null {
  const source = readCleanSearchParam(url, 'source');
  if (!source) return undefined;
  if (!(WORK_ITEM_SOURCES as readonly string[]).includes(source)) return null;
  return source as WorkItemSource;
}

const WORK_ITEM_PAGE_DEFAULT_LIMIT = 20;
const WORK_ITEM_PAGE_MAX_LIMIT = 100;

/** A date as a Todo stores it, and whether it names a whole day rather than a time. */
export interface StoredDate { instant: string; dateOnly: boolean }

/**
 * Read a `dueAt` or `startAt` value: an ISO date, an instant with an offset, or a date-time without one, read in
 * `zone`. A value with no time of day is a whole day unless `dateOnly` says otherwise. A whole day is the UTC
 * date of its instant, so one written with a time that falls on another UTC date keeps the day as written.
 */
export function readStoredDate(raw: string, zone: () => string, dateOnly?: boolean): StoredDate | undefined {
  const read = readDateInput(raw, zone);
  if (!read) return undefined;
  const wholeDay = dateOnly ?? read.dateOnly;
  // A date no calendar has (`2026-02-30`) is left as `new Date` rolled it, as it always has been.
  const elsewhere = wholeDay && isDate(read.date) && !read.instant.startsWith(read.date);
  const instant = elsewhere ? `${read.date}T00:00:00.000Z` : read.instant;
  return { instant, dateOnly: wholeDay };
}

/** `startAt` in a create or edit body: absent, null (none, or clear on edit),
 *  or a date or date-time, normalized to an ISO instant. */
export function readStartAtField(
  body: Record<string, unknown>,
  opts: { blankIsNone?: boolean; zone: () => string; dateOnly?: boolean },
): { ok: true; value?: string | null; dateOnly?: boolean } | { ok: false; error: string } {
  if (!Object.prototype.hasOwnProperty.call(body, 'startAt') || body.startAt === null) return { ok: true, value: body.startAt as null | undefined };
  if (opts.blankIsNone && typeof body.startAt === 'string' && !body.startAt.trim()) return { ok: true, value: null };
  const read = typeof body.startAt === 'string' ? readStoredDate(body.startAt.trim(), opts.zone, opts.dateOnly) : undefined;
  if (!read) return { ok: false, error: 'startAt must be an ISO 8601 timestamp or null' };
  return { ok: true, value: read.instant, dateOnly: read.dateOnly };
}

/** `dueDateOnly` and `startDateOnly` in an edit body: a boolean, and only beside the date it describes. */
export function readDateOnlyFlags(body: Record<string, unknown>): { ok: true; dueDateOnly?: boolean; startDateOnly?: boolean } | { ok: false; error: string } {
  for (const [flag, date] of [['dueDateOnly', 'dueAt'], ['startDateOnly', 'startAt']] as const) {
    if (body[flag] === undefined) continue;
    if (typeof body[flag] !== 'boolean') return { ok: false, error: `${flag} must be a boolean` };
    if (!Object.prototype.hasOwnProperty.call(body, date)) return { ok: false, error: `${flag} needs ${date} in the same request` };
  }
  return { ok: true, dueDateOnly: body.dueDateOnly as boolean | undefined, startDateOnly: body.startDateOnly as boolean | undefined };
}

function readWorkItemIntegerParam(
  url: URL,
  name: 'limit' | 'offset',
  fallback: number,
): { ok: true; value: number } | { ok: false; error: string } {
  const raw = url.searchParams.get(name);
  if (raw === null) return { ok: true, value: fallback };
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: `${name} must be a non-negative integer` };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) return { ok: false, error: `${name} must be a safe integer` };
  if (name === 'limit') {
    if (value < 1) return { ok: false, error: 'limit must be at least 1' };
    return { ok: true, value: Math.min(value, WORK_ITEM_PAGE_MAX_LIMIT) };
  }
  return { ok: true, value };
}

function readWorkItemDateParam(
  url: URL,
  name: 'since' | 'until',
): { ok: true; value?: string } | { ok: false; error: string } {
  const raw = readCleanSearchParam(url, name);
  if (!raw) return { ok: true };
  // A window bound has no zone to be read in, so a time in one still needs its offset.
  if (!ISO_DATE_OR_INSTANT.test(raw) || isLocalDateTime(raw)) {
    return { ok: false, error: `${name} must be an ISO date or timezone-qualified ISO timestamp` };
  }
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const expanded = dateOnly
    ? `${raw}T${name === 'since' ? '00:00:00.000' : '23:59:59.999'}Z`
    : raw;
  const parsed = new Date(expanded);
  if (Number.isNaN(parsed.getTime()) || (dateOnly && parsed.toISOString().slice(0, 10) !== raw)) {
    return { ok: false, error: `${name} must be a valid ISO date or timestamp` };
  }
  return { ok: true, value: parsed.toISOString() };
}

/** Each reader fills what it understands and returns the reason it could not,
 *  so the caller stays a list of steps rather than a wall of branches. */
type FilterReader = (url: URL, filter: SearchWorkItemsFilter) => string | undefined;

const readEnumFilters: FilterReader = (url, filter) => {
  const status = readWorkItemStatusParam(url);
  if (status === null) return `status must be one of ${WORK_ITEM_STATUSES.join(', ')}`;
  if (status) filter.status = status;
  const source = readWorkItemSourceParam(url);
  if (source === null) return `source must be one of ${WORK_ITEM_SOURCES.join(', ')}`;
  if (source) filter.source = source;
  return undefined;
};

/** Plain string equality filters — nothing to reject, only to copy across. */
const readNameFilters: FilterReader = (url, filter) => {
  // `rootDepartment`: Todos whose ROOT is in that department (FR-002). A narrowing filter, so it is
  // harmless from any caller; the department-scope gate sets it on every scoped session's list.
  for (const name of ['assignee', 'humanAssignee', 'department', 'createdBy', 'rootDepartment'] as const) {
    const value = readCleanSearchParam(url, name);
    if (value) filter[name] = value;
  }
  return undefined;
};

const readTextFilter: FilterReader = (url, filter) => {
  const text = readCleanSearchParam(url, 'q') ?? readCleanSearchParam(url, 'text');
  if (!text) return undefined;
  if (text.length > SEARCH_QUERY_ROUTE_CHAR_CAP) {
    return `q is too long (${text.length} chars, max ${SEARCH_QUERY_ROUTE_CHAR_CAP}) — shorten the query`;
  }
  filter.text = text;
  return undefined;
};

const readTreeFilters: FilterReader = (url, filter) => {
  for (const [name, key] of [['parent', 'parentId'], ['root', 'rootId'], ['descendantOf', 'descendantOf']] as const) {
    const value = readCleanSearchParam(url, name);
    if (!value) continue;
    try {
      filter[key] = parseTodoId(value);
    } catch {
      return `${name} must be a Todo ID`;
    }
  }
  if (readCleanSearchParam(url, 'rootsOnly') === 'true') filter.rootsOnly = true;
  return undefined;
};

/** `kept` and `home`, the board scopes. Both mirror
 *  `rootsOnly` — a boolean flag is either asserted or absent, so there is no
 *  unusable value to reject. */
const readBoardScopeFilters: FilterReader = (url, filter) => {
  if (readCleanSearchParam(url, 'kept') === 'true') filter.kept = true;
  if (readCleanSearchParam(url, 'home') === 'true') filter.home = true;
  return undefined;
};

const readLabelFilter: FilterReader = (url, filter) => {
  const label = readCleanSearchParam(url, 'label');
  if (!label) return undefined;
  // Ids pass through; display names are normalized to the stored kebab-case.
  if (/^lbl_[0-9a-f]{12}$/.test(label)) {
    filter.label = label;
    return undefined;
  }
  try {
    filter.label = normalizeLabelName(label);
  } catch {
    return 'label must be a label ID (lbl_…) or a name with at least one letter or digit';
  }
  return undefined;
};

/** `sprint` is a sprint id, a sprint name, `active` (the running sprint), `none` (in no sprint)
 *  or `all` (every sprint: no sprint filter at all). Names are matched case-insensitively at the query.
 *  Repeat it to list several (`sprint=none&sprint=active`): a Todo matches any of them. `all` stands alone. */
const SPRINT_WORDS: ReadonlySet<string> = new Set(['active', 'none', SPRINT_FILTER_ALL]);

export function sprintEntries(url: URL): string[] | string {
  const sprints: string[] = [];
  for (const raw of url.searchParams.getAll('sprint')) {
    const sprint = stripControlChars(raw).trim();
    if (!sprint) continue;
    if (sprint.length > 200) return 'sprint must be a sprint ID, a sprint name, active, none or all';
    const entry = SPRINT_WORDS.has(sprint.toLowerCase()) ? sprint.toLowerCase() : sprint;
    if (!sprints.includes(entry)) sprints.push(entry);
  }
  if (sprints.length > 20) return 'sprint lists at most 20 sprints';
  if (sprints.includes(SPRINT_FILTER_ALL) && sprints.length > 1) return 'sprint all stands alone: it already includes every sprint';
  return sprints;
}

const readSprintFilter: FilterReader = (url, filter) => {
  const sprints = sprintEntries(url);
  if (typeof sprints === 'string') return sprints;
  if (sprints.includes(SPRINT_FILTER_ALL)) return undefined;
  if (sprints.length === 1) filter.sprint = sprints[0];
  else if (sprints.length > 1) filter.sprint = sprints;
  return undefined;
};

const MATCH_LIMIT_VALUES = 50;
const MATCH_LIMIT_CHARS = 200;

type ValueRead = { ok: true; value: string } | { ok: false; error: string };
const asIs = (value: string): ValueRead => ({ ok: true, value });
const refusing = (error: string): ValueRead => ({ ok: false, error });

function readLabelValue(value: string): ValueRead {
  if (value === '@none' || /^lbl_[0-9a-f]{12}$/.test(value)) return asIs(value);
  try {
    return asIs(normalizeLabelName(value));
  } catch {
    return refusing('must be a label ID (lbl_…), a name with at least one letter or digit, or @none');
  }
}

function readSprintValue(value: string): ValueRead {
  const word = value.toLowerCase();
  if (word === SPRINT_FILTER_ALL) return refusing('must be a sprint ID, a sprint name, active or none');
  return asIs(word === 'active' || word === 'none' ? word : value);
}

/** How each field's values are checked and normalised. */
const MATCH_VALUE_READERS: Record<MatchField, (value: string) => ValueRead> = {
  assignee: asIs,
  humanAssignee: asIs,
  department: asIs,
  source: (value) => ((WORK_ITEM_SOURCES as readonly string[]).includes(value) ? asIs(value) : refusing(`must be one of ${WORK_ITEM_SOURCES.join(', ')}`)),
  priority: (value) => (/^[0-3]$/.test(value) ? asIs(value) : refusing('must be 0, 1, 2 or 3')),
  sprint: readSprintValue,
  label: readLabelValue,
};

/** The values of one `is.<field>` / `not.<field>` param, or the reason one is unusable. */
function readMatchValues(url: URL, name: string, field: MatchField): string[] | string {
  const values: string[] = [];
  for (const raw of url.searchParams.getAll(name)) {
    const value = stripControlChars(raw).trim();
    if (!value) return `${name} must not be empty`;
    if (value.length > MATCH_LIMIT_CHARS) return `${name} values are at most ${MATCH_LIMIT_CHARS} characters`;
    const read = MATCH_VALUE_READERS[field](value);
    if (!read.ok) return `${name} ${read.error}`;
    if (!values.includes(read.value)) values.push(read.value);
  }
  return values.length > MATCH_LIMIT_VALUES ? `${name} takes at most ${MATCH_LIMIT_VALUES} values` : values;
}

/** The `is.<field>` / `not.<field>` filters: repeated values, any-of / none-of, one `match` entry per param name. */
const readMatchFilters: FilterReader = (url, filter) => {
  const match: MatchFilter[] = [];
  const names = [...new Set([...url.searchParams.keys()].filter((key) => key.startsWith('is.') || key.startsWith('not.')))];
  for (const name of names) {
    const not = name.startsWith('not.');
    const field = name.slice(not ? 4 : 3);
    if (!(MATCH_FIELDS as readonly string[]).includes(field)) return `${name} is not a filter: the fields are ${MATCH_FIELDS.join(', ')}`;
    const values = readMatchValues(url, name, field as MatchField);
    if (typeof values === 'string') return values;
    match.push({ field: field as MatchField, values, not });
  }
  // The refs of `department`, `is.project` and `not.project`, split before this ran (project-ref-request.ts).
  const projects = listProjectsOf(url);
  if (projects) {
    match.push(...projects.match);
    filter.projectBoards = projects.boards;
  }
  if (match.length > 0) filter.match = match;
  return undefined;
};

/** Days in a window: `week` is today and the next 6, `month` today and the next 29. */
const WEEK_DAYS = 7;
const MONTH_DAYS = 30;

function dayWindow(from: string | undefined, to: string | undefined, zone: string): DateWindow {
  const window: DateWindow = {};
  if (from !== undefined) { window.minDay = from; window.minInstant = new Date(startOfDay(from, zone)).toISOString(); }
  if (to !== undefined) {
    window.maxDay = to;
    // The last day a four-digit year has no day after it to stop at: nothing is later, so a time needs no upper bound.
    if (to < '9999-12-31') window.maxInstant = new Date(startOfDay(addDays(to, 1), zone)).toISOString();
  }
  return window;
}

/** A `<from>..<to>` range of days, either end optional. */
function readDayRange(field: string, raw: string, zone: string, words: string): DateFilter | string {
  const range = /^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/.exec(raw);
  if (!range || (range[1] === undefined && range[2] === undefined)) return `${field} must be one of ${words} or a range <from>..<to> of YYYY-MM-DD days`;
  const [, from, to] = range;
  const ends = [from, to].filter((end): end is string => end !== undefined);
  if (!ends.every(isDate)) return `${field} range ends must be real YYYY-MM-DD days`;
  if (ends.length === 2 && ends[0]! > ends[1]!) return `${field} range must not end before it starts`;
  return { kind: 'within', window: dayWindow(from, to, zone) };
}

/** The `start` or `due` word or range as the plain bounds the store compares. `now` and `zone` fix where days begin. */
export function readDateFilterValue(field: 'start' | 'due', raw: string, zone: string, now: number): DateFilter | string {
  const today = localDate(now, zone);
  // Later and overdue: a time against now, a whole day against today.
  const after: DateWindow = { minDay: addDays(today, 1), minInstant: new Date(now + 1).toISOString() };
  const before: DateWindow = { maxDay: addDays(today, -1), maxInstant: new Date(now).toISOString() };
  const known: Record<string, DateFilter> = {
    none: { kind: 'none' },
    today: { kind: 'within', window: dayWindow(today, today, zone) },
    week: { kind: 'within', window: dayWindow(today, addDays(today, WEEK_DAYS - 1), zone) },
    month: { kind: 'within', window: dayWindow(today, addDays(today, MONTH_DAYS - 1), zone) },
    ...(field === 'start' ? { later: { kind: 'within', window: after }, ready: { kind: 'ready', ahead: after } } as const : { overdue: { kind: 'within', window: before } } as const),
  };
  const word = Object.hasOwn(known, raw) ? known[raw] : undefined;
  if (word) return word;
  const words = field === 'start' ? 'today, week, month, none, ready, later' : 'today, week, month, none, overdue';
  return readDayRange(field, raw, zone, words);
}

/** `start` and `due`: a word or a day range, read in `zone` (an IANA name, the host's when left out). */
const readDateFilters: FilterReader = (url, filter) => {
  const asked = (['start', 'due'] as const).filter((name) => url.searchParams.has(name));
  if (asked.length === 0) return undefined;
  const rawZone = readCleanSearchParam(url, 'zone');
  const zone = rawZone === null ? hostTimeZone() : canonicalTimeZone(rawZone);
  if (!zone) return 'zone must be an IANA time zone name';
  const now = Date.now();
  for (const name of asked) {
    const given = url.searchParams.getAll(name);
    if (given.length > 1) return `${name} takes one value`;
    const raw = stripControlChars(given[0] ?? '').trim();
    const read = readDateFilterValue(name, raw, zone, now);
    if (typeof read === 'string') return read;
    filter[name] = read;
  }
  return undefined;
};

const readWindowFilters: FilterReader = (url, filter) => {
  for (const name of ['since', 'until'] as const) {
    const bound = readWorkItemDateParam(url, name);
    if (!bound.ok) return bound.error;
    if (bound.value) filter[name] = bound.value;
  }
  if (filter.since && filter.until && filter.since > filter.until) {
    return 'since must be earlier than or equal to until';
  }
  return undefined;
};

/** `order=closed`: newest-closed first, for the done and cancelled lists. `order=kept`: manual order with the kept (pinned) Todos in front. */
const readOrderFilter: FilterReader = (url, filter) => {
  const order = readCleanSearchParam(url, 'order');
  if (!order) return undefined;
  if (order === 'kept') {
    filter.order = order;
    return undefined;
  }
  if (order !== 'closed') return 'order must be closed or kept';
  // Only done and cancelled have no manual order; elsewhere it would silently drop rank ordering.
  if (filter.status !== 'done' && filter.status !== 'cancelled') return 'order=closed needs status=done or status=cancelled';
  filter.order = order;
  return undefined;
};

const FILTER_READERS: readonly FilterReader[] = [
  readEnumFilters, readNameFilters, readTextFilter, readTreeFilters, readBoardScopeFilters, readLabelFilter, readSprintFilter, readMatchFilters, readDateFilters, readWindowFilters, readOrderFilter,
];

export function readWorkItemQueryParams(url: URL): { ok: true; value: WorkItemQueryParams } | { ok: false; error: string } {
  const filter: SearchWorkItemsFilter = {};
  for (const read of FILTER_READERS) {
    const error = read(url, filter);
    if (error) return { ok: false, error };
  }
  const limit = readWorkItemIntegerParam(url, 'limit', WORK_ITEM_PAGE_DEFAULT_LIMIT);
  if (!limit.ok) return limit;
  const offset = readWorkItemIntegerParam(url, 'offset', 0);
  if (!offset.ok) return offset;
  return { ok: true, value: { filter, limit: limit.value, offset: offset.value } };
}
