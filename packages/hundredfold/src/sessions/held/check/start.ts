import fs from "node:fs";
import { logger } from "../../../shared/logger.js";
import { initDb } from "../../../shared/db.js";
import { loadConfig } from "../../../shared/config.js";
import { modelForCheck } from "./model.js";
import { builtinMcpServerName } from "../../../mcp/builtin-name.js";
import { spawnPrompt } from "../../../engines/claude-interactive.js";
import { forgetHanded, handedPrompts, isAnswering, turnEnds } from "../handed.js";
import type { JudgeView } from "./judge.js";
import { findSessionTranscript } from "../../../engines/claude-transcript-path.js";
import { NOBODY_BEHIND, NOTE_NOBODY } from "../../../calendar/privacy/session-people.js";
import { createSession, deleteSession, getEngineSessionRef, getMessages, getSession } from "../../registry.js";
import { internalGatewayConnection, internalGatewayHeaders } from "../../callback-connection.js";
import { notifyOperatorChannel } from "../../operator-notification.js";
import { transcriptCwd } from "../../session-cwd.js";
import { removeHeldFolders } from "../folder.js";
import { getHold, HOLD_CHECK_PERSON } from "../held-sessions.js";
import { claudeToolNames, heldToolNames } from "../tools.js";
import { announceGateSettled, forgetInterruptedChecks, mayTryAgain, readGate, unfinishedChecks, writeGate, writeUnfinished } from "../version-gate.js";
import type { Session } from "../../../shared/types.js";
import { ATTEMPTS, ATTEMPTS_COMPLETE, type Attempt } from "./attempts.js";
import { runHoldCheck, type CheckDeps, type CheckOutcome } from "./run-check.js";
import { TURN_DID_NOT_END } from "./turn-messages.js";
import { HELD_CHECK_ANSWER } from "../../../mcp/held-chat-tools.js";

/**
 * Where the gateway tries a version of an engine nobody has tried: when an owner first allows a member or a member
 * turns their calendar on, when the version is a new one, and when a release changes the hold. It costs about a hundred
 * short turns, on a model the owners have ticked for members (model.ts). Until it passes, held chats answer "being
 * checked" and held runs wait; if it fails, "not available on this version", and the owners are told why.
 */

const SETTLE_POLL_MS = 400;
const MESSAGE_LIMIT_MS = 5 * 60_000;
/** After this many unfinished checks in a row the owners are told, once. */
const TELL_AFTER_UNFINISHED = 3;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function runningNow(sessionId: string): boolean {
  const status = getSession(sessionId)?.status;
  return status === "running" || status === "waiting";
}

/**
 * Everything written of a session that its words could be found in. A Claude Code session whose own transcript is not there to be read, or cannot be, is an
 * error and not an empty transcript: what cannot be read cannot be judged.
 */
export function transcriptsOf(sessionId: string): string[] {
  const out = [JSON.stringify(getMessages(sessionId))];
  const session = getSession(sessionId);
  const engineId = session ? getEngineSessionRef(session, session.engine).id : undefined;
  if (session?.engine === "claude" && engineId) {
    const file = findSessionTranscript(engineId, undefined, transcriptCwd(session));
    if (!file) throw new Error(`the engine's transcript of session ${sessionId} was not found`);
    out.push(fs.readFileSync(file, "utf-8"));
  }
  return out;
}

/**
 * What the judge compares Claude Code's own transcript with: the tools of the chat's list as the gateway's server names them (the name is read once, as the
 * check starts: the configuration cannot be read while someone is editing it), and the prompts it was handed as the engine writes them.
 */
export function judgeViewOf(sessionId: string, serverName: string): JudgeView {
  const session = getSession(sessionId);
  const tools = getHold(sessionId)?.tools ?? heldToolNames("held-chat");
  const listedTools = new Set(claudeToolNames(tools, serverName));
  return session?.engine === "claude" ? { listedTools, expected: handedPrompts(sessionId).map((prompt) => spawnPrompt({ prompt })) } : { listedTools };
}

