/** The command backend: the work is handed to the operator's external command, and this process holds the grant. */

import type { ChildProcess } from "node:child_process";
import type Database from "better-sqlite3";
import type { GrantHost } from "./host.js";
import { isProcessAlive, parseProcessRef, type ProcessRef } from "./process-identity.js";
import { endGrant, ENGINE_ENDED, getGrant } from "./store.js";
import { GRANT_ENV, GRANT_EXIT, type GrantRow, type GrantState } from "./types.js";
import { exitStatus, neverStarted, onEndSignals, plainShell, spawnWords, workWords, type Work } from "./work.js";

/** Recorded when `INT` alone did not end the external command, so what runs elsewhere may still be running. */
export const REMOTE_UNKNOWN = "ended here, remote state unknown";

/** The external command could not be started: nothing ran. */
export class CommandNotStarted extends Error {}

export interface CommandGrant {
  row: GrantRow;
  command: string[];
  work: Work;
  runMs: number;
}

interface Ending {
  state: GrantState;
  reason: string | null;
}

/** `INT`, thirty seconds, `TERM`, five seconds, `KILL`. */
function endCommand(child: ChildProcess, grace: GrantHost["grace"], alreadyInterrupted: boolean) {
  let escalated = false;
  if (!alreadyInterrupted) child.kill("SIGINT");
  const timers = [
    setTimeout(() => {
      escalated = true;
      child.kill("SIGTERM");
    }, grace.intMs),
    setTimeout(() => child.kill("SIGKILL"), grace.intMs + grace.termMs),
  ];
  return {
    escalated: () => escalated,
    clear: () => timers.forEach(clearTimeout),
  };
}

function watchReason(database: Database.Database, id: string, engine: ProcessRef | null, deadline: number): Ending | null {
  const row = getGrant(database, id);
  if (row?.state === "cancelled") return { state: "cancelled", reason: row.reason };
  if (engine && !isProcessAlive(engine)) return { state: "cancelled", reason: ENGINE_ENDED };
  if (Date.now() >= deadline) return { state: "timed-out", reason: "stopped at the run limit" };
  return null;
}

interface Ended {
  status: number;
  ending: Ending | null;
  /** `INT` was not enough: what runs elsewhere may not have stopped. */
  unsure: boolean;
}

function exitCodeOf(state: GrantState, status: number): number {
  if (state === "cancelled") return GRANT_EXIT.cancelled;
  return state === "timed-out" ? GRANT_EXIT.timedOut : status;
}

function record(host: GrantHost, database: Database.Database, id: string, { status, ending, unsure }: Ended): number {
  const state = ending?.state ?? (status === 0 ? "finished" : "failed");
  const exitCode = exitCodeOf(state, status);
  const reason = unsure ? REMOTE_UNKNOWN : (ending?.reason ?? null);
  endGrant(database, id, { state, reason, exitCode }, Date.now());
  if (ending) host.say(`${state === "cancelled" ? "cancelled" : "timed out"}: ${reason}`);
  return exitCode;
}

const notStarted = (error: unknown) => new CommandNotStarted(`the external command could not be started: ${(error as Error).message}`);

function startCommand(words: string[], env: NodeJS.ProcessEnv, cwd: string): ChildProcess {
  try {
    return spawnWords(words, env, cwd);
  } catch (error) {
    // Too long a command line, for one, is thrown at once.
    throw notStarted(error);
  }
}

/** Runs the grant; rejects with {@link CommandNotStarted} when the external command cannot be started. */
export function runCommandGrant(host: GrantHost, database: Database.Database, grant: CommandGrant): Promise<number> {
  const engine = parseProcessRef(host.env[GRANT_ENV.enginePid]);
  const deadline = Date.now() + grant.runMs;
  return new Promise<number>((resolve, reject) => {
    const env = { ...host.env, [GRANT_ENV.grantId]: grant.row.id };
    // Not the session's own shell: the machine the command hands the work to may not have zsh.
    const words = workWords(grant.work, plainShell(host.env));
    const child = startCommand([...grant.command, ...words], env, host.cwd);
    let ending: Ending | null = null;
    let stopping: ReturnType<typeof endCommand> | null = null;
    const end = (found: Ending, alreadyInterrupted = false) => {
      if (stopping) return;
      ending = found;
      stopping = endCommand(child, host.grace, alreadyInterrupted);
    };
    const release = onEndSignals((_signal, childHasIt) => end({ state: "cancelled", reason: "interrupted" }, childHasIt));
    const timer = setInterval(() => {
      const found = watchReason(database, grant.row.id, engine, deadline);
      if (found) end(found);
    }, host.pollMs);
    const settle = () => {
      clearInterval(timer);
      stopping?.clear();
      release();
    };
    child.on("error", (error) => {
      if (!neverStarted(child)) return;
      settle();
      reject(notStarted(error));
    });
    child.on("exit", (code, signal) => {
      const unsure = stopping?.escalated() ?? false;
      settle();
      const status = exitStatus(code, signal);
      try {
        // A cancel recorded as the work ended still stands.
        const late = ending ?? watchReason(database, grant.row.id, null, Infinity);
        resolve(record(host, database, grant.row.id, { status, ending: late, unsure }));
      } catch (error) {
        host.say(`the ending could not be recorded: ${(error as Error).message}`);
        resolve(status);
      }
    });
  });
}
