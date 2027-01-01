import type { IncomingMessage, ServerResponse } from "node:http";
import { UNIDENTIFIED_TOOL_CALL_ERROR } from "../mcp/identity.js";
import { canReadDecision } from "../calendar/privacy/decision-access.js";
import type { Starter } from "../calendar/privacy/personal-employees.js";
import type { Behind, NoteBehind } from "../calendar/privacy/session-people.js";
import { starterOfReader, type Visibility } from "../calendar/privacy/readable.js";
import { initDb } from "../shared/db.js";
import { answerDecision, askDecision, DecisionError, readDecision, withdrawDecision, type SeesDecision } from "../decisions/service.js";
import { toWire } from "../decisions/wire.js";
import type { DecisionReader, DecisionRow } from "../decisions/types.js";
import { readJsonBody } from "./http-helpers.js";
import { json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";

/**
 * `/api/decisions`: ask, withdraw (the asking session), answer and read (the operator). The routes only
 * establish who is calling and shape the answer; every rule and every write is `decisions/service.ts`.
 * Someone who may not read the Todo or the chat a decision is on is answered as for one that does not exist (FR-073).
 * The member's answer is `POST /api/member/decisions/:id/answer` (`accounts/member-decisions.ts`).
 */

export interface DecisionApiOptions {
  /** The gateway's verified view of who is calling. */
  resolveCaller: () => CallerIdentity;
  /** What the caller may see, under private boards. */
  visibility: () => Visibility;
  /** Who is behind the request, as `session_people` keeps them (call C85). */
  behind: () => Behind;
  noteBehind: () => NoteBehind;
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

interface DecisionCall {
  identity: CallerIdentity;
  id: string;
  sees: SeesDecision;
  /** Who is behind an answer, as a person's own employee judges it. */
  by: () => Starter;
  /** Who is behind an answer, as `session_people` keeps them (call C85). */
  behind: () => Behind;
  noteBehind: () => NoteBehind;
}

type Handler = (req: IncomingMessage, res: ServerResponse, call: DecisionCall) => Promise<void>;

const OPERATOR: DecisionReader = { kind: "operator" };
/** The asking session reads its own decision as an agent: the same wire, but it can never answer. */
const AGENT: DecisionReader = { kind: "agent" };

/** Run a service call that returns a row; answer its refusal, or the decision, as the reader sees it. */
async function respond(req: IncomingMessage, res: ServerResponse, status: number, reader: DecisionReader, run: (body: Record<string, unknown>) => DecisionRow): Promise<void> {
  const body = await readBody(req, res);
  if (!body) return;
  try {
    json(res, { decision: toWire(initDb(), run(body), reader) }, status);
  } catch (error) {
    if (!(error instanceof DecisionError)) throw error;
    sendDecisionError(res, error, reader);
  }
}

const ask: Handler = async (req, res, { identity }) => {
  if (identity.kind !== "session") return json(res, { error: "only a verified agent session can ask a decision", code: "decision_session_only" }, 403);
  await respond(req, res, 201, AGENT, (body) => askDecision(identity.callerId, body).row);
};

const withdraw: Handler = async (req, res, { identity, id }) => {
  if (identity.kind !== "session") return json(res, { error: "only the session that asked a decision can withdraw it", code: "decision_not_asker" }, 403);
  await respond(req, res, 200, AGENT, () => withdrawDecision(id, identity.callerId));
};

const answer: Handler = async (req, res, { identity, id, sees, by, behind, noteBehind }) => {
  if (identity.kind === "unauthenticated") return json(res, { error: UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
  // Any agent, verified or not, is refused: a decision is answered by a person.
  if (identity.kind !== "operator") return json(res, { error: "agents cannot answer decisions; a person does", code: "decision_agents_cannot_answer" }, 403);
  await respond(req, res, 200, OPERATOR, (body) => answerDecision(id, { kind: "operator", sees, by: by(), behind: behind(), noteBehind: noteBehind(), namedSession: identity.namedSession }, body).row);
};

const read: Handler = async (_req, res, { identity, id, sees }) => {
  if (identity.kind !== "operator") {
    return json(res, { error: identity.kind === "session" ? "agents read their decisions through their own tool results and transcript" : UNIDENTIFIED_TOOL_CALL_ERROR }, 403);
  }
  const wire = readDecision(id, OPERATOR, sees);
  if (!wire) return json(res, { error: `decision ${id} not found`, code: "not_found" }, 404);
  json(res, { decision: wire });
};

const ROUTES: ReadonlyArray<{ method: string; pattern: string; handler: Handler }> = [
  { method: "POST", pattern: "/api/decisions", handler: ask },
  { method: "POST", pattern: "/api/decisions/:id/withdraw", handler: withdraw },
  { method: "POST", pattern: "/api/decisions/:id/answer", handler: answer },
  { method: "GET", pattern: "/api/decisions/:id", handler: read },
];

export async function handleDecisionApi(
  req: IncomingMessage,
  res: ServerResponse,
  route: ParsedRoute,
  options: DecisionApiOptions,
): Promise<boolean> {
  if (!route.pathname.startsWith("/api/decisions")) return false;
  for (const { method, pattern, handler } of ROUTES) {
    const params = method === route.method ? matchRoute(pattern, route.pathname) : null;
    if (!params) continue;
    const sees: SeesDecision = (decision) => canReadDecision(options.visibility(), decision);
    await handler(req, res, { identity: options.resolveCaller(), id: params.id ?? "", sees, by: () => starterOfReader(options.visibility().reader), behind: options.behind, noteBehind: options.noteBehind });
    return true;
  }
  return false;
}
