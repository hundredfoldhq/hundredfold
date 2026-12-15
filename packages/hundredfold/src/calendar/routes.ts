import type { IncomingMessage, ServerResponse } from "node:http";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "../gateway/route-helpers.js";
import { readTodoEditPrecondition } from "../gateway/todo-edit-precondition.js";
import { initDb } from "../shared/db.js";
import { isTodoId } from "../work-items/id.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { BLOCK_ROUTES } from "./block-routes.js";
import { BUSY_ROUTES } from "./busy-routes.js";
import { entryTimeZone, resolveCalendarOwner, type CalendarCaller } from "./caller.js";
import { EVENT_ROUTES } from "./google/event-routes.js";
import type { GoogleAuth } from "./google/oauth.js";
import {
  googleDisconnect, googleFinish, googleSettings, googleStart, googleStatus, googleSyncNow, type GoogleCall,
} from "./google/routes.js";
import type { GoogleSync } from "./google/sync.js";
import { PLAN_ROUTES } from "./plan-routes.js";
import { calendarReply } from "./privacy/calendar-replies.js";
import type { Visibility } from "./privacy/readable.js";
import { calendarView, readRange } from "./range.js";
import type { CalendarRepair } from "./repair-service.js";
import { CalendarError, ownerFor, readCalendarBody, type CalendarRequest, type CalendarRoute } from "./request.js";
import { parseSchedulePatch, writeSchedule, type Refusal } from "./schedule-patch.js";
import {
  configPathOf, ownerTimeZone, readCalendarOwner, UnknownScheduleError, updateOwnerSettings,
  type CalendarConfigSource, type OwnerSettingsPatch,
} from "./store.js";
import { canonicalTimeZone } from "./time.js";
import { scheduleView } from "./todo-schedule.js";

/**
 * The calendar's HTTP surface (specs/013-todo-calendar/contracts/calendar-api.md): `/api/calendar*` and
 * `/api/work-items/:id/schedule`. All of it answers 404 while `calendar.enabled` is off.
 */

export { readCalendarBody };

export interface CalendarApiDeps {
  getConfig(): CalendarConfigSource;
  /** Who is asking; undefined once the refusal is written. */
  caller(): CalendarCaller | undefined;
  /** What private boards let this caller see. */
  visibility(): Visibility;
  /** True once a session detached from the Todo has been refused. */
  refuseDetached(todoId: string): boolean;
  /** Tell the gateway's listeners a Todo's scheduling fields changed. */
  announce(item: WorkItem): void;
  /** The gateway's repair service, which keeps each calendar placed. */
  repair(): CalendarRepair;
  /** The gateway's Google connections. */
  google(): GoogleAuth;
  /** The gateway's sync of them. */
  googleSync(): GoogleSync;
  /** The instance home. */
  home: string;
}

export function refuseCalendarDisabled(res: ServerResponse): void {
  json(res, { error: "The calendar is not enabled", code: "calendar_disabled" }, 404);
}

export function answerRefusal(res: ServerResponse, refusal: Refusal): void {
  const { ok: _ok, status, ...body } = refusal;
  json(res, body, status);
}

function readCalendar(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const query = r.route.url.searchParams;
  const owner = ownerFor(r, caller, query.get("owner") ?? undefined);
  if (!owner) return;
  const db = initDb();
  const config = r.deps.getConfig();
  const range = readRange(query.get("from"), query.get("to"), ownerTimeZone(db, owner, config));
  if (!range.ok) return badRequest(r.res, range.error);
  r.deps.repair().flush(owner);
  json(r.res, calendarReply(db, r.deps.visibility(), calendarView(db, owner, range.range, config)));
}

function settingsBody(owner: string, config: CalendarConfigSource) {
  const db = initDb();
  const row = readCalendarOwner(db, owner);
  return {
    owner,
    enabled: row?.enabled ?? false,
    timeZone: ownerTimeZone(db, owner, config),
    defaultScheduleId: row?.defaultScheduleId ?? null,
    configPath: configPathOf(owner),
    // The config file is read by scheduler runs; until it exists nothing can be wrong with it.
    configProblems: [] as string[],
  };
}

function readSettings(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const owner = ownerFor(r, caller, r.route.url.searchParams.get("owner") ?? undefined);
  if (owner) json(r.res, settingsBody(owner, r.deps.getConfig()));
}

/** Each setting a body may carry: its stored value, or undefined when what was sent is not one. */
const SETTINGS: Readonly<Record<keyof OwnerSettingsPatch, readonly [(value: unknown) => unknown, string]>> = {
  enabled: [(value) => (typeof value === "boolean" ? value : undefined), "a boolean"],
  timeZone: [(value) => (value === null ? null : canonicalTimeZone(value)), "an IANA time zone or null"],
  defaultScheduleId: [(value) => (typeof value === "string" ? value : undefined), "a schedule id"],
};

function parseSettings(body: Record<string, unknown>): OwnerSettingsPatch | string {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "owner") continue;
    if (!Object.hasOwn(SETTINGS, key)) return `Unsupported field: ${key}`;
    const [read, wanted] = SETTINGS[key as keyof OwnerSettingsPatch];
    const stored = read(value);
    if (stored === undefined) return `${key} must be ${wanted}`;
    patch[key] = stored;
  }
  return Object.keys(patch).length > 0 ? patch : "Name at least one setting to change";
}

