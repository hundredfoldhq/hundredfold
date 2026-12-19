import { accountOfPerson } from "../calendar/privacy/request-person.js";
import { spendOfPerson } from "../calendar/runs/spend.js";
import { json } from "../gateway/route-helpers.js";
import { checkMemberTurn, holdForOwner, unknownSince, unknownTurnsOf } from "../sessions/held/allowance-check.js";
import { monthOfPerson } from "../sessions/held/allowance-month.js";
import { allowanceChoices, allowMember, checkedAllowance, readAllowance, turnOffMember } from "../sessions/held/member-allowance.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { memberIdentity } from "../work-items/member-identity.js";
import { readObjectBody, type AccountRouteContext } from "./routes-common.js";
import { requestPerson } from "./request-account.js";
import { getUserById } from "./users.js";

/**
 * What an owner has allowed a board member's own employees (call C96), on the member's page in People:
 *
 *   GET    /api/people/:id/employee-allowance    what is allowed, the month's figure, and what can be ticked
 *   PUT    /api/people/:id/employee-allowance    {limitUsd, engines, models, account?}: allow them, or change it, and turn them on
 *   DELETE /api/people/:id/employee-allowance    turn them off; the limit is kept
 *
 * Behind the operator's gate with the rest of `/api/people` (routes-table.ts): an owner in the app, never an agent's session, and
 * never the member. A member has no row of their own to read here.
 *
 * Nothing here makes an employee. A member's employee is made by a later route, which asks this row what may be chosen.
 */

/** The gateway's config, as the other account routes read it. */
const configOf = (ctx: AccountRouteContext): HundredfoldConfig => (ctx.deps.getConfig?.() ?? {}) as HundredfoldConfig;

/** Who is writing: the owner's account, or `@operator` for the gateway's own token. Recorded with when. */
function whoWrites(ctx: AccountRouteContext): string {
  const userId = accountOfPerson(requestPerson(ctx.req, ctx.rt.home, ctx.rt, ctx.deps.gatewayToken?.()));
  return userId === undefined ? OPERATOR_ASSIGNEE : memberIdentity(userId);
}

/**
 * What the month has cost them so far, as the one count says it, and the day it starts again. `hold` is what stops their next turn
 * for money, if anything: the limit, or a turn whose cost is not known, which an owner clears by saving the allowance.
 */
function monthView(ctx: AccountRouteContext, person: string): Record<string, unknown> {
  const db = ctx.rt.getDb();
  const month = monthOfPerson(db, configOf(ctx), person, ctx.rt.now());
  const spend = spendOfPerson(db, person, month.since);
  const from = unknownSince(readAllowance(db, person), month.since);
  const verdict = checkMemberTurn(db, configOf(ctx), { person, toolset: "calendar-run", engine: "" }, ctx.rt.now());
  return {
    hold: verdict.ok ? null : { reason: verdict.reason, message: holdForOwner(db, person, verdict) },
    since: month.since, startsAgain: month.startsAgain, timeZone: month.zone,
    costUsd: spend.costUsd, runsCostUsd: spend.runsCostUsd, chatsCostUsd: spend.chatsCostUsd, chats: spend.chats, runs: spend.runs,
    costUnknownTurns: unknownTurnsOf(db, person, from),
  };
}

function view(ctx: AccountRouteContext, userId: string): Record<string, unknown> {
  const person = memberIdentity(userId);
  return { person, allowance: readAllowance(ctx.rt.getDb(), person) ?? null, month: monthView(ctx, person), choices: allowanceChoices(configOf(ctx)) };
}

export function showAllowance(ctx: AccountRouteContext, params: Record<string, string>): void {
  json(ctx.res, view(ctx, params.id!));
}

/** Only a member's employees are held to an allowance: an owner's are free of it, and have no limit to write. */
function isMember(ctx: AccountRouteContext, userId: string): boolean {
  return getUserById(ctx.rt.getDb(), userId)?.instanceRole === "member";
}

export async function putAllowance(ctx: AccountRouteContext, params: Record<string, string>): Promise<void> {
  const userId = params.id!;
  if (!isMember(ctx, userId)) return json(ctx.res, { error: "Only a board member's employees have an allowance: an owner's run on the company's account as they do", code: "not_a_member" }, 409);
  const body = await readObjectBody(ctx);
  if (!body) return;
  const input = checkedAllowance(body, configOf(ctx));
  if ("error" in input) return json(ctx.res, { error: input.error }, 400);
  allowMember(ctx.rt.getDb(), memberIdentity(userId), input, whoWrites(ctx), new Date(ctx.rt.now()).toISOString());
  json(ctx.res, view(ctx, userId));
}

export function deleteAllowance(ctx: AccountRouteContext, params: Record<string, string>): void {
  const userId = params.id!;
  const person = memberIdentity(userId);
  if (!readAllowance(ctx.rt.getDb(), person)) return json(ctx.res, { error: "Their employees were never allowed", code: "not_allowed" }, 404);
  turnOffMember(ctx.rt.getDb(), person, whoWrites(ctx), new Date(ctx.rt.now()).toISOString());
  // Their chats and Todo work that run stop now, and none starts: the member is told it was an owner (call C97).
  ctx.deps.endMemberChats?.(person, "turned-off");
  json(ctx.res, view(ctx, userId));
}

