import type { TextWriters } from "../notes/human/authors.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { badRequest, json, matchRoute, notFound, type ParsedRoute } from "../gateway/route-helpers.js";
import { readTodoEditPrecondition } from "../gateway/todo-edit-precondition.js";
import { calendarOn } from "../shared/calendar-config.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { initDb } from "../shared/db.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { isTodoId } from "../work-items/id.js";
import { getWorkItem, type WorkItem } from "../work-items/store.js";
import { BLOCK_ROUTES } from "./block-routes.js";
import { BUSY_ROUTES } from "./busy-routes.js";
import { withBoards } from "./board-hues.js";
import type { CalendarCaller } from "./caller.js";
import { CHANGE_ROUTES } from "./change-routes.js";
import type { MarkClose } from "./mark-close.js";
import { EVENT_ROUTES } from "./google/event-routes.js";
import { configPathOf } from "./config-path.js";
import type { GoogleAuth } from "./google/oauth.js";
import {
  googleDisconnect, googleFinish, googleSettings, googleStart, googleStatus, googleSyncNow, type GoogleCall,
} from "./google/routes.js";
import type { GoogleSync } from "./google/sync.js";
import { refusesTurningOn } from "./operator-account.js";
import type { CalendarConfigSource } from "./store.js";
import { BRING_OVER_ROUTES } from "./bring-over-routes.js";
import { OPERATOR_ACCOUNT_ROUTES } from "./operator-account-routes.js";
import type { CalendarNotices } from "./notices.js";
import { NOTICE_ROUTES } from "./notice-routes.js";
import { PLAN_ROUTES } from "./plan-routes.js";
import { PLANNER_ROUTES } from "./planner-routes.js";
import type { BoardMove, BoardMoveRefusal } from "./privacy/board-move.js";
import { endTeller } from "./orders/ends.js";
import { readsEndOf } from "./orders/readers.js";
import { calendarReply } from "./privacy/calendar-replies.js";
import type { Visibility } from "./privacy/readable.js";
import { calendarView, readRange } from "./range.js";
import type { CalendarRepair } from "./repair-service.js";
import { CalendarError, causeOf, ownerFor, readCalendarBody, refuseSettingsWrite, type CalendarRequest, type CalendarRoute, sessionOf } from "./request.js";
import { checkConfig } from "./runs/gates.js";
import { RUN_ROUTES } from "./runs/routes.js";
import type { LiveWork } from "./series-live-work.js";
import { SERIES_ROUTES } from "./series-routes.js";
import type { CalendarRuns } from "./runs/service.js";
import { scheduleWriteFor } from "./schedule-access.js";
import { parseSchedulePatch, writeSchedule, type Refusal, type SchedulePatch } from "./schedule-patch.js";
import {
  listSchedules, ownerTimeZone, readCalendarOwner, UnknownScheduleError, updateOwnerSettings,
  type OwnerSettingsPatch,
} from "./store.js";
import { canonicalTimeZone } from "./time.js";
import { plannerSetAside, plannerState, type PlannerOutcome } from "./planner.js";
import { turnOnCalendar } from "./turn-on.js";
import { scheduleView } from "./todo-schedule.js";
import { nextBlocksOf } from "./planned.js";
import { scheduleBody, undoOf } from "./schedule-reply.js";

/**
 * The calendar's HTTP surface (specs/013-todo-calendar/contracts/calendar-api.md): `/api/calendar*` and
 * `/api/work-items/:id/schedule`. All of it answers 404 while `calendar.enabled` is off.
 */

export { readCalendarBody };

/**
 * What a caller's role takes where the calendar writes a Todo's own fields, which the person's own calendar leaves to the routes
 * of the member API: the caller is not that person but acts for them (a board member's held employee), and writes nothing the
 * person's own route would refuse. Each is read again at the write, never at the request.
 */
export interface TodoWriteRules {
  /** Why a Todo's scheduling fields, or time done on its blocks, may not be written: the role the member's own schedule route takes. */
  fields(item: WorkItem): Refusal | undefined;
  /** Why a Todo may not be closed by skipping it: what editing it takes. */
  close(item: WorkItem): Refusal | undefined;
  /** Scheduling fields only the operator sets. */
  operatorOnly: readonly string[];
}

