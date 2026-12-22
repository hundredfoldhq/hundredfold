import type { IncomingMessage, ServerResponse } from "node:http";
import { AppCallFailure } from "../apps/call-failure.js";
import { APP_ID_PATTERN } from "../apps/discovery.js";
import type { CallErrorCode } from "../apps/protocol.js";
import { appRuntime, type AppRuntime } from "../apps/runtime.js";
import { recordCall, secretMatches } from "../apps/webhook-store.js";
import type { WebhookInput, WireReply } from "../apps/webhook-wire.js";
import { logger } from "../shared/logger.js";
import { sendHookError, sendHookReply } from "./hooks-reply.js";

/**
 * `/hooks/<app>/<name>/<secret>` (contract §7b): the one app route anyone who can reach the gateway may call without
 * signing in. Whatever misses answers the same 404. The request's address holds the secret, so no line written here
 * carries the address.
 */

export const HOOKS_PREFIX = "/hooks/";
export const MAX_HOOK_BODY_BYTES = 1024 * 1024;

const FAILURES: Partial<Record<CallErrorCode, [status: number, message: string]>> = {
  failed: [500, "The webhook failed"],
  timeout: [504, "The webhook did not answer in time"],
  "worker-stopped": [503, "The app is not available"],
  backpressure: [503, "The app is not available"],
};

interface Target {
  app: string;
  name: string;
  secret: string;
  query: string;
}

interface Exchange {
  req: IncomingMessage;
  reading: Read;
  res: ServerResponse;
  runtime: AppRuntime;
  target: Target;
  startedAt: number;
}

interface Outcome {
  status: number;
  body: Buffer;
  cut?: boolean;
  error?: string;
}

function targetOf(url: string): Target | null {
  const [path = "", ...query] = url.split("?");
  const parts = path.slice(HOOKS_PREFIX.length).split("/");
  if (parts.length !== 3) return null;
  try {
    const [app = "", name = "", secret = ""] = parts.map(decodeURIComponent);
    return APP_ID_PATTERN.test(app) ? { app, name, secret, query: query.join("?") } : null;
  } catch {
    return null;
  }
}

const miss = (res: ServerResponse) => sendHookError(res, 404, "Not found", true);

function headersOf(req: IncomingMessage): Record<string, string> {
  return Object.fromEntries(Object.entries(req.headers).map(([name, value]) => [name, Array.isArray(value) ? value.join(", ") : (value ?? "")]));
}

const queryOf = (target: Target) => Object.fromEntries(new URLSearchParams(target.query));

type Read = Promise<{ body: Buffer; over: boolean } | null>;

/** The body, counted as it arrives and no further than the cap. Null when the caller went away before all of it came.
 *  Called before anything is awaited: a caller may send and hang up at once, and what nobody was listening for is lost. */
function readCapped(req: IncomingMessage): Read {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const done = (over: boolean) => resolve({ body: Buffer.concat(chunks).subarray(0, MAX_HOOK_BODY_BYTES), over });
    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size <= MAX_HOOK_BODY_BYTES) return;
      req.off("data", onData);
      req.pause();
      done(true);
    };
    req.on("data", onData);
    req.on("end", () => done(false));
    req.on("error", () => resolve(null));
    // After `end` this changes nothing; without one there is no whole body.
    req.on("close", () => resolve(null));
  });
}

/** A history that cannot be written must not change what the caller is told. */
function record({ req, target, startedAt }: Exchange, outcome: Outcome): void {
  try {
    recordCall({
      appId: target.app,
      name: target.name,
      at: startedAt,
      method: req.method ?? "GET",
      headers: headersOf(req),
      query: queryOf(target),
      body: outcome.body,
      cut: outcome.cut,
      status: outcome.status,
      durationMs: Date.now() - startedAt,
      error: outcome.error,
    });
  } catch (err) {
    logger.error(`Could not record a call to webhook "${target.app}/${target.name}": ${err instanceof Error ? err.message : err}`);
  }
}

function refuse(exchange: Exchange): void {
  const { req, res, runtime, target } = exchange;
  // Nothing more of a refused body is kept.
  req.pause();
  if (runtime.webhooks.noteRefusal(target.app, target.name)) record(exchange, { status: 429, body: Buffer.alloc(0), error: "over 60 calls a minute" });
  res.setHeader("Retry-After", "60");
  sendHookError(res, 429, "Too many calls", true);
}

function fail(exchange: Exchange, body: Buffer, error: unknown): void {
  const { res, target } = exchange;
  const code = error instanceof AppCallFailure ? error.code : "failed";
  const known = FAILURES[code];
  // Not found, not loading or unstable: there is no webhook to reach, and it answers as such.
  if (!known) return miss(res);
  const message = error instanceof Error ? error.message : String(error);
  const trace = error instanceof AppCallFailure && error.trace ? `\n${error.trace}` : "";
  logger.warn(`App "${target.app}" webhook "${target.name}" failed (${code}): ${message}${trace}`);
  record(exchange, { status: known[0], body, error: message });
  sendHookError(res, known[0], known[1]);
}

async function run(exchange: Exchange, body: Buffer): Promise<void> {
  const { req, res, runtime, target } = exchange;
  const input: WebhookInput = { method: req.method ?? "GET", headers: headersOf(req), query: queryOf(target), body: body.toString("utf8") };
  let reply: WireReply;
  try {
    reply = JSON.parse(await runtime.webhook(target.app, target.name, input, () => secretMatches(target.app, target.name, target.secret))) as WireReply;
  } catch (error) {
    return fail(exchange, body, error);
  }
  const dropped = sendHookReply(res, reply);
  if (dropped.length > 0) logger.warn(`App "${target.app}" webhook "${target.name}": reply headers left out: ${dropped.join(", ")}`);
  record(exchange, { status: reply.status, body });
}

/** A right secret for an app that is on: count it, read it, and run the handler. */
async function answer(exchange: Exchange): Promise<void> {
  const { res, runtime, target } = exchange;
  if (!(await runtime.hasWebhook(target.app, target.name))) return miss(res);
  if (!runtime.webhooks.admit(target.app)) return refuse(exchange);
  const read = await exchange.reading;
  if (!read) return void res.destroy();
  // Asked again: a slow upload must not outlive a rotation or a deletion of the data.
  if (!secretMatches(target.app, target.name, target.secret)) return miss(res);
  if (!read.over) return run(exchange, read.body);
  record(exchange, { status: 413, body: read.body, cut: true, error: "body over 1 MB" });
  sendHookError(res, 413, "Request body over 1 MB", true);
}

export async function handleHook(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const startedAt = Date.now();
  try {
    const target = targetOf(req.url ?? "");
    const runtime = appRuntime();
    // The secret first, and the config next: neither reads the app, so a miss builds and starts nothing.
    if (!target || !runtime || !secretMatches(target.app, target.name, target.secret) || !runtime.isOn(target.app)) return miss(res);
    await answer({ req, reading: readCapped(req), res, runtime, target, startedAt });
  } catch (err) {
    logger.error(`Webhook request failed: ${err instanceof Error ? err.message : err}`);
    if (res.headersSent) res.destroy();
    else sendHookError(res, 500, "The webhook failed", true);
  }
}
