import * as pty from "node-pty";
import { spawnableCommand } from "../shared/windows-spawn.js";
import {
  asksToUseAReset, composerOf, LIMIT_RESET_COMMAND, limitResetAnswer, menuRow, resetConfirmation, resetInProgress, showsDialog, weeklySpentBy,
  type MenuRowKind, type ResetConfirmation, type ResetOffer,
} from "./claude-limit-reset-screen.js";
import { PtySnapshot } from "./pty-snapshot.js";

/**
 * One press of `/limit-reset`, in a short-lived terminal of its own running the genuine CLI. Never a user's session.
 *
 * At the 5-hour limit the command spends the weekly reset the moment it is entered, with no confirmation, so
 * `pressLimitReset` writes Enter at most once, only while the screen offers exactly that command, and only after
 * `commit` has put the attempt on record. A choice or confirmation is answered with Esc and nothing else.
 *
 * `pressDatedReset` uses a one-off reset, and is only for a 5-hour window well under its limit, where opening the
 * command uses nothing. Should the window have filled meanwhile and the weekly reset have gone, it says so. It answers the confirmation with a second Enter, once, only when the reset on screen is the one asked
 * for and the attempt is on record. The process is always killed.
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
  /** The whole run, up to a key that can spend a reset. */
  overallMs: number;
  /** What the CLI is then left to finish in, however little of the run is left. */
  claimMs: number;
  pollMs: number;
}