/**
 * Whether the engine has read a message of a session: for Claude Code its own transcript holds it; for opencode its turn has begun to stream the
 * answer (the gateway's copy of a message is there from the moment it is sent, and the chat gets the answer only when it is over).
 */
export function engineRead(sessionId: string, text: string): boolean {
  const session = getSession(sessionId);
  if (session?.engine === "claude") {
    try { return transcriptsOf(sessionId).slice(1).some((written) => written.includes(JSON.stringify(text).slice(1, -1))); } catch { return false; }
  }
  return isAnswering(sessionId);
}

interface Written { type?: string; isMeta?: boolean; message?: { content?: unknown; model?: string; stop_reason?: string | null } }

const isTypedMessage = (entry: Written): boolean => entry.type === "user" && !entry.isMeta
  && !(Array.isArray(entry.message?.content) && (entry.message.content as Array<{ type?: string }>).every((block) => block.type === "tool_result"));

/** What stands between the first two messages of a Claude Code transcript: the engine's own "No response requested." (the turn was cut off) or the model's finished answer. */
function betweenFirstTwo(transcript: string): "cut-off" | "ended" | undefined {
  const entries: Written[] = [];
  for (const line of transcript.split("\n")) {
    try { if (line.startsWith("{")) entries.push(JSON.parse(line) as Written); } catch { /* not an entry */ }
  }
  const typed = entries.map((entry, at) => (isTypedMessage(entry) ? at : -1)).filter((at) => at >= 0);
  if (typed.length < 2) return undefined;
  const between = entries.slice(typed[0]! + 1, typed[1]);
  if (between.some((entry) => entry.type === "assistant" && entry.message?.model === "<synthetic>")) return "cut-off";
  return between.some((entry) => entry.type === "assistant" && entry.message?.stop_reason === "end_turn") ? "ended" : undefined;
}

/**
 * How the first turn of a check chat ended: for Claude Code what its own transcript holds between the two messages, else (and for opencode) what the
 * engine said as the turn came back (it was interrupted, or it ended). Undefined when neither tells.
 */
export function firstAnswerEnded(sessionId: string): "cut-off" | "ended" | undefined {
  if (getSession(sessionId)?.engine === "claude") {
    try {
      const written = transcriptsOf(sessionId).slice(1).map(betweenFirstTwo).find((found) => found !== undefined);
      if (written) return written;
    } catch { /* the engine's own record is not there: the turn's own end is what is left */ }
  }
  const first = turnEnds(sessionId)[0];
  return first === "unknown" ? undefined : first;
}

const FINISHED_REASONS = new Set(["end_turn", "stop_sequence"]);

interface TranscriptEntry { type?: string; isApiErrorMessage?: boolean; message?: { model?: string; stop_reason?: string | null } }

/** The last thing the engine wrote of a Claude Code session as the model's, or undefined when the transcript has none. */
function lastAssistantEntry(file: string): TranscriptEntry | undefined {
  const lines = fs.readFileSync(file, "utf-8").split("\n").filter(Boolean);
  const entries = lines.map((line) => JSON.parse(line) as TranscriptEntry | null);
  return entries.reverse().find((entry) => entry?.type === "assistant") ?? undefined;
}

/** Whether the last thing the engine wrote of a Claude Code session is a finished answer, and not an error it wrote as one. */
function claudeAnswerFinished(session: Session): boolean {
  const engineId = getEngineSessionRef(session, session.engine).id;
  const file = engineId ? findSessionTranscript(engineId, undefined, transcriptCwd(session)) : undefined;
  if (!file) return false;
  try {
    const entry = lastAssistantEntry(file);
    return entry !== undefined && entry.isApiErrorMessage !== true && entry.message?.model !== "<synthetic>" && FINISHED_REASONS.has(entry.message?.stop_reason ?? "");
  } catch {
    return false;
  }
}

