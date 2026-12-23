import type { ServerResponse } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { badRequest, json } from "../../gateway/route-helpers.js";
import { resolveCalendarOwner, type CalendarCaller } from "../caller.js";
import { causeOf } from "../request.js";
import { ownerMayWriteTo } from "./boards.js";
import type { GoogleCalendar } from "./client.js";
import {
  readConnection, saveConnectionSettings, type ConnectionSettings, type GoogleConnection, type ReadCalendar,
} from "./connections.js";
import { disconnectGoogle } from "./disconnect.js";
import { GoogleError, type GoogleFailure } from "./http.js";
import type { GoogleAuth } from "./oauth.js";
import type { GoogleSync } from "./sync.js";

/**
 * `/api/calendar/google*` (specs/013-todo-calendar/contracts/calendar-api.md, "Google").
 * A person's account is theirs to connect: a session is refused, or it could point a calendar, with every
 * title on it, at an account of its own choosing. No reply carries a token.
 */

export interface GoogleCall {
  res: ServerResponse;
  caller: CalendarCaller;
  auth: GoogleAuth;
  sync: GoogleSync;
  db: DatabaseType;
  /** The instance home, where the token files live. */
  home: string;
  /** Whether the caller may see a board, for a board named to hold new Todos. */
  canReadBoard(department: string): boolean;
}

/** The calendar this person may connect or change, or undefined once the refusal is written. */
function connectingOwner(call: GoogleCall, requested: unknown): string | undefined {
  if (call.caller.kind !== "person") {
    json(call.res, { error: "Only a person can connect or change a Google account", code: "calendar_owner_forbidden" }, 403);
    return undefined;
  }
  const resolved = resolveCalendarOwner(call.caller, requested);
  if (resolved.ok) return resolved.owner;
  json(call.res, { error: resolved.error, code: resolved.code }, resolved.status);
  return undefined;
}

const UNREACHABLE = [502, "google_unreachable"] as const;

const REFUSALS: Partial<Record<GoogleFailure, readonly [number, string]>> = {
  not_configured: [409, "google_client_not_configured"],
  auth_expired: [409, "google_auth_expired"],
  client_refused: UNREACHABLE,
  unreachable: UNREACHABLE,
  unavailable: UNREACHABLE,
  rate_limited: UNREACHABLE,
  refused: UNREACHABLE,
  state_mismatch: [400, "oauth_state_mismatch"],
  exchange_failed: [400, "oauth_exchange_failed"],
};

/** Answer a refusal the contract names; anything else is the server's own failure. */
export function answerGoogleError(res: ServerResponse, err: unknown): void {
  const refusal = err instanceof GoogleError ? REFUSALS[err.kind] : undefined;
  if (!refusal) throw err;
  json(res, { error: (err as GoogleError).message, code: refusal[1] }, refusal[0]);
}

/** The calendars to choose from, when Google will say; the rest of the status stands without them. */
async function calendarsOf(auth: GoogleAuth, connection: GoogleConnection): Promise<GoogleCalendar[] | undefined> {
  if (connection.status === "auth_expired") return undefined;
  try {
    // One try of the listing: the page is waiting.
    const all = await auth.calendar(connection.owner, []).listCalendars();
    // Hundredfold's own calendar is written, never chosen for reading.
    return all.filter((entry) => entry.id !== connection.dedicatedCalendarId);
  } catch (err) {
    if (err instanceof GoogleError) return undefined;
    throw err;
  }
}

/** The status of a calendar with no Google account. */
const NOT_CONNECTED = {
  connected: false, status: null, lastSyncAt: null, lastError: null, readCalendars: [], hideTitles: false, todoRules: {},
};

function connectionBody(connection: GoogleConnection) {
  const { account, status, lastSyncAt, lastError, readCalendars, hideTitles, todoRules } = connection;
  return { connected: true, account, status, lastSyncAt, lastError, readCalendars, hideTitles, todoRules };
}

