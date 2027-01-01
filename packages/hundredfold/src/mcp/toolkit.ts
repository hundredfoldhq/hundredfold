import {
  ACTIVITY_OPERATION_HEADER,
  ACTIVITY_TOOL_HEADER,
  CALLER_SESSION_CAPABILITY_HEADER,
  CALLER_SESSION_HEADER,
  TOOL_CALL_HEADER,
  TOOL_CALL_HEADER_VALUE,
  UNIDENTIFIED_TOOL_CALL_ERROR,
} from "./identity.js";
import { PRIVATE_NOTICE_HEADER } from "../calendar/privacy/notice.js";
import type { z } from "zod";

/**
 * Shared plumbing for hundredfold MCP tools (GRS-015): the tool/context contracts and the
 * thin gateway HTTP client every tool group builds on. Extracted from `server.ts`
 * so tool groups (`work-item-tools.ts`, `org-tools.ts`, …) and the protocol server
 * can share them without an import cycle. `server.ts` re-exports everything
 * here, so existing importers are unaffected.
 *
 * The KISS guardrail stands: tools are deterministic HTTP wrappers over gateway
 * routes — no state, no scheduler, no LLM inside the tool server
 * (`reports/research/GRS-012d-0-typed-mcp-catalog.md` admission rule 1).
 */

/** Runtime context handed to every tool: how to reach the gateway. */
export interface HundredfoldMcpContext {
  /** Base URL of the local gateway, e.g. `http://127.0.0.1:7777`. */
  gatewayUrl: string;
  /** Bearer token for privileged gateway endpoints. Undefined when the gateway
   *  runs with auth disabled (sandbox/QA). Read from inherited env, never argv. */
  token?: string;
  /** The calling session's id (GRS-017a identity seam — from the HUNDREDFOLD_SESSION_ID
   *  env the gateway stamps on the per-session server spec). */
  callerSessionId?: string;
  /** Per-session capability minted by the gateway and stamped into the built-in
   *  hundredfold server env. Scoped write routes verify this value against
   *  callerSessionId before treating a tool-marked call as that session. */
  sessionCapability?: string;
  /** One immutable operation identity minted by handleMcpRequest for this
   * tools/call and forwarded only with a fully bound Session capability. */
  activityOperation?: { id: string; toolName: string };
  /** Injectable fetch for tests; defaults to the global `fetch`. */
  fetchFn?: typeof fetch;
  /** Per-request budget in ms (default {@link GATEWAY_TIMEOUT_MS}); tests shrink it. */
  timeoutMs?: number;
  /** False when the caller has no host of its own to read files on (the remote
   *  connector): results then omit this-host paths and URLs. */
  hostLocations?: boolean;
  /** Collects the private-board notices of the gateway answers one tools/call reads (private-notice.ts). */
  privateNotices?: Set<string>;
}

/**
 * Default per-request budget (Codex GRS-015 finding 3 — a wedged gateway must
 * never hang a tool call forever). 30s, argued: the slowest tool-backed route is
 * POST …/run, which drives a full advancement pass INCLUDING a real engine-session
 * spawn — seconds on a loaded machine, never minutes — so 30s clears every honest
 * request with wide margin while still bounding a stalled socket within one
 * conversational beat. Everything else on the belt is a file-backed read/write
 * that answers in milliseconds.
 */
export const GATEWAY_TIMEOUT_MS = 30_000;

/** A Hundredfold MCP tool. `handler` throws `HundredfoldMcpToolError` (or any Error) on failure;
 *  the dispatcher converts that into an MCP `isError` tool result. */
export interface HundredfoldMcpTool {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    $defs?: Record<string, unknown>;
    additionalProperties?: boolean;
    [key: string]: unknown;
  };
  runtimeSchema?: z.ZodType;
  handler: (args: Record<string, unknown>, ctx: HundredfoldMcpContext) => Promise<unknown>;
}

/** A tool-level failure surfaced to the engine as an MCP error result (not a
 *  protocol error) so the model can read and react to it. */
export class HundredfoldMcpToolError extends Error {}

export function assertBoundCaller(ctx: HundredfoldMcpContext): asserts ctx is HundredfoldMcpContext & { callerSessionId: string; sessionCapability: string } {
  if (!ctx.callerSessionId || !ctx.sessionCapability) throw new HundredfoldMcpToolError(UNIDENTIFIED_TOOL_CALL_ERROR);
}

/** Keep the private-board notice an answer came with: its own key, or for a list, its header (private-notice.ts). */
function noteNotice(ctx: HundredfoldMcpContext, body: unknown, header: string | null | undefined): void {
  const notice = header ? decodeURIComponent(header) : (body as { privateNotice?: unknown } | null)?.privateNotice;
  if (typeof notice === "string") ctx.privateNotices?.add(notice);
}

