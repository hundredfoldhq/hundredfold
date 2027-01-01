import { gatewayRequest, HundredfoldMcpToolError, type HundredfoldMcpTool } from "./toolkit.js";
import { SESSION_FALLBACK_MODES } from "../shared/session-fallback-config.js";
import { UNIDENTIFIED_TOOL_CALL_ERROR } from "./identity.js";

/**
 * GRS-017d — `delegate_task`, the delegation transaction (the design's §4
 * "company verb"). One tool call = tracked delegation: the gateway's
 * POST /api/delegations resolves or mints a durable WORK ITEM (the record of
 * intent), spawns the target session with the caller's brief, and links the two —
 * atomically, in-process, mint-before-spawn (the GRS-003b-2b contract). The
 * tool is a thin wrapper over that ONE route; composing mint→spawn→link as
 * three HTTP calls here would reopen exactly the partial-failure windows the
 * cron bridge spent a wave closing.
 *
 * Division of labor (stated here and in spawn_session, nowhere else):
 * delegate = company work, TRACKED (uses or mints the accountability record);
 * spawn = quick question to a colleague, untracked.
 *
 * Policy tier: live-write, agent-allowed (design §5.2) — spawning children is
 * already sanctioned unattended production behavior (COO delegations, cron),
 * and the added work-item mint is an additive insert into a table cron writes
 * unattended on live today. No status mutation, no deletion. The tool carries
 * the fail-closed identity rule of the other scoped session tools: a caller
 * with the tool marker but NO identity is refused locally AND at the route
 * (403) — delegation always acts on behalf of a session.
 *
 * `hundredfold_request_review` is deliberately ABSENT: until review has distinct
 * semantics (diff refs, verdict records) it would be a second name for this
 * same transaction — delegate with a reviewer-shaped brief instead.
 */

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

function optionalStringArray(args: Record<string, unknown>, name: string): string[] | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !entry.trim())) {
    throw new HundredfoldMcpToolError(`${name} must be an array of non-empty strings when provided`);
  }
  return value.map((entry) => (entry as string).trim());
}

function optionalBoolean(args: Record<string, unknown>, name: string): boolean | undefined {
  const value = args[name];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw new HundredfoldMcpToolError(`${name} must be a boolean when provided`);
  return value;
}

function asText(body: unknown, max = 2000): string {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** The route's response shape (201) / failure shape (>=400, may carry the
 *  preserved work item id on a post-mint spawn failure). */
interface DelegationResponse {
  workItemId?: string;
  sessionId?: string;
  employee?: string | null;
  engine?: string;
  model?: string | null;
  status?: string;
  title?: string;
  replayed?: boolean;
  /** Where the Todo stands, on a replay that started nothing. */
  todoStatus?: string;
  /** `false` when the delegator is detached from the delegate, as stored: the answer to what the delegator will hear, whatever it asked for. */
  notifyParent?: boolean;
  /** The delegate's session a `freshSession` delegation ended to start this one. */
  replacedSessionId?: string;
  /** The caller's own messages that were waiting for that session, and were dropped with it. */
  droppedSends?: Array<{ id: string; message: string }>;
  error?: string;
}

/** Non-2xx route response → a decision-shaped tool error. A post-mint spawn
 *  failure carries the preserved workItemId — surfaced so the agent knows the
 *  intent is durable, not lost. */
function delegationFailure(status: number, body: unknown): HundredfoldMcpToolError {
  const rec = (body && typeof body === "object" ? body : {}) as DelegationResponse;
  const detail = typeof rec.error === "string" ? rec.error : asText(body);
  if (status === 400) {
    return new HundredfoldMcpToolError(`delegation rejected (400): ${detail}`);
  }
  if (status === 403) {
    return new HundredfoldMcpToolError(`delegation refused (403): ${detail}`);
  }
  if (rec.workItemId) {
    return new HundredfoldMcpToolError(
      `delegation spawn failed (HTTP ${status}): ${detail}. Work item ${rec.workItemId} is preserved — the intent is durable, not lost. Report this to your parent/operator rather than re-delegating blindly; only a retry with the same idempotencyKey is replay-safe.`,
    );
  }
  return new HundredfoldMcpToolError(`delegation failed (HTTP ${status}): ${detail}`);
}

