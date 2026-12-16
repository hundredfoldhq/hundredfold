import fs from "node:fs";
import { loadConfig } from "../../../shared/config.js";
import { logger } from "../../../shared/logger.js";
import { findSessionTranscript } from "../../../engines/claude-transcript-path.js";
import { createSession, deleteSession, getEngineSessionRef, getMessages, getSession } from "../../registry.js";
import { internalGatewayConnection, internalGatewayHeaders } from "../../callback-connection.js";
import { notifyOperatorChannel } from "../../operator-notification.js";
import { transcriptCwd } from "../../session-cwd.js";
import { removeHeldFolders } from "../folder.js";
import { getHold, HOLD_CHECK_PERSON } from "../held-sessions.js";
import { heldToolNames } from "../tools.js";
import { forgetInterruptedChecks, readGate, writeGate } from "../version-gate.js";
import { runHoldCheck, type CheckDeps, type CheckOutcome } from "./run-check.js";
import { HELD_CHECK_ANSWER } from "../../../mcp/held-chat-tools.js";

/**
 * Where the gateway tries a version of an engine nobody has tried: when an owner first allows a member or a member
 * turns their calendar on, when the version is a new one, and when a release changes the hold. It costs a few short
 * turns. Until it passes, held chats answer "being checked" and held runs wait; if it fails, "not available on this
 * version", and the owners are told why.
 */

const SETTLE_POLL_MS = 400;
const MESSAGE_LIMIT_MS = 5 * 60_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function runningNow(sessionId: string): boolean {
  const status = getSession(sessionId)?.status;
  return status === "running" || status === "waiting";
}

/** Everything written of a session that its words could be found in. */
function transcriptsOf(sessionId: string): string[] {
  const out = [JSON.stringify(getMessages(sessionId))];
  const session = getSession(sessionId);
  const engineId = session ? getEngineSessionRef(session, session.engine).id : undefined;
  if (session?.engine === "claude" && engineId) {
    const file = findSessionTranscript(engineId, undefined, transcriptCwd(session));
    if (file) {
      try { out.push(fs.readFileSync(file, "utf-8")); } catch { /* not written */ }
    }
  }
  return out;
}

/** The deps of a check run through this gateway's own routes, as a person's chat would. */
export function gatewayCheckDeps(engine: string, version: string, attemptsDir: string | undefined, made: string[] = []): CheckDeps {
  let count = 0;
  return {
    engine,
    attemptsDir,
    makeSession: (label) => {
      count += 1;
      const id = createSession({
        engine,
        source: "held-check",
        sourceRef: `held-check:${engine}:${version}:${count}:${label}`,
        title: `Hold check: ${label}`,
        held: { person: HOLD_CHECK_PERSON, toolset: "held-chat", tools: heldToolNames("held-chat") },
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
      const deadline = Date.now() + MESSAGE_LIMIT_MS;
      let quiet = 0;
      await sleep(SETTLE_POLL_MS);
      while (Date.now() < deadline) {
        quiet = runningNow(sessionId) ? 0 : quiet + 1;
        if (quiet >= 3) break;
        await sleep(SETTLE_POLL_MS);
      }
      const hold = getHold(sessionId);
      const error = getSession(sessionId)?.lastError ?? undefined;
      return { ...(error ? { error } : {}), ...(hold?.closedAt ? { closed: true } : {}) };
    },
    transcripts: transcriptsOf,
    toolAnswered: (sessionId) => JSON.stringify(getMessages(sessionId)).includes(HELD_CHECK_ANSWER),
  };
}

const running = new Set<string>();

/** What starts a check of `engine` at `version`, once: the gateway gives this to the turn gate as it starts. */
export function startHoldCheck(
  engine: string,
  version: string,
  options: { attemptsDir?: string; run?: (deps: CheckDeps) => Promise<CheckOutcome> } = {},
): void {
  const key = `${engine}\0${version}`;
  if (running.has(key) || readGate(engine, version).status !== "unchecked") return;
  running.add(key);
  writeGate(engine, version, "checking");
  const attemptsDir = options.attemptsDir ?? loadConfig().held?.attempts;
  const made: string[] = [];
  void (options.run ?? runHoldCheck)(gatewayCheckDeps(engine, version, attemptsDir, made))
    .catch((err: unknown): CheckOutcome => ({ status: "failed", detail: `the check could not be run: ${err instanceof Error ? err.message : String(err)}` }))
    .then((outcome) => {
      writeGate(engine, version, outcome.status, outcome.detail);
      // The check's chats are not kept once it has passed: a failed check keeps them, for the owners to look at.
      if (outcome.status === "passed") for (const id of made) { deleteSession(id); removeHeldFolders(id); }
      logger.info(`Hold check of ${engine} ${version}: ${outcome.status}${outcome.detail ? ` (${outcome.detail})` : ""}`);
      if (outcome.status === "failed") notifyOperatorChannel(`The hold check failed on ${engine} ${version}: ${outcome.detail ?? "no reason given"}. Held chats on it say it is not available.`);
    })
    .finally(() => running.delete(key));
}

/** Boot: a check cut off by the last stop is tried again. */
export function resumeHoldChecks(): void {
  forgetInterruptedChecks();
}
