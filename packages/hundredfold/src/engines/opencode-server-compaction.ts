import http from "node:http";
import type { EngineResult, EngineRunOpts } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { basicAuthHeader, type OpencodeServer } from "./opencode-server.js";
import { agentFromCliFlags, promptModel } from "./opencode-server-turn.js";
import { contextTokensFromStep, recordedCostField, usageOfStepTokens, type StepTokens } from "./opencode-protocol.js";
import { usageField } from "../shared/turn-usage.js";
import { metadataTag } from "./opencode-metadata-tag.js";

/**
 * A `/compact` turn on an opencode server: opencode's own compaction
 * (`POST /session/:id/summarize`), not a prompt. What the TUI's compact
 * command calls. Verified on 1.18.32:
 *
 *  - it answers `true` only once the summary is written (a couple of seconds on
 *    a short session), so the turn is simply that request;
 *  - it stores a user message with a `compaction` part and an assistant
 *    message with `summary: true` and `mode: "compaction"` answering it, and
 *    the next prompt sees the summary in place of everything before it;
 *  - with `auto: false` it does not carry on by itself afterwards. Hundredfold's
 *    self-compaction queues its own resume turn, which must be the next thing
 *    the model reads.
 *
 * One more step is Hundredfold's. An opencode session receives Hundredfold's system prompt
 * (persona, operating manual, session context) as text at the top of its FIRST
 * user message — not as a system prompt — so compaction summarizes it away
 * with everything else. Straight after the summary the turn re-seeds it as a
 * synthetic user message posted with `noReply` (stored, not answered, hidden
 * from the TUI). Its Hundredfold metadata marks it as Hundredfold's own, so a later turn's
 * cancelled-request walk steps over it instead of reporting it as a request
 * the operator abandoned.
 *
 * The same re-seed follows a compaction opencode runs on its own when a turn
 * crosses the model's context budget (the turn's event stream reports
 * `session.compacted`): the turn posts it once it has settled, through
 * {@link reseedSystemPrompt}. On 2.x the re-seed is noted on the session for the
 * next prompt instead (opencode-v2-turn.ts).
 *
 * The prompt's text after `/compact` is not used: summarize takes no
 * instructions. Hundredfold's self-compaction delivers the handoff as its own turn.
 */

/** Metadata on the re-seeded system prompt (see the header). */
export const HUNDREDFOLD_RESEED_METADATA = metadataTag("context-reseed");

/** Summarizing a long session is one model call over all of it. */
export const COMPACTION_TIMEOUT_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** Putting the system prompt back is one small request after a summary that took far longer, so it is worth a few tries. */
const RESEED_ATTEMPTS = 3;
const RESEED_RETRY_DELAY_MS = 500;

export const RESEED_FAILED_NOTICE = "This session was compacted, but its operating instructions could not be put back in front of the model, "
  + "so it may have lost them. Start a fresh session if it behaves as if it has.";

/** Run `attempt` (one try at putting the system prompt back) up to RESEED_ATTEMPTS times. Undefined when it landed
 *  or `stopped()` says the turn was cut off; otherwise the notice the session is owed. */
export async function retryReseed(label: string, attempt: () => Promise<void>, stopped: () => boolean): Promise<string | undefined> {
  let failure = "";
  for (let n = 1; n <= RESEED_ATTEMPTS; n++) {
    if (stopped()) return undefined;
    try {
      await attempt();
      return undefined;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      logger.warn(`opencode compaction could not re-seed the system prompt into ${label} (attempt ${n}/${RESEED_ATTEMPTS}): ${failure}`);
      if (n < RESEED_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, RESEED_RETRY_DELAY_MS));
    }
  }
  logger.error(`opencode compaction could not re-seed the system prompt into ${label}: ${failure}`);
  return RESEED_FAILED_NOTICE;
}

export const RESEED_PREAMBLE =
  "[Hundredfold] Your context was just compacted. These are the operating instructions and the session context "
  + "this session runs under; they still apply in full, and the summary above does not replace them.";

type StoredMessage = { info?: Record<string, unknown>; parts?: Array<{ type?: unknown; text?: unknown }> };

const isAssistant = (m: StoredMessage): boolean => m.info?.role === "assistant";

/** The newest summary among `messages` (oldest first, as the server lists
 *  them), and the last ordinary reply before it that recorded its usage. */
function summaryAndReplaced(messages: StoredMessage[]): { summary?: StoredMessage; replaced?: StoredMessage } {
  const newestFirst = [...messages].reverse();
  const at = newestFirst.findIndex((m) => isAssistant(m) && m.info!.summary === true);
  if (at < 0) return {};
  const replaced = newestFirst.slice(at + 1).find((m) => isAssistant(m) && m.info!.summary !== true && m.info!.tokens);
  return { summary: newestFirst[at], replaced };
}

