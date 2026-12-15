import { expect, vi } from "vitest";
import {
  at, call, emptyCalendar, expectStatus, MONDAY, settle, startCalendar, stopCalendar,
} from "../../__tests__/placement-harness.js";
import { FakeCalendar, PRIMARY } from "./fake-calendar.js";
import { FakeGoogle, type FakeCall } from "./fake-google.js";

/** The calendar gateway connected to a fake Google that remembers, on Monday 4 January 2027 at 08:00. */

export * from "../../__tests__/placement-harness.js";
export { PRIMARY };

export const OWNER = "@operator";
export const WORK = "work@group.example.com";

export interface SyncHarness {
  db: import("better-sqlite3").Database;
  google: FakeCalendar;
  fake: FakeGoogle;
  /** What the owner was told in their own channel. */
  told: string[];
  sync(): Promise<void>;
  /** The gateway's own Google services, for an owner the routes do not reach. */
  services(): {
    auth: import("../oauth.js").GoogleAuth;
    sync: import("../sync.js").GoogleSync;
    config: import("../../../shared/types.js").HundredfoldConfig;
    context: typeof harness.context;
  };
  registry: typeof import("../../../sessions/registry.js");
}

let harness: Awaited<ReturnType<typeof startCalendar>>;
const current = {} as SyncHarness;

export async function startSync(): Promise<SyncHarness> {
  harness = await startCalendar();
  const config = harness.context.getConfig;
  const google = { clientId: "client-id", clientSecret: "SECRET-client" };
  (harness.context as { getConfig: typeof config }).getConfig = () =>
    ({ ...config(), calendar: { ...config().calendar, google } });
  current.db = harness.db;
  current.registry = harness.registry;
  return current;
}

export async function stopSync(): Promise<void> {
  delete harness.context.googleAuth;
  delete harness.context.googleSync;
  await stopCalendar();
}

/** An empty calendar, and Google with a primary and a work calendar, connected and reading both. */
export async function freshGoogle(): Promise<void> {
  const { db, context, repair } = harness;
  const { GoogleAuth } = await import("../oauth.js");
  const { GoogleSync } = await import("../sync.js");
  await context.googleSync?.exclusive(OWNER, async () => {});
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  for (const table of ["calendar_connections", "calendar_external_events", "calendar_google_events", "board_privacy"]) {
    db.prepare(`DELETE FROM ${table}`).run();
  }
  current.google = new FakeCalendar();
  current.google.addCalendar(WORK, "Work");
  current.fake = new FakeGoogle();
  current.fake.handler = current.google.handler;
  current.told = [];
  const tell = async (_owner: string, message: string) => (current.told.push(message), true);
  const dbOf = () => db;
  context.googleAuth = new GoogleAuth({
    db: dbOf, home: context.hundredfoldHome ?? process.env.HUNDREDFOLD_HOME!, config: () => context.getConfig(),
    transport: current.fake.transport, sleep: async () => {}, tellOwner: tell,
  });
  const { ownerPersonalBoard } = await import("../../../gateway/private-boards.js");
  context.googleSync = new GoogleSync({
    db: dbOf, config: () => context.getConfig(), auth: () => context.googleAuth!, repair: () => repair, tell,
    personalBoard: (owner) => ownerPersonalBoard({ getConfig: context.getConfig }, owner),
  });
  current.sync = () => context.googleSync!.sync(OWNER);
  current.services = () => ({ auth: context.googleAuth!, sync: context.googleSync!, config: context.getConfig(), context });
  await connect();
}

export async function connect(account = PRIMARY): Promise<void> {
  const started = await expectStatus(call("POST", "/api/calendar/google/start", {}), 200);
  const redirectedUrl = `http://127.0.0.1:7799/api/calendar/google/callback?state=${started.state}&code=SECRET-code`;
  if (account !== PRIMARY) renamePrimary(account);
  await expectStatus(call("POST", "/api/calendar/google/finish", { state: started.state, redirectedUrl }), 200);
  await current.sync();
}

function renamePrimary(account: string): void {
  const { calendars } = current.google;
  const primary = [...calendars.values()].find((calendar) => calendar.primary)!;
  calendars.delete(primary.id);
  current.google.addCalendar(account, "Primary", "owner", true);
}

export async function choose(...readCalendars: Array<{ id: string; ignore?: boolean }>): Promise<void> {
  await expectStatus(call("PATCH", "/api/calendar/google", { readCalendars }), 200);
  await current.sync();
}

/** A timed event's fields, on a day of that week, times in UTC (London in winter). */
export const timed = (day: string, from: string, to: string, summary: string, extra: Record<string, unknown> = {}) => ({
  summary, start: { dateTime: at(day, from) }, end: { dateTime: at(day, to) }, organizer: { self: true }, ...extra,
});

/** Writes sent to Google's event and calendar endpoints since `from`. */
export const writes = (from = 0): FakeCall[] => current.fake.calls.slice(from)
  .filter((sent) => sent.method !== "GET" && sent.url.hostname === "www.googleapis.com");

/** Every event written to Hundredfold's calendar carries its marker (FR-065); nothing else is created or removed. */
export function expectOnlyMarkedWrites(): void {
  for (const sent of writes()) {
    const [, , , , calendarId] = sent.url.pathname.split("/").map(decodeURIComponent);
    const body = sent.json as Record<string, unknown> | undefined;
    if (sent.method === "DELETE" || !calendarId) continue;
    // The calendars Hundredfold makes, even one deleted since.
    if (calendarId.startsWith("made-")) {
      expect(body, sent.url.pathname).toMatchObject({ visibility: "private", extendedProperties: { private: { hundredfold: "1" } } });
    } else {
      // A linked event of the user's: title and time alone, and nobody told.
      expect(sent.method, sent.url.pathname).toBe("PATCH");
      expect(Object.keys(body!).filter((key) => !["summary", "start", "end"].includes(key))).toEqual([]);
    }
    expect(sent.url.searchParams.get("sendUpdates")).toBe("none");
  }
}

export const comments = (todoId: string): string[] =>
  current.db.prepare("SELECT body FROM work_item_comments WHERE work_item_id = ?").pluck().all(todoId) as string[];

export const conflicts = (todoId: string): unknown[] =>
  (current.db.prepare("SELECT detail FROM work_item_events WHERE work_item_id = ? AND kind = 'note'").pluck().all(todoId) as string[])
    .map((detail) => JSON.parse(detail).calendarConflict).filter(Boolean);

export const later = async (minutes = 5): Promise<void> => {
  await settle();
  vi.setSystemTime(new Date(Date.now() + minutes * 60_000));
};

/** Headers of a tool call from a new session of an employee, acting for `requester` when one is named. */
export async function toolHeaders(requester?: string): Promise<Record<string, string>> {
  const identity = await import("../../../mcp/identity.js");
  const session = current.registry.createSession(
    { engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  if (requester) {
    const { recordRequester } = await import("../../privacy/requesters.js");
    recordRequester(current.db, session.id, { person: requester, source: "started", scopeBoard: null });
  }
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
}

/** Hold the first request that `matches` until released, so a test can act while a sync awaits Google. */
export function holdFirst(matches: (sent: FakeCall) => boolean): { reached: Promise<void>; release(): void } {
  let release!: () => void;
  let arrived!: () => void;
  const reached = new Promise<void>((resolve) => { arrived = resolve; });
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const answer = current.fake.handler;
  let held = false;
  current.fake.handler = async (sent) => {
    if (!held && matches(sent)) {
      held = true;
      arrived();
      await gate;
    }
    return answer(sent);
  };
  return { reached, release };
}