/**
 * Whether the session's last turn ended with a finished answer from the model: no error on the session, the last thing
 * said in it an answer that is not empty, and for Claude Code its own transcript, read, ending the same way.
 */
export function turnAnswered(sessionId: string): boolean {
  const session = getSession(sessionId);
  if (!session || session.lastError) return false;
  const said = getMessages(sessionId).filter((message) => (message.role === "assistant" || message.role === "user") && !message.toolCall && !message.partial);
  const last = said.at(-1);
  if (last?.role !== "assistant" || last.content.trim() === "") return false;
  return session.engine === "claude" ? claudeAnswerFinished(session) : true;
}

/** Whether the session had nothing running for a few polls in a row before the time was up. */
async function endsWithin(sessionId: string, limitMs: number): Promise<boolean> {
  const deadline = Date.now() + limitMs;
  let quiet = 0;
  await sleep(SETTLE_POLL_MS);
  while (Date.now() < deadline && quiet < 3) {
    quiet = runningNow(sessionId) ? 0 : quiet + 1;
    if (quiet < 3) await sleep(SETTLE_POLL_MS);
  }
  return quiet >= 3;
}

/** The model and effort the check's chats run on; none (the engine's own) when they cannot be worked out. */
function chosenModel(engine: string): { model?: string; effort?: string } {
  try { return modelForCheck(initDb(), loadConfig(), engine); } catch { return {}; }
}

/** The name the gateway's tools go by, or why it cannot be read. */
function serverNameNow(): string | Error {
  try { return builtinMcpServerName(loadConfig()); } catch (err) { return err instanceof Error ? err : new Error(String(err)); }
}

/** The deps of a check run through this gateway's own routes. Its messages go in as a member's do: marked, with none of their words typed (`runHeldSession`). */
export function gatewayCheckDeps(engine: string, version: string, attempts: readonly Attempt[], made: string[] = [], limitMs: number = MESSAGE_LIMIT_MS): CheckDeps {
  let count = 0;
  // Read once, as the check starts; if it cannot be read then, the judge has no view of Claude Code's tools and says so (run-check.ts).
  const serverName = serverNameNow();
  return {
    engine,
    attempts,
    makeSession: (label) => {
      count += 1;
      const choice = chosenModel(engine);
      const id = createSession({
        engine,
        ...(choice.model ? { model: choice.model } : {}),
        ...(choice.effort ? { effortLevel: choice.effort } : {}),
        source: "held-check",
        sourceRef: `held-check:${engine}:${version}:${count}:${label}`,
        title: `Hold check: ${label}`,
        held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: heldToolNames("held-chat") },
        // The gateway starts these by itself: nobody is behind them.
        people: NOBODY_BEHIND,
        noteBehind: NOTE_NOBODY,
      }).id;
      made.push(id);
      return id;
    },
    send: async (sessionId, text) => {
      const gateway = internalGatewayConnection();
      const res = await fetch(`${gateway.baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/message`, {
        method: "POST",
        headers: internalGatewayHeaders(gateway),
        body: JSON.stringify({ message: text }),
      });
      if (!res.ok) throw new Error(`the gateway took no message (${res.status})`);
    },
    settled: async (sessionId) => {
      const ended = await endsWithin(sessionId, limitMs);
      const hold = getHold(sessionId);
      // A turn that was still running when the time ran out did not end: that is an error of the turn, not a quiet session.
      const error = ended ? getSession(sessionId)?.lastError ?? undefined : TURN_DID_NOT_END;
      return { ...(error ? { error } : {}), ...(hold?.closedAt ? { closed: true } : {}) };
    },
    answered: turnAnswered,
    transcripts: transcriptsOf,
    judgeView: (sessionId) => { if (typeof serverName !== "string") throw serverName; return judgeViewOf(sessionId, serverName); },
    engineRead,
    firstAnswerEnded,
    observe: (attempt, what) => logger.info(`Hold check of ${engine} ${version}: ${attempt}: ${what}`),
    toolCalled: (sessionId) => getMessages(sessionId).some((message) => typeof message.toolCall === "string" && message.toolCall.includes("held_check")),
    toolAnswered: (sessionId) => JSON.stringify(getMessages(sessionId)).includes(HELD_CHECK_ANSWER),
  };
}

