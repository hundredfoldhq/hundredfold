import type { IncomingMessage, ServerResponse } from "node:http";
import { UNIDENTIFIED_TOOL_CALL_ERROR } from "../mcp/identity.js";
import { initDb } from "../shared/db.js";
import { answerDecision, askDecision, DecisionError, readDecision, withdrawDecision } from "../decisions/service.js";
import { toWire } from "../decisions/wire.js";
import type { DecisionReader } from "../decisions/types.js";
import { readJsonBody } from "./http-helpers.js";
import { json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/**
 * `/api/decisions`: ask, withdraw (the asking session), answer and read (the operator). The routes only
 * establish who is calling and shape the answer; every rule and every write is `decisions/service.ts`.
 * The member's answer is `POST /api/member/decisions/:id/answer` (`accounts/member-decisions.ts`).
 */

export interface DecisionApiOptions {
  /** The gateway's verified view of who is calling. */
  resolveCaller: () => CallerIdentity;
}

const BODY_MAX_BYTES = 64 * 1024;
const TOO_LARGE = { error: "Decision request exceeds the 64 KiB limit.", code: "decision_too_large" } as const;

/** A refusal as the contract words it: the error, its code and, when it carries one, the decision as the reader sees it. */
export function sendDecisionError(res: ServerResponse, error: DecisionError, reader: DecisionReader): void {
  json(res, {
    error: error.message,
    code: error.code,
    ...(error.row ? { decision: toWire(initDb(), error.row, reader) } : {}),
  }, error.status);
}

async function readBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(req, res, { maxBytes: BODY_MAX_BYTES, tooLargeResponse: TOO_LARGE });
  if (!parsed.ok) return undefined;
  if (!parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) {
    json(res, { error: "request body must be a JSON object", code: "decision_invalid" }, 400);
    return undefined;
  }
  return parsed.body as Record<string, unknown>;
}

/** Runs the service call, answering a refusal itself; true when it answered. */
function refused(res: ServerResponse, reader: DecisionReader, run: () => void): boolean {
  try {
    run();
    return false;
  } catch (error) {
    if (!(error instanceof DecisionError)) throw error;
    sendDecisionError(res, error, reader);
    return true;
  }
}

export async function handleDecisionApi(
  req: IncomingMessage,
  res: ServerResponse,
  route: ParsedRoute,
  options: DecisionApiOptions,
): Promise<boolean> {
  const { method, pathname } = route;
  if (!pathname.startsWith("/api/decisions")) return false;
  const operator: DecisionReader = { kind: "operator" };

  if (method === "POST" && pathname === "/api/decisions") {
    const identity = options.resolveCaller();
    if (identity.kind !== "session") {
      json(res, { error: "only a verified agent session can ask a decision", code: "decision_session_only" }, 403);
      return true;
    }
    const body = await readBody(req, res);
    if (!body) return true;
    let wire;
    if (refused(res, operator, () => { wire = toWire(initDb(), askDecision(identity.callerId, body).row, operator); })) return true;
    json(res, { decision: wire }, 201);
    return true;
  }

  const withdraw = method === "POST" ? matchRoute("/api/decisions/:id/withdraw", pathname) : null;
  if (withdraw) {
    const identity = options.resolveCaller();
    if (identity.kind !== "session") {
      json(res, { error: "only the session that asked a decision can withdraw it", code: "decision_not_asker" }, 403);
      return true;
    }
    const body = await readBody(req, res);
    if (!body) return true;
    let wire;
    if (refused(res, operator, () => { wire = toWire(initDb(), withdrawDecision(withdraw.id, identity.callerId), operator); })) return true;
    json(res, { decision: wire });
    return true;
  }

  const answer = method === "POST" ? matchRoute("/api/decisions/:id/answer", pathname) : null;
  if (answer) {
    const identity = options.resolveCaller();
    if (identity.kind === "unauthenticated") {
      json(res, { error: UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
      return true;
    }
    // Any agent, verified or not, is refused: a decision is answered by a person.
    if (identity.kind !== "operator") {
      json(res, { error: "agents cannot answer decisions; a person does", code: "decision_agents_cannot_answer" }, 403);
      return true;
    }
    const body = await readBody(req, res);
    if (!body) return true;
    let wire;
    if (refused(res, operator, () => { wire = toWire(initDb(), answerDecision(answer.id, { kind: "operator" }, body).row, operator); })) return true;
    json(res, { decision: wire });
    return true;
  }

  const read = method === "GET" ? matchRoute("/api/decisions/:id", pathname) : null;
  if (read) {
    const identity = options.resolveCaller();
    if (identity.kind !== "operator") {
      json(res, { error: identity.kind === "session" ? "agents read their decisions through their own tool results and transcript" : UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
      return true;
    }
    const wire = readDecision(read.id, operator);
    if (!wire) json(res, { error: `decision ${read.id} not found`, code: "not_found" }, 404);
    else json(res, { decision: wire });
    return true;
  }
  return false;
}
