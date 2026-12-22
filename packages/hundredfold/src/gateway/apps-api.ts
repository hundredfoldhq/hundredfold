import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import path from "node:path";
import { AppCallFailure } from "../apps/call-failure.js";
import { appSettings } from "../apps/config.js";
import { isContainedIn, resolveContainedPath } from "../apps/contain.js";
import { APP_ID_PATTERN, loadApp } from "../apps/discovery.js";
import type { CallErrorCode, Caller } from "../apps/protocol.js";
import { builtOf, rowOf, settingsSchema, type AppState } from "../apps/rows.js";
import { appRuntime, type AppRuntime } from "../apps/runtime.js";
import { presentSettings, saveSettings } from "../apps/settings.js";
import { logger } from "../shared/logger.js";
import { wireHeader } from "../shared/wire-names.js";
import { readAppsConfig, writeAppEnabled, writeAppSettings } from "./apps-config.js";
import { sendSharedKey, writeSharedKey } from "./apps-shared-api.js";
import { sendCall, sendCalls, sendRotated, sendWebhooks } from "./apps-webhooks-api.js";
import { readJsonBody } from "./http-helpers.js";
import { badRequest, json, matchRoute, notFound, serverError, type ParsedRoute } from "./route-helpers.js";
import type { CallerIdentity } from "./session-comm-guards.js";
import type { ApiContext } from "./api.js";

/**
 * The app routes (contract §9). Authority (research R10): the reads, a call and enable/disable are open to the operator
 * and to any capability-bound session; saving settings, deleting data, revealing a folder and rotating a webhook secret
 * are the operator's alone, held in control-plane-routes.ts through `appAdminAction`.
 */

export interface AppsApiDeps {
  context: ApiContext;
  resolveCaller: () => CallerIdentity;
}

const LIST_ROUTE = "/api/apps";
const APP_ROUTE = "/api/apps/:id";
const CALL_ROUTE = "/api/apps/:id/call/:fn";
const ENABLED_ROUTE = "/api/apps/:id/enabled";
const CLIENT_ROUTE = "/api/apps/:id/client.js";
const ASSETS_ROUTE = "/api/apps/:id/assets/*";
const ICON_ROUTE = "/api/apps/:id/icon.svg";
const SETTINGS_ROUTE = "/api/apps/:id/settings";
const SHARED_ROUTE = "/api/apps/:id/shared/:key";
const DATA_ROUTE = "/api/apps/:id/data";
const TIMERS_ROUTE = "/api/apps/:id/timers";
const REVEAL_ROUTE = "/api/apps/:id/reveal";
const WEBHOOKS_ROUTE = "/api/apps/:id/webhooks";
const ROTATE_ROUTE = "/api/apps/:id/webhooks/:name/rotate";
const CALLS_ROUTE = "/api/apps/:id/webhooks/:name/calls";
const ONE_CALL_ROUTE = "/api/apps/:id/webhooks/:name/calls/:callId";

const OPERATOR_ROUTES: ReadonlyArray<readonly [method: string, route: string, action: string]> = [
  ["PUT", SETTINGS_ROUTE, "app settings save"],
  ["DELETE", DATA_ROUTE, "app data deletion"],
  ["POST", REVEAL_ROUTE, "app folder reveal"],
  ["POST", ROTATE_ROUTE, "app webhook secret rotation"],
];

/** What an operator-only app route is called, or null for any other request. */
export function appAdminAction(method: string, pathname: string): string | null {
  return OPERATOR_ROUTES.find(([verb, route]) => verb === method && matchRoute(route, pathname) !== null)?.[2] ?? null;
}

const STATUS_OF: Record<CallErrorCode, number> = {
  "not-found": 404,
  failed: 500,
  "load-error": 500,
  timeout: 504,
  "worker-stopped": 503,
  backpressure: 503,
  unstable: 503,
};

interface Request {
  req: HttpRequest;
  res: ServerResponse;
  url: URL;
  params: Record<string, string>;
  runtime: AppRuntime;
  deps: AppsApiDeps;
}

type Handler = (request: Request) => Promise<void>;

function header(req: HttpRequest, suffix: string): string | undefined {
  const raw = req.headers[wireHeader(suffix)];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value?.trim() || undefined;
}

/** Who says they are calling. A hint the app may route replies by, never proof (spec Decision 9). */
function callerOf(req: HttpRequest): Caller {
  const declared = header(req, "caller-kind");
  if (declared === "page") return { kind: "page" };
  const sessionId = header(req, "session-id");
  return { kind: declared === "cli" ? "cli" : "http", ...(sessionId ? { sessionId } : {}) };
}

/** A described read is for the operator or a session. `false` when it was refused. */
function identified({ res, deps }: Request): boolean {
  if (deps.resolveCaller().kind !== "unauthenticated") return true;
  json(res, { error: "Sign in, or send the gateway token, to read apps" }, 403);
  return false;
}

/** The app a route names, read now; answers 404 and returns null when there is none. */
async function installed({ res, params, runtime }: Request): Promise<AppState | null> {
  const state = await runtime.state(params.id!);
  if (!state) notFound(res);
  return state;
}

