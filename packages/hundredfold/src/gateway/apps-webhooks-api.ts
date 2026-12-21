import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { builtOf, type AppState } from "../apps/rows.js";
import { ensureSecret, getCall, HISTORY_CALLS, listCalls, rotateSecret, secretOf } from "../apps/webhook-store.js";
import { requestArrivedOverHttps } from "./auth.js";
import { HOOKS_PREFIX } from "./hooks-api.js";
import { json, notFound } from "./route-helpers.js";

/** The webhook routes of contract §9: addresses, rotation and history. Who may use each is apps-api.ts's to say. */

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim();

/** The webhook's address as the caller of this route reaches the gateway. */
function addressOf(req: HttpRequest, appId: string, name: string, secret: string): string {
  const host = first(req.headers["x-forwarded-host"]) || first(req.headers.host) || "127.0.0.1";
  return `${requestArrivedOverHttps(req) ? "https" : "http"}://${host}${HOOKS_PREFIX}${appId}/${encodeURIComponent(name)}/${secret}`;
}

const declared = (state: AppState) => builtOf(state)?.description.webhooks ?? [];

/** Declared now, or once: an app that no longer loads can still have its history read and its secret changed. */
const known = (state: AppState, name: string) => declared(state).some((hook) => hook.name === name) || secretOf(state.app.id, name) !== null;

export function sendWebhooks(req: HttpRequest, res: ServerResponse, state: AppState): void {
  const id = state.app.id;
  const rows = declared(state).map(({ name, help }) => {
    const { secret, createdAt } = ensureSecret(id, name);
    return { name, ...(help ? { help } : {}), url: addressOf(req, id, name, secret), createdAt };
  });
  json(res, rows);
}

export function sendRotated(req: HttpRequest, res: ServerResponse, state: AppState, name: string): void {
  if (!known(state, name)) return notFound(res);
  const { secret } = rotateSecret(state.app.id, name);
  json(res, { name, url: addressOf(req, state.app.id, name, secret) });
}

export function sendCalls(res: ServerResponse, state: AppState, name: string, query: URLSearchParams): void {
  if (!known(state, name)) return notFound(res);
  const asked = Number(query.get("limit") ?? HISTORY_CALLS);
  json(res, listCalls(state.app.id, name, Number.isInteger(asked) && asked > 0 ? Math.min(asked, HISTORY_CALLS) : HISTORY_CALLS));
}

export function sendCall(res: ServerResponse, state: AppState, name: string, callId: string): void {
  const call = getCall(state.app.id, name, callId);
  if (!call) return notFound(res);
  json(res, call);
}