async function writeSettings(r: CalendarRequest): Promise<void> {
  const caller = r.deps.caller();
  if (!caller) return;
  const body = await readCalendarBody(r.req, r.res);
  if (!body) return;
  const owner = ownerFor(r, caller, body.owner);
  if (!owner) return;
  const patch = parseSettings(body);
  if (typeof patch === "string") return badRequest(r.res, patch);
  const config = r.deps.getConfig();
  try {
    updateOwnerSettings(initDb(), owner, patch, config);
  } catch (err) {
    if (err instanceof UnknownScheduleError) return badRequest(r.res, err.message);
    throw err;
  }
  // Turned on, or moved to another zone: what is placed depends on both.
  r.deps.repair().request(owner);
  json(r.res, settingsBody(owner, config));
}

/** The Todo a schedule route names, else undefined once the 404 is written. */
function namedTodo(r: CalendarRequest): WorkItem | undefined {
  const id = r.params.id;
  const item = isTodoId(id) ? getWorkItem(id) : undefined;
  if (!item) notFound(r.res);
  return item;
}

function readSchedule(r: CalendarRequest): void {
  if (!r.deps.caller()) return;
  const item = namedTodo(r);
  if (!item) return;
  const db = initDb();
  const view = scheduleView(db, item);
  r.deps.repair().flush(view.owner);
  json(r.res, scheduleView(db, item));
}

async function patchSchedule(r: CalendarRequest): Promise<void> {
  const caller = r.deps.caller();
  if (!caller) return;
  const item = namedTodo(r);
  if (!item || r.deps.refuseDetached(item.id)) return;
  const body = await readCalendarBody(r.req, r.res);
  if (!body) return;
  const precondition = readTodoEditPrecondition(r.req, body);
  if (!precondition.ok) return json(r.res, precondition.body, precondition.status);
  const parsed = parseSchedulePatch(body);
  if (!parsed.ok) return answerRefusal(r.res, parsed);
  const db = initDb();
  const written = writeSchedule(db, item.id, parsed.patch, {
    expectedVersion: precondition.expectedVersion,
    actor: caller.actor,
    person: caller.kind === "person",
    zone: (owner) => entryTimeZone(db, r.deps.getConfig(), caller, owner),
    // The operator can put a Todo on anyone's calendar, as they can already name its person.
    mayChooseOwner: (owner) => (caller.kind === "person" && caller.operator) || resolveCalendarOwner(caller, owner).ok,
    self: caller.kind === "person" ? caller.slot : undefined,
  });
  if (!written.ok) return answerRefusal(r.res, written);
  if (written.updatedFields.length > 0) r.deps.announce(written.item);
  json(r.res, scheduleView(db, written.item));
}

/** The Google routes' view of a request (google/routes.ts), or undefined once the caller is refused. */
function googleCall(r: CalendarRequest): GoogleCall | undefined {
  const caller = r.deps.caller();
  return caller && {
    res: r.res, caller, auth: r.deps.google(), sync: r.deps.googleSync(), db: initDb(), home: r.deps.home,
    canReadBoard: (department) => r.deps.visibility().canReadBoard(department),
  };
}

async function readGoogleStatus(r: CalendarRequest): Promise<void> {
  const call = googleCall(r);
  if (call) await googleStatus(call, r.route.url.searchParams.get("owner") ?? undefined);
}

function postGoogle(handle: (call: GoogleCall, body: Record<string, unknown>) => void | Promise<void>) {
  return async (r: CalendarRequest): Promise<void> => {
    const call = googleCall(r);
    const body = call && await readCalendarBody(r.req, r.res);
    if (call && body) await handle(call, body);
  };
}

const ROUTES: readonly CalendarRoute[] = [
  { method: "GET", pattern: "/api/calendar", run: readCalendar },
  { method: "GET", pattern: "/api/calendar/settings", run: readSettings },
  { method: "PATCH", pattern: "/api/calendar/settings", run: writeSettings },
  { method: "GET", pattern: "/api/work-items/:id/schedule", run: readSchedule },
  { method: "PATCH", pattern: "/api/work-items/:id/schedule", run: patchSchedule },
  { method: "GET", pattern: "/api/calendar/google/status", run: readGoogleStatus },
  { method: "POST", pattern: "/api/calendar/google/start", run: postGoogle(googleStart) },
  { method: "POST", pattern: "/api/calendar/google/finish", run: postGoogle(googleFinish) },
  { method: "PATCH", pattern: "/api/calendar/google", run: postGoogle(googleSettings) },
  { method: "POST", pattern: "/api/calendar/google/sync", run: postGoogle(googleSyncNow) },
  { method: "POST", pattern: "/api/calendar/google/disconnect", run: postGoogle(googleDisconnect) },
  ...EVENT_ROUTES,
  ...BUSY_ROUTES,
  ...BLOCK_ROUTES,
  ...PLAN_ROUTES,
];

/** True when the request was answered. The caller hands over only calendar paths. */
export async function handleCalendarApi(
  req: IncomingMessage,
  res: ServerResponse,
  route: ParsedRoute,
  deps: CalendarApiDeps,
): Promise<boolean> {
  if (deps.getConfig().calendar?.enabled !== true) {
    refuseCalendarDisabled(res);
    return true;
  }
  for (const candidate of ROUTES) {
    const params = candidate.method === route.method ? matchRoute(candidate.pattern, route.pathname) : null;
    if (!params) continue;
    try {
      await candidate.run({ req, res, route, deps, params });
    } catch (error) {
      if (!(error instanceof CalendarError)) throw error;
      json(res, { error: error.message, code: error.code }, error.status);
    }
    return true;
  }
  return false;
}