export const PRESS_TIMINGS: PressTimings = {
  startMs: 30_000, settleMs: 4_000, menuMs: 3_000, retryMs: 3_000, tries: 4,
  answerMs: 45_000, stillMs: 2_000, overallMs: 90_000, claimMs: 45_000, pollMs: 100,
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

/** Runs that stopped before the command was entered. */
export type NotEntered =
  /** The command was not there to run. */
  | { kind: "not-offered"; entered: false }
  /** Its row was there, in words not known here. */
  | { kind: "unrecognised"; entered: false }
  /** `commit` (or `mayOpen`) said no. */
  | { kind: "declined"; entered: false }
  /** The CLI did not get as far as its input box or its menu. */
  | { kind: "failed"; entered: false };

/**
 * - `entered`: Enter was sent. `answer` is what the command printed, when it did; a hint, never proof.
 * - `needs-person`: a dialog or a choice came up. `entered` says whether Enter had been sent by then.
 * - `one-off`: the command asked to use a one-off reset instead, and was left without an answer: nothing was used.
 */
export type PressResult =
  | NotEntered
  | { kind: "entered"; entered: true; answer?: string }
  | { kind: "needs-person"; entered: boolean }
  | { kind: "one-off"; entered: true; offer?: ResetOffer };

/**
 * For a one-off reset `entered` says whether the confirmation was answered Yes.
 * - `offered`: the confirmation was read and left with Esc, as asked. `mismatch`: left because it is not the reset wanted.
 * - `answered`: the command printed something instead of asking.
 * - `weekly`: the command was entered and what followed was neither a question nor word that nothing was used, so the
 *   weekly reset was, or may have been, spent.
 */
export type DatedPressResult =
  | NotEntered
  | { kind: "offered" | "mismatch"; entered: false; offer: ResetOffer }
  | { kind: "answered"; entered: false; answer: string; weekly?: WeeklySpent }
  | { kind: "needs-person" | "failed"; entered: false; weekly?: WeeklySpent }
  | { kind: "entered"; entered: true; offer: ResetOffer };

export type WeeklySpent = "used" | "uncertain";

export interface DatedPressInput extends Omit<PressInput, "commit"> {
  /** Whether the run may go on: asked right before each Enter, with `answering` set for the one that says Yes. */
  mayOpen: (answering?: boolean) => boolean;
  /** Undefined: only read what is offered. */
  confirm?: {
    accepts: (offer: ResetOffer) => boolean;
    /** Puts the attempt on record. False: it must not be used. Asked once, before the Enter that says Yes. */
    commit: (offer: ResetOffer) => boolean;
  };
}

const NOT_OFFERED: NotEntered = { kind: "not-offered", entered: false };
const UNRECOGNISED: NotEntered = { kind: "unrecognised", entered: false };
const DECLINED: NotEntered = { kind: "declined", entered: false };
const FAILED: NotEntered = { kind: "failed", entered: false };

interface Terminal {
  write: (keys: string) => void;
  screen: () => Promise<string[]>;
  exited: () => boolean;
  close: () => void;
}

function openTerminal(input: Omit<PressInput, "commit">): Terminal {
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

/** Which menu rows this run may enter. */
type Wanted = readonly MenuRowKind[];
const WEEKLY_ROWS: Wanted = ["weekly", "one-off"];
const ONE_OFF_ROWS: Wanted = ["one-off"];

/** A dialog is left with Esc, never answered. */
function leaveDialog<E extends boolean>(run: Run, entered: E): { kind: "needs-person"; entered: E } {
  run.terminal.write("\x1b");
  return { kind: "needs-person", entered };
}

/** Empties the input box (Ctrl-U), so nothing typed is left to be sent. */
const clear = (run: Run): void => run.terminal.write("\x15");

type Stopped = NotEntered | { kind: "needs-person"; entered: false };

async function waitForInputBox(run: Run): Promise<Stopped | undefined> {
  const first = await watch(run, run.times.startMs, (screen) => (showsDialog(screen) ? "dialog" : composerOf(screen) ? "ready" : undefined));
  if (first !== "ready") return first === "dialog" ? leaveDialog(run, false) : FAILED;
  const dialog = await watch(run, run.times.settleMs, (screen) => (showsDialog(screen) ? true : undefined));
  if (dialog) return leaveDialog(run, false);
  return run.terminal.exited() ? FAILED : undefined;
}

/** Why a row that is not wanted ends the run. */
function unwanted(row: MenuRowKind | undefined): NotEntered {
  if (row === "unrecognised") return UNRECOGNISED;
  return row === undefined ? FAILED : NOT_OFFERED;
}

/** Types the command until the menu offers it. A menu filled by what the CLI is still fetching gets a few tries. */
async function typeCommand(run: Run, wanted: Wanted): Promise<Stopped | undefined> {
  let last: MenuRowKind | undefined;
  for (let attempt = 0; attempt < run.times.tries; attempt += 1) {
    if (showsDialog(await run.terminal.screen())) return leaveDialog(run, false);
    run.terminal.write(LIMIT_RESET_COMMAND);
    const seen = await watch(run, run.times.menuMs, (screen) => {
      if (showsDialog(screen)) return "dialog";
      const row = menuRow(screen);
      return row && wanted.includes(row) ? "offered" : undefined;
    });
    if (seen === "dialog") return leaveDialog(run, false);
    if (seen === "offered") return undefined;
    last = menuRow(await run.terminal.screen()) ?? last;
    clear(run);
    await delay(run.times.retryMs);
  }
  return run.terminal.exited() ? FAILED : unwanted(last);
}

/** The screen as it is this moment still offers the command; else why not, with nothing sent. */
async function stillOffered(run: Run, wanted: Wanted): Promise<Stopped | undefined> {
  const screen = await run.terminal.screen();
  if (showsDialog(screen)) return leaveDialog(run, false);
  if (run.terminal.exited() || Date.now() >= run.deadline) return FAILED;
  const row = menuRow(screen);
  if (row && wanted.includes(row)) return undefined;
  clear(run);
  return unwanted(row);
}

/**
 * Lets the event loop read what the CLI has drawn. `commit` writes to disk without yielding, so whatever arrived
 * meanwhile is still unread: a timer and then a turn of the loop both go past a read of the terminal.
 */
async function catchUp(run: Run): Promise<void> {
  await delay(run.times.pollMs);
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/** After a key that can spend a reset the CLI gets its own time: the run's limit must not cut the claim off. */
function allowForClaim(run: Run): void {
  run.deadline = Math.max(run.deadline, Date.now() + run.times.claimMs);
}

/** The weekly reset's one Enter. The screen is read before the attempt is recorded, and again, caught up, right before the key. */
async function enterOnce(run: Run, commit: () => boolean): Promise<Stopped | undefined> {
  const before = await stillOffered(run, WEEKLY_ROWS);
  if (before) return before;
  if (!commit()) {
    clear(run);
    return DECLINED;
  }
  await catchUp(run);
  const after = await stillOffered(run, WEEKLY_ROWS);
  if (after) return after;
  run.terminal.write("\r");
  allowForClaim(run);
  return undefined;
}

/** What came up after an Enter. */
type Seen =
  | { what: "confirmation"; confirmation: ResetConfirmation }
  | { what: "dialog"; screen: string[] }
  | { what: "answer"; answer: string };

/** A dialog or an answer, as far as the screen shows one; nothing while the command is busy. */
function standing(screen: string[]): { key: string; seen: Seen } | undefined {
  if (resetInProgress(screen)) return undefined;
  if (showsDialog(screen)) return { key: "dialog", seen: { what: "dialog", screen } };
  const answer = limitResetAnswer(screen);
  return answer === undefined ? undefined : { key: `answer:${answer}`, seen: { what: "answer", answer } };
}

/** Waits for the command's confirmation, or for a dialog or an answer to stand still. */
function afterEnter(run: Run): Promise<Seen | undefined> {
  let key: string | undefined;
  let since = 0;
  return watch(run, run.times.answerMs, (screen): Seen | undefined => {
    const confirmation = resetConfirmation(screen, Date.now());
    if (confirmation) return { what: "confirmation", confirmation };
    const now = standing(screen);
    if (now?.key !== key) [key, since] = [now?.key, Date.now()];
    return now && Date.now() - since >= run.times.stillMs ? now.seen : undefined;
  });
}

/** Nothing recognisable came and the input box is gone: something is up that only a person should answer. */
async function lost(run: Run): Promise<boolean> {
  return !run.terminal.exited() && !composerOf(await run.terminal.screen());
}

/** A one-off reset offered in place of the weekly one, with what of it could be read; left unanswered. */
function leaveOneOff(run: Run, seen: Seen | undefined): PressResult | undefined {
  if (seen?.what !== "confirmation" && !(seen?.what === "dialog" && asksToUseAReset(seen.screen))) return undefined;
  run.terminal.write("\x1b");
  return { kind: "one-off", entered: true, ...(seen.what === "confirmation" ? { offer: seen.confirmation.offer } : {}) };
}

/** What followed the weekly reset's Enter. */
async function readAnswer(run: Run): Promise<PressResult> {
  const seen = await afterEnter(run);
  const oneOff = leaveOneOff(run, seen);
  if (oneOff) return oneOff;
  if (seen?.what === "dialog" || (!seen && await lost(run))) return leaveDialog(run, true);
  return { kind: "entered", entered: true, ...(seen?.what === "answer" ? { answer: seen.answer } : {}) };
}

/** Opens a terminal, runs `steps` in it, and always closes it. */
async function inTerminal<T>(input: Omit<PressInput, "commit">, recorded: () => T | undefined, steps: (run: Run) => Promise<T>): Promise<T | NotEntered> {
  const times = { ...PRESS_TIMINGS, ...input.timings };
  let terminal: Terminal | undefined;
  try {
    terminal = openTerminal(input);
    return await steps({ terminal, times, deadline: Date.now() + times.overallMs });
  } catch {
    // Once the attempt is on record, anything that goes wrong is read as though Enter may have gone.
    return recorded() ?? FAILED;
  } finally {
    terminal?.close();
  }
}

export async function pressLimitReset(input: PressInput): Promise<PressResult> {
  let recorded = false;
  const commit = (): boolean => (recorded = input.commit());
  return inTerminal<PressResult>(input, () => (recorded ? { kind: "entered", entered: true } : undefined), async (run) => {
    const stopped = (await waitForInputBox(run)) ?? (await typeCommand(run, WEEKLY_ROWS)) ?? (await enterOnce(run, commit));
    return stopped ?? await readAnswer(run);
  });
}

/** Leaves the confirmation with Esc. */
function keep<T extends DatedPressResult>(run: Run, result: T): T {
  run.terminal.write("\x1b");
  return result;
}

/** The Enter that runs the command. It asks before using a one-off reset, and this is only done where it must. */
async function open(run: Run, mayOpen: DatedPressInput["mayOpen"], opened: () => void): Promise<Stopped | undefined> {
  const stopped = await stillOffered(run, ONE_OFF_ROWS);
  if (stopped) return stopped;
  if (!mayOpen()) {
    clear(run);
    return DECLINED;
  }
  // `mayOpen` reads from disk without yielding, so the screen is read once more, caught up, right before the key.
  await catchUp(run);
  const after = await stillOffered(run, ONE_OFF_ROWS);
  if (after) return after;
  opened();
  run.terminal.write("\r");
  allowForClaim(run);
  return undefined;
}

/** The same confirmation as it was read, still highlighting Yes. */
async function unchanged(run: Run, offer: ResetOffer): Promise<boolean> {
  const again = resetConfirmation(await run.terminal.screen(), Date.now());
  return !run.terminal.exited() && !!again?.yes && again.offer.kind === offer.kind && again.offer.useBy === offer.useBy;
}

/** Answers Yes, once, after the attempt is on record and the screen has been read again. */
async function sayYes(run: Run, input: DatedPressInput, offer: ResetOffer): Promise<DatedPressResult> {
  if (!input.confirm!.commit(offer) || !input.mayOpen(true)) return keep(run, DECLINED);
  await catchUp(run);
  if (!await unchanged(run, offer)) return leaveDialog(run, false);
  run.terminal.write("\r");
  allowForClaim(run);
  // The confirmation stands until the CLI has taken the key; nothing is sent while it does.
  await watch(run, run.times.answerMs, (screen) => (resetConfirmation(screen, Date.now()) ? undefined : true));
  const seen = await afterEnter(run);
  if (seen?.what === "dialog" || (!seen && await lost(run))) run.terminal.write("\x1b");
  return { kind: "entered", entered: true, offer };
}

function answerConfirmation(run: Run, input: DatedPressInput, { offer, yes }: ResetConfirmation): DatedPressResult | Promise<DatedPressResult> {
  if (!yes) return leaveDialog(run, false);
  if (!input.confirm) return keep(run, { kind: "offered", entered: false, offer });
  if (!input.confirm.accepts(offer)) return keep(run, { kind: "mismatch", entered: false, offer });
  return sayYes(run, input, offer);
}

/** The command was entered and no confirmation came. Unless what did says so, it cannot be taken that nothing was used. */
async function insteadOfAsking(run: Run, seen: Seen | undefined): Promise<DatedPressResult> {
  if (seen?.what === "answer") {
    const weekly = weeklySpentBy(seen.answer);
    return { kind: "answered", entered: false, answer: seen.answer, ...(weekly ? { weekly } : {}) };
  }
  // A question about using a reset that cannot be read whole has used nothing either.
  const asking = seen?.what === "dialog" && asksToUseAReset(seen.screen);
  const stopped = seen || await lost(run) ? leaveDialog(run, false) : { kind: "failed" as const, entered: false as const };
  return asking ? stopped : { ...stopped, weekly: "uncertain" };
}

async function readOffer(run: Run, input: DatedPressInput): Promise<DatedPressResult> {
  const seen = await afterEnter(run);
  return seen?.what === "confirmation" ? answerConfirmation(run, input, seen.confirmation) : insteadOfAsking(run, seen);
}

export async function pressDatedReset(input: DatedPressInput): Promise<DatedPressResult> {
  let recorded: DatedPressResult | undefined;
  let opened = false;
  /** How a run that broke off is read: by what had gone in. */
  const broken = (): DatedPressResult | undefined => recorded ?? (opened ? { kind: "failed", entered: false, weekly: "uncertain" } : undefined);
  const confirm = input.confirm && {
    accepts: input.confirm.accepts,
    commit: (offer: ResetOffer): boolean => {
      const done = input.confirm!.commit(offer);
      if (done) recorded = { kind: "entered", entered: true, offer };
      return done;
    },
  };
  return inTerminal<DatedPressResult>(input, broken, async (run) => {
    const stopped = (await waitForInputBox(run)) ?? (await typeCommand(run, ONE_OFF_ROWS)) ?? (await open(run, input.mayOpen, () => { opened = true; }));
    return stopped ?? await readOffer(run, { ...input, confirm });
  });
}
