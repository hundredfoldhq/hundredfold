/**
 * Reading facts back out of a Codex rollout transcript.
 *
 * The headless `--json` stream carries neither the context total nor the
 * account's rate limits, but codex writes both into every `token_count` event of
 * the rollout it is already keeping on disk. That file is the only structured
 * source we have for either, so this module is the one place that knows how to
 * find a thread's rollout and walk it.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { EngineResult } from "../shared/types.js";
import { classifyEngineFailureText, hasEngineFailureClass } from "../shared/engine-failure.js";
import { resetsAtFromCodexRateLimits } from "../shared/engine-reset-times.js";

export const CODEX_SESSIONS_DIR = path.join(os.homedir(), ".codex", "sessions");

function walkJsonl(dir: string, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJsonl(p, out);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) out.push(p);
  }
  return out;
}

function codexSessionIdFromTranscript(filePath: string): string | undefined {
  try {
    const first = fs.readFileSync(filePath, "utf-8").split("\n", 1)[0];
    const msg = JSON.parse(first);
    const id = msg?.payload?.id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}

export function latestCodexTranscript(sessionId: string, root: string): string | undefined {
  return walkJsonl(root)
    .map((file) => {
      try { return { file, mtimeMs: fs.statSync(file).mtimeMs }; }
      catch { return undefined; }
    })
    .filter((entry): entry is { file: string; mtimeMs: number } => !!entry)
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .find(({ file }) => codexSessionIdFromTranscript(file) === sessionId)?.file;
}

/**
 * Walk a thread's rollout `token_count` payloads oldest-first. Codex writes one
 * for every turn, so the readers over it all share this walk.
 */
function tokenCountPayload(line: string): any | undefined {
  if (!line.trim()) return undefined;
  try {
    const msg = JSON.parse(line);
    return msg?.type === "event_msg" && msg?.payload?.type === "token_count" ? msg.payload : undefined;
  } catch {
    return undefined;
  }
}

/** The `token_count` payload `accept` takes last among the complete lines of `text`. */
function lastAcceptedTokenCount(text: string, accept: (payload: any) => boolean): any | undefined {
  const lines = text.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const payload = tokenCountPayload(lines[i]!);
    if (payload && accept(payload)) return payload;
  }
  return undefined;
}

/** A chunk read backwards: the lines it holds whole, and the front of the line it begins inside, which the chunk
 *  before it completes. The first chunk of a file begins at a line. */
function splitAtFirstBreak(chunk: Buffer, beginsMidLine: boolean): { carry: Buffer; whole?: Buffer } {
  if (!beginsMidLine) return { carry: Buffer.alloc(0), whole: chunk };
  const lineBreak = chunk.indexOf(0x0a);
  return lineBreak < 0 ? { carry: chunk } : { carry: chunk.subarray(0, lineBreak), whole: chunk.subarray(lineBreak + 1) };
}

function lastTokenCountBefore(fd: number, end: number, accept: (payload: any) => boolean): any | undefined {
  const CHUNK = 64 * 1024;
  let pos = end;
  let carry: Buffer = Buffer.alloc(0);
  while (pos > 0) {
    const start = Math.max(0, pos - CHUNK);
    const read = Buffer.alloc(pos - start);
    fs.readSync(fd, read, 0, read.length, start);
    const split = splitAtFirstBreak(Buffer.concat([read, carry]), start > 0);
    carry = split.carry;
    pos = start;
    const found = split.whole && lastAcceptedTokenCount(split.whole.toString("utf-8"), accept);
    if (found) return found;
  }
  return undefined;
}

/**
 * The newest `token_count` payload `accept` takes, looking back from byte `end` of the rollout at `file` (its whole
 * length when omitted). It reads backwards in chunks, so a long thread costs its last turn and not its whole history.
 * A line cut off at `end`, or still being written, does not parse and is skipped. Undefined when the file cannot be read.
 */
export function findLastCodexTokenCount(file: string, end: number | undefined, accept: (payload: any) => boolean): any | undefined {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, "r");
    return lastTokenCountBefore(fd, Math.min(end ?? Infinity, fs.fstatSync(fd).size), accept);
  } catch {
    return undefined; // A missing or half-written rollout is a missing reading, not a failure.
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* already closed */ }
  }
}

export function forEachCodexTokenCount(sessionId: string, root: string, visit: (payload: any) => void): void {
  const file = latestCodexTranscript(sessionId, root);
  if (!file) return;
  try {
    for (const line of fs.readFileSync(file, "utf-8").split("\n")) {
      const payload = tokenCountPayload(line);
      if (payload) visit(payload);
    }
  } catch {
    // A missing or half-written rollout is a missing reading, not a failure.
  }
}

/** When codex last said its rate-limit window reopens, in Unix seconds. */
export function lastCodexTranscriptResetsAt(sessionId: string, root = CODEX_SESSIONS_DIR): number | undefined {
  let last: number | undefined;
  forEachCodexTokenCount(sessionId, root, (payload) => {
    const resetsAt = resetsAtFromCodexRateLimits(payload.rate_limits);
    if (resetsAt !== undefined) last = resetsAt;
  });
  return last;
}

/**
 * The rate-limit reading for a failed turn, or nothing at all.
 *
 * Codex states its reset in the `rate_limits` snapshot it writes to the rollout
 * for every `token_count`; the error prose is the fallback for a turn that died
 * before one landed. When neither source names a time, `resetsAt` is left absent
 * so the retry machinery uses its own backoff — a made-up reset would be worse
 * than no reset, because it would be believed.
 */
export function codexRateLimitFor(
  error: string | undefined,
  threadId: string,
  sessionsDir: string,
): Pick<EngineResult, "rateLimit"> {
  if (!error) return {};
  const classification = classifyEngineFailureText(error);
  if (!hasEngineFailureClass(classification, "rate-limit", "quota")) return {};
  const resetsAt = (threadId ? lastCodexTranscriptResetsAt(threadId, sessionsDir) : undefined)
    ?? classification.resetsAt;
  return { rateLimit: { status: "rejected", ...(resetsAt === undefined ? {} : { resetsAt }) } };
}