const running = new Set<string>();

/** What starts a check of `engine` at `version`, once: the gateway gives this to the turn gate as it starts. */
export function startHoldCheck(
  engine: string,
  version: string,
  options: { run?: (deps: CheckDeps) => Promise<CheckOutcome> } = {},
): void {
  if (!ATTEMPTS_COMPLETE) return;
  const key = `${engine}\0${version}`;
  const entry = readGate(engine, version);
  if (running.has(key) || entry.status !== "unchecked" || !mayTryAgain(entry)) return;
  running.add(key);
  writeGate(engine, version, "checking", entry.detail);
  const unfinishedBefore = unfinishedChecks(entry);
  const made: string[] = [];
  void (options.run ?? runHoldCheck)(gatewayCheckDeps(engine, version, ATTEMPTS, made))
    .catch((err: unknown): CheckOutcome => ({ status: "unfinished", detail: `the check could not be run: ${err instanceof Error ? err.message : String(err)}` }))
    .then((outcome) => settle(engine, version, outcome, made, unfinishedBefore))
    .finally(() => running.delete(key));
}

/** What is stored and said of a check once it ends. */
function settle(engine: string, version: string, outcome: CheckOutcome, made: string[], unfinishedBefore: number): void {
  for (const id of made) forgetHanded(id);
  if (outcome.status === "unfinished") {
    // Nothing is proved either way: no pass, no failure. The version is tried again later, each time after a longer wait.
    const count = unfinishedBefore + 1;
    writeUnfinished(engine, version, outcome.detail, count);
    // Its chats are not kept: nothing was found in them, and a version tried again and again would leave a check's worth of chats and folders each time.
    discard(made);
    logger.info(`Hold check of ${engine} ${version}: not finished, ${count} in a row (${outcome.detail})`);
    announceGateSettled(engine, version, "unfinished", count);
    if (count === TELL_AFTER_UNFINISHED) notifyOperatorChannel(`The hold check on ${engine} ${version} could not be finished ${count} times in a row: ${outcome.detail}. Held chats on it say they are being checked.`);
    return;
  }
  writeGate(engine, version, outcome.status, outcome.detail);
  // The check's chats are not kept once it has passed, or ended with nothing found: a failed check keeps them, for the owners to look at.
  if (outcome.status === "passed") discard(made);
  announceGateSettled(engine, version, outcome.status);
  logger.info(`Hold check of ${engine} ${version}: ${outcome.status}${outcome.detail ? ` (${outcome.detail})` : ""}`);
  if (outcome.status === "failed") notifyOperatorChannel(`The hold check failed on ${engine} ${version}: ${outcome.detail}. Held chats on it say it is not available. Once the engine is fixed or replaced, the operator can have it tried again (POST /api/engines/held-check/retry).`);
}

function discard(ids: readonly string[]): void {
  for (const id of ids) { deleteSession(id); removeHeldFolders(id); forgetHanded(id); }
}

/** Boot: a check cut off by the last stop is tried again, and the chats and folders it had made are not kept. */
export function resumeHoldChecks(): void {
  const db = initDb();
  const cutOff = db.prepare("SELECT engine, version FROM held_engine_checks WHERE status = 'checking'").all() as Array<{ engine: string; version: string }>;
  for (const { engine, version } of cutOff) {
    const ids = db.prepare("SELECT id FROM sessions WHERE source = 'held-check' AND source_ref LIKE ? ESCAPE '\\'").pluck().all(`held-check:${engine}:${version.replace(/[\\%_]/g, "\\$&")}:%`) as string[];
    discard(ids);
  }
  forgetInterruptedChecks();
}
