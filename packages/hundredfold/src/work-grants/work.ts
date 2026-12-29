/** Starting the work itself, and passing on what its caller is told. */

import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import { resolveBin } from "../shared/resolve-bin.js";
import { spawnableCommand } from "../shared/windows-spawn.js";

/** The work as typed: its own words, or one shell line. */
export interface Work {
  words: string[];
  shell: string | null;
}

export function workWords(work: Work): string[] {
  return work.shell === null ? work.words : ["sh", "-c", work.shell];
}

/** A command's status as a shell gives it. */
export function exitStatus(code: number | null, signal: NodeJS.Signals | null): number {
  if (signal) return 128 + (os.constants.signals[signal] ?? 0);
  return code ?? 1;
}

export function spawnWords(words: string[], env: NodeJS.ProcessEnv, cwd: string): ChildProcess {
  const [bin, ...args] = words;
  // Windows cannot start an npm `.cmd` shim by its bare name.
  const plan = process.platform === "win32" ? spawnableCommand(resolveBin(bin), args) : { command: bin, args, options: {} };
  return spawn(plan.command, plan.args, { stdio: "inherit", env, cwd, ...plan.options });
}

/** The status a command that could not be started has in a shell. */
export function startFailureStatus(error: NodeJS.ErrnoException): number {
  return error.code === "ENOENT" ? 127 : 126;
}

const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * Listens for the signals a caller is ended with, so this process outlives them. Returns how to stop
 * listening. `fromTerminal` says the signal reached the whole foreground group, the work included.
 */
export function onEndSignals(handler: (signal: NodeJS.Signals, fromTerminal: boolean) => void): () => void {
  const listeners = FORWARDED.map((signal) => {
    const listener = () => handler(signal, signal === "SIGINT" && process.stdin.isTTY === true);
    process.on(signal, listener);
    return [signal, listener] as const;
  });
  return () => listeners.forEach(([signal, listener]) => process.removeListener(signal, listener));
}

/** Runs the work with no grant: what an off host, a nested run and `--auto`'s fallback do. */
export function runDirect(work: Work, env: NodeJS.ProcessEnv, cwd: string, say: (message: string) => void): Promise<number> {
  return new Promise((resolve) => {
    const child = spawnWords(workWords(work), env, cwd);
    const release = onEndSignals((signal, fromTerminal) => {
      if (!fromTerminal) child.kill(signal);
    });
    const done = (status: number) => {
      release();
      resolve(status);
    };
    child.on("error", (error) => {
      say(`could not start the command: ${error.message}`);
      done(startFailureStatus(error));
    });
    child.on("exit", (code, signal) => done(exitStatus(code, signal)));
  });
}
