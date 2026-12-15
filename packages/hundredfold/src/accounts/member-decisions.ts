import { sendDecisionError } from "../gateway/decision-api.js";
import { json } from "../gateway/route-helpers.js";
import { initDb } from "../shared/db.js";
import { answerDecision, DecisionError } from "../decisions/service.js";
import { decisionsTableExists, getDecision } from "../decisions/store.js";
import { TODO_OWNERS_ONLY_REASON, type DecisionReader } from "../decisions/types.js";
import { toWire } from "../decisions/wire.js";
import { getWorkItem } from "../work-items/store.js";
import { roleAtLeast, todoAccess } from "./member-access.js";
import type { MemberRouteContext } from "./member-context.js";
import { readObject } from "./member-input.js";

/** The refusal a member meets before the decision is answered, written when there is one; true when it was. */
function refused(ctx: MemberRouteContext, row: ReturnType<typeof getDecision>): boolean {
  if (!row) return json(ctx.res, { error: "Not found", code: "not_found" }, 404), true;
  if (row.targetKind !== "todo" || !row.workItemId) {
    return json(ctx.res, { error: "Only the operator can answer chat decisions", code: "decision_operator_only" }, 403), true;
  }
  // Written here, not by `grantedTodo`, so the 404 for a Todo the member cannot read carries the same code as a decision that does not exist.
  const item = getWorkItem(row.workItemId);
  const access = item ? todoAccess(ctx.deps.accounts.getDb(), ctx.principal.userId, item) : undefined;
  if (!item || !access) return json(ctx.res, { error: "Not found", code: "not_found" }, 404), true;
  // Only an owner of the board the Todo is on; a member who reads the Todo as its creator, off their boards, holds no role on it.
  if (access.via === "board" && roleAtLeast(access.grant.role, "owner")) return false;
  return json(ctx.res, { error: TODO_OWNERS_ONLY_REASON, code: "role" }, 403), true;
}

/**
 * `POST /api/member/decisions/:id/answer`: a board member answers a Todo decision. Only owners of the Todo's board may
 * (and the operator, on their own route). A chat decision is the operator's alone. A Todo the member cannot read answers
 * 404, like every member Todo route, so the decision's existence is not probed through it.
 */
export async function answerMemberDecision(ctx: MemberRouteContext): Promise<void> {
  const body = await readObject(ctx);
  if (!body) return;
  const db = initDb();
  const row = decisionsTableExists(db) ? getDecision(db, ctx.params.id ?? "") : undefined;
  if (refused(ctx, row)) return;
  const reader: DecisionReader = { kind: "member", userId: ctx.principal.userId, boardOwner: true };
  try {
    json(ctx.res, { decision: toWire(db, answerDecision(row!.id, { kind: "member", userId: ctx.principal.userId }, body).row, reader) });
  } catch (error) {
    if (!(error instanceof DecisionError)) throw error;
    sendDecisionError(ctx.res, error, reader);
  }
}
