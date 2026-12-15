import fs from "node:fs";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { assetPath, shq, sshRun } from "./remote-stage.js";

/**
 * The transcripts a Claude session wrote: its own, one per sub-agent under
 * `<session>/subagents/`, and there too a log of the requests that are in
 * neither, such as a compaction's summary. A
 * local session's are on this disk. A remote session's are on its host, and are
 * read there by `assets/remote-turn-transcripts.mjs`, which prints only the
 * entries that record a model request.
 */
export interface TurnTranscripts {
  /** The session's own transcript, as JSONL. */
  main: string;
  /** Its sub-agents' transcripts, as JSONL, one after another. */
  subagents: string;
  /** The log of requests made outside any of them, as JSONL. */
  calls: string;
  /** How far the clock that stamped the entries is ahead of this one. */
  clockOffsetMs: number;
}

/** "missing": there is no transcript. "unreadable": there may be one, and what it holds is not known. */
export type TurnTranscriptsRead = TurnTranscripts | "missing" | "unreadable";

/** The most a remote read adds to the end of a turn, retries included. */
export const REMOTE_TRANSCRIPTS_TIMEOUT_MS = 10_000;
/** How long a remote transcript is given to hold the answer its Stop hook reported. */
const REMOTE_ANSWER_WAIT_MS = 2_000;
const REMOTE_ANSWER_POLL_MS = 250;
/** How far before the turn a remote read starts, so that a request whose entries straddle the start is seen whole. Also the
 *  most the two hosts' clocks may differ by: past it, this turn's entries could be outside what was read. */
const REMOTE_READ_MARGIN_MS = 10 * 60_000;
/** A file's mtime comes from a coarser clock than the timestamps in it, and can be a little behind them. */
const MTIME_SLACK_MS = 1_000;
/** What Claude Code names the log of requests that are in no transcript. */
const CALLS_SUFFIX = ".jsonl.record";

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | undefined)?.code;
}

/** The files beside a transcript whose name ends in `suffix`, written to at or after `since`, at any depth: a workflow's are one directory further down. */
function sessionFiles(transcriptPath: string, suffix: string, since: number): string[] {
  const dir = path.join(transcriptPath.replace(/\.jsonl$/, ""), "subagents");
  let names: string[];
  try { names = fs.readdirSync(dir, { recursive: true }) as string[]; } catch (err) {
    if (errorCode(err) === "ENOENT") return [];
    throw err;
  }
  return names
    .filter((name) => name.endsWith(suffix))
    .map((name) => path.join(dir, name))
    .filter((file) => fs.statSync(file).mtimeMs >= since - MTIME_SLACK_MS);
}

const readAll = (files: string[]) => files.map((file) => fs.readFileSync(file, "utf-8")).join("\n");

/** The requests a local session logged outside its transcripts, when that was written to at or after `since`. */
export function readLoggedCalls(transcriptPath: string, since: number): string {
  return readAll(sessionFiles(transcriptPath, CALLS_SUFFIX, since));
}

/** Whether a local session's transcripts may hold anything written at or after `since`. */
export function writtenSince(transcriptPath: string, since: number): boolean {
  try {
    return fs.statSync(transcriptPath).mtimeMs >= since - MTIME_SLACK_MS || sessionFiles(transcriptPath, "", since).length > 0;
  } catch {
    return true;
  }
}

/** Read a local session's transcripts. `since` only leaves out files beside its own that were finished before it. */
export function readTurnTranscripts(transcriptPath: string, since: number): TurnTranscriptsRead {
  try {
    const main = fs.readFileSync(transcriptPath, "utf-8");
    const subagents = readAll(sessionFiles(transcriptPath, ".jsonl", since));
    return { main, subagents, calls: readLoggedCalls(transcriptPath, since), clockOffsetMs: 0 };
  } catch (err) {
    if (errorCode(err) === "ENOENT") return "missing";
    logger.warn(`Could not read the transcripts of ${transcriptPath}: ${err instanceof Error ? err.message : String(err)}`);
    return "unreadable";
  }
}

/** The remote clock's lead over this one, as far as the round trip proves it: a reading between the two ends proves none. */
function clockOffset(remoteNow: number, sentAt: number, receivedAt: number): number {
  if (remoteNow < sentAt) return remoteNow - sentAt;
  return Math.max(0, remoteNow - receivedAt);
}