/** The connection of a person's own calendar, or undefined once the refusal is written. */
function connectionFor(call: GoogleCall, requested: unknown): GoogleConnection | undefined {
  const owner = connectingOwner(call, requested);
  if (!owner) return undefined;
  const connection = readConnection(call.db, owner);
  if (!connection) json(call.res, { error: "Google is not connected", code: "google_not_connected" }, 409);
  return connection;
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value.length <= 500;
const isTextOrNothing = (value: unknown): boolean => value === undefined || value === null || isText(value);

interface Choice { id: string; ignore?: boolean }

const isChoice = (value: unknown): value is Choice => {
  const choice = value as Partial<Choice> | null;
  return isText(choice?.id) && (choice.ignore === undefined || typeof choice.ignore === "boolean");
};

/** The chosen calendars with the names Google has for them; the reason when the choice cannot stand. */
async function readChoices(call: GoogleCall, connection: GoogleConnection, value: unknown): Promise<ReadCalendar[] | string> {
  if (!Array.isArray(value) || !value.every(isChoice)) return "readCalendars must be a list of { id, ignore? }";
  const known = new Map((await call.auth.calendar(connection.owner, []).listCalendars()).map((entry) => [entry.id, entry.name]));
  if (value.some((choice) => !known.has(choice.id) || choice.id === connection.dedicatedCalendarId)) {
    return "readCalendars may name only the account's own calendars, not Hundredfold's";
  }
  return [...new Map(value.map((choice) => [choice.id,
    { id: choice.id, name: known.get(choice.id)!, ...(choice.ignore ? { ignore: true } : {}) }])).values()];
}

/** What is wrong with each rule field, if anything. */
const RULE_FIELDS: Readonly<Record<string, (value: unknown, call: GoogleCall, owner: string) => string | undefined>> = {
  calendars: (value) => (Array.isArray(value) && value.every(isText) ? undefined : "todoRules.calendars must be a list of calendar ids"),
  titleTag: (value) => (isTextOrNothing(value) ? undefined : "todoRules.titleTag must be text or null"),
  board: (value, call, owner) => {
    if (!isTextOrNothing(value)) return "todoRules.board must be text or null";
    return isText(value) && !isUsableBoard(call, owner, value) ? "todoRules.board is not a board you can use" : undefined;
  },
};

/** Rules as they are stored; the reason when the body's cannot be. */
function readRules(call: GoogleCall, owner: string, value: unknown): Record<string, unknown> | string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "todoRules must be an object";
  const rules: Record<string, unknown> = { calendars: [], titleTag: null, board: null };
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (!Object.hasOwn(RULE_FIELDS, key)) return `Unsupported todoRules field: ${key}`;
    const wrong = RULE_FIELDS[key]!(field, call, owner);
    if (wrong) return wrong;
    rules[key] = field;
  }
  return rules;
}

/** A board the caller may read and the calendar's owner may write to: where their Todos may be put (FR-073). */
export const isUsableBoard = (call: Pick<GoogleCall, "db" | "canReadBoard">, owner: string, board: string): boolean =>
  call.db.prepare("SELECT 1 FROM departments WHERE slug = ?").get(board) !== undefined && call.canReadBoard(board)
  && ownerMayWriteTo(call.db, owner, board);

const SETTINGS: Readonly<Record<string, (call: GoogleCall, connection: GoogleConnection, value: unknown) =>
  Promise<ConnectionSettings | string> | ConnectionSettings | string>> = {
  hideTitles: (_call, _connection, value) =>
    (typeof value === "boolean" ? { hideTitles: value } : "hideTitles must be a boolean"),
  todoRules: (call, connection, value) => {
    const rules = readRules(call, connection.owner, value);
    return typeof rules === "string" ? rules : { todoRules: rules };
  },
  readCalendars: async (call, connection, value) => {
    const chosen = await readChoices(call, connection, value);
    return typeof chosen === "string" ? chosen : { readCalendars: chosen };
  },
};