/**
 * Send one gateway request and parse the JSON response (non-JSON bodies come back
 * as raw text). Never throws on HTTP status — callers decide what each status
 * means for their tool (a 400's structured validation errors are DATA the agent
 * self-corrects from, not an exception to swallow).
 *
 * TRANSPORT failures, however, are wrapped here (Codex GRS-015 findings 2+3):
 *   - the whole request INCLUDING the response body is raced against a timeout
 *     (Promise.race + AbortController — the race bounds even a fetch stub/impl
 *     that ignores the signal; the abort lets real implementations clean up);
 *   - a fetch rejection (ECONNREFUSED, socket reset mid-upload, DNS) is rethrown
 *     as a structured HundredfoldMcpToolError carrying method/route/gateway context and
 *     the socket's code from `cause` — a bare "fetch failed" never reaches the
 *     agent, and a refused connect stays distinguishable from a reset after the
 *     request went out (which a non-idempotent caller must not blindly retry).
 */
export async function gatewayRequest(
  ctx: HundredfoldMcpContext,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  pathAndQuery: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const base = ctx.gatewayUrl.replace(/\/+$/, "");
  const url = `${base}${pathAndQuery}`;
  const headers: Record<string, string> = { accept: "application/json" };
  if (ctx.token) headers.authorization = `Bearer ${ctx.token}`;
  // Tool-origin marker + bound identity (GRS-017/018/021c). The marker rides on
  // EVERY tool request — with it, the gateway can tell "tool call that LOST its
  // identity/capability" (fail closed on scoped writes) from a genuine
  // operator/UI request (no marker, unrestricted). See mcp/identity.ts.
  headers[TOOL_CALL_HEADER] = TOOL_CALL_HEADER_VALUE;
  if (ctx.callerSessionId) headers[CALLER_SESSION_HEADER] = ctx.callerSessionId;
  if (ctx.sessionCapability) headers[CALLER_SESSION_CAPABILITY_HEADER] = ctx.sessionCapability;
  if (ctx.callerSessionId && ctx.sessionCapability && ctx.activityOperation) {
    headers[ACTIVITY_OPERATION_HEADER] = ctx.activityOperation.id;
    headers[ACTIVITY_TOOL_HEADER] = ctx.activityOperation.toolName;
  }
  const ac = new AbortController();
  const init: RequestInit = { method, headers, signal: ac.signal };
  if (body instanceof FormData) {
    // Multipart upload: fetch writes the content-type WITH its boundary.
    init.body = body;
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const doFetch = ctx.fetchFn ?? fetch;
  const timeoutMs = ctx.timeoutMs ?? GATEWAY_TIMEOUT_MS;

  const attempt = (async () => {
    const res = await doFetch(url, init);
    return { status: res.status, text: await res.text(), header: res.headers?.get(PRIVATE_NOTICE_HEADER) };
  })();
  // The raced-out attempt may still settle later (e.g. the abort rejects it) —
  // swallow that so a timeout never becomes an unhandled rejection.
  attempt.catch(() => {});

  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      // A write that got no answer is not a write that failed: the gateway may be busy and still carry it out.
      const next = method === "GET"
        ? "Retry; if it persists, check the gateway process."
        : "It may still carry this request out: unless you know a repeat is safe, check the current state before retrying. If reads time out too, check the gateway process.";
      reject(new HundredfoldMcpToolError(`gateway ${method} ${pathAndQuery} timed out after ${timeoutMs}ms — the gateway at ${base} may be wedged or unhealthy. ${next}`));
    }, timeoutMs);
  });

  let result: { status: number; text: string; header?: string | null };
  try {
    result = await Promise.race([attempt, timeout]);
  } catch (e) {
    if (e instanceof HundredfoldMcpToolError) throw e; // the timeout above
    // fetch reports "fetch failed" and keeps the socket's code on `cause`; the
    // code is what tells a refused connect from a reset mid-upload.
    const code = e instanceof Error ? (e.cause as { code?: unknown } | undefined)?.code : undefined;
    const cause = e instanceof Error ? `${e.message}${typeof code === "string" ? ` (${code})` : ""}` : String(e);
    throw new HundredfoldMcpToolError(
      `gateway ${method} ${pathAndQuery} failed before a response: ${cause} — the connection to the gateway at ${base} was refused or dropped; check that it is running (and HUNDREDFOLD_GATEWAY_URL points at it), then retry.`,
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  let parsed: unknown = result.text;
  try {
    parsed = JSON.parse(result.text);
  } catch {
    /* non-JSON body: keep the raw text */
  }
  noteNotice(ctx, parsed, result.header);
  return { status: result.status, body: parsed };
}

/** GET a gateway path (already including any query string) and parse JSON. */
export async function gatewayGet(
  ctx: HundredfoldMcpContext,
  pathAndQuery: string,
): Promise<{ status: number; body: unknown }> {
  return gatewayRequest(ctx, "GET", pathAndQuery);
}