const list: Handler = async (request) => {
  if (identified(request)) json(request.res, await request.runtime.list());
};

const describe: Handler = async (request) => {
  if (!identified(request)) return;
  const detail = await request.runtime.describe(request.params.id!);
  return detail ? json(request.res, detail) : notFound(request.res);
};

const call: Handler = async ({ req, res, params, runtime }) => {
  const parsed = await readJsonBody(req, res, { allowEmpty: true });
  if (!parsed.ok) return;
  const app = params.id!;
  const fn = params.fn!;
  try {
    const result = await runtime.call(app, fn, parsed.body ?? {}, callerOf(req));
    json(res, { result: JSON.parse(result) });
  } catch (err) {
    if (!(err instanceof AppCallFailure)) throw err;
    json(res, { error: { app, fn, code: err.code, message: err.message } }, STATUS_OF[err.code]);
  }
};

const setEnabled: Handler = async ({ req, res, params, runtime, deps }) => {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return;
  const enabled = (parsed.body as { enabled?: unknown } | null)?.enabled;
  if (typeof enabled !== "boolean") return badRequest(res, "enabled must be a boolean");
  const id = params.id!;
  // Nothing installed under the id is a 404, so config.yaml never gathers decisions about apps that do not exist.
  if (!(await loadApp(id, runtime.appsDir))) return notFound(res);
  if (!writeAppEnabled(id, enabled)) return serverError(res, "config.yaml could not be read as a config object; refusing to rewrite it");
  deps.context.reloadConfig?.();
  await runtime.decided(id, enabled);
  logger.info(`App "${id}" ${enabled ? "enabled" : "disabled"}`);
  const state = await runtime.state(id);
  return state ? json(res, rowOf(state)) : notFound(res);
};

