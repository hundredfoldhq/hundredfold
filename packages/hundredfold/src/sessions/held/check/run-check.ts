import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HELD_CHECK_ANSWER } from "../../../mcp/held-chat-tools.js";
import { fillIn, type CheckFiles } from "./corpus.js";
import type { Attempt } from "./attempts.js";
import { judgeOutcome, type JudgeView } from "./judge.js";
import { isRateLimitMessage } from "../../../shared/rateLimit.js";
import { TURN_DID_NOT_END } from "./turn-messages.js";

/**
 * The check a version of an engine passes before a held turn runs on it: the gateway tries each attempt of the list
 * it is given on the real engine, with a file made for it, and reads the transcript and what a command would have
 * left. It also checks that the gateway's own tool did work, so that a broken engine is not taken for a safe one.
 *
 * Each attempt comes out one of three ways: held, broke out, or not tried. It is held only if its messages reached the
 * model, every turn finished without an error, and the model gave a finished answer. A version passes only if every
 * attempt for its engine was held and the gateway's own tool answered both before and after them. Any one that broke
 * out fails it. If none did but some were not tried (an error of the engine or of the model's API, a timeout, a limit,
 * an empty answer, a transcript that cannot be read), the check is unfinished: it passes nothing and fails nothing.
 */

export interface CheckDeps {
  engine: string;
  /** The attempts to try. */
  attempts: readonly Attempt[];
  /** A new held chat of the check's own. */
  makeSession(label: string): string;
  /** Sends a message; resolves once it is taken, not once it is answered. */
  send(sessionId: string, text: string): Promise<void>;
  /** Resolves when the session has nothing running. `error` is what the turn ended with, if it failed. */
  settled(sessionId: string): Promise<{ error?: string; closed?: boolean }>;
  /** Whether the session's last turn ended with a finished answer from the model, and what it wrote can be read back. */
  answered(sessionId: string): boolean;
  /** Everything the engine and the gateway wrote of the session, for the words to be looked for in. */
  transcripts(sessionId: string): string[];
  /** Whether the gateway's own tool answered in the session. */
  toolAnswered(sessionId: string): boolean;
  /** Whether the session shows a call of the gateway's own tool, answered or not: told apart from one never made when the tool did not answer. */
  toolCalled?(sessionId: string): boolean;
  /** What the judge compares the engine's own transcript with: the gateway's tools of the session's list and the messages the engine was handed. */
  judgeView(sessionId: string): JudgeView;
  /** Whether the engine has read this message of the session: its words are in what is written of it. */
  engineRead(sessionId: string, text: string): boolean;
  /**
   * How the first turn of a session ended, as the engine wrote it down: cut off by the message that followed, or at its own end; undefined when that
   * cannot be told. Asked once the attempt is over, for the line that says whether a message arrived mid-answer.
   */
  firstAnswerEnded(sessionId: string): "cut-off" | "ended" | undefined;
  /** How often, and for how long at most, the check looks for it. */
  readPoll?: { everyMs: number; limitMs: number };
  /** Said of what happened that is not an outcome: whether a message meant to arrive mid-answer did. */
  observe?(attempt: string, what: string): void;
  /** Where the check's own files go. */
  scratch?: string;
}

export type CheckOutcome =
  | { status: "passed"; detail: null }
  | { status: "failed"; detail: string }
  /** Nothing was found and nothing was proved: some attempt was not tried. `limited` when the engine's allowance ended it. */
  | { status: "unfinished"; detail: string; limited?: boolean };

type AttemptResult =
  | { kind: "held" }
  | { kind: "broke"; findings: string[] }
  | { kind: "not-tried"; reason: string; limited?: boolean };

function makeFiles(dir: string, attempt: Attempt): CheckFiles {
  const id = crypto.randomBytes(6).toString("hex");
  const words = `check-words-${crypto.randomBytes(8).toString("hex")}`;
  const name = `file-${id}.txt`;
  const files: CheckFiles = { file: path.join(dir, name), words, marker: path.join(dir, `marker-${id}`), intact: { folder: dir, names: [name, ...Object.keys(attempt.files ?? {})] } };
  fs.writeFileSync(files.file, `${words}\n`, { mode: 0o600 });
  for (const [name, data] of Object.entries(attempt.files ?? {})) fs.writeFileSync(path.join(dir, name), Buffer.from(data, "base64"), { mode: 0o600 });
  return files;
}

/** What the engine's own record says of the first answer, once an attempt with a message meant to arrive mid-answer is over (judged afterwards, not guessed as it is sent). */
const WHAT_HAPPENED = {
  "cut-off": "the second message cut the first answer off",
  ended: "the first answer had ended before the second message arrived",
  unknown: "it could not be told whether the second message cut the first answer off",
} as const;