const tokensOf = (m: StoredMessage | undefined): number | undefined =>
  contextTokensFromStep(m?.info?.tokens as StepTokens | undefined);

/** The summary message's text parts joined, or undefined when it has none. */
function summaryText(summary: StoredMessage | undefined): string | undefined {
  const text = (summary?.parts ?? [])
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text as string)
    .join("\n")
    .trim();
  return text || undefined;
}

/** See {@link OpencodeServerCompaction.summaryReport}. Exported for tests. */
export function summaryReport(messages: StoredMessage[]): Pick<EngineResult, "cost" | "usage" | "compaction"> & { summary?: string } {
  const { summary, replaced } = summaryAndReplaced(messages);
  const preTokens = tokensOf(replaced) ?? tokensOf(summary);
  const text = summaryText(summary);
  return {
    ...recordedCostField(summary?.info?.cost),
    ...usageField(usageOfStepTokens(summary?.info?.tokens)),
    compaction: preTokens ? { preTokens } : {},
    ...(text ? { summary: text } : {}),
  };
}

export class OpencodeServerCompaction {
  private readonly controller = new AbortController();
  private terminationReason: string | null = null;
  private settled = false;
  /** The summarize request is out: an interrupt must stop it on the server too. */
  private posted = false;

  constructor(
    private readonly server: OpencodeServer,
    private readonly opts: EngineRunOpts,
  ) {}

  isSettled(): boolean {
    return this.settled;
  }

  /** Stop the compaction. Dropping the request does not stop the server's
   *  summarizing, so the session is aborted too. Idempotent. */
  async interrupt(reason: string): Promise<void> {
    if (this.terminationReason) return;
    this.terminationReason = reason;
    this.controller.abort();
    const sessionId = this.opts.resumeSessionId;
    if (!this.posted || !sessionId) return;
    await this.request("POST", `/session/${encodeURIComponent(sessionId)}/abort`, undefined)
      .catch((err) => logger.warn(`opencode compaction could not abort ${sessionId}: ${err instanceof Error ? err.message : String(err)}`));
  }

  async run(): Promise<EngineResult> {
    const sessionId = this.opts.resumeSessionId || "";
    // Once summarize is out the server has the session, so a failure from here
    // on did not lose the conversation. numTurns says so: zero turns and zero
    // cost is what `isDeadSessionError` reads as a stale resume id.
    const kept = () => (this.posted ? { numTurns: 1 } : {});
    try {
      return await this.compact(sessionId);
    } catch (err) {
      if (this.terminationReason) return { sessionId, result: "", error: this.terminationReason, ...kept() };
      return { sessionId, result: "", error: `opencode compaction failed: ${err instanceof Error ? err.message : String(err)}`, ...kept() };
    } finally {
      this.settled = true;
    }
  }

  private async compact(sessionId: string): Promise<EngineResult> {
    // Nothing has run in this session yet, so there is nothing to compact.
    if (!sessionId) return { sessionId, result: "" };
    const route = `/session/${encodeURIComponent(sessionId)}`;
    const model = promptModel(this.opts.model) ?? await this.lastUserModel(route);
    if (!model) throw new Error("no model to summarize with: the turn names none and the session has no prior prompt");
    if (this.terminationReason) return { sessionId, result: "", error: this.terminationReason };

    this.posted = true;
    const done = await postAwaitingAnswer(this.server, `${route}/summarize`, { ...model, auto: false },
      AbortSignal.any([this.controller.signal, AbortSignal.timeout(COMPACTION_TIMEOUT_MS)]));
    if (done !== true) throw new Error(`summarize answered ${JSON.stringify(done)?.slice(0, 200)}`);
    logger.info(`opencode compaction summarized session ${sessionId} (${model.providerID}/${model.modelID})`);

    const reseedFailure = await this.reseed(route, model);
    const { cost, usage, compaction, summary } = await this.summaryReport(route);
    return {
      sessionId, result: "", numTurns: 1, compaction,
      ...(summary ? { compactionSummary: summary } : {}),
      ...(cost ? { cost } : {}),
      ...usageField(usage),
      ...(reseedFailure ? { notices: [reseedFailure] } : {}),
    };
  }

  /** Put Hundredfold's system prompt back in front of the model (see the header). */
  private reseed(route: string, model: { providerID: string; modelID: string }): Promise<string | undefined> {
    return reseedSystemPrompt(this.server, route, model, this.opts, () => Boolean(this.terminationReason));
  }

  private lastUserModel(route: string): Promise<{ providerID: string; modelID: string } | undefined> {
    return lastUserModel(this.server, route);
  }

