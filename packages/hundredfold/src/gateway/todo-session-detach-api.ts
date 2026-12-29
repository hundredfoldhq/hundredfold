import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import type { Session } from "../shared/types.js";
import { awaitsRestartResume } from "../sessions/restart-resume-window.js";
import { getSession } from "../sessions/registry.js";
import { isTodoId } from "../work-items/id.js";
import { getWorkItem } from "../work-items/store.js";
import {
  detachSessionFromTodo,
  type DetachResult,
  openTodoDetachment,
  recordDetachmentStop,
  reattachSessionToTodo,
} from "../work-items/todo-detachments.js";
import { stopSession } from "./session-stop.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, matchRoute, type ParsedRoute } from "./route-helpers.js";
import type { WorkItemCaller } from "./work-item-arming.js";
import type { ApiContext } from "./api.js";

/**
 * `POST /api/work-items/:id/sessions/:sessionId/detach` and `/reattach`
 * (specs/011-todo-session-detach/contracts/http.md).
 *
 * The operator's own surface only. A session caller, a detached one re-attaching
 * itself included, is refused: agents do not detach sessions from Todos in this
 * version. Board members never reach the general dispatcher, so they are closed by
 * construction, and a scoped session is held to its department by the gate before
 * it gets here.
 */
export const NOT_A_ROOT = "NOT_A_ROOT";
export const STOP_CHOICE_REQUIRED = "STOP_CHOICE_REQUIRED";
export const NOT_DETACHED = "NOT_DETACHED";
export const REATTACH_CONFLICT = "REATTACH_CONFLICT";
export const ANCESTOR_DETACHED = "ANCESTOR_DETACHED";
export const SESSION_LINKED_ELSEWHERE = "SESSION_LINKED_ELSEWHERE";

export interface TodoSessionDetachOptions {
  context: ApiContext;
  /** The caller as the Todo routes resolve it; `undefined` once the resolver has answered a refusal. */
  resolveCaller: () => WorkItemCaller | undefined;
  /** True for a session the caller may not open: it is answered as one that does not exist (call C38). */
  isClosed: (sessionId: string) => boolean;
  /** The signed-in person behind the request, if any: recorded as `user:<id>` instead of `operator`. */
  userId?: string;
  /** A session as readers see its status (background work folded in), as the stop route reads it. */
  effectiveStatus: (session: Session) => Session["status"];
  /** The Todo's projection changed; every open view reloads it. */
  emitProjection: (todoId: string, action: string) => void;
}

/** Whether the session is mid-turn or about to be: the operator is asked whether to stop it too. */
export function stopChoiceRequired(session: Session, effective: Session["status"]): boolean {
  return effective === "running" || effective === "waiting" || (session.status === "interrupted" && awaitsRestartResume(session));
}

async function readStop(req: HttpRequest, res: ServerResponse): Promise<{ ok: true; stop: boolean | undefined } | { ok: false }> {
  const read = await readJsonBody(req, res, { allowEmpty: true });
  if (!read.ok) return { ok: false };
  if (read.body === undefined || read.body === null) return { ok: true, stop: undefined };
  if (typeof read.body !== "object" || Array.isArray(read.body)) return badRequest(res, "The body must be a JSON object"), { ok: false };
  const stop = (read.body as { stop?: unknown }).stop;
  if (stop !== undefined && typeof stop !== "boolean") return badRequest(res, "stop must be a boolean"), { ok: false };
  return { ok: true, stop };
}

function actorOf(options: TodoSessionDetachOptions): string {
  return options.userId ? `user:${options.userId}` : "operator";
}

/** Tell every view: the Todo's tree and activity, and the session's own chat. */
function announce(options: TodoSessionDetachOptions, todoId: string, sessionId: string, action: string): void {
  options.emitProjection(todoId, action);
  options.context.emit("session:updated", { sessionId });
}

/** The 200 a repeat gets: it changed nothing, so it asked for no stop and withdrew nothing. */
function alreadyDetachedBody(todoId: string, sessionId: string) {
  return { workItemId: todoId, sessionId, detached: true, alreadyDetached: true, stopRequested: false, stopped: false, withdrawnQueueItems: 0 };
}

/**
 * What answers a detach before it writes: an unknown session, a repeat (answered first, because a detached
 * session's link is already cleared and the root check would refuse it), a session that is not a root of the Todo,
 * and a running session whose stop choice was not made. `undefined` means go on.
 */
function detachRefusal(todoId: string, session: Session, stop: boolean | undefined, effective: Session["status"]): { status: number; body: object } | undefined {
  if (openTodoDetachment(todoId, session.id)) return { status: 200, body: alreadyDetachedBody(todoId, session.id) };
  if (session.workItemId !== todoId) {
    return { status: 409, body: { error: `Session ${session.id} is not linked to Todo ${todoId}, so there is nothing to detach it from`, code: NOT_A_ROOT } };
  }
  if (stop !== undefined || !stopChoiceRequired(session, effective)) return undefined;
  return {
    status: 409,
    body: {
      error: `Session ${session.id} is ${session.status === "idle" ? "idle but still working in the background" : effective}: say whether to stop it too (stop: true) or to leave it running (stop: false)`,
      code: STOP_CHOICE_REQUIRED, sessionId: session.id, status: effective,
    },
  };
}