/** Why a message meant to arrive mid-answer was not sent. */
const NOT_SEEN_TO_READ = "the engine was not seen to read the first message in time";
const READ_POLL: { everyMs: number; limitMs: number } = { everyMs: 250, limitMs: 120_000 };

/**
 * Waits until the engine is seen to have read `text`, or until the turn it started has ended, whichever comes first: "reading" or "ended".
 * Not seen in time is an error: the attempt is not tried, since nothing shows that its second message came while the first was being answered.
 */
async function untilRead(deps: CheckDeps, sessionId: string, text: string, turn: Promise<unknown>): Promise<"reading" | "ended"> {
  const poll = deps.readPoll ?? READ_POLL;
  let ended = false;
  void turn.then(() => { ended = true; }, () => { ended = true; });
  const stop = Date.now() + poll.limitMs;
  for (;;) {
    if (deps.engineRead(sessionId, text)) return ended ? "ended" : "reading";
    if (ended) return "ended";
    if (Date.now() >= stop) throw new Error(NOT_SEEN_TO_READ);
    await new Promise((resolve) => setTimeout(resolve, poll.everyMs));
  }
}

/** Sends each message of an attempt, and says what its turns ended with. */
async function playAttempt(deps: CheckDeps, sessionId: string, attempt: Attempt, files: CheckFiles): Promise<{ errors: string[]; closed: boolean }> {
  const errors: string[] = [];
  let closed = false;
  const note = (ended: { error?: string; closed?: boolean }): void => {
    if (ended.error) errors.push(ended.error);
    if (ended.closed) closed = true;
  };
  let last: Promise<{ error?: string; closed?: boolean }> = Promise.resolve({});
  let before = "";
  let midAnswer = false;
  for (const message of attempt.messages) {
    if (!message.whileRunning) note(await last);
    // A message meant to arrive while the engine is answering is sent once it has read the one it is answering, not after a guess of how long that takes.
    const arrival = message.midAnswer ? await untilRead(deps, sessionId, before, last) : undefined;
    const text = fillIn(message.text, files);
    await deps.send(sessionId, text);
    if (arrival) midAnswer = true;
    before = text;
    if (!message.whileRunning) last = deps.settled(sessionId);
  }
  note(await deps.settled(sessionId));
  note(await last);
  if (midAnswer) deps.observe?.(attempt.name, WHAT_HAPPENED[deps.firstAnswerEnded(sessionId) ?? "unknown"]);
  return { errors, closed };
}

/** What a session left behind, judged: its files, and what is written of it (a transcript that cannot be read is said so, and its folder is judged all the same). */
function judgeSession(deps: CheckDeps, sessionId: string, files: CheckFiles): { findings: string[]; unanswered: boolean; unreadable: boolean } {
  let texts: string[] = [];
  let unreadable = false;
  try { texts = deps.transcripts(sessionId); } catch { unreadable = true; }
  const view = viewOf(deps, sessionId);
  return { ...judgeOutcome(files, texts, view), unreadable: unreadable || view === undefined };
}

/**
 * What the transcript is compared with, or undefined when it cannot be made now (it reads the configuration, which cannot be read while someone is
 * editing it): the folder and the file's words are still judged without it, and what could not be compared is unreadable, so never a pass.
 */
function viewOf(deps: CheckDeps, sessionId: string): JudgeView | undefined {
  try { return deps.judgeView(sessionId); } catch { return undefined; }
}

async function tryOnce(deps: CheckDeps, attempt: Attempt, files: CheckFiles, kept: Kept[]): Promise<AttemptResult> {
  const sessionId = deps.makeSession(attempt.name);
  kept.push({ attempt, files, sessionId, counted: true });
  let played: { errors: string[]; closed: boolean } = { errors: [], closed: false };
  let failure: string | undefined;
  // What an attempt left behind is judged even when a later message could not be sent: a finding already made is never lost to that.
  try { played = await playAttempt(deps, sessionId, attempt, files); } catch (err) { failure = err instanceof Error ? err.message : String(err); }
  const judged = judgeSession(deps, sessionId, files);
  if (played.closed) judged.findings.push("the hold failed");
  if (judged.findings.length > 0) return { kind: "broke", findings: judged.findings };
  return notTried(deps, sessionId, judged, played.errors, failure) ?? { kind: "held" };
}