function startedNothing(d: DelegationResponse) {
  const todo = String(d.workItemId ?? "?");
  return {
    workItemId: d.workItemId,
    sessionId: null,
    employee: d.employee ?? null,
    ...(d.todoStatus ? { todoStatus: d.todoStatus } : {}),
    replayed: true,
    hint:
      `Nothing was started: Todo ${todo} was no longer waiting for this delegation to start it. No reply will come. `
      + `Next: get_work_item ${todo}; if it still needs this agent, delegate again with workItemId.`,
  };
}

export function buildDelegationTools(): HundredfoldMcpTool[] {
  const delegateTask: HundredfoldMcpTool = {
    name: "delegate_task",
    description:
      "Delegate TRACKED company work to an existing Todo (workItemId) or a new one. Use idempotencyKey for retries. END YOUR TURN; never poll. Choose agent by role/persona fit.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string" },
        employee: {
          type: "string",
          description:
            "Agent slug; choose by role/persona fit from list_employees/find_employees. Provide this or engine.",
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
        title: { type: "string" },
        workItemId: { type: "string" },
        intent: {
          type: "string",
          enum: ["execute", "review"],
          description: "review if this delegate reviews rather than executes; defaults from the Todo status.",
        },
        idempotencyKey: { type: "string" },
        freshSession: {
          type: "boolean",
          description: "Ends the agent's live session on workItemId; starts a new linked one.",
        },
        attachments: {
          type: "array",
          items: { type: "string" },
        },
        notifyParent: { type: "boolean" },
      },
      required: ["task"],
    },
    handler: async (args, ctx) => {
      // Fail closed on lost identity: a delegation always acts on behalf of a
      // session (the parent linkage + the accountability trail depend on it).
      if (!ctx.callerSessionId) throw new HundredfoldMcpToolError(UNIDENTIFIED_TOOL_CALL_ERROR);
      const task = requireString(args, "task");
      const body: Record<string, unknown> = { task };
      for (const key of ["employee", "engine", "model", "effortLevel", "fallbackMode", "title", "workItemId", "intent", "idempotencyKey"] as const) {
        const v = optionalString(args, key);
        if (v !== undefined) body[key] = v;
      }
      const freshSession = optionalBoolean(args, "freshSession");
      if (freshSession !== undefined) body.freshSession = freshSession;
      const attachments = optionalStringArray(args, "attachments");
      if (attachments !== undefined) body.attachments = attachments;
      const notifyParent = optionalBoolean(args, "notifyParent");
      if (notifyParent !== undefined) body.notifyParent = notifyParent;
      if (!body.employee && !body.engine) {
        throw new HundredfoldMcpToolError(
          "provide employee or engine — delegate to a named agent (list_employees / find_employees show the roster) or to a bare engine.",
        );
      }
      const { status, body: resp } = await gatewayRequest(ctx, "POST", "/api/delegations", body);
      if (status >= 400) throw delegationFailure(status, resp);
      const d = (resp ?? {}) as DelegationResponse;
      // What the caller will hear is what the gateway stored, not what this call asked for: a landing or a replay can find it detached already.
      const notListening = d.notifyParent === false;
      // A retry whose Todo was no longer waiting to be started has no session: there is no reply to wait for.
      if (d.replayed && !d.sessionId) return startedNothing(d);
      return {
        workItemId: d.workItemId,
        sessionId: d.sessionId,
        employee: d.employee ?? null,
        engine: d.engine,
        model: d.model ?? null,
        status: d.status,
        replayed: d.replayed === true,
        ...(notListening ? { notifyParent: false } : {}),
        ...(d.replacedSessionId ? { replacedSessionId: d.replacedSessionId } : {}),
        ...(d.droppedSends?.length ? { yourDroppedMessages: d.droppedSends } : {}),
        hint:
          `Work item ${String(d.workItemId ?? "?")} tracks this; session ${String(d.sessionId ?? "?")} is executing. ` +
          (d.droppedSends?.length ? `yourDroppedMessages were waiting for ${String(d.replacedSessionId)} and were never read: send what still matters to ${String(d.sessionId ?? "?")}, not to the replaced session. ` : "") +
          (notListening
            ? `You are not listening to it: nothing it does wakes you; read_session or ${String(d.workItemId ?? "its Todo")} when you want the result. `
              + `stop_session { sessionId: "${String(d.sessionId ?? "?")}", detach: false } re-attaches. END YOUR TURN; never poll.`
            : "END YOUR TURN; reply wakes you. Next: read_session; never poll."),
      };
    },
  };

  return [delegateTask];
}
