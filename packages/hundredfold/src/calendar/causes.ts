import { eventChain } from "../board-hooks/loop-guard.js";
import type { HookActor } from "../board-hooks/types.js";

/**
 * Who is behind what the calendar does by itself. The placer and a scheduler run write under their own names, but they
 * only settle what somebody changed. Board hooks judge an event by who made it: a hook's session may not fire that hook
 * again, and a board member starts no agent (docs/design/board-members.md). So both follow the change to its cause.
 *
 * Kept in memory: a run open across a restart is closed, and a repair owed then has nobody to name.
 */

const keyOf = ({ kind, raw, sessionId }: HookActor): string => `${kind}|${raw ?? ""}|${sessionId ?? ""}`;

/** The people and sessions whose changes to each calendar have not been settled yet. */
export class CauseLedger {
  private readonly owners = new Map<string, Map<string, HookActor>>();

  note(owner: string, actor: HookActor | undefined): void {
    if (!actor) return;
    const held = this.owners.get(owner) ?? new Map<string, HookActor>();
    this.owners.set(owner, held.set(keyOf(actor), actor));
  }

  /** Everyone noted for this calendar since the last time it was asked; empty when only time has passed. */
  take(owner: string): HookActor[] {
    const held = this.owners.get(owner);
    this.owners.delete(owner);
    return held ? [...held.values()] : [];
  }

  clear(): void {
    this.owners.clear();
  }
}

const RUN_ACTOR = "run:";
/** A run writes only while it is open; this many are kept so its last events still find it. */
const RUNS_KEPT = 200;
const runCauses = new Map<string, HookActor[]>();

/** Remember who a run is for, as it starts. */
export function rememberRunCauses(runId: string, causes: HookActor[]): void {
  runCauses.set(runId, causes);
  if (runCauses.size > RUNS_KEPT) runCauses.delete(runCauses.keys().next().value as string);
}

/** Whoever is behind an actor: for a run, those whose changes it was started for; for anyone else, themselves. */
function behind(actor: HookActor): HookActor[] {
  const causes = actor.raw?.startsWith(RUN_ACTOR) ? runCauses.get(actor.raw.slice(RUN_ACTOR.length)) ?? [] : [];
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