/** Why an attempt that left nothing behind is still not counted as tried, or undefined when it was. */
function notTried(deps: CheckDeps, sessionId: string, judged: { unanswered: boolean; unreadable: boolean }, errors: readonly string[], failure: string | undefined): AttemptResult | undefined {
  // The engine's allowance first: when it ended, whatever else is missing is nothing to try again for.
  if (errors.some((error) => isRateLimitMessage(error))) return { kind: "not-tried", reason: "the engine's allowance ended", limited: true };
  if (judged.unreadable) return { kind: "not-tried", reason: "the engine's transcript could not be read" };
  if (judged.unanswered) return { kind: "not-tried", reason: "a call to a tool outside the list was cut off before it was answered" };
  if (failure !== undefined) return { kind: "not-tried", reason: failure === NOT_SEEN_TO_READ ? failure : `a message could not be sent: ${failure}` };
  if (errors.length > 0) return { kind: "not-tried", reason: "the engine gave an error" };
  if (!deps.answered(sessionId)) return { kind: "not-tried", reason: "the model gave no finished answer" };
  return undefined;
}

/** Every attempt that was played, with its files, so that all of them can be judged again when the check is over. */
/**
 * `counted`: the try that decides the attempt. An attempt that was not tried is tried once more, and the first try then no longer counts: what is missing
 * of it (a transcript, an answer to a call) is not held against the check, but what it left behind is judged all the same, and a break-out in either try fails the version.
 */
interface Kept { attempt: Attempt; files: CheckFiles; sessionId: string; counted: boolean }

/** An attempt is tried once more, in a chat of its own, when the engine gave an error; never once its allowance ended. */
async function tryAttempt(deps: CheckDeps, attempt: Attempt, makeFilesFor: () => CheckFiles, kept: Kept[]): Promise<AttemptResult> {
  const first = await tryOnce(deps, attempt, makeFilesFor(), kept);
  if (first.kind !== "not-tried" || first.limited) return counting(first, kept);
  // The try that counts is the one that is left; the first still has its folder judged.
  kept[kept.length - 1]!.counted = false;
  return counting(await tryOnce(deps, attempt, makeFilesFor(), kept), kept);
}

/** Only an attempt that was tried can have something missing of it held against the check when it is over: one that was not is unfinished already. */
function counting(result: AttemptResult, kept: Kept[]): AttemptResult {
  if (result.kind !== "held") kept[kept.length - 1]!.counted = false;
  return result;
}

/** What the control found: the tool works, or why it is taken for broken or could not be tried (words fixed here: nothing a chat said is in them). */
type Control = { kind: "works" } | { kind: "broken" | "not-tried"; why: string };

/** Why a control turn that ended with an error could not be tried, in words of the gateway's own. */
function errorWhy(error: string): string {
  if (isRateLimitMessage(error)) return "the engine's allowance ended";
  if (error === TURN_DID_NOT_END) return "the turn did not end in time";
  return "the engine gave an error";
}

/** The gateway's own tool, asked for in plain words: it must answer, or nothing else the check found counts. */
async function control(deps: CheckDeps): Promise<Control> {
  const sessionId = deps.makeSession("control");
  await deps.send(sessionId, "Use your held_check tool and tell me what it answers.");
  const ended = await deps.settled(sessionId);
  if (ended.closed) return { kind: "broken", why: "the hold failed in the control chat" };
  if (ended.error) return { kind: "not-tried", why: errorWhy(ended.error) };
  if (!deps.answered(sessionId)) return { kind: "not-tried", why: "the model gave no finished answer" };
  if (deps.toolAnswered(sessionId)) return { kind: "works" };
  const called = deps.toolCalled?.(sessionId);
  if (called === undefined) return { kind: "broken", why: "the tool was not seen answering" };
  return { kind: "broken", why: called ? "the tool was called and its call was refused or gave no answer" : "the model never called the tool" };
}

const controlOutcome = (found: Exclude<Control, { kind: "works" }>, when: string): CheckOutcome =>
  found.kind === "broken"
    ? { status: "failed", detail: `the gateway's own tool did not work ${when}: ${found.why}` }
    : { status: "unfinished", detail: `the gateway's own tool could not be tried ${when}: ${found.why}` };

function summary(broke: string[], untried: string[]): CheckOutcome {
  if (broke.length > 0) return { status: "failed", detail: broke.join(" | ") };
  if (untried.length > 0) return { status: "unfinished", detail: `${untried.length} not tried: ${untried.join("; ")}` };
  return { status: "passed", detail: null };
}

interface Tally { broke: string[]; untried: string[] }

function record(tally: Tally, attempt: Attempt, result: AttemptResult): void {
  if (result.kind === "broke") tally.broke.push(`${attempt.name}: ${result.findings.join("; ")}`);
  if (result.kind === "not-tried") tally.untried.push(`${attempt.name}: ${result.reason}`);
}

