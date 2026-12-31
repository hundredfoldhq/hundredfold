/**
 * How a spoken answer reaches the decisions service: the operator on the call answers with surface `voice`, through
 * the same transaction a click uses, so the answer is recorded, delivered and shown exactly as one from a card.
 */
import { canReadDecision } from "../calendar/privacy/decision-access.js";
import { asNoteBehind } from "../calendar/privacy/session-people.js";
import { starterOfReader, Visibility, type Reader } from "../calendar/privacy/readable.js";
import { DecisionError, answerDecision, type SeesDecision } from "../decisions/service.js";
import { decisionsTableExists, getDecision, newestOpenDecisionOfAsker } from "../decisions/store.js";
import { answererName, openWireOf } from "../decisions/wire.js";
import type { DecisionRow } from "../decisions/types.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { askedBy, viewOfCard } from "./decision-voice.js";
import type { VoiceDecisionPort } from "./hub-types.js";

/** What a refusal that carries the decision says became of it, when it has stopped being open. */
function resolutionOf(row: DecisionRow | undefined): { state: "answered" | "withdrawn"; by?: string } | undefined {
  if (!row || row.state === "open") return undefined;
  if (row.state === "withdrawn") return { state: "withdrawn" };
  return { state: "answered", by: row.answeredBy === "operator" || !row.answeredBy ? "operator" : answererName(row) };
}

/** Held to private boards at each question and answer, as a click is: the socket was only checked when it opened. */
const seenBy = (reader: Reader): SeesDecision => (decision) => canReadDecision(new Visibility(initDb(), reader), decision);

export function decisionPort(): VoiceDecisionPort {
  return {
    openFor(sessionId, reader) {
      try {
        const db = initDb();
        if (!decisionsTableExists(db)) return null;
        // Whatever its target: a question this session put on a Todo is as much its open question as one in its chat.
        const row = newestOpenDecisionOfAsker(db, sessionId);
        const wire = row && seenBy(reader)(row) ? openWireOf(db, row, { kind: "operator" }) : undefined;
        return wire && askedBy(wire, sessionId) ? viewOfCard(wire) : null;
      } catch (error) {
        logger.warn(`voice: could not look for an open decision on ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      }
    },
    readable(decisionId, reader) {
      const row = getDecision(initDb(), decisionId);
      return row !== undefined && seenBy(reader)(row);
    },
    answer(decisionId, body, reader, behind) {
      try {
        answerDecision(decisionId, { kind: "operator", sees: seenBy(reader), by: starterOfReader(reader), behind, noteBehind: asNoteBehind(behind ?? []) }, { ...body, surface: "voice" });
        return { ok: true };
      } catch (error) {
        if (error instanceof DecisionError) return { ok: false, code: error.code, resolved: resolutionOf(error.row) };
        logger.warn(`voice: a spoken answer to decision ${decisionId} failed: ${error instanceof Error ? error.message : String(error)}`);
        return { ok: false, code: "internal" };
      }
    },
  };
}
