import { assertBoundCaller, gatewayRequest, HundredfoldMcpToolError, type HundredfoldMcpContext, type HundredfoldMcpTool } from "./toolkit.js";
import { SESSION_FALLBACK_MODES } from "../shared/session-fallback-config.js";
import type { BackgroundTaskWait } from "../shared/session-waits.js";
import { agentReadableContent } from "../shared/full-message.js";
import { isScheduledSendCall, pendingScheduledSends, scheduledSend } from "./scheduled-send.js";

/**
 * GRS-017a — the SESSIONS tool group of the `hundredfold` MCP server: agents spawn,
 * read, message, list, and stop sessions through typed tools instead of curl.
 * This is the operator's headline for the MCP company surface: agents
 * communicate via MCP, not raw HTTP.
 *
 * Contract (012d-0 admission rules, unchanged): every tool is a thin
 * DETERMINISTIC wrapper over ONE existing gateway session route; outputs are
 * decision-shaped (record fields + a `hint` naming the next step); structured
 * gateway errors pass through readable so the agent self-corrects.
 *
 * Domain-specific rules this module owns:
 *   - SESSION READING: `last` is a non-negative integer, where 0 requests the
 *     whole transcript. Message bodies are returned as stored, except
 *     that a notification reads as the full body it carries (its meta's
 *     `fullMessage`) under a one-line heading, not as the web UI's banner.
 *   - PROTOCOL TEACHING lives in exactly two places (schema-budget rule "one
 *     teaching description per domain"): the spawn tool's description/hint
 *     carries the end-turn-and-await-callback protocol; everything else stays
 *     one-line.
 *   - IDENTITY: ctx.callerSessionId (the HUNDREDFOLD_SESSION_ID env) rides every call
 *     as `x-hundredfold-caller-session` via the toolkit. The GATEWAY enforces the
 *     guards (no-self, hop budget, own-descendant stop) so curl is
 *     equally guarded; tools only pre-check what saves a pointless round trip.
 *   - FAIL CLOSED ON LOST IDENTITY (codex finding 2): spawn/send/stop always
 *     act on behalf of a session, so when this server has NO caller identity
 *     (an engine stripped HUNDREDFOLD_SESSION_ID) they refuse locally — and the
 *     routes refuse the marker-tagged request too — instead of falling through
 *     to the gateway's unrestricted operator paths. Reads stay available.
 *   - DELIBERATELY ABSENT: a delete tool. Deleting a session destroys the
 *     durable record (messages, links, evidence). That is the session-domain
 *     twin of gate-resolve: it needs HUMAN actor authority, which no
 *     environment gate or self-declared header can substitute (GRS-015
 *     lesson). Deletion stays on the HTTP route / web UI for the operator.
 */

/* ── Limits (design §1.2) ───────────────────────────────────────────────────── */

/** Default messages per read when `last` is omitted. */
export const READ_LAST_DEFAULT = 30;
/** Max sessions per list call. */
export const LIST_LIMIT_MAX = 50;
/** Default sessions per list call. */
export const LIST_LIMIT_DEFAULT = 20;

/* ── Small deterministic helpers ────────────────────────────────────────────── */

function requireString(args: Record<string, unknown>, name: string): string {
  const v = args[name];
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) throw new HundredfoldMcpToolError(`${name} is required and must be a non-empty string`);
  return s;
}

function optionalString(args: Record<string, unknown>, name: string): string | undefined {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || !v.trim()) throw new HundredfoldMcpToolError(`${name} must be a non-empty string when provided`);
  return v.trim();
}

/** Fail-closed identity gate for the scoped write tools (spawn/send/stop): a
 *  server with no caller identity refuses before any round trip. The route
 *  applies the same rule via the tool-origin marker, as the substrate backstop. */
function requireCallerIdentity(ctx: HundredfoldMcpContext): string {
  assertBoundCaller(ctx);
  return ctx.callerSessionId;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, n));
}

function readLast(value: unknown): number {
  if (value === undefined || value === null) return READ_LAST_DEFAULT;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new HundredfoldMcpToolError("last must be a non-negative integer (0 requests the whole transcript)");
  }
  return value;
}

