import * as pty from "node-pty";
import { spawnableCommand } from "../shared/windows-spawn.js";
import { composerOf, LIMIT_RESET_COMMAND, limitResetAnswer, offersLimitReset, showsDialog } from "./claude-limit-reset-screen.js";
import { PtySnapshot } from "./pty-snapshot.js";

/**
 * One press of `/limit-reset`, in a short-lived terminal of its own running the genuine CLI. Never a user's session.
 *
 * At the 5-hour limit the command spends the reset the moment it is entered, with no confirmation, so: Enter is
 * written at most once, only while the screen offers exactly that command, and only after `commit` has put the
 * attempt on record. A choice or confirmation is answered with Esc and nothing else. The process is always killed.
 */

/** Safe mode loads no hooks, plugins, skills, custom commands or MCP servers; the other two say so again for the parts they cover. */
export const LIMIT_RESET_CLI_ARGS: readonly string[] = ["--safe-mode", "--strict-mcp-config", "--no-chrome", "--settings", JSON.stringify({ disableAllHooks: true })];

/** Wide enough that the menu row does not wrap. */
const COLS = 200;
const ROWS = 50;

export interface PressTimings {
  /** For the input box to appear. */
  startMs: number;
  /** Idle before typing, so what the CLI fetches as it starts is in. */
  settleMs: number;
  /** For the menu row after typing, and the rest between tries. */
  menuMs: number;
  retryMs: number;
  tries: number;
  /** For the answer after Enter, and how long it must stand still. */
  answerMs: number;
  stillMs: number;
  /** The whole run. */
  overallMs: number;
  pollMs: number;
}

export const PRESS_TIMINGS: PressTimings = {
  startMs: 30_000, settleMs: 4_000, menuMs: 3_000, retryMs: 3_000, tries: 4,
  answerMs: 45_000, stillMs: 2_000, overallMs: 90_000, pollMs: 100,
};

export interface PressInput {
  bin: string;
  cwd: string;
  env: Record<string, string>;
  /** Puts the attempt on record. False: it must not be pressed. Asked once, right before Enter. */
  commit: () => boolean;
  timings?: Partial<PressTimings>;
  /** Test seam. */
  spawn?: typeof pty.spawn;
}

/**
 * - `entered`: Enter was sent. `answer` is what the command printed, when it did; a hint, never proof.
 * - `not-offered`: the command was not there to run. No Enter.
 * - `needs-person`: a dialog or a choice came up. `entered` says whether Enter had been sent by then.
 * - `declined`: `commit` said no. No Enter.
 * - `failed`: the CLI did not get as far as its input box. No Enter.
 */
export type PressResult =
  | { kind: "entered"; entered: true; answer?: string }
  | { kind: "needs-person"; entered: boolean }
  | { kind: "not-offered" | "declined" | "failed"; entered: false };

const NOT_OFFERED: PressResult = { kind: "not-offered", entered: false };
const FAILED: PressResult = { kind: "failed", entered: false };

interface Terminal {
  write: (keys: string) => void;
  screen: () => Promise<string[]>;
  exited: () => boolean;
  close: () => void;
}