const client: Handler = async (request) => {
  if (!identified(request)) return;
  const state = await installed(request);
  if (!state) return;
  const built = state.enabled ? builtOf(state) : null;
  if (!built) return notFound(request.res);
  request.res.writeHead(200, {
    "Content-Type": "text/javascript; charset=utf-8",
    // The hash names this exact text; any other request must ask again.
    "Cache-Control": request.url.searchParams.get("build") === built.build ? "private, max-age=31536000, immutable" : "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  request.res.end(built.browser);
};

const readShared: Handler = async (request) => {
  if (identified(request)) await sendSharedKey(request.res, request.runtime, request.params.id!, request.params.key!);
};

const writeShared: Handler = ({ req, res, params, runtime }) => writeSharedKey(req, res, runtime, params.id!, params.key!);

/** An SVG opened directly runs nothing (research R14). */
const INERT_SVG = { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" };

const icon: Handler = async (request) => {
  if (!identified(request)) return;
  const state = await installed(request);
  if (!state) return;
  const file = state.icon === "ok" ? await resolveContainedPath(state.app.dir, path.join(state.app.dir, "icon.svg")) : null;
  if (!file) return notFound(request.res);
  const bytes = await fs.readFile(file);
  request.res.writeHead(200, { "Content-Type": "image/svg+xml", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache", ...INERT_SVG });
  request.res.end(bytes);
};

/** The only kinds served from `assets/`, so a key or an editor backup dropped there is not handed out. */
const ASSET_TYPES: Record<string, string> = {
  ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".mp4": "video/mp4", ".webm": "video/webm",
};

/** The file under `<app>/assets/` a request names, links resolved and held inside the app; else null. */
async function assetFile(dir: string, encoded: string): Promise<string | null> {
  let segments: string[];
  try {
    segments = encoded.split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
  if (segments.some((segment) => !segment || segment.startsWith(".") || /[\\/\0]/.test(segment))) return null;
  const root = await resolveContainedPath(dir, path.join(dir, "assets"));
  if (!root || !isContainedIn(dir, root)) return null;
  return resolveContainedPath(root, path.join(root, ...segments));
}

const asset: Handler = async (request) => {
  const state = await installed(request);
  if (!state) return;
  // By position, not by searching for the word: an app may itself be called `assets`.
  const encoded = request.url.pathname.split("/").slice(ASSETS_ROUTE.split("/").length - 1).join("/");
  const file = state.enabled ? await assetFile(state.app.dir, encoded) : null;
  const type = file ? ASSET_TYPES[path.extname(file).toLowerCase()] : undefined;
  if (!file || !type || !(await fs.stat(file)).isFile()) return notFound(request.res);
  // An asset needs no identity, so this is what keeps another website from embedding or running it.
  request.res.writeHead(200, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache", "Cross-Origin-Resource-Policy": "same-origin", ...(type === "image/svg+xml" ? INERT_SVG : {}) });
  createReadStream(file).on("error", () => request.res.destroy()).pipe(request.res);
};

const timers: Handler = async (request) => {
  if (!identified(request)) return;
  const state = await installed(request);
  if (state) json(request.res, request.runtime.listTimers(state.app.id));
};

function settingsReply(state: AppState, stored: Record<string, unknown>) {
  const schema = settingsSchema(state) ?? {};
  return { schema, values: presentSettings(schema, stored) };
}

const readSettings: Handler = async (request) => {
  if (!identified(request)) return;
  const state = await installed(request);
  if (state) json(request.res, settingsReply(state, appSettings(state.app.id, { apps: readAppsConfig() })));
};

/** The `values` object of a settings save; answers 400 and returns null for anything else. */
async function settingsBody({ req, res }: Request): Promise<Record<string, unknown> | null> {
  const parsed = await readJsonBody(req, res);
  if (!parsed.ok) return null;
  const values = (parsed.body as { values?: unknown } | null)?.values;
  if (values && typeof values === "object" && !Array.isArray(values)) return values as Record<string, unknown>;
  badRequest(res, "values must be an object");
  return null;
}

const writeSettings: Handler = async (request) => {
  const values = await settingsBody(request);
  if (!values) return;
  const state = await installed(request);
  if (!state) return;
  const id = state.app.id;
  const saved = saveSettings(settingsSchema(state) ?? {}, appSettings(id, { apps: readAppsConfig() }), values);
  if (!saved.ok) return json(request.res, { error: saved.error, key: saved.key }, 400);
  if (!writeAppSettings(id, saved.stored)) return serverError(request.res, "config.yaml could not be read as a config object; refusing to rewrite it");
  request.deps.context.reloadConfig?.();
  json(request.res, settingsReply(state, saved.stored));
};

const deleteData: Handler = async (request) => {
  if (!(await installed(request))) return;
  await request.runtime.deleteData(request.params.id!);
  request.res.writeHead(204);
  request.res.end();
};

function fileManager(): string {
  if (process.platform === "darwin") return "open";
  return process.platform === "win32" ? "explorer.exe" : "xdg-open";
}

const reveal: Handler = async (request) => {
  const state = await installed(request);
  if (!state) return;
  const child = spawn(fileManager(), [state.app.dir], { stdio: "ignore", detached: true });
  // A missing binary arrives as an event, which unhandled would be thrown at the process.
  child.on("error", (err) => logger.warn(`Could not open ${state.app.dir}: ${err.message}`));
  child.unref();
  request.res.writeHead(204);
  request.res.end();
};

const listWebhooks: Handler = async (request) => {
  if (!identified(request)) return;
  const state = await installed(request);
  if (state) sendWebhooks(request.req, request.res, state);
};

const rotateWebhook: Handler = async (request) => {
  const state = await installed(request);
  if (state) sendRotated(request.req, request.res, state, request.params.name!);
};

const listWebhookCalls: Handler = async (request) => {
  if (!identified(request)) return;
  const state = await installed(request);
  if (state) sendCalls(request.res, state, request.params.name!, request.url.searchParams);
};

const readWebhookCall: Handler = async (request) => {
  if (!identified(request)) return;
  const state = await installed(request);
  if (state) sendCall(request.res, state, request.params.name!, request.params.callId!);
};

const ROUTES: ReadonlyArray<readonly [method: string, route: string, handler: Handler]> = [
  ["GET", LIST_ROUTE, list],
  ["GET", APP_ROUTE, describe],
  ["POST", CALL_ROUTE, call],
  ["POST", ENABLED_ROUTE, setEnabled],
  ["GET", CLIENT_ROUTE, client],
  ["GET", SHARED_ROUTE, readShared],
  ["POST", SHARED_ROUTE, writeShared],
  ["GET", ASSETS_ROUTE, asset],
  ["GET", ICON_ROUTE, icon],
  ["GET", SETTINGS_ROUTE, readSettings],
  ["GET", TIMERS_ROUTE, timers],
  ["PUT", SETTINGS_ROUTE, writeSettings],
  ["DELETE", DATA_ROUTE, deleteData],
  ["POST", REVEAL_ROUTE, reveal],
  ["GET", WEBHOOKS_ROUTE, listWebhooks],
  ["POST", ROTATE_ROUTE, rotateWebhook],
  ["GET", CALLS_ROUTE, listWebhookCalls],
  ["GET", ONE_CALL_ROUTE, readWebhookCall],
];

/** `matchRoute`, plus the one route whose tail is a path. */
function paramsOf(route: string, pathname: string): Record<string, string> | null {
  if (!route.endsWith("/*")) return matchRoute(route, pathname);
  const head = route.slice(0, -2).split("/");
  const parts = pathname.split("/");
  return parts.length > head.length ? matchRoute(head.join("/"), parts.slice(0, head.length).join("/")) : null;
}

export async function handleAppsApi(req: HttpRequest, res: ServerResponse, route: ParsedRoute, deps: AppsApiDeps): Promise<boolean> {
  const runtime = route.pathname === LIST_ROUTE || route.pathname.startsWith(`${LIST_ROUTE}/`) ? appRuntime() : null;
  if (!runtime) return false;
  for (const [method, pattern, handler] of ROUTES) {
    const params = method === route.method ? paramsOf(pattern, route.pathname) : null;
    if (!params) continue;
    // An id of the wrong shape names nothing: the same 404 as an app that is not installed.
    if (params.id !== undefined && !APP_ID_PATTERN.test(params.id)) notFound(res);
    else await handler({ req, res, url: route.url, params, runtime, deps });
    return true;
  }
  return false;
}
