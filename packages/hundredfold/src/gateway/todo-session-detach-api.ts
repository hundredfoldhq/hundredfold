import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import type { Session } from "../shared/types.js";
import { awaitsRestartResume } from "../sessions/restart-resume-window.js";
import { getSession } from "../sessions/registry.js";
import { isTodoId } from "../work-items/id.js";
import { getWorkItem } from "../work-items/store.js";
import {
  detachSessionFromTodo,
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
export const SESSION_LINKED_ELSEWHERE = "SESSION_LINKED_ELSEWHERE";

export interface TodoSessionDetachOptions {
  context: ApiContext;
  /** The caller as the Todo routes resolve it; `undefined` once the resolver has answered a refusal. */
  resolveCaller: () => WorkItemCaller | undefined;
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

async function detachRoute(
  req: HttpRequest,
  res: ServerResponse,
  todoId: string,
  sessionId: string,
  options: TodoSessionDetachOptions,
): Promise<void> {
  const body = await readStop(req, res);
  if (!body.ok) return;
  const session = getSession(sessionId);
  if (!session) return json(res, { error: `Session ${sessionId} not found` }, 404);

  // Already detached is answered first: a detached session's link is already cleared, so the root check below would refuse it.
  const existing = openTodoDetachment(todoId, sessionId);
  if (existing) {
    return json(res, { workItemId: todoId, sessionId, detached: true, alreadyDetached: true, stopRequested: false, stopped: false, withdrawnQueueItems: 0 });
  }
  if (session.workItemId !== todoId) {
    return json(res, { error: `Session ${sessionId} is not linked to Todo ${todoId}, so there is nothing to detach it from`, code: NOT_A_ROOT }, 409);
  }
  const effective = options.effectiveStatus(session);
  if (body.stop === undefined && stopChoiceRequired(session, effective)) {
    return json(res, {
      error: `Session ${sessionId} is ${effective === "idle" ? "still working in the background" : effective}: say whether to stop it too (stop: true) or to leave it running (stop: false)`,
      code: STOP_CHOICE_REQUIRED, sessionId, status: effective,
    }, 409);
  }

  const stopRequested = body.stop === true;
  const result = detachSessionFromTodo({ todoId, sessionId, by: actorOf(options), stopRequested });
  if (!result.ok) {
    const status = result.code === "NOT_A_ROOT" ? 409 : 404;
    return json(res, { error: result.message, ...(result.code === "NOT_A_ROOT" ? { code: NOT_A_ROOT } : {}) }, status);
  }
  if (result.alreadyDetached) {
    return json(res, { workItemId: todoId, sessionId, detached: true, alreadyDetached: true, stopRequested: false, stopped: false, withdrawnQueueItems: 0 });
  }

  // The detach is committed before the stop: stopping first would have the session's interrupted settle reconciled against the Todo.
  let stopped = false;
  let stopError: string | undefined;
  if (stopRequested) {
    try {
      stopSession(options.context, getSession(sessionId) ?? session, effective);
      stopped = true;
    } catch (error) {
      stopError = error instanceof Error ? error.message : String(error);
    }
    recordDetachmentStop(result.detachment.id, stopped);
  }
  if (result.withdrawnQueueItems > 0) {
    options.context.emit("queue:updated", { sessionId, sessionKey: session.sessionKey || session.sourceRef || session.id });
  }
  announce(options, todoId, sessionId, "session-detached");
  return json(res, {
    workItemId: todoId, sessionId, detached: true, alreadyDetached: false, stopRequested, stopped,
    ...(stopError ? { stopError } : {}), withdrawnQueueItems: result.withdrawnQueueItems,
  });
}

function reattachRoute(res: ServerResponse, todoId: string, sessionId: string, options: TodoSessionDetachOptions): void {
  if (!getSession(sessionId)) return json(res, { error: `Session ${sessionId} not found` }, 404);
  const result = reattachSessionToTodo({ todoId, sessionId, by: actorOf(options) });
  if (!result.ok) {
    switch (result.code) {
      case "NOT_DETACHED": return json(res, { error: result.message, code: NOT_DETACHED }, 409);
      case "REATTACH_CONFLICT": return json(res, { error: result.message, code: REATTACH_CONFLICT, sessionId: result.sessionId }, 409);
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