function openTerminal(input: PressInput): Terminal {
  const plan = spawnableCommand(input.bin, [...LIMIT_RESET_CLI_ARGS]);
  const snapshot = new PtySnapshot({ cols: COLS, rows: ROWS });
  // A `.cmd` shim's command line is quoted already, and node-pty would quote a list of arguments again.
  const args = plan.options.windowsVerbatimArguments ? plan.args.join(" ") : plan.args;
  const proc = (input.spawn ?? pty.spawn)(plan.command, args, { name: "xterm-256color", cols: COLS, rows: ROWS, cwd: input.cwd, env: input.env });
  let gone = false;
  proc.onData((data) => { void snapshot.write(data); });
  proc.onExit(() => { gone = true; });
  return {
    write: (keys) => { if (!gone) proc.write(keys); },
    screen: () => snapshot.viewportAtBoundary(),
    exited: () => gone,
    close: () => {
      if (gone) return;
      gone = true;
      try { proc.kill(process.platform === "win32" ? undefined : "SIGKILL"); } catch { /* already gone */ }
    },
  };
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Run {
  terminal: Terminal;
  times: PressTimings;
  deadline: number;
}

/** Polls the screen until `found` answers, or `ms` (or the whole run's time) is up, or the CLI has gone. */
async function watch<T>(run: Run, ms: number, found: (screen: string[]) => T | undefined): Promise<T | undefined> {
  const until = Math.min(Date.now() + ms, run.deadline);
  while (Date.now() < until) {
    const answer = found(await run.terminal.screen());
    if (answer !== undefined) return answer;
    if (run.terminal.exited()) return undefined;
    await delay(run.times.pollMs);
  }
  return undefined;
}

/** A dialog is left with Esc, never answered. */
function leaveDialog(run: Run, entered: boolean): PressResult {
  run.terminal.write("\x1b");
  return { kind: "needs-person", entered };
}

/** Empties the input box (Ctrl-U), so nothing typed is left to be sent. */
const clear = (run: Run): void => run.terminal.write("\x15");

async function waitForInputBox(run: Run): Promise<PressResult | undefined> {
  const first = await watch(run, run.times.startMs, (screen) => (showsDialog(screen) ? "dialog" : composerOf(screen) ? "ready" : undefined));
  if (first !== "ready") return first === "dialog" ? leaveDialog(run, false) : FAILED;
  const dialog = await watch(run, run.times.settleMs, (screen) => (showsDialog(screen) ? true : undefined));
  if (dialog) return leaveDialog(run, false);
  return run.terminal.exited() ? FAILED : undefined;
}

/** Types the command until the menu offers it. A menu filled by what the CLI is still fetching gets a few tries. */
async function typeCommand(run: Run): Promise<PressResult | undefined> {
  for (let attempt = 0; attempt < run.times.tries; attempt += 1) {
    if (showsDialog(await run.terminal.screen())) return leaveDialog(run, false);
    run.terminal.write(LIMIT_RESET_COMMAND);
    const seen = await watch(run, run.times.menuMs, (screen) => (showsDialog(screen) ? "dialog" : offersLimitReset(screen) ? "offered" : undefined));
    if (seen === "dialog") return leaveDialog(run, false);
    if (seen === "offered") return undefined;
    clear(run);
    await delay(run.times.retryMs);
  }
  return run.terminal.exited() ? FAILED : NOT_OFFERED;
}

/** The screen as it is this moment still offers the command; else why not, with nothing sent. */
async function stillOffered(run: Run): Promise<PressResult | undefined> {
  const screen = await run.terminal.screen();
  if (showsDialog(screen)) return leaveDialog(run, false);
  if (run.terminal.exited() || Date.now() >= run.deadline) return FAILED;
  if (offersLimitReset(screen)) return undefined;
  clear(run);
  return NOT_OFFERED;
}

/**
 * Lets the event loop read what the CLI has drawn. `commit` writes to disk without yielding, so whatever arrived
 * meanwhile is still unread: a timer and then a turn of the loop both go past a read of the terminal.
 */
async function catchUp(run: Run): Promise<void> {
  await delay(run.times.pollMs);
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/** The one Enter. The screen is read before the attempt is recorded, and again, caught up, right before the key. */
async function enterOnce(run: Run, commit: () => boolean): Promise<PressResult | undefined> {
  const before = await stillOffered(run);
  if (before) return before;
  if (!commit()) {
    clear(run);
    return { kind: "declined", entered: false };
  }
  await catchUp(run);
  const after = await stillOffered(run);
  if (after) return after;
  run.terminal.write("\r");
  return undefined;
}

/** Waits for the command's answer to stand still. A dialog, or the input box gone, needs a person. */
async function readAnswer(run: Run): Promise<PressResult> {
  let answer: string | undefined;
  let since = 0;
  const end = await watch(run, run.times.answerMs, (screen) => {
    if (showsDialog(screen)) return "dialog";
    const next = limitResetAnswer(screen);
    if (next !== answer) [answer, since] = [next, Date.now()];
    return answer !== undefined && Date.now() - since >= run.times.stillMs ? "answered" : undefined;
  });
  if (end === "dialog") return leaveDialog(run, true);
  const lost = !end && !run.terminal.exited() && !composerOf(await run.terminal.screen());
  if (lost) return leaveDialog(run, true);
  return { kind: "entered", entered: true, ...(answer === undefined ? {} : { answer }) };
}

export async function pressLimitReset(input: PressInput): Promise<PressResult> {
  const times = { ...PRESS_TIMINGS, ...input.timings };
  // Once the attempt is on record, anything that goes wrong is read as though Enter may have gone.
  let recorded = false;
  const commit = (): boolean => (recorded = input.commit());
  let terminal: Terminal | undefined;
  try {
    terminal = openTerminal(input);
    const run: Run = { terminal, times, deadline: Date.now() + times.overallMs };
    const stopped = (await waitForInputBox(run)) ?? (await typeCommand(run)) ?? (await enterOnce(run, commit));
    if (stopped) return stopped;
    return await readAnswer(run);
  } catch {
    return recorded ? { kind: "entered", entered: true } : FAILED;
  } finally {
    terminal?.close();
  }
}
