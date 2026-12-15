import type { Database as DatabaseType } from "better-sqlite3";
import { eventChain } from "../board-hooks/loop-guard.js";
import type { HookActor } from "../board-hooks/types.js";
import { initDb } from "../shared/db.js";

/**
 * Who is behind what the calendar does by itself. The placer and a scheduler run write under their own names, but they
 * only settle what somebody changed. Board hooks judge an event by who made it: a hook's session may not fire that hook
 * again, and a board member starts no agent (docs/design/board-members.md). So both follow the change to its cause.
 *
 * Kept in `calendar_causes` from the change until what it asked for is done, so neither a restart, a repair that fails
 * nor a run that comes to nothing makes it nobody's.
 */

/** A cause as stored: the same one is one row, whoever resolved it. */
const stored = ({ raw, kind, member, employee, sessionId }: HookActor): string => JSON.stringify({ raw, kind, member, employee, sessionId });

const RUN_ACTOR = "run:";
/** A run writes only while it is open; its causes are kept a while longer so its last events still find them. */
const RUN_KEPT_MS = 24 * 60 * 60_000;

const causesIn = (db: DatabaseType, scope: string, owner?: string): HookActor[] =>
  (db.prepare("SELECT cause FROM calendar_causes WHERE scope = ? AND owner = COALESCE(?, owner) ORDER BY rowid").pluck().all(scope, owner ?? null) as string[])
    .map((cause) => JSON.parse(cause) as HookActor);

/** The people and sessions whose changes to each calendar wait for a repair, or for a run. */
export class CauseLedger {
  constructor(private readonly scope: "repair" | "owed") {}

  note(owner: string, actor: HookActor | undefined): void {
    if (!actor) return;
    initDb().prepare("INSERT OR IGNORE INTO calendar_causes (scope, owner, cause, noted_at) VALUES (?, ?, ?, ?)")
      .run(this.scope, owner, stored(actor), new Date().toISOString());
  }

  /** Everyone noted for this calendar since it was last cleared; empty when only time has passed. */
  held(owner: string): HookActor[] {
    return causesIn(initDb(), this.scope, owner);
  }

  /** What they asked for is done, or is no longer owed. */
  clear(owner: string): void {
    initDb().prepare("DELETE FROM calendar_causes WHERE scope = ? AND owner = ?").run(this.scope, owner);
  }
}

/** A run starts for everyone the calendar owed one to. */
export function startRunCauses(db: DatabaseType, runId: string, owner: string): void {
  db.prepare("DELETE FROM calendar_causes WHERE scope LIKE 'run:%' AND noted_at < ?").run(new Date(Date.now() - RUN_KEPT_MS).toISOString());
  db.prepare("UPDATE calendar_causes SET scope = ?, noted_at = ? WHERE scope = 'owed' AND owner = ?")
    .run(`${RUN_ACTOR}${runId}`, new Date().toISOString(), owner);
}

/** A run that settled nothing: the calendar owes the next one to the same people. */
export function returnRunCauses(db: DatabaseType, runId: string): void {
  db.prepare("INSERT OR IGNORE INTO calendar_causes (scope, owner, cause, noted_at) SELECT 'owed', owner, cause, noted_at FROM calendar_causes WHERE scope = ?")
    .run(`${RUN_ACTOR}${runId}`);
}

/** Whoever is behind an actor: for a run, those whose changes it was started for; for anyone else, themselves. */
function behind(actor: HookActor): HookActor[] {
  const causes = actor.raw?.startsWith(RUN_ACTOR) ? causesIn(initDb(), actor.raw) : [];
  return causes.length > 0 ? causes.flatMap(behind) : [actor];
}

export interface Standing {
  /** Only board members are behind it, so it fires no hook. */
  memberOnly: boolean;
  /** The hooks upstream of it, of every session behind it. */
  chain: string[];
}

/** What board hooks go by for an event these actors are behind. */
export function standingOf(actors: readonly HookActor[]): Standing {
  const all = actors.flatMap(behind);
  return {
    memberOnly: all.length > 0 && all.every((actor) => actor.kind === "member"),
    chain: [...new Set(all.flatMap((actor) => eventChain(actor.sessionId)))],
  };
}