async function parseSettings(
  call: GoogleCall, connection: GoogleConnection, body: Record<string, unknown>,
): Promise<ConnectionSettings | string> {
  let settings: ConnectionSettings = {};
  for (const [key, value] of Object.entries(body)) {
    if (key === "owner") continue;
    if (!Object.hasOwn(SETTINGS, key)) return `Unsupported field: ${key}`;
    const read = await SETTINGS[key]!(call, connection, value);
    if (typeof read === "string") return read;
    settings = { ...settings, ...read };
  }
  return Object.keys(settings).length > 0 ? settings : "Name at least one setting to change";
}

export async function googleSettings(call: GoogleCall, body: Record<string, unknown>): Promise<void> {
  const connection = connectionFor(call, body.owner);
  if (!connection) return;
  const { owner } = connection;
  try {
    const settings = await parseSettings(call, connection, body);
    if (typeof settings === "string") return badRequest(call.res, settings);
    await call.sync.exclusive(owner, async () => saveConnectionSettings(call.db, owner, settings));
  } catch (err) {
    return answerGoogleError(call.res, err);
  }
  json(call.res, connectionBody(readConnection(call.db, owner)!));
  // Calendars dropped or added change what is busy; titles hidden change what is written.
  call.sync.announce(owner, causeOf(call.caller, owner));
  void call.sync.sync(owner);
}

export function googleSyncNow(call: GoogleCall, body: Record<string, unknown>): void {
  const connection = connectionFor(call, body.owner);
  if (!connection) return;
  void call.sync.sync(connection.owner);
  json(call.res, { syncing: true }, 202);
}

export async function googleDisconnect(call: GoogleCall, body: Record<string, unknown>): Promise<void> {
  const owner = connectingOwner(call, body.owner);
  if (!owner) return;
  const { deleteCalendar } = body;
  if (typeof deleteCalendar !== "boolean") return badRequest(call.res, "deleteCalendar must be a boolean");
  const { db, home, auth, sync } = call;
  try {
    await sync.exclusive(owner, () => disconnectGoogle({ db, home, auth, owner, deleteCalendar }));
  } catch (err) {
    return answerGoogleError(call.res, err);
  }
  sync.announce(owner, causeOf(call.caller, owner));
  json(call.res, { connected: false });
}

export async function googleStatus(call: GoogleCall, requested: unknown): Promise<void> {
  const owner = connectingOwner(call, requested);
  if (!owner) return;
  const before = readConnection(call.db, owner);
  const calendars = before && await calendarsOf(call.auth, before);
  // Read again: asking Google may have found the grant gone.
  const connection = readConnection(call.db, owner);
  json(call.res, {
    ...(connection ? connectionBody(connection) : NOT_CONNECTED),
    ...(calendars ? { calendars } : {}),
    clientConfigured: call.auth.clientConfigured(),
  });
}

export function googleStart(call: GoogleCall, body: Record<string, unknown>): void {
  const owner = connectingOwner(call, body.owner);
  if (!owner) return;
  try {
    json(call.res, call.auth.start(owner));
  } catch (err) {
    answerGoogleError(call.res, err);
  }
}

export async function googleFinish(call: GoogleCall, body: Record<string, unknown>): Promise<void> {
  const { state, redirectedUrl } = body;
  if (typeof state !== "string" || typeof redirectedUrl !== "string") {
    return badRequest(call.res, "state and redirectedUrl are required");
  }
  // Whose connection the state is, before it is spent. An unknown state names nobody: the caller is still
  // checked here, and `finish` refuses the state.
  const connecting = connectingOwner(call, call.auth.pendingOwner(state));
  if (!connecting) return;
  try {
    // Queued behind a running sync, so the account never changes under one.
    const { account, owner } = await call.sync.exclusive(connecting, () => call.auth.finish(state, redirectedUrl, connecting));
    json(call.res, { connected: true, account });
    // Another account starts clean: what the old one kept busy is gone.
    call.sync.announce(owner, causeOf(call.caller, owner));
    void call.sync.sync(owner);
  } catch (err) {
    answerGoogleError(call.res, err);
  }
}
