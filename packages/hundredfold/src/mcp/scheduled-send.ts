import { gatewayRequest, HundredfoldMcpToolError, type HundredfoldMcpContext } from "./toolkit.js";

/**
 * The send-later half of `send_to_session` and `read_session`: fields on the
 * existing tools, no new tool. Each is a thin wrapper over one scheduled-message
 * route; the gateway judges the send again when it fires.
 */

const PREVIEW_CHARS = 200;
const sessionPath = (id: string): string => `/api/sessions/${encodeURIComponent(id)}`;
const scheduledPath = (id: string): string => `/api/scheduled-messages/${encodeURIComponent(id)}`;
const DEFERRED_HINT = "Scheduled: it is sent at that time, as you. send_to_session {scheduledId} edits it (message, at); at:null cancels. END YOUR TURN.";

interface ScheduledRow {
  id?: string;
  sessionId?: string;
  message?: string;
  sendAt?: string;
  status?: string;
}

function refusal(what: string, status: number, body: unknown): HundredfoldMcpToolError {
  const rec = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const detail = typeof rec.error === "string" ? rec.error : JSON.stringify(body);
  return new HundredfoldMcpToolError(
    status === 404 ? `${what} failed (404): not found. read_session lists your scheduled sends to a session.` : `${what} refused (${status}): ${detail}`,
  );
}

function rowOf(body: unknown): ScheduledRow {
  const row = body && typeof body === "object" ? (body as { scheduledMessage?: ScheduledRow }).scheduledMessage : undefined;
  return row ?? {};
}

function optionalText(args: Record<string, unknown>, name: string): string | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !value.trim()) throw new HundredfoldMcpToolError(`${name} must be a non-empty string when provided`);
  return value.trim();
}

/** `at` as the tool takes it: absent, an ISO string, or null (cancel). */
function readAt(args: Record<string, unknown>): string | null | undefined {
  if (args.at === undefined) return undefined;
  if (args.at === null) return null;
  if (typeof args.at !== "string" || !args.at.trim()) throw new HundredfoldMcpToolError("at must be an ISO 8601 timestamp with a time zone, or null to cancel a scheduled send");
  return args.at.trim();
}

/** Whether the call is about a scheduled send at all, so the plain send path stays exactly as it was. */
export function isScheduledSendCall(args: Record<string, unknown>): boolean {
  return args.at !== undefined || args.scheduledId !== undefined;
}

function refuseImmediateOptions(args: Record<string, unknown>): void {
  const named = ["supersedes", "interrupt", "idempotencyKey"].filter((name) => args[name] !== undefined);
  if (named.length > 0) {
    throw new HundredfoldMcpToolError(`${named.join(", ")} apply to a message sent now, not a scheduled one: drop ${named.length > 1 ? "them" : "it"}, or send without at.`);
  }
}

async function cancelScheduled(ctx: HundredfoldMcpContext, scheduledId: string, sessionId: string) {
  const { status, body } = await gatewayRequest(ctx, "DELETE", scheduledPath(scheduledId));
  if (status >= 400) throw refusal("cancelling the scheduled send", status, body);
  const dismissed = Boolean(body && typeof body === "object" && (body as { dismissed?: unknown }).dismissed);
  return {
    status: dismissed ? "dismissed" : "cancelled",
    scheduledId,
    sessionId,
    hint: dismissed ? "Dismissed: that send had failed and is cleared." : "Cancelled: it will not be sent.",
  };
}

async function editScheduled(ctx: HundredfoldMcpContext, args: Record<string, unknown>, scheduledId: string, sessionId: string) {
  const message = optionalText(args, "message");
  const at = readAt(args);
  if (message === undefined && !at) throw new HundredfoldMcpToolError("scheduledId with nothing to change: pass message and/or at (ISO), or at:null to cancel");
  const { status, body } = await gatewayRequest(ctx, "PATCH", scheduledPath(scheduledId), {
    ...(message === undefined ? {} : { message }),
    ...(at ? { sendAt: at } : {}),
  });
  if (status >= 400) throw refusal("editing the scheduled send", status, body);
  const row = rowOf(body);
  return { status: "updated", scheduledId, sessionId, at: row.sendAt, hint: DEFERRED_HINT };
}

async function createScheduled(ctx: HundredfoldMcpContext, args: Record<string, unknown>, sessionId: string, at: string) {
  const message = optionalText(args, "message");
  if (!message) throw new HundredfoldMcpToolError("message is required and must be a non-empty string");
  const { status, body } = await gatewayRequest(ctx, "POST", `${sessionPath(sessionId)}/scheduled-messages`, { message, sendAt: at });
  if (status >= 400) throw refusal(`scheduling a message to session "${sessionId}"`, status, body);
  const row = rowOf(body);
  return { status: "scheduled", scheduledId: row.id, sessionId, at: row.sendAt, hint: DEFERRED_HINT };
}

/**
 * Handle `send_to_session` with `at` or `scheduledId`: schedule, edit, or
 * cancel. The caller has checked identity and that the target is not itself.
 */
export async function scheduledSend(ctx: HundredfoldMcpContext, args: Record<string, unknown>, sessionId: string) {
  refuseImmediateOptions(args);
  const scheduledId = optionalText(args, "scheduledId");
  const at = readAt(args);
  if (scheduledId) return at === null ? cancelScheduled(ctx, scheduledId, sessionId) : editScheduled(ctx, args, scheduledId, sessionId);
  if (at === null) throw new HundredfoldMcpToolError("at:null cancels a scheduled send: pass its scheduledId as well");
  return createScheduled(ctx, args, sessionId, at!);
}

/**
 * The caller's own pending sends to a session, for `read_session`. Empty when
 * there are none, and also when the list cannot be read: it is a convenience on
 * a read, never a reason to fail it.
 */
export async function pendingScheduledSends(ctx: HundredfoldMcpContext, sessionId: string): Promise<Array<{ id?: string; at?: string; message: string }>> {
  if (!ctx.callerSessionId || ctx.callerSessionId === sessionId) return [];
  try {
    const { status, body } = await gatewayRequest(ctx, "GET", `${sessionPath(sessionId)}/scheduled-messages`);
    const rows = status < 400 && body && typeof body === "object" ? (body as { scheduledMessages?: ScheduledRow[] }).scheduledMessages : undefined;
    return (Array.isArray(rows) ? rows : [])
      .filter((row) => row.status === "pending")
      .map((row) => ({ id: row.id, at: row.sendAt, message: (row.message ?? "").slice(0, PREVIEW_CHARS) }));
  } catch {
    return [];
  }
}
