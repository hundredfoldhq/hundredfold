/**
 * How a spoken answer reaches the decisions service: the operator on the call answers with surface `voice`, through
 * the same transaction a click uses, so the answer is recorded, delivered and shown exactly as one from a card.
 */
import { DecisionError, answerDecision } from "../decisions/service.js";
import { answererName } from "../decisions/wire.js";
import type { DecisionRow } from "../decisions/types.js";
import { logger } from "../shared/logger.js";
import type { VoiceDecisionPort } from "./hub-types.js";

/** What a refusal that carries the decision says became of it, when it has stopped being open. */
function resolutionOf(row: DecisionRow | undefined): { state: "answered" | "withdrawn"; by?: string } | undefined {
  if (!row || row.state === "open") return undefined;
  if (row.state === "withdrawn") return { state: "withdrawn" };
  return { state: "answered", by: row.answeredBy === "operator" || !row.answeredBy ? "operator" : answererName(row) };
}

export function decisionPort(): VoiceDecisionPort {
  return {
    answer(decisionId, body) {
      try {
        answerDecision(decisionId, { kind: "operator" }, { ...body, surface: "voice" });
        return { ok: true };
      } catch (error) {
        if (error instanceof DecisionError) return { ok: false, code: error.code, resolved: resolutionOf(error.row) };
        logger.warn(`voice: a spoken answer to decision ${decisionId} failed: ${error instanceof Error ? error.message : String(error)}`);
        return { ok: false, code: "internal" };
      }
    },
  };
}