/** Stop the detached session, and record how it went. The detach is already committed: stopping first would have the session's interrupted settle reconciled against the Todo. */
function stopAfterDetach(options: TodoSessionDetachOptions, session: Session, effective: Session["status"], detachmentId: string): { stopped: boolean; stopError?: string } {
  let outcome: { stopped: boolean; stopError?: string };
  try {
    stopSession(options.context, getSession(session.id) ?? session, effective);
    outcome = { stopped: true };
  } catch (error) {
    outcome = { stopped: false, stopError: error instanceof Error ? error.message : String(error) };
  }
  recordDetachmentStop(detachmentId, outcome.stopped);
  return outcome;
}

async function detachRoute(
  req: HttpRequest,
  res: ServerResponse,
  todoId: string,
  sessionId: string,
  options: TodoSessionDetachOptions,
): Promise<void> {
  const body = await readStop(req, res);
  if (!body.ok) return;
  const session = options.isClosed(sessionId) ? undefined : getSession(sessionId);
  if (!session) return json(res, { error: `Session ${sessionId} not found` }, 404);
  const effective = options.effectiveStatus(session);
  const refusal = detachRefusal(todoId, session, body.stop, effective);
  if (refusal) return json(res, refusal.body, refusal.status);

  const stopRequested = body.stop === true;
  const result = detachSessionFromTodo({ todoId, sessionId, by: actorOf(options), stopRequested });
  const answer = detachAnswer(options, { result, session, effective, stopRequested });
  return json(res, answer.body, answer.status);
}

/** After the detach transaction: its refusal, a repeat that raced in, or the committed detach with its stop and the announcements. */
function detachAnswer(
  options: TodoSessionDetachOptions,
  input: { result: DetachResult; session: Session; effective: Session["status"]; stopRequested: boolean },
): { status: number; body: object } {
  const { result, session, effective, stopRequested } = input;
  if (!result.ok) return { status: result.code === "NOT_A_ROOT" ? 409 : 404, body: { error: result.message, ...(result.code === "NOT_A_ROOT" ? { code: NOT_A_ROOT } : {}) } };
  const todoId = result.detachment.workItemId;
  if (result.alreadyDetached) return { status: 200, body: alreadyDetachedBody(todoId, session.id) };
  const stop = stopRequested ? stopAfterDetach(options, session, effective, result.detachment.id) : { stopped: false };
  if (result.withdrawnQueueItems > 0) {
    options.context.emit("queue:updated", { sessionId: session.id, sessionKey: session.sessionKey || session.sourceRef || session.id });
  }
  announce(options, todoId, session.id, "session-detached");
  return {
    status: 200,
    body: { workItemId: todoId, sessionId: session.id, detached: true, alreadyDetached: false, stopRequested, ...stop, withdrawnQueueItems: result.withdrawnQueueItems },
  };
}

function reattachRoute(res: ServerResponse, todoId: string, sessionId: string, options: TodoSessionDetachOptions): void {
  if (options.isClosed(sessionId) || !getSession(sessionId)) return json(res, { error: `Session ${sessionId} not found` }, 404);
  const result = reattachSessionToTodo({ todoId, sessionId, by: actorOf(options) });
  if (!result.ok) {
    switch (result.code) {
      case "NOT_DETACHED": return json(res, { error: result.message, code: NOT_DETACHED }, 409);
      case "REATTACH_CONFLICT": return json(res, { error: result.message, code: REATTACH_CONFLICT, sessionId: result.sessionId }, 409);
      case "ANCESTOR_DETACHED": return json(res, { error: result.message, code: ANCESTOR_DETACHED, sessionId: result.sessionId, workItemId: result.workItemId }, 409);
      case "SESSION_LINKED_ELSEWHERE": return json(res, { error: result.message, code: SESSION_LINKED_ELSEWHERE, workItemId: result.workItemId }, 409);
      default: return json(res, { error: result.message }, 404);
    }
  }
  if (!result.alreadyAttached) announce(options, todoId, sessionId, "session-reattached");
  return json(res, { workItemId: todoId, sessionId, reattached: true, alreadyAttached: result.alreadyAttached, employeeSession: result.employeeSession });
}

/** Answers the two routes; false for any other request. */
export async function handleTodoSessionDetachApi(
  req: HttpRequest,
  res: ServerResponse,
  route: Pick<ParsedRoute, "method" | "pathname">,
  options: TodoSessionDetachOptions,
): Promise<boolean> {
  if (route.method !== "POST") return false;
  const detach = matchRoute("/api/work-items/:id/sessions/:sessionId/detach", route.pathname);
  const reattach = detach ? null : matchRoute("/api/work-items/:id/sessions/:sessionId/reattach", route.pathname);
  const params = detach ?? reattach;
  if (!params) return false;
  const caller = options.resolveCaller();
  if (!caller) return true;
  if (!isTodoId(params.id)) return badRequest(res, "Invalid Todo ID; expected <AAA>-N with a positive safe-integer suffix"), true;
  // An unknown Todo answers 404 whoever asks, as the Dispatch route does: a refusal first would tell a scoped caller which ids exist.
  if (!getWorkItem(params.id)) return json(res, { error: `Todo ${params.id} not found` }, 404), true;
  if (caller.kind !== "operator") {
    json(res, { error: "Only the operator can detach a session from a Todo or re-attach it. Agents do not: a detached session must not be able to re-attach itself." }, 403);
    return true;
  }
  if (detach) await detachRoute(req, res, params.id, params.sessionId, options);
  else reattachRoute(res, params.id, params.sessionId, options);
  return true;
}