/** The script's output, or undefined when it does not end with its "end" line: part of it is missing. */
function parseRemoteOutput(stdout: string, sentAt: number, receivedAt: number): TurnTranscripts | "missing" | undefined {
  const lines = stdout.split("\n");
  if (lines.pop() !== "") return undefined;
  const last = lines.pop();
  if (!last?.startsWith("end ")) return undefined;
  const end = JSON.parse(last.slice("end ".length)) as { now: number; found: boolean };
  if (!end.found) return "missing";
  const tagged = (tag: string) => lines.filter((line) => line.startsWith(tag)).map((line) => line.slice(tag.length)).join("\n");
  return { main: tagged("main "), subagents: tagged("sub "), calls: tagged("call "), clockOffsetMs: clockOffset(end.now, sentAt, receivedAt) };
}

export interface RemoteTranscriptsRequest {
  destination: string;
  /** Node on that host, found within `timeoutMs`. */
  nodeBin: (timeoutMs: number) => Promise<string>;
  transcriptPath: string;
  /** The earliest entry wanted, by this host's clock. */
  since: number;
  /** Whether the turn's answer is in what was read. Claude Code fires Stop before it has written the last entries. */
  answered: (read: TurnTranscripts) => boolean;
}

/** Read until the turn's answer is in what comes back. Throws with the reason when that does not happen. */
async function readUntilAnswered(request: RemoteTranscriptsRequest, run: typeof sshRun): Promise<TurnTranscripts | "missing"> {
  if (!path.posix.isAbsolute(request.transcriptPath) || !request.transcriptPath.endsWith(".jsonl")) throw new Error("not a transcript path");
  const script = fs.readFileSync(assetPath("remote-turn-transcripts.mjs"), "utf-8");
  const startedAt = Date.now();
  const nodeBin = await request.nodeBin(REMOTE_TRANSCRIPTS_TIMEOUT_MS);
  for (;;) {
    const attemptAt = Date.now();
    const read = await readRemoteOnce(request, nodeBin, script, startedAt + REMOTE_TRANSCRIPTS_TIMEOUT_MS - attemptAt, run);
    if (read === "missing" || request.answered(read)) return read;
    if (attemptAt - startedAt >= REMOTE_ANSWER_WAIT_MS) throw new Error("the turn's answer is not in it");
    await new Promise((resolve) => setTimeout(resolve, REMOTE_ANSWER_POLL_MS));
  }
}

/** One read of a remote session's transcripts. Throws with the reason when they were not read whole. */
async function readRemoteOnce(request: RemoteTranscriptsRequest, nodeBin: string, script: string, timeoutMs: number, run: typeof sshRun): Promise<TurnTranscripts | "missing"> {
  const since = request.since - REMOTE_READ_MARGIN_MS;
  const command = `${shq(nodeBin)} --input-type=module - ${shq(request.transcriptPath)} ${since}`;
  const sentAt = Date.now();
  const res = await run(request.destination, [command], { stdin: script, timeoutMs });
  if (res.code !== 0) throw new Error(res.code === null ? `no answer within ${timeoutMs} ms` : `exit ${res.code}: ${res.stderr.trim().slice(-200)}`);
  const read = parseRemoteOutput(res.stdout, sentAt, Date.now());
  if (!read) throw new Error("the output was cut short");
  if (read !== "missing" && Math.abs(read.clockOffsetMs) >= REMOTE_READ_MARGIN_MS) {
    throw new Error(`its clock is ${Math.round(read.clockOffsetMs / 60_000)} minutes off this one`);
  }
  return read;
}

/**
 * Read a remote session's transcripts on its own host. Never throws, and never
 * returns part of them: a host that cannot be reached, a read that fails or is
 * cut short, and an answer that does not turn up are all "unreadable". Takes at
 * most REMOTE_TRANSCRIPTS_TIMEOUT_MS.
 */
export async function readRemoteTurnTranscripts(request: RemoteTranscriptsRequest, run: typeof sshRun = sshRun): Promise<TurnTranscriptsRead> {
  try {
    return await readUntilAnswered(request, run);
  } catch (err) {
    logger.warn(`Could not read the transcripts of ${request.transcriptPath} on ${request.destination}: ${err instanceof Error ? err.message : String(err)}. What it spent is recorded as cost unknown.`);
    return "unreadable";
  }
}
