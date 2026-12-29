import fs from "node:fs";
import path from "node:path";
import type { Database as DatabaseType } from "better-sqlite3";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { clearPrivacy, grantEmployee, holdWords, makePrivate, markSession } from "./private-boards-fixture.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, startCalendar, type Block } from "./placement-harness.js";

/**
 * The cast of the private-words tests (plan calls C56 and C57), which are about how words kept as private words read, undo and are
 * replaced; no write makes new ones, so `heldBusy` and `holdWords` stand them up. `home` is a private board of the operator's. `insider`
 * is an employee on it, and a session of theirs that has read something private is `marked`. `outsider` is an employee who
 * is not on it, `unmarked` is an insider's session that has read nothing, and `sibling` is a second session of the writer's
 * own marks. Everything written here carries the word `zebrafish`, so a leak is a string search.
 */

for (const [name, department] of [["insider", "platform"], ["resident", "home"]]) {
  fs.writeFileSync(path.join(home, "org", `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
}

export const WORD = "zebrafish";
export const TITLE = `${WORD} dentist`;
export const REASON = `${WORD} crown`;

export type Harness = Awaited<ReturnType<typeof startCalendar>>;
export type Headers = Record<string, string>;

export interface Cast {
  db: DatabaseType;
  identity: typeof import("../../mcp/identity.js");
  registry: Harness["registry"];
  /** A session that has read a private board's content, of an employee on it. */
  marked: Headers;
  markedId: string;
  /** A session of an employee who is not on the board, so who may not read what the board holds. */
  outsider: Headers;
  outsiderId: string;
  /** A session of an employee on the board that has read nothing private. */
  unmarked: Headers;
  unmarkedId: string;
}

export async function startCast(): Promise<Cast> {
  const harness = await startCalendar();
  const identity = await import("../../mcp/identity.js");
  const session = (employee: string): { id: string; headers: Headers } => {
    const made = harness.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
    return {
      id: made.id,
      headers: {
        [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
        [identity.CALLER_SESSION_HEADER]: made.id,
        [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(made.id),
      },
    };
  };
  const cast = {
    db: harness.db, identity, registry: harness.registry,
    marked: session("resident"), outsider: session("route-worker"), unmarked: session("insider"),
  };
  return {
    db: cast.db, identity, registry: cast.registry,
    marked: cast.marked.headers, markedId: cast.marked.id, outsider: cast.outsider.headers, outsiderId: cast.outsider.id,
    unmarked: cast.unmarked.headers, unmarkedId: cast.unmarked.id,
  };
}

/** A clean calendar, `home` private with `insider` and `resident` on it, and the marked session carrying it. */
export function resetCast(cast: Cast): void {
  emptyCalendar(cast.db);
  cast.db.prepare("DELETE FROM calendar_private_words").run();
  cast.db.prepare("DELETE FROM calendar_hook_runs").run();
  clearPrivacy(cast.db);
  makePrivate(cast.db, "home");
  grantEmployee(cast.db, "home", "insider");
  grantEmployee(cast.db, "home", "resident");
  markSession(cast.db, cast.markedId, "home");
}

/** Whether the word turns up anywhere in what was returned or stored. */
export const leaks = (value: unknown): boolean => JSON.stringify(value ?? null).includes(WORD);

export const everyRowOf = (db: DatabaseType, table: string): unknown[] => db.prepare(`SELECT * FROM ${table}`).all();

export async function busyBy(who: Headers, fields: Record<string, unknown> = {}): Promise<{ id: string; version: number }> {
  const body = await expectStatus(call("POST", "/api/calendar/busy", {
    owner: "@operator", start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00"), title: TITLE, note: REASON, reason: REASON, ...fields,
  }, who), 201);
  return { id: body.busy.id as string, version: body.version as number };
}

/**
 * Busy time whose words are private words, as they were kept when a marked session gave them: the gateway makes no new private
 * words, so it is written as anyone's is and then held (`holdWords`). Everything plain on the calendar is held with it.
 */
/** Holds the words of the cast, those that carry `WORD`: see `holdWords`. */
export const hold = (cast: Cast, boards: readonly string[] = ["home"]): void => holdWords(cast.db, boards, (value) => value.includes(WORD));

export async function heldBusy(cast: Cast, fields: Record<string, unknown> = {}, boards: readonly string[] = ["home"], who: Headers = cast.marked): Promise<{ id: string; version: number }> {
  const made = await busyBy(who, fields);
  hold(cast, boards);
  return made;
}

export const readAs = (who?: Headers, from = MONDAY, to = "2027-01-17") =>
  expectStatus(call("GET", `/api/calendar?owner=@operator&from=${from}&to=${to}`, undefined, who), 200);

export const changesAs = async (who?: Headers) =>
  (await expectStatus(call("GET", "/api/calendar/changes?owner=@operator&limit=200", undefined, who), 200)).changes as Array<Record<string, any>>;

/** A request as a client sends it: with the length of its body, by which a route that may take none knows there is one. */
export const send = (method: string, url: string, body: Record<string, unknown> = {}, who: Headers = {}) =>
  call(method, url, body, { ...who, "content-length": String(JSON.stringify(body).length) });

export type { Block };
export { at, call, expectStatus, MONDAY };
