import { entryTimeZone, resolveCalendarOwner, type CalendarCaller } from "../calendar/caller.js";
import { answerRefusal, readCalendarBody, refuseCalendarDisabled } from "../calendar/routes.js";
import { parseSchedulePatch, writeSchedule, type Refusal, type SchedulePatch } from "../calendar/schedule-patch.js";
import { scheduleBody, undoOf } from "../calendar/schedule-reply.js";
import { readTodoEditPrecondition } from "../gateway/todo-edit-precondition.js";
import { badRequest, json } from "../gateway/route-helpers.js";
import { calendarOn } from "../shared/calendar-config.js";
import { initDb } from "../shared/db.js";
import { memberIdentity } from "../work-items/member-identity.js";
import type { WorkItem } from "../work-items/store.js";
import { getGrant } from "./board-members.js";
import { boardOfTodo, grantedTodo, requireBoardRole, roleAtLeast, ROLE_REFUSAL } from "./member-access.js";
import type { MemberRouteContext } from "./member-context.js";
import { memberHuman, viewerOf } from "./member-serialise.js";
import { ownerVisibility } from "./member-visibility.js";
import { announce } from "./member-writes.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { timeZoneBody, writeTimeZone } from "./time-zone.js";

/**
 * A board member's view of a Todo's scheduling fields (research R11): anyone who reads the Todo may read them,
 * and a collaborator on its board may change them. The dates themselves, and how to read them, stay the operator's.
 */

const OPERATOR_ONLY_SCHEDULE_FIELDS = ["dueDateOnly", "startDateOnly"] as const;

const callerOf = (ctx: MemberRouteContext): CalendarCaller => {
  const identity = memberIdentity(ctx.principal.userId);
  return { kind: "person", slot: identity, operator: false, actor: identity };
};

/** True once the answer for a turned-off calendar is written. */
function calendarOff(ctx: MemberRouteContext): boolean {
  if (calendarOn(ctx.deps.getConfig())) return false;
  refuseCalendarDisabled(ctx.res);
  return true;
}

export function showTimeZone(ctx: MemberRouteContext): void {
  json(ctx.res, timeZoneBody(memberIdentity(ctx.principal.userId), ctx.deps.getConfig()));
}

export async function patchTimeZone(ctx: MemberRouteContext): Promise<void> {
  const body = await readCalendarBody(ctx.req, ctx.res);
  if (!body) return;
  const problem = writeTimeZone(memberIdentity(ctx.principal.userId), body);
  if (problem) return badRequest(ctx.res, problem);
  showTimeZone(ctx);
}

/** The scheduling fields as a member reads them: a calendar's owner they may not be told about reads as "member". */
function memberSchedule(ctx: MemberRouteContext, item: WorkItem) {
  const db = initDb();
  const identity = memberIdentity(ctx.principal.userId);
  const view = scheduleBody(db, ctx.deps.getConfig() as HundredfoldConfig, callerOf(ctx), ownerVisibility(ctx.deps.accounts.getDb(), identity), item);
  return { ...view, owner: memberHuman(view.owner, viewerOf(ctx)) };
}

export function showSchedule(ctx: MemberRouteContext): void {
  if (calendarOff(ctx)) return;
  const granted = grantedTodo(ctx, ctx.params.id);
  if (granted) json(ctx.res, memberSchedule(ctx, granted.item));
}

/** The body's fields, or undefined once the refusal is written. */
function memberPatch(ctx: MemberRouteContext, body: Record<string, unknown>): SchedulePatch | undefined {
  const reserved = OPERATOR_ONLY_SCHEDULE_FIELDS.find((field) => Object.hasOwn(body, field));
  if (reserved) return void json(ctx.res, { error: `${reserved} can only be set by the operator` }, 403);
  const parsed = parseSchedulePatch(body);
  if (parsed.ok) return parsed.patch;
  return void answerRefusal(ctx.res, parsed);
}

export async function patchSchedule(ctx: MemberRouteContext): Promise<void> {
  if (calendarOff(ctx)) return;
  const granted = grantedTodo(ctx, ctx.params.id);
  if (!granted || !requireBoardRole(ctx, granted, "collaborator")) return;
  const body = await readCalendarBody(ctx.req, ctx.res);
  if (!body) return;
  const precondition = readTodoEditPrecondition(ctx.req, body);
  if (!precondition.ok) return json(ctx.res, precondition.body, precondition.status);
  const patch = memberPatch(ctx, body);
  if (!patch) return;
  const db = initDb();
  const caller = callerOf(ctx);
  const mayUse = (owner: string): boolean => resolveCalendarOwner(caller, owner).ok;
  const written = writeSchedule(db, granted.item.id, patch, {
    expectedVersion: precondition.expectedVersion,
    actor: memberIdentity(ctx.principal.userId),
    person: true,
    zone: (owner) => entryTimeZone(db, ctx.deps.getConfig(), caller, owner),
    mayChooseOwner: mayUse,
    self: memberIdentity(ctx.principal.userId),
    // Read again with the write: the role may have been withdrawn, or the Todo moved, since the request was routed.
    refuse: (item): Refusal | undefined => {
      const board = boardOfTodo(item);
      const grant = board ? getGrant(ctx.deps.accounts.getDb(), ctx.principal.userId, board) : undefined;
      if (grant && roleAtLeast(grant.role, "collaborator")) return undefined;
      return { ok: false, status: 403, code: "todo_not_member_editable", error: ROLE_REFUSAL };
    },
  });
  if (!written.ok) return answerRefusal(ctx.res, written);
  if (written.updatedFields.length > 0) announce(ctx, written.item.id, "metadata-updated", true);
  json(ctx.res, { ...memberSchedule(ctx, written.item), ...undoOf(db, granted.item.id, written.updatedFields, mayUse) });
}