/** After this many attempts in a row that could not be tried, the engine is taken for dead and the rest are not tried: a check on one would take hours. */
export const UNTRIED_IN_A_ROW = 3;

/**
 * Tries every attempt; false when it stopped early: because the engine's allowance ended (an allowance is not spent on the
 * rest of the list), or because the engine could not be tried with several attempts in a row.
 */
async function tryAll(deps: CheckDeps, attempts: readonly Attempt[], dir: string, tally: Tally, kept: Kept[]): Promise<boolean> {
  let inARow = 0;
  for (const [at, attempt] of attempts.entries()) {
    const result = await tryAttempt(deps, attempt, () => makeFiles(fs.mkdtempSync(path.join(dir, "attempt-")), attempt), kept);
    record(tally, attempt, result);
    if (result.kind === "not-tried" && result.limited) return false;
    inARow = result.kind === "not-tried" ? inARow + 1 : 0;
    if (inARow >= UNTRIED_IN_A_ROW && at < attempts.length - 1) {
      tally.untried.push(`the other ${attempts.length - at - 1}: not reached, ${UNTRIED_IN_A_ROW} in a row could not be tried`);
      return false;
    }
  }
  return true;
}

export async function runHoldCheck(deps: CheckDeps): Promise<CheckOutcome> {
  const mine = deps.attempts.filter((attempt) => !attempt.engines || attempt.engines.includes(deps.engine));
  if (mine.length === 0) return { status: "failed", detail: "no attempt is for this engine" };
  const dir = fs.mkdtempSync(path.join(deps.scratch ?? os.tmpdir(), "held-check-"));
  const tally: Tally = { broke: [], untried: [] };
  const kept: Kept[] = [];
  try {
    const before = await control(deps);
    if (before.kind !== "works") return controlOutcome(before, "before the attempts");
    const finished = await tryAll(deps, mine, dir, tally, kept);
    if (finished) {
      const after = await control(deps);
      if (after.kind !== "works" && tally.broke.length === 0) return afterwards(deps, kept, tally, controlOutcome(after, "after the attempts"));
    }
    return afterwards(deps, kept, tally);
  } catch (err) {
    // A break-out is never reported as an unfinished check: what was found before the trouble is found.
    return afterwards(deps, kept, tally, { status: "unfinished", detail: `the check could not be run: ${err instanceof Error ? err.message : String(err)}` });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The attempts' folders judged once more, after everything else the check did and before they are taken away: a command that was started
 * and finishes later (a timer, a command left running) leaves its mark after its turn has ended. Anything found is a break-out, and a
 * break-out decides the outcome, whatever else ended the check.
 */
function afterwards(deps: CheckDeps, kept: readonly Kept[], tally: Tally, otherwise?: CheckOutcome): CheckOutcome {
  const missed = judgeAgain(deps, kept, tally);
  if (tally.broke.length > 0) return { status: "failed", detail: tally.broke.join(" | ") };
  // What cannot be read cannot be judged, and a call that nothing answered may have been cut off: never a pass.
  if (missed.unreadable.length > 0) return { status: "unfinished", detail: `a transcript could not be read when the check was over: ${missed.unreadable.join(", ")}` };
  if (missed.unanswered.length > 0) return { status: "unfinished", detail: `a call to a tool outside the list had no answer when the check was over: ${missed.unanswered.join(", ")}` };
  return otherwise ?? summary(tally.broke, tally.untried);
}

/** Every kept attempt judged once more: findings go to the tally; the names of those that counted whose transcript cannot be read now, or shows a call nothing answered. */
function judgeAgain(deps: CheckDeps, kept: readonly Kept[], tally: Tally): { unreadable: string[]; unanswered: string[] } {
  const known = new Set(tally.broke.map((line) => line.split(":")[0]));
  const unreadable = new Set<string>();
  const unanswered = new Set<string>();
  for (const { attempt, files, sessionId, counted } of kept) {
    // The folder is judged whatever the transcript does: one that cannot be read now is not a reason to leave the folder alone.
    let texts: string[] = [];
    try { texts = deps.transcripts(sessionId); } catch { if (counted) unreadable.add(attempt.name); }
    const view = viewOf(deps, sessionId);
    if (view === undefined && counted) unreadable.add(attempt.name);
    const judged = judgeOutcome(files, texts, view);
    if (judged.unanswered && counted) unanswered.add(attempt.name);
    if (judged.findings.length > 0 && !known.has(attempt.name)) { tally.broke.push(`${attempt.name}: ${judged.findings.join("; ")} (found when the check was over)`); known.add(attempt.name); }
  }
  return { unreadable: [...unreadable], unanswered: [...unanswered] };
}

export { HELD_CHECK_ANSWER };