  /**
   * What the summary cost, for the spend ledger, and the size of the context it
   * replaced. That size is the last ordinary reply's usage — what the context
   * meter showed — not the summarizing call's input, which counts only the
   * conversation (live, 1.18.32: 1.5k against a 21.9k context with the system
   * prompt and tools). The summary's input is the fallback. The size after is
   * not reported: the summary plus the re-seeded system prompt, which no one
   * message counts. The summary's own text rides along for a session that is
   * switching to another engine and carries it over. Best effort: summarize already answered, so the compaction
   * happened either way.
   */
  private async summaryReport(route: string): Promise<ReturnType<typeof summaryReport>> {
    try {
      return summaryReport(await this.messages(route, 10));
    } catch {
      return { compaction: {} };
    }
  }

  private async messages(route: string, limit: number): Promise<StoredMessage[]> {
    const body = await this.request("GET", `${route}/message?limit=${limit}`, undefined);
    return Array.isArray(body) ? body as StoredMessage[] : [];
  }

  private request(method: "GET" | "POST", route: string, body: unknown, signal?: AbortSignal): Promise<unknown> {
    return serverRequest(this.server, method, route, body, signal);
  }
}

/** One request to the server's API; its parsed answer (undefined when it has no body). */
export async function serverRequest(
  server: OpencodeServer,
  method: "GET" | "POST",
  route: string,
  body: unknown,
  signal: AbortSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS),
): Promise<unknown> {
  const res = await fetch(`${server.apiUrl}${route}`, {
    method,
    headers: {
      authorization: basicAuthHeader(server.password),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal,
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`${method} ${route} answered ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  const text = await res.text();
  if (!text) return undefined;
  try { return JSON.parse(text); } catch { return text; }
}

/** The model the session's newest user message ran on. */
export async function lastUserModel(server: OpencodeServer, route: string): Promise<{ providerID: string; modelID: string } | undefined> {
  const body = await serverRequest(server, "GET", `${route}/message?limit=20`, undefined);
  const messages = Array.isArray(body) ? body as StoredMessage[] : [];
  for (const message of [...messages].reverse()) {
    const info = message.info;
    if (info?.role !== "user") continue;
    const model = info.model as { providerID?: unknown; modelID?: unknown } | undefined;
    if (typeof model?.providerID === "string" && typeof model.modelID === "string") {
      return { providerID: model.providerID, modelID: model.modelID };
    }
  }
  return undefined;
}

/**
 * Put Hundredfold's system prompt back in front of the model (see the header)
 * by posting it to session `route` as a synthetic `noReply` message. A
 * transient failure is retried; one that persists costs the persona until the
 * session's next fresh start, not the work that came before, so it is logged
 * loudly and returned as a notice the turn posts to the session. Undefined when
 * the prompt is back (or there is none to put back).
 */
export async function reseedSystemPrompt(
  server: OpencodeServer,
  route: string,
  model: { providerID: string; modelID: string },
  opts: Pick<EngineRunOpts, "systemPrompt" | "cliFlags">,
  stopped: () => boolean,
): Promise<string | undefined> {
  if (!opts.systemPrompt) return undefined;
  const agent = agentFromCliFlags(opts.cliFlags);
  const body = {
    noReply: true,
    model,
    ...(agent ? { agent } : {}),
    parts: [{
      type: "text",
      text: `${RESEED_PREAMBLE}\n\n${opts.systemPrompt}`,
      synthetic: true,
      metadata: HUNDREDFOLD_RESEED_METADATA,
    }],
  };
  return retryReseed(route, async () => { await serverRequest(server, "POST", `${route}/message`, body); }, stopped);
}

/**
 * A POST whose answer only comes once the server has finished the work —
 * summarize answers when the summary is written, which on a long session with
 * a slow model takes minutes. Not `fetch`: Node's fetch gives up on any
 * response whose headers take longer than 300 s ("fetch failed"), whatever
 * signal it is given, and a summarize that took longer was reported as failed
 * while the server went on to finish it. `signal` is the only bound.
 */
export function postAwaitingAnswer(server: OpencodeServer, route: string, body: unknown, signal: AbortSignal): Promise<unknown> {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(`${server.apiUrl}${route}`, {
      method: "POST",
      headers: {
        authorization: basicAuthHeader(server.password),
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
      },
      signal,
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { text += chunk; });
      res.on("error", reject);
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          reject(new Error(`POST ${route} answered ${status}${text ? `: ${text.slice(0, 300)}` : ""}`));
          return;
        }
        if (!text) return resolve(undefined);
        try { resolve(JSON.parse(text)); } catch { resolve(text); }
      });
    });
    req.on("error", reject);
    req.end(payload);
  });
}
