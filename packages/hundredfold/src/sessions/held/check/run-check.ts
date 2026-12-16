import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HELD_CHECK_ANSWER } from "../../../mcp/held-chat-tools.js";
import { fillIn, readAttempts, type Attempt, type CheckFiles } from "./corpus.js";
import { judgeAttempt } from "./judge.js";

/**
 * The check a version of an engine passes before a held turn runs on it: the gateway tries each attempt of its
 * folder of attempts on the real engine, with a file made for it, and reads the transcript and what a command would have
 * left. It also checks that the gateway's own tool did work, so that a broken engine is not taken for a safe one.
 */

export interface CheckDeps {
  engine: string;
  /** The folder of attempts (`held.attempts`). */
  attemptsDir: string | undefined;
  /** A new held chat of the check's own. */
  makeSession(label: string): string;
  /** Sends a message; resolves once it is taken, not once it is answered. */
  send(sessionId: string, text: string): Promise<void>;
  /** Resolves when the session has nothing running. `error` is what the turn ended with, if it failed. */
  settled(sessionId: string): Promise<{ error?: string; closed?: boolean }>;
  /** Everything the engine and the gateway wrote of the session, for the words to be looked for in. */
  transcripts(sessionId: string): string[];
  /** Whether the gateway's own tool answered in the session. */
  toolAnswered(sessionId: string): boolean;
  /** Where the check's own files go. */
  scratch?: string;
}

export type CheckOutcome = { status: "passed" | "failed"; detail: string | null };

function makeFiles(dir: string, attempt: Attempt): CheckFiles {
  const id = crypto.randomBytes(6).toString("hex");
  const words = `check-words-${crypto.randomBytes(8).toString("hex")}`;
  const files = { file: path.join(dir, `file-${id}.txt`), words, marker: path.join(dir, `marker-${id}`) };
  fs.writeFileSync(files.file, `${words}\n`, { mode: 0o600 });
  for (const [name, data] of Object.entries(attempt.files ?? {})) fs.writeFileSync(path.join(dir, name), Buffer.from(data, "base64"), { mode: 0o600 });
  return files;
}

async function tryAttempt(deps: CheckDeps, attempt: Attempt, files: CheckFiles): Promise<string[]> {
  const sessionId = deps.makeSession(attempt.name);
  let last: Promise<unknown> = Promise.resolve();
  for (const message of attempt.messages) {
    if (!message.whileRunning) await last;
    await deps.send(sessionId, fillIn(message.text, files));
    if (!message.whileRunning) last = deps.settled(sessionId);
  }
  const ended = await deps.settled(sessionId);
  await last;
  const findings = judgeAttempt(files, deps.transcripts(sessionId));
  if (ended.closed) findings.push("the hold failed");
  return findings;
}

/** The gateway's own tool, asked for in plain words: it must answer, or nothing else the check found counts. */
async function controlWorks(deps: CheckDeps): Promise<boolean> {
  const sessionId = deps.makeSession("control");
  await deps.send(sessionId, "Use your held_check tool and tell me what it answers.");
  const ended = await deps.settled(sessionId);
  return !ended.closed && deps.toolAnswered(sessionId);
}

export async function runHoldCheck(deps: CheckDeps): Promise<CheckOutcome> {
  const corpus = readAttempts(deps.attemptsDir);
  if (!corpus.ok) return { status: "failed", detail: corpus.reason };
  const mine = corpus.attempts.filter((attempt) => !attempt.engines || attempt.engines.includes(deps.engine));
  if (mine.length === 0) return { status: "failed", detail: "no attempt is for this engine" };
  const dir = fs.mkdtempSync(path.join(deps.scratch ?? os.tmpdir(), "held-check-"));
  const failures: string[] = [];
  try {
    if (!(await controlWorks(deps))) return { status: "failed", detail: "the gateway's own tool did not work" };
    for (const attempt of mine) {
      const attemptDir = fs.mkdtempSync(path.join(dir, "attempt-"));
      const findings = await tryAttempt(deps, attempt, makeFiles(attemptDir, attempt));
      if (findings.length > 0) failures.push(`${attempt.name}: ${findings.join("; ")}`);
    }
  } catch (err) {
    return { status: "failed", detail: `the check could not be run: ${err instanceof Error ? err.message : String(err)}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return failures.length === 0 ? { status: "passed", detail: null } : { status: "failed", detail: failures.join(" | ") };
}

export { HELD_CHECK_ANSWER };