export interface CalendarApiDeps {
  getConfig(): HundredfoldConfig;
  /** Who is asking; undefined once the refusal is written. */
  caller(): CalendarCaller | undefined;
  /** Who wrote the words this caller hands in (notes/human/authors.ts). Left out, nobody can be named. */
  writers?(): TextWriters;
  /** What private boards let this caller see. */
  visibility(): Visibility;
  /** The role rules of a caller that acts for a member, and only for one; absent for the person and for every other caller. */
  todoWrites?: TodoWriteRules;
  /** How a person whose moves of a Todo are ruled closes one by marking its time done; absent for the operator. */
  markClose?: MarkClose;
  /** True once a session detached from the Todo has been refused. */
  refuseDetached(todoId: string): boolean;
  /** Whether the caller may close a Todo they read. */
  mayClose(todoId: string): boolean;
  /** The live work that stops an agent session skipping an occurrence (call C39); nothing stops a person. */
  liveWork(todoId: string): LiveWork | undefined;
  /** Why content may not move from one board to another for this caller (FR-073), or undefined. */
  boardMove(move: BoardMove, confirmed: boolean): BoardMoveRefusal | undefined;
  /** Tell the gateway's listeners a Todo's scheduling fields changed. */
  announce(item: WorkItem): void;
  /** The gateway's repair service, which keeps each calendar placed. */
  repair(): CalendarRepair;
  /** The gateway's Google connections. */
  google(): GoogleAuth;
  /** The gateway's sync of them. */
  googleSync(): GoogleSync;
  /** The gateway's block-start and daily-plan notices, when it has started them. */
  notices(): CalendarNotices | undefined;
  /** The instance home. */
  home: string;
  /** The gateway's scheduler runs. */
  runs(): CalendarRuns;
  /** The calling session, when it proves which one it is. */
  provenSession(): string | undefined;
  /** A calendar was just turned on: the hourly job is switched on the first time. */
  turnedOn(): void;
  /** The gateway's broadcast, for the department a planner is made in. Absent where nobody may have one (a member's calendar). */
  emit?: GatewayEmit;
  /** Read `config.yaml` again after a route wrote it, without waiting for the watcher. */
  reloadConfig?(): void;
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
  const visibility = r.deps.visibility();
  const tell = endTeller({ db, now: Date.now(), reads: readsEndOf(db, caller, visibility), sessionId: sessionOf(caller) });
  const reply = withBoards(db, visibility, calendarReply(db, visibility, calendarView(db, owner, range.range, config), tell));
  json(r.res, { ...reply, enabled: readCalendarOwner(db, owner)?.enabled === true, nextRunAt: r.deps.runs().nextRunAt(owner) });
}

function settingsBody(owner: string, deps: CalendarApiDeps) {
  const db = initDb();
  const config = deps.getConfig();
  const row = readCalendarOwner(db, owner);
  return {
    owner,
    enabled: row?.enabled ?? false,
    timeZone: ownerTimeZone(db, owner, config),
    defaultScheduleId: row?.defaultScheduleId ?? null,
    schedules: listSchedules(db, owner),
    configPath: configPathOf(owner),
    configProblems: checkConfig(config, owner).problems,
    // The scheduler's employee, and whether the app offers to make one (call C86).
    planner: plannerState(db, owner, config),
    // Why runs are held though the file is not at fault (call C37).
    runsHeld: deps.runs().heldProblem(owner),
  };
}

