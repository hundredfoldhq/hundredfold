import type { ServerResponse } from "node:http";
import type { Database as DatabaseType } from "better-sqlite3";
import { badRequest, json } from "../../gateway/route-helpers.js";
import { resolveCalendarOwner, type CalendarCaller } from "../caller.js";
import type { GoogleCalendar } from "./client.js";
import { readConnection, type GoogleConnection } from "./connections.js";
import { GoogleError, type GoogleFailure } from "./http.js";
import type { GoogleAuth } from "./oauth.js";

/**
 * `/api/calendar/google/{status,start,finish}` (specs/013-todo-calendar/contracts/calendar-api.md, "Google").
 * A person's account is theirs to connect: a session is refused, or it could point a calendar, with every
 * title on it, at an account of its own choosing. No reply carries a token.
 */

export interface GoogleCall {
  res: ServerResponse;
  caller: CalendarCaller;
  auth: GoogleAuth;
  db: DatabaseType;
}

/** The calendar this person may connect, or undefined once the refusal is written. */
function connectingOwner(call: GoogleCall, requested: unknown): string | undefined {
  if (call.caller.kind !== "person") {
    json(call.res, { error: "Only a person can connect a Google account", code: "calendar_owner_forbidden" }, 403);
    return undefined;
  }
  const resolved = resolveCalendarOwner(call.caller, requested);
  if (resolved.ok) return resolved.owner;
  json(call.res, { error: resolved.error, code: resolved.code }, resolved.status);
  return undefined;
}

const REFUSALS: Partial<Record<GoogleFailure, readonly [number, string]>> = {
  not_configured: [409, "google_client_not_configured"],
  state_mismatch: [400, "oauth_state_mismatch"],
  exchange_failed: [400, "oauth_exchange_failed"],
};

/** Answer a refusal the contract names; anything else is the server's own failure. */
function answerGoogleError(res: ServerResponse, err: unknown): void {
  const refusal = err instanceof GoogleError ? REFUSALS[err.kind] : undefined;
  if (!refusal) throw err;
  json(res, { error: (err as GoogleError).message, code: refusal[1] }, refusal[0]);
}

/** The calendars to choose from, when Google will say; the rest of the status stands without them. */
async function calendarsOf(auth: GoogleAuth, connection: GoogleConnection): Promise<GoogleCalendar[] | undefined> {
  if (connection.status === "auth_expired") return undefined;
  try {
    // One try of the listing: the page is waiting.
    return await auth.calendar(connection.owner, []).listCalendars();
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
  if (!connectingOwner(call, call.auth.pendingOwner(state))) return;
  try {
    const { account } = await call.auth.finish(state, redirectedUrl);
    json(call.res, { connected: true, account });
  } catch (err) {
    answerGoogleError(call.res, err);
  }
}
