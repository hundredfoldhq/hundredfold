import { isClosedToItsMember } from "../../calendar/privacy/session-access.js";
import { loadConfig } from "../../shared/config.js";
import type { EngineResult, EngineRunOpts } from "../../shared/types.js";
import { getSession } from "../registry.js";
import { isStoppedByUser } from "../stopped-marker.js";
import { ensureHeldFolder } from "./folder.js";
import { heldMessage, isHeldMessage } from "./line.js";
import { initDb } from "../../shared/db.js";
import { pinnedModel, runWithinAllowance } from "./allowance-turn.js";
import { getHold, isHeldSession } from "./held-sessions.js";
import { runHeldTurn } from "./run.js";
import { noteTurnEnd, rememberHanded } from "./handed.js";
import { heldTurnGate } from "./turn-gate.js";
import { unheldTurnRefusal } from "./unheld-refusal.js";

/**
 * Every call of an engine for a held session passes here, whoever makes it: the turn runner, the wait for a usage limit
 * that tries again, a fallback. Whatever it is called with, a held session's turn is given the hold as it is: its
 * message behind the gateway's line, no attachment, nothing of the company's, its own folder, and only the engine the
 * session is on (a chat can be moved between engines that can hold it, and its next turn is checked on the new one).
 * Where that cannot be confirmed, the turn does not run.
 */

function refused(opts: EngineRunOpts, error: string): EngineResult {
  return { sessionId: opts.resumeSessionId ?? "", result: "", error };
}

// Both reasons, whichever it is: the answer says no more than that.
const CLOSED_TO_MEMBER = "held: this chat is closed while you are off a private board it has read, or may not read a note it has read";

/** Why a held session's turn may not be tried again, or undefined: it is gone, or it was stopped, since the first try. */
function whyNotAgain(sessionId: string): string | undefined {
  const session = getSession(sessionId);
  if (!session) return "held: the session cannot be found";
  // Stopped by its person or an owner while it waited (for a usage limit to lift, or for a place among their two turns).
  if (isStoppedByUser(session)) return "held: this chat was stopped";
  if (isClosedToItsMember(initDb(), sessionId)) return CLOSED_TO_MEMBER;
  const hold = getHold(sessionId);
  return hold && !hold.closedAt ? undefined : "held: this chat was stopped";
}

/** A person's own employee of somebody who is not an owner runs held or not at all, whatever path reached this turn. */
function unheldRefusal(sessionId: string, opts: EngineRunOpts): EngineResult | undefined {
  const unheld = unheldTurnRefusal(initDb(), { id: sessionId, employee: getSession(sessionId)?.employee ?? null });
  return unheld === undefined ? undefined : refused(opts, `held: ${unheld}`);
}

/** Runs `run` for a session that is held, or returns undefined when the session is not. */
export async function runIfHeld(
  engineName: string | undefined,
  opts: EngineRunOpts,
  run: (opts: EngineRunOpts) => Promise<EngineResult>,
): Promise<EngineResult | undefined> {
  const sessionId = opts.sessionId;
  if (!sessionId) return undefined;
  if (!isHeldSession(sessionId)) return unheldRefusal(sessionId, opts);
  return await runHeldSession(sessionId, engineName, opts, run);
}

async function runHeldSession(
  sessionId: string,
  engineName: string | undefined,
  opts: EngineRunOpts,
  run: (opts: EngineRunOpts) => Promise<EngineResult>,
): Promise<EngineResult> {
  const session = getSession(sessionId);
  if (!session) return refused(opts, "held: the session cannot be found");
  // A member's chat closed to them takes no turn, whatever queued it: they could not read it, stop it or see what it cost.
  if (isClosedToItsMember(initDb(), sessionId)) return refused(opts, CLOSED_TO_MEMBER);
  // One engine: if it is out of allowance the chat waits, and never moves to another.
  if (engineName !== undefined && engineName !== session.engine) return refused(opts, "held: a held session runs on its own engine only");
  const gate = heldTurnGate(session, { remoteHost: opts.remoteHost }, loadConfig());
  if (!gate.held || !gate.ok) return refused(opts, gate.held ? gate.error : "held: the hold could not be confirmed");
  const held = {
    ...opts,
    ...pinnedModel(loadConfig(), session, opts),
    held: gate.turn,
    prompt: isHeldMessage(opts.prompt) ? opts.prompt : heldMessage(opts.prompt),
    // Nothing of a held turn is the operator's own typing, whoever sent it (the check's messages go in through the operator's route): all of it is
    // plain text to the engine, and its own words in it (`@`, `ultrathink`) are marked as such (shared/plain-prompt.ts).
    typedText: undefined,
    platformContextRefresh: undefined,
    attachments: undefined,
    cwd: ensureHeldFolder(sessionId),
  };
  // The member's owners have allowed these turns up to a limit, and two at once (allowance-turn.ts).
  const again = () => whyNotAgain(sessionId);
  return await runWithinAllowance({ session, opts: held }, () => runHeldTurn(sessionId, async () => { rememberHanded(sessionId, held.prompt); const result = await run(held); noteTurnEnd(sessionId, result.error); return result; }, again), again);
}
