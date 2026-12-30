/** Starting the work itself, and passing on what its caller is told. */

import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveBin } from "../shared/resolve-bin.js";
import { spawnableCommand } from "../shared/windows-spawn.js";
import { inForeground, signalTree } from "./process-identity.js";

/** The work as typed: its own words, or one shell line. */
export interface Work {
  words: string[];
  shell: string | null;
}

/** Whether `command`, a path or a name to look for on `PATH`, is a file that can be run. */
export function isRunnable(command: string, env: NodeJS.ProcessEnv): boolean {
  const extensions = process.platform === "win32" ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";")] : [""];
  const folders = command.includes("/") || command.includes(path.sep) ? [""] : (env.PATH ?? "").split(path.delimiter);
  return folders.some((folder) => extensions.some((extension) => {
    try {
      const file = path.join(folder, `${command}${extension}`);
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  }));
}

/** Bash where there is one, otherwise `sh`. Never bash on Windows, where `bash` may be another system's. */
export function plainShell(env: NodeJS.ProcessEnv): string {
  return process.platform !== "win32" && isRunnable("bash", env) ? "bash" : "sh";
}

/** The session's own shell, which its agent wrote the line for: `$VAR` and a pattern do not mean the same in zsh as in bash. */
export function sessionShell(env: NodeJS.ProcessEnv): string {
  const own = env.SHELL ?? "";
  return ["bash", "zsh"].includes(path.basename(own)) && isRunnable(own, env) ? own : plainShell(env);
}

/** The words to start the work with, a shell line in `shell`. */
export function workWords(work: Work, shell: string): string[] {
  return work.shell === null ? work.words : [shell, "-c", work.shell];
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

/** Once every signal that has arrived by now has been handled: one waits for the event loop while other code runs. */
export const signalsHandled = (): Promise<void> => new Promise((resolve) => setImmediate(() => setImmediate(resolve)));

/**
 * Listens for the signals a caller is ended with, so this process outlives them. Returns how to stop
 * listening. Called as soon as a child is started, `childHasIt` says the child got the signal too: a Ctrl-C
 * reaches the whole foreground group. A signal handled at once is `early`: it may have arrived before the child was
 * there. It must end the work, not only be passed on to a shell: that ignores an `INT` its command did not get, and
 * dies of the others leaving its command behind.
 * A `kill -INT` of one process in the foreground cannot be told from a Ctrl-C, and is taken for one.
 */
export function onEndSignals(handler: (signal: NodeJS.Signals, childHasIt: boolean, early: boolean) => void): () => void {
  let atOnce = true;
  void signalsHandled().then(() => {
    atOnce = false;
  });
  const listeners = FORWARDED.map((signal) => {
    const listener = () => handler(signal, signal === "SIGINT" && !atOnce && inForeground(), atOnce);
    process.on(signal, listener);
    return [signal, listener] as const;
  });
  return () => listeners.forEach(([signal, listener]) => process.removeListener(signal, listener));
}

/** Whether this process has been told to end since it began to listen. */
export interface EndRequest {
  readonly told: boolean;
  release(): void;
}

/** Listens from the start, so that a signal between two steps is neither lost nor deadly. */
export function endRequest(): EndRequest {
  let told = false;
  const release = onEndSignals(() => {
    told = true;
  });
  return { get told() { return told; }, release };
}

/** Whether an `error` of `child` says it never started. After the start it is a signal that could not be sent. */
export const neverStarted = (child: ChildProcess): boolean => child.pid === undefined;

/** Runs the work with no grant: what an off host, a nested run and `--auto`'s fallback do. */
export function runDirect(work: Work, env: NodeJS.ProcessEnv, cwd: string, say: (message: string) => void): Promise<number> {
  return new Promise((resolve) => {
    const child = spawnWords(workWords(work, sessionShell(env)), env, cwd);
    const release = onEndSignals((signal, childHasIt, early) => {
      if (childHasIt) return;
      // There is no scope to clear here, so what the shell has started by now is told too.
      if (early && child.pid !== undefined) signalTree(child.pid, signal);
      else child.kill(signal);
    });
    const done = (status: number) => {
      release();
      resolve(status);
    };
    child.on("error", (error) => {
      if (!neverStarted(child)) return;
      say(`could not start the command: ${error.message}`);
      done(startFailureStatus(error));
    });
    child.on("exit", (code, signal) => done(exitStatus(code, signal)));
  });
}
