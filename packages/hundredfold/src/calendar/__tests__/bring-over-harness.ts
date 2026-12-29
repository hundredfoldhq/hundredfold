import fs from "node:fs";
import type { Database as DatabaseType } from "better-sqlite3";
import { at, call, emptyCalendar, MONDAY, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * A gateway with two owner accounts, Ana the operator's (chosen and confirmed) and Ben another, and a personal board for
 * `@operator`. `ana` is the own-name calendar a test fills with what a person typed, and `put` is how it does.
 */

export const OPERATOR = "@operator";
export const slot = (id: string): string => `user:${id}`;
const NOW = at(MONDAY, "08:00");

type Gateway = Pick<Awaited<ReturnType<typeof startCalendar>>, "db" | "context">;

export interface Rig {
  db: DatabaseType;
  home: string;
  ana: string;
  ben: string;
  /** The department slug of `@operator`'s personal board. */
  board: string;
  h: Gateway;
  /** A signed-in browser of this account, as a request's headers. */
  browser(userId: string): Record<string, string>;
  /** Press the button: `POST /api/calendar/bring-over` as Ana's browser. */
  press(body: Record<string, unknown>, headers?: Record<string, string>): ReturnType<typeof call>;
}

export async function startRig(): Promise<Rig> {
  return addAccounts(await startCalendar());
}

/** The two owner accounts, the choice, the personal board and the browsers, on a gateway that is already running. */
export async function addAccounts(h: Gateway): Promise<Rig> {
  const users = await import("../../accounts/users.js");
  const { createAuthSession, authCookieName, authDeviceCookieName } = await import("../../gateway/auth.js");
  const { ownerPersonalBoard } = await import("../../gateway/private-boards.js");
  const account = await import("../operator-account.js");
  const home = process.env.HUNDREDFOLD_HOME!;
  const make = (name: string) =>
    users.createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: OPERATOR, instanceRole: "owner" }).id;
  const ana = make("ana");
  const ben = make("ben");
  account.setOperatorAccount(h.db, ana, OPERATOR, NOW, { confirm: true });
  const board = ownerPersonalBoard({ getConfig: h.context.getConfig }, OPERATOR);
  const devices = new Map<string, Record<string, string>>();
  const browser = (userId: string): Record<string, string> => {
    const known = devices.get(userId);
    if (known) return known;
    const { secret, device } = createAuthSession(home, { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as never, { userId, kind: "local" });
    const headers = { cookie: `${authCookieName(home)}=${secret}; ${authDeviceCookieName(home)}=${device.id}` };
    devices.set(userId, headers);
    return headers;
  };
  const press: Rig["press"] = (body, headers = browser(ana)) => call("POST", "/api/calendar/bring-over", body, headers);
  return { db: h.db, home, ana, ben, board, h, browser, press };
}

export const stopRig = stopCalendar;

/** A calendar with nothing of anybody's on it, between two tests. */
export function emptyRig(rig: Rig): void {
  const { db } = rig;
  emptyCalendar(db);
  for (const table of ["calendar_series", "calendar_occurrences", "calendar_connections", "calendar_external_events", "calendar_google_events", "calendar_private_words", "calendar_causes", "calendar_runs"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  db.prepare("DELETE FROM calendar_schedules WHERE owner <> '@operator' OR name NOT IN ('Work hours', 'Any time')").run();
  db.prepare("DELETE FROM calendar_owners WHERE owner <> '@operator'").run();
  db.prepare("UPDATE calendar_owners SET time_zone = 'Europe/London', enabled = 1 WHERE owner = '@operator'").run();
  db.prepare("UPDATE calendar_operator_account SET own_off_user_id = NULL").run();
  for (const id of [rig.ana, rig.ben]) {
    for (const file of [`calendar/user-${id}.md`, `state/calendar/settings-user-${id}.json`]) fs.rmSync(`${rig.home}/${file}`, { force: true });
  }
  for (const file of ["calendar/operator.md", "state/calendar/settings-operator.json"]) fs.rmSync(`${rig.home}/${file}`, { force: true });
  fs.rmSync(`${rig.home}/calendar/brought-over`, { recursive: true, force: true });
  fs.rmSync(`${rig.home}/secrets/calendar`, { recursive: true, force: true });
}

/** The first moment in the test's day, at a time, for the rows a test makes. */
export const when = (time: string): string => at(MONDAY, time);

/** The headers of a tool call from a new session of an employee who is on no private board. */
export async function employee(): Promise<Record<string, string>> {
  const identity = await import("../../mcp/identity.js");
  const registry = await import("../../sessions/registry.js");
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
}