function readSettings(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const owner = ownerFor(r, caller, r.route.url.searchParams.get("owner") ?? undefined);
  if (owner) json(r.res, settingsBody(owner, r.deps));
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

/** The chosen operator account's own-name calendar is not turned on directly unless something typed is on it to go back to. */
function refuseOperatorsOwnCalendar(r: CalendarRequest, owner: string, turningOn: boolean, config: CalendarConfigSource): void {
  if (turningOn && refusesTurningOn(initDb(), owner, config, r.deps.home)) {
    throw new CalendarError(409, "calendar_is_operators", "This account is the operator's, so its Todos are planned on the Operator's calendar. Use that one.");
  }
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
  // Turning one on is its owner's consent to the hourly runs, which spend (call C51).
  if (patch.enabled !== undefined && caller.kind === "session") {
    throw new CalendarError(403, "calendar_owner_forbidden", "Only its owner turns a calendar on or off, in the app");
  }
  refuseSettingsWrite(caller, owner);
  const config = r.deps.getConfig();
  refuseOperatorsOwnCalendar(r, owner, patch.enabled === true, config);
  const changed = changeSettings(r, owner, patch, config);
  if ("refused" in changed) return badRequest(r.res, changed.refused);
  // Turned on, or moved to another zone: what is placed depends on both.
  r.deps.repair().request(owner, causeOf(caller, owner));
  json(r.res, { ...settingsBody(owner, r.deps), ...(changed.planner ? { plannerMade: changed.planner } : {}) });
}

/**
 * Write the settings, turning the calendar on when asked. Only a calendar that was off is given a planner, and the reply says what
 * came of it; one that was on is offered one (call C86).
 */
function changeSettings(r: CalendarRequest, owner: string, patch: OwnerSettingsPatch, config: CalendarConfigSource): { planner?: PlannerOutcome } | { refused: string } {
  const wasOn = readCalendarOwner(initDb(), owner)?.enabled === true;
  try {
    updateOwnerSettings(initDb(), owner, patch, config);
  } catch (err) {
    if (err instanceof UnknownScheduleError) return { refused: err.message };
    throw err;
  }
  return patch.enabled === true ? { planner: turnOnCalendar(r, owner, { planner: !wasOn && !plannerSetAside(initDb(), owner) }) } : {};
}

/** The Todo a schedule route names; one the caller may not read is answered as one that does not exist (FR-073). */
function namedTodo(r: CalendarRequest): WorkItem | undefined {
  const id = r.params.id;
  const item = isTodoId(id) ? getWorkItem(id) : undefined;
  if (item && r.deps.visibility().canReadTodo(item.id)) return item;
  notFound(r.res);
  return undefined;
}

/** The most Todos one read of the next blocks answers for: what a board shows at once. */
const NEXT_BLOCKS_MAX = 100;

/** `GET /api/calendar/planned?ids=A,B`: each Todo's next block, for the cards of a board (C62). */
function readNextBlocks(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const ids = (r.route.url.searchParams.get("ids") ?? "").split(",").map((id) => id.trim()).filter(isTodoId);
  const items = [...new Set(ids)].slice(0, NEXT_BLOCKS_MAX).flatMap((id) => getWorkItem(id) ?? []);
  const visibility = r.deps.visibility();
  json(r.res, {
    planned: nextBlocksOf({ db: initDb(), config: r.deps.getConfig(), now: Date.now(), caller, mayReadTodo: (id) => visibility.canReadTodo(id) }, items),
  });
}

function readSchedule(r: CalendarRequest): void {
  const caller = r.deps.caller();
  if (!caller) return;
  const item = namedTodo(r);
  if (!item) return;
  const db = initDb();
  r.deps.repair().flush(scheduleView(db, item).owner);
  json(r.res, scheduleBody(db, r.deps.getConfig(), caller, r.deps.visibility(), item));
}

/** An agent says what it did to whoever asked, so it is also told whether anything will come of it. */
function scheduleReply(r: CalendarRequest, db: DatabaseType, caller: CalendarCaller, item: WorkItem) {
  const view = scheduleBody(db, r.deps.getConfig(), caller, r.deps.visibility(), item);
  return caller.kind === "session" ? { ...view, calendarEnabled: readCalendarOwner(db, view.owner)?.enabled === true } : view;
}

/** How this caller writes a Todo's scheduling fields: the way of its kind, and the role rule of a caller that acts for a member, read inside the write. */
function scheduleContext(r: CalendarRequest, db: DatabaseType, caller: CalendarCaller, expectedVersion: number) {
  const base = scheduleWriteFor(db, r.deps.getConfig(), caller, expectedVersion, r.deps.visibility());
  return { ...base, refuse: (current: WorkItem) => base.refuse?.(current) ?? r.deps.todoWrites?.fields(current) };
}

/** A schedule write's body, judged: the patch and the version it was read at; undefined once the refusal is written. */
async function schedulePatchOf(r: CalendarRequest): Promise<{ patch: SchedulePatch; expectedVersion: number } | undefined> {
  const body = await readCalendarBody(r.req, r.res);
  if (!body) return undefined;
  const precondition = readTodoEditPrecondition(r.req, body);
  if (!precondition.ok) return void json(r.res, precondition.body, precondition.status);
  const reserved = r.deps.todoWrites?.operatorOnly.find((field) => Object.hasOwn(body, field));
  if (reserved) return void json(r.res, { error: `${reserved} can only be set by the operator` }, 403);
  const parsed = parseSchedulePatch(body);
  if (!parsed.ok) return void answerRefusal(r.res, parsed);
  return { patch: parsed.patch, expectedVersion: precondition.expectedVersion };
}

async function patchSchedule(r: CalendarRequest): Promise<void> {
  const caller = r.deps.caller();
  if (!caller) return;
  const item = namedTodo(r);
  if (!item || r.deps.refuseDetached(item.id)) return;
  const asked = await schedulePatchOf(r);
  if (!asked) return;
  const db = initDb();
  const context = scheduleContext(r, db, caller, asked.expectedVersion);
  const written = writeSchedule(db, item.id, asked.patch, context);
  if (!written.ok) return answerRefusal(r.res, written);
  if (written.updatedFields.length > 0) r.deps.announce(written.item);
  json(r.res, { ...scheduleReply(r, db, caller, written.item), ...undoOf(db, item.id, written.updatedFields, context.mayChooseOwner) });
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
  { method: "GET", pattern: "/api/calendar/planned", run: readNextBlocks },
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
  ...CHANGE_ROUTES,
  ...NOTICE_ROUTES,
  ...RUN_ROUTES,
  ...PLANNER_ROUTES,
  ...SERIES_ROUTES,
  ...OPERATOR_ACCOUNT_ROUTES,
  ...BRING_OVER_ROUTES,
];

/** True when the request was answered. The caller hands over only calendar paths. */
export async function handleCalendarApi(
  req: IncomingMessage,
  res: ServerResponse,
  route: ParsedRoute,
  deps: CalendarApiDeps,
): Promise<boolean> {
  if (!calendarOn(deps.getConfig())) {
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
