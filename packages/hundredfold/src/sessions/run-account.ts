import { promptModel } from "../engines/opencode-server-turn.js";
import { claudeAccountKey, remoteAccountForTarget } from "../shared/engine-account.js";
import { opencodeLoginKey, remoteLoginKey } from "../shared/engine-logins.js";
import { isRemoteTarget, sshDestination } from "../shared/remote-target.js";
import type { EngineRunOpts } from "../shared/types.js";

/**
 * The login a run was started on, worked out where the gateway calls the engine, from the run's own options. It is never
 * read from the session afterwards: a usage limit moves a session to another login between the run and its record.
 *
 * The key is the one Limits lists the login under (`shared/engine-account.ts`, `shared/engine-logins.ts`), so the
 * ledger's accounts and Limits' logins are the same set. opencode's login is its model's provider, which is known
 * only per row (a turn can answer on several models), so for it the run keeps the machine and `accountOfRow` completes the key.
 */
export interface RunAccount {
  /** The engine that ran. A record on another engine does not take this account. */
  engine: string;
  /** The account key. Absent for opencode, whose key depends on the model of each row. */
  account?: string;
  /** The machine the run was on, as `user@host`; absent for the gateway's own. */
  destination?: string;
}

type RunTarget = Pick<EngineRunOpts, "claudeProfile" | "remoteHost" | "remoteUser" | "remoteClaudeConfigDir">;

/** The login `engine` runs on for these options. */
export function runAccountOf(engine: string, opts: RunTarget): RunAccount {
  const destination = isRemoteTarget(opts) ? sshDestination(opts) : undefined;
  if (engine === "claude") {
    return { engine, account: isRemoteTarget(opts) ? remoteAccountForTarget(opts) : claudeAccountKey(opts.claudeProfile ?? undefined) };
  }
  if (engine === "opencode") return { engine, ...(destination ? { destination } : {}) };
  return { engine, account: destination ? remoteLoginKey(engine, destination) : engine };
}

/**
 * The account a ledger row carries: the run's, when the row is for the engine that ran, else not known (NULL). opencode's
 * is its model id's provider; a model that names none has no account.
 */
export function accountOfRow(run: RunAccount | undefined, engine: string, model: string | null | undefined): string | null {
  if (!run || run.engine !== engine) return null;
  if (engine !== "opencode") return run.account ?? null;
  const provider = promptModel(model ?? undefined)?.providerID;
  return provider ? opencodeLoginKey(provider, run.destination) : null;
}