function asText(body: unknown, max = 2000): string {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** Non-2xx gateway response → a decision-shaped tool error for this domain. */
function gatewayFailure(what: string, status: number, body: unknown): HundredfoldMcpToolError {
  const rec = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const detail = typeof rec.error === "string" ? rec.error : asText(body);
  if (status === 404) {
    return new HundredfoldMcpToolError(`${what} failed (404): session not found. Use list_sessions to discover valid session ids.`);
  }
  if (status === 429) {
    return new HundredfoldMcpToolError(`${what} refused (429): ${detail}`);
  }
  if (status === 403) {
    return new HundredfoldMcpToolError(`${what} refused (403): ${detail}`);
  }
  if (status === 400) {
    return new HundredfoldMcpToolError(`${what} rejected (400): ${detail}`);
  }
  return new HundredfoldMcpToolError(`${what} failed (HTTP ${status}): ${detail}`);
}

/** `notifyParent` as the tool takes it: a boolean or nothing. Only `false` changes anything; a non-boolean is refused here as the gateway refuses it. */
export function optionalNotifyParent(args: Record<string, unknown>): boolean | undefined {
  const value = args.notifyParent;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new HundredfoldMcpToolError("notifyParent must be a boolean when provided");
  return value;
}

/** A refused detach or re-attach: the gateway's own reason, which for a 409 names the Todos that block it and for a 404 says which session is not a child. */
function detachFailure(what: string, status: number, body: unknown): HundredfoldMcpToolError {
  const rec = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const detail = typeof rec.error === "string" ? rec.error : asText(body);
  return new HundredfoldMcpToolError(`${what} refused (${status}): ${detail}`);
}

const sessionPath = (id: string): string => `/api/sessions/${encodeURIComponent(id)}`;

/** The summary shape list/read expose — never message bodies in lists. */
interface SessionRecord {
  id?: string;
  title?: string | null;
  employee?: string | null;
  engine?: string;
  model?: string | null;
  status?: string;
  lastActivity?: string | null;
  lastError?: string | null;
  parentSessionId?: string | null;
  /** `false` when the caller is detached from the session, as stored. */
  notifyParent?: boolean;
  stopped?: boolean;
  messages?: Array<{ role?: string; content?: string; timestamp?: number; meta?: unknown; queued?: boolean }>;
}

function summarize(s: SessionRecord): Record<string, unknown> {
  return {
    id: s.id,
    title: s.title ?? null,
    employee: s.employee ?? null,
    engine: s.engine,
    status: s.status,
    lastActivity: s.lastActivity ?? null,
    parentSessionId: s.parentSessionId ?? null,
    ...(s.stopped === true ? { stopped: true } : {}),
  };
}

/** A command the session detached from its shell is no task of the engine's: nothing lists it and it outlives the
 *  engine's process, so whoever takes the worktree over has to look for it. */
const STOP_HOLDS =
  " and nothing starts it on its own. A command it detached itself (nohup, setsid) is not tracked and may still run: check before reusing its worktree.";
/** Claude Code takes a moment to end what it started, longer on a busy host. */
const STOP_ENDING_TASKS = " endingBackgroundTasks were told to end with its process: give them a few seconds.";
/** The one stop that spares the engine's process: the operator is typing a turn into its terminal. */
const STOP_LEFT_PROCESS =
  "Its engine process was left running, because the operator is typing a turn into its terminal; background work in it can still start a turn. Stop it again once that turn ends.";

/** The background tasks a stop reports, cut to what tells the caller which they are. */
function stoppedTasks(value: unknown): Array<{ id: string; kind?: string; what?: string }> {
  if (!Array.isArray(value)) return [];
  return (value as Array<Partial<BackgroundTaskWait>>).flatMap((task) => {
    if (typeof task?.id !== "string") return [];
    const what = task.command ?? task.description;
    return [{ id: task.id, ...(task.kind ? { kind: task.kind } : {}), ...(what ? { what: asText(what, 160) } : {}) }];
  });
}

/** Deterministic next-step hint from a session's status alone. */
function statusHint(s: SessionRecord): string {
  if (s.stopped === true) {
    return "Stopped on purpose: nothing wakes it; a message from anyone but its owner or the operator is refused as not delivered.";
  }
  switch (s.status) {
    case "running":
      return "Running: END YOUR TURN; reply wakes you. Next: read_session; never poll.";
    case "idle":
      return "Idle: latest reply shown. Next: send_to_session.";
    case "error":
      return s.lastError
        ? `Error: ${asText(s.lastError, 32)}. Next: send_to_session or report.`
        : "Error. Next: send_to_session or report.";
    case "waiting":
      return "Waiting on limit. Next: no action.";
    case "interrupted":
      return "Interrupted. Next: send_to_session.";
    default:
      return "Next: read_session or send_to_session.";
  }
}

interface SendReceipt {
  status?: string;
  queueItemId?: string;
  targetRunning?: boolean;
  queuedFromYou?: number;
  superseded?: string;
  /** Set when the send asked to interrupt: how that went (`interrupted`, `joined`, `joining`, `next-turn`, `already-read`, `waiting`, `over`, `held`, `refused`, `reading` or `unsupported`). */
  interrupt?: string;
}

/** A message that joins a turn has none of its own whose end would be reported. */
/** The watch's promise for a message that asked to interrupt (gateway/lateral-send-watch.ts). */
const TOLD_IF_UNREAD = "If it is still unread after 5 minutes, you are told.";

const NO_NOTICE = "Nothing comes back to you by itself when that turn ends, unless you asked for it: ask for a reply if you need one.";

/** Why a message that asked to interrupt has not been read yet, undefined when it did not ask or has been. */
function interruptRefusal(interrupt: string | undefined): string | undefined {
  switch (interrupt) {
    case "waiting":
      return "Queued: a tool call is still running, so the interrupt waits for it to end and then cuts the turn (a call is never cut mid-way). " + TOLD_IF_UNREAD;
    case "joining":
      return `Queued for the target's running turn: it reads this as soon as the tool call it is on ends, and then carries on. It can no longer be replaced. ${TOLD_IF_UNREAD} ${NO_NOTICE}`;
    case "next-turn":
      return `Queued: the target's turn ended before this reached it; it reads this next. ${NO_NOTICE}`;
    case "unsupported":
      return "Queued, not read yet: this target's turn cannot take a message between tool calls (only opencode server-mode and Claude Code sessions can, and not a Claude-native command); it reads this when its turn ends.";
    case "over":
      return "Queued: the target's turn ended before it could be cut; it reads this next.";
    case "held":
      return "Queued, not interrupted: the target is compacting or its queue is paused, or its turn had just ended; it reads this next.";
    case "refused":
      return "Queued, not read yet: the operator started the target's current turn, or that turn cannot take a message now, and only the session it reports to may cut it short; it reads this when its turn ends. " + TOLD_IF_UNREAD;
    case "reading":
      return "Queued: the target is reading this message in its current turn already.";
    default:
      return undefined;
  }
}

const JOINED = `the target's running turn took it in between tool calls, and carries on. That turn still answers whoever asked for it. ${NO_NOTICE}`;

/** What to do next, given where the message landed. A busy target reads it only when its turn ends, unless the send asked to interrupt. */
function sendHint(sent: SendReceipt): string {
  const next = "Next: END YOUR TURN for reply or read_session.";
  if (sent.status === "duplicate") {
    const replaced = sent.superseded === "withdrawn" ? " The message it replaces was withdrawn unread." : "";
    if (sent.interrupt === "interrupted") return `Not queued again: an identical message of yours (same idempotencyKey or text) is already queued, and the target's turn was cut short so it reads that next.${replaced} ${next}`;
    if (sent.interrupt === "joined") return `Not sent again: an identical message of yours was on its way: ${JOINED}${replaced} ${next}`;
    if (sent.interrupt === "already-read") return `Not sent again: the target has already read an identical message of yours.${replaced} ${next}`;
    const refused = interruptRefusal(sent.interrupt);
    return `Not queued again: an identical message of yours (same idempotencyKey or text) is already queued or was just read.${replaced}${refused ? ` Interrupt: ${refused.replace(/^Queued(, not interrupted)?: /, "")}` : ""} ${next}`;
  }
  if (sent.interrupt === "interrupted") {
    return `Delivered: the target's turn was cut short between tool calls, and it reads this (after any message of yours queued before it) as its next turn. Nothing it had already done is lost. ${next}`;
  }
  if (sent.interrupt === "joined") return `Read: ${JOINED} ${next}`;
  const refused = interruptRefusal(sent.interrupt);
  if (refused) return `${refused} ${next}`;
  if (sent.superseded === "too-late") return `Queued, but the message it replaces had already left the queue (read by the target, or cancelled). ${next}`;
  if (sent.superseded === "withdrawn") return `Queued; the message it replaces was withdrawn unread. ${next}`;
  if (!sent.targetRunning) return `Queued. ${next}`;
  const more = (sent.queuedFromYou ?? 0) > 1 ? ` ${sent.queuedFromYou} of yours are queued: it reads them in order.` : "";
  return `Queued: target is mid-turn and reads this when it ends.${more} To replace a queued message, send again with supersedes=queueId (to retract one, replace it with a short retraction). ${next}`;
}

/* ── The tool group ─────────────────────────────────────────────────────────── */

interface DetachReceipt {
  detached?: Array<{ childSessionId?: string; alreadyDetached?: boolean }>;
  withdrawnQueueItems?: number;
}

interface ReattachReceipt {
  childSessionId?: string;
  reattached?: boolean;
  child?: unknown;
  suppressedWhileDetached?: number;
  children?: ReattachReceipt[];
}

/** `stop_session { detach: true }`: the caller stops hearing from one child, or from every child when it names its own id. Nothing is stopped. */
async function detachChildren(ctx: HundredfoldMcpContext, callerId: string, sessionId: string): Promise<Record<string, unknown>> {
  const { status, body } = await gatewayRequest(ctx, "POST", `${sessionPath(callerId)}/detach`, { childSessionId: sessionId });
  if (status >= 400) throw detachFailure(`detaching from session "${sessionId}"`, status, body);
  const done = (body ?? {}) as DetachReceipt;
  const detached = (done.detached ?? []).map((entry) => entry.childSessionId).filter((id): id is string => typeof id === "string");
  const all = sessionId === callerId;
  const none = all && detached.length === 0 ? " You have no children to detach from." : "";
  const [who, theirs, one] = all ? ["Your children keep", "Their", "one sends"] : ["It keeps", "Its", "it sends"];
  return {
    action: "detached",
    detached,
    hint: `${who} running; nothing was stopped. ${theirs} automatic updates no longer wake you, but a message ${one} you on purpose still arrives.${none} `
      + "stop_session with detach: false re-attaches; nothing missed is replayed.",
  };
}

/** `stop_session { detach: false }`: the caller hears from one child again, or from every child it detached from when it names its own id. */
async function reattachChildren(ctx: HundredfoldMcpContext, callerId: string, sessionId: string): Promise<Record<string, unknown>> {
  const { status, body } = await gatewayRequest(ctx, "POST", `${sessionPath(callerId)}/reattach`, { childSessionId: sessionId });
  if (status >= 400) throw detachFailure(`re-attaching to session "${sessionId}"`, status, body);
  const done = (body ?? {}) as ReattachReceipt;
  const action = done.reattached === true ? "reattached" : "already-attached";
  const dropped = done.children ? done.children.reduce((sum, child) => sum + (child.suppressedWhileDetached ?? 0), 0) : done.suppressedWhileDetached ?? 0;
  return {
    action,
    ...(done.children ? { children: done.children } : { child: done.child ?? null }),
    hint: action === "already-attached"
      ? "It was not detached; nothing changed. Next: read_session."
      : `${done.children ? "Their" : "Its"} next report wakes you again. Nothing ${done.children ? "they" : "it"} did while detached is replayed${dropped > 0 ? ` (${dropped} update${dropped === 1 ? "" : "s"} dropped)` : ""}. Next: read_session.`,
  };
}

export function buildSessionTools(): HundredfoldMcpTool[] {
  const spawnSession: HundredfoldMcpTool = {
    name: "spawn_session",
    description:
      "Spawn quick untracked session. For tracked company work use delegate_task. END YOUR TURN; never poll.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string" },
        employee: {
          type: "string",
          description:
            "Agent slug; choose by role/persona fit from list_employees/find_employees. Omit for a plain session.",
        },
        engine: { type: "string" },
        model: { type: "string" },
        effortLevel: { type: "string" },
        fallbackMode: {
          type: "string",
          enum: [...SESSION_FALLBACK_MODES],
          description:
            "Usage-limit behaviour: fallback, fallback-children (its children inherit), or auto-resume (never switch model). Default: fallback-children if this session has it, else auto-resume.",
        },
        notifyParent: { type: "boolean" },
      },
      required: ["prompt"],
    },
    handler: async (args, ctx) => {
      requireCallerIdentity(ctx);
      const prompt = requireString(args, "prompt");
      const body: Record<string, unknown> = { prompt };
      for (const key of ["employee", "engine", "model", "effortLevel", "fallbackMode"] as const) {
        const v = optionalString(args, key);
        if (v !== undefined) body[key] = v;
      }
      const notifyParent = optionalNotifyParent(args);
      if (notifyParent !== undefined) body.notifyParent = notifyParent;
      const { status, body: resp } = await gatewayRequest(ctx, "POST", "/api/sessions", body);
      if (status >= 400) throw gatewayFailure("spawning the session", status, resp);
      const s = (resp ?? {}) as SessionRecord;
      return {
        sessionId: s.id,
        employee: s.employee ?? null,
        engine: s.engine,
        model: s.model ?? null,
        status: s.status,
        ...(s.notifyParent === false ? { notifyParent: false } : {}),
        hint: s.notifyParent === false
          ? "Session linked to you as a child. It will not wake you; read_session when you want the result. END YOUR TURN; never poll."
          : "Session linked to you as a child. END YOUR TURN; reply wakes you. Next: read_session; never poll.",
      };
    },
  };

  const sendToSession: HundredfoldMcpTool = {
    name: "send_to_session",
    description: "Message another session. at (ISO) sends later; scheduledId edits that send, at:null cancels.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        message: { type: "string" },
        supersedes: { type: "string" },
        interrupt: { type: "boolean" },
        idempotencyKey: { type: "string" },
        at: { type: ["string", "null"] },
        scheduledId: { type: "string" },
      },
      required: ["sessionId"],
    },
    handler: async (args, ctx) => {
      const callerId = requireCallerIdentity(ctx);
      const sessionId = requireString(args, "sessionId");
      if (callerId === sessionId) {
        // Same refusal the gateway gives; checked here to save the round trip.
        throw new HundredfoldMcpToolError("cannot message your own session — write your conclusion in your reply instead.");
      }
      if (isScheduledSendCall(args)) return scheduledSend(ctx, args, sessionId);
      const message = requireString(args, "message");
      const supersedes = optionalString(args, "supersedes");
      const interrupt = args.interrupt === true;
      const idempotencyKey = optionalString(args, "idempotencyKey");
      let reply: { status: number; body: unknown };
      try {
        reply = await gatewayRequest(ctx, "POST", `${sessionPath(sessionId)}/message`, { message, ...(supersedes ? { supersedes } : {}), ...(interrupt ? { interrupt } : {}), ...(idempotencyKey ? { idempotencyKey } : {}) });
      } catch (e) {
        // The gateway queues the message before it answers, so a request that
        // timed out or dropped may already have landed: say so, and how to retry safely.
        if (e instanceof HundredfoldMcpToolError) {
          const retry = idempotencyKey
            ? `Retry with the same idempotencyKey ("${idempotencyKey}"): a repeat of one key lands once.`
            : "read_session to check before resending; an identical resend is not queued twice while the first is still queued, a re-worded one is. Pass an idempotencyKey (any unique string, reused on each retry) to make a retry safe.";
          throw new HundredfoldMcpToolError(`${e.message} The message may already be queued on "${sessionId}" (the gateway queues it before it answers). ${retry}`);
        }
        throw e;
      }
      const { status, body } = reply;
      if (status >= 400) throw gatewayFailure(`messaging session "${sessionId}"`, status, body);
      const sent = (body ?? {}) as SendReceipt;
      return {
        status: sent.interrupt === "interrupted" ? "delivered (interrupted turn)" : sent.interrupt === "joined" ? "read (running turn)" : sent.status === "duplicate" ? "duplicate" : "queued",
        sessionId,
        ...(sent.queueItemId ? { queueId: sent.queueItemId } : {}),
        ...(sent.targetRunning !== undefined ? { targetRunning: sent.targetRunning } : {}),
        ...(sent.queuedFromYou !== undefined ? { queuedFromYou: sent.queuedFromYou } : {}),
        ...(sent.superseded ? { superseded: sent.superseded } : {}),
        ...(sent.interrupt ? { interrupt: sent.interrupt } : {}),
        hint: sendHint(sent),
      };
    },
  };

  const readSession: HundredfoldMcpTool = {
    name: "read_session",
    description: "Read a session status and messages.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        last: {
          type: "number",
          description: `Recent messages; 0=all (default ${READ_LAST_DEFAULT}).`,
        },
      },
      required: ["sessionId"],
    },
    handler: async (args, ctx) => {
      requireCallerIdentity(ctx);
      const sessionId = requireString(args, "sessionId");
      const last = readLast(args.last);
      const { status, body } = await gatewayRequest(ctx, "GET", `${sessionPath(sessionId)}?last=${last}&thinking=0`);
      if (status >= 400) throw gatewayFailure(`reading session "${sessionId}"`, status, body);
      const s = (body ?? {}) as SessionRecord;
      // A notification's `content` is the web UI's short banner; the agent reads the body it carries.
      // `queued`: accepted but not yet given to the session, which is still in an earlier turn.
      const messages = (Array.isArray(s.messages) ? s.messages : []).map((m) => ({
        role: m.role,
        content: agentReadableContent(m),
        timestamp: m.timestamp,
        ...(m.queued === true ? { queued: true } : {}),
      }));
      const scheduled = await pendingScheduledSends(ctx, sessionId);
      return {
        ...summarize(s),
        model: s.model ?? null,
        lastError: s.lastError ?? null,
        messages,
        ...(scheduled.length > 0 ? { scheduled } : {}),
        hint: statusHint(s),
      };
    },
  };

  const listSessions: HundredfoldMcpTool = {
    name: "list_sessions",
    description: "List session summaries by scope.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["children", "employee", "recent", "pinned"], description: "Default children." },
        employee: { type: "string" },
        limit: { type: "number" },
      },
    },
    handler: async (args, ctx) => {
      requireCallerIdentity(ctx);
      const scope = optionalString(args, "scope") ?? "children";
      const limit = clampInt(args.limit, LIST_LIMIT_DEFAULT, 1, LIST_LIMIT_MAX);
      let sessions: SessionRecord[];
      if (scope === "children") {
        if (!ctx.callerSessionId) {
          throw new HundredfoldMcpToolError(
            "scope 'children' needs a caller identity, and this server has none (not launched by a Hundredfold session). Use scope 'recent' or 'employee'.",
          );
        }
        const { status, body } = await gatewayRequest(ctx, "GET", `${sessionPath(ctx.callerSessionId)}/children`);
        if (status >= 400) throw gatewayFailure("listing child sessions", status, body);
        sessions = (Array.isArray(body) ? body : []) as SessionRecord[];
      } else if (scope === "employee") {
        const employee = optionalString(args, "employee");
        if (!employee) throw new HundredfoldMcpToolError("employee is required when scope is 'employee'");
        const { status, body } = await gatewayRequest(
          ctx,
          "GET",
          `/api/sessions?group=${encodeURIComponent(employee)}&limit=${limit}`,
        );
        if (status >= 400) throw gatewayFailure(`listing sessions of "${employee}"`, status, body);
        sessions = (Array.isArray(body) ? body : []) as SessionRecord[];
      } else if (scope === "recent") {
        const { status, body } = await gatewayRequest(ctx, "GET", "/api/sessions");
        if (status >= 400) throw gatewayFailure("listing recent sessions", status, body);
        const rec = (body ?? {}) as { sessions?: SessionRecord[] };
        sessions = Array.isArray(rec.sessions) ? rec.sessions : [];
      } else if (scope === "pinned") {
        const { status, body } = await gatewayRequest(ctx, "GET", "/api/sessions?pinned=1");
        if (status >= 400) throw gatewayFailure("listing pinned sessions", status, body);
        sessions = (Array.isArray(body) ? body : []) as SessionRecord[];
      } else {
        throw new HundredfoldMcpToolError(`unknown scope "${scope}" — use children, employee, recent, or pinned`);
      }
      return {
        scope,
        sessions: sessions.slice(0, limit).map(summarize),
        hint: "Next: read_session or send_to_session.",
      };
    },
  };

  const stopSession: HundredfoldMcpTool = {
    name: "stop_session",
    description: "Stop a running descendant session. With detach set it stops nothing: true stops its reports waking you (your own id: all children), false re-attaches.",
    inputSchema: {
      type: "object",
      properties: { sessionId: { type: "string" }, detach: { type: "boolean" } },
      required: ["sessionId"],
    },
    handler: async (args, ctx) => {
      const callerId = requireCallerIdentity(ctx);
      const sessionId = requireString(args, "sessionId");
      if (args.detach !== undefined && args.detach !== null) {
        if (typeof args.detach !== "boolean") throw new HundredfoldMcpToolError("detach must be a boolean when provided");
        return args.detach ? detachChildren(ctx, callerId, sessionId) : reattachChildren(ctx, callerId, sessionId);
      }
      const { status, body } = await gatewayRequest(ctx, "POST", `${sessionPath(sessionId)}/stop`, {});
      if (status >= 400) throw gatewayFailure(`stopping session "${sessionId}"`, status, body);
      // GRS-017f: report an ACTION RESULT, not a session-state field. Stop is
      // recoverable-by-design (the record + messages survive, a follow-up
      // resumes it), so the session's persistent status is `idle` — read_session
      // correctly shows `idle`. A `status: "stopped"` return masqueraded
      // as that state field and contradicted read; `action: "stopped"` reads as
      // "the stop succeeded" without inventing a fake persistent 'stopped' state.
      const stopped = body as Record<"cancelledMessages" | "droppedSends" | "noop" | "wasRunning" | "endingBackgroundTasks" | "runningBackgroundTasks" | "processLeftRunning", unknown>;
      const ending = stoppedTasks(stopped.endingBackgroundTasks);
      const running = stoppedTasks(stopped.runningBackgroundTasks);
      const left = stopped.processLeftRunning === true;
      const tasks = {
        ...(ending.length > 0 ? { endingBackgroundTasks: ending } : {}),
        ...(running.length > 0 ? { runningBackgroundTasks: running } : {}),
      };
      const dropped = stopped.cancelledMessages;
      if (stopped.noop === true) {
        return { action: "already-stopped", sessionId, ...tasks, hint: `It was already stopped; nothing changed. ${left ? STOP_LEFT_PROCESS : "Next: read_session."}` };
      }
      const turn = stopped.wasRunning === false ? "It was not running; it is now held stopped" : "Its turn was cut short";
      const outcome = left ? `. ${STOP_LEFT_PROCESS}` : `${STOP_HOLDS}${ending.length > 0 ? STOP_ENDING_TASKS : ""}`;
      const yours = Array.isArray(stopped.droppedSends) && stopped.droppedSends.length > 0 ? stopped.droppedSends : undefined;
      return {
        action: "stopped",
        sessionId,
        ...(typeof dropped === "number" && dropped > 0 ? { droppedMessages: dropped } : {}),
        ...(yours ? { yourDroppedMessages: yours } : {}),
        ...tasks,
        hint: `${turn}. Queued messages were dropped${yours ? " (yours are in yourDroppedMessages: they were never read)" : ""}${outcome} Recoverable: its owner or the operator starts it by messaging it. Next: read_session.`,
      };
    },
  };

  // Self-compaction: always the caller's own session, so there is no session
  // argument (engine, profile and model name where the session resumes). The gateway queues the compaction and the resume turn behind the
  // turn making this call, which is why the call must be followed by ending the
  // turn — nothing is compacted while it is in flight.
  const compactSession: HundredfoldMcpTool = {
    name: "compact_session",
    description: "Compact your own session's context (never from a Task sub-agent); resume from this handoff, optionally on another engine/profile/model. End your turn after.",
    inputSchema: {
      type: "object",
      properties: {
        goal: { type: "string" },
        done: { type: "string" },
        next: { type: "string" },
        context: { type: "string" },
        waitingOn: { type: "string" },
        engine: { type: "string" },
        profile: { type: "string" },
        model: { type: "string" },
      },
      required: ["goal", "done", "next"],
    },
    handler: async (args, ctx) => {
      requireCallerIdentity(ctx);
      const { status, body } = await gatewayRequest(ctx, "POST", "/api/compactions", {
        goal: args.goal,
        done: args.done,
        next: args.next,
        ...(args.context === undefined ? {} : { context: args.context }),
        ...(args.waitingOn === undefined ? {} : { waitingOn: args.waitingOn }),
        ...(args.engine === undefined ? {} : { engine: args.engine }),
        ...(args.profile === undefined ? {} : { profile: args.profile }),
        ...(args.model === undefined ? {} : { model: args.model }),
      });
      if (status >= 400) throw gatewayFailure("compacting this session", status, body);
      return {
        status: "scheduled",
        hint: "END YOUR TURN NOW, no more tool calls. Compaction runs after it; your handoff then resumes you.",
      };
    },
  };

  return [spawnSession, sendToSession, readSession, listSessions, stopSession, compactSession];
}
