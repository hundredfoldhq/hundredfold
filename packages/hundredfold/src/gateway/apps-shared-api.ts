import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { AppCallFailure } from "../apps/call-failure.js";
import { VALUE_CAP } from "../apps/limits.js";
import type { AppRuntime } from "../apps/runtime.js";
import { SharedError, type SharedErrorCode } from "../apps/shared-error.js";
import type { SharedStore } from "../apps/shared-store.js";
import { readJsonBody } from "./http-helpers.js";
import { json, notFound } from "./route-helpers.js";

/** `GET` and `POST /api/apps/<id>/shared/<key>` (contract §9): one key read, or one operation applied. */

const STATUS_OF: Record<SharedErrorCode, number> = { "not-declared": 404, "no-item": 404, kind: 409, "too-large": 413, invalid: 400 };

/** Room for a value at its cap however a client escapes it. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** Null when the request has been answered. Unknown and disabled apps answer alike. */
async function storeOf(res: ServerResponse, runtime: AppRuntime, id: string): Promise<SharedStore | null> {
  try {
    return await runtime.sharedFor(id);
  } catch (err) {
    if (!(err instanceof AppCallFailure)) throw err;
    if (err.code === "not-found") notFound(res);
    else json(res, { error: err.message }, 500);
    return null;
  }
}

export async function sendSharedKey(res: ServerResponse, runtime: AppRuntime, id: string, key: string): Promise<void> {
  const store = await storeOf(res, runtime, id);
  if (!store) return;
  const found = store.read(id, key);
  return found ? json(res, found) : notFound(res);
}

export async function writeSharedKey(req: HttpRequest, res: ServerResponse, runtime: AppRuntime, id: string, key: string): Promise<void> {
  const parsed = await readJsonBody(req, res, { maxBytes: MAX_BODY_BYTES, tooLargeResponse: { error: `one value, list item or map entry is capped at ${VALUE_CAP}` } });
  if (!parsed.ok) return;
  const store = await storeOf(res, runtime, id);
  if (!store) return;
  try {
    json(res, store.apply(id, key, parsed.body));
  } catch (err) {
    if (!(err instanceof SharedError)) throw err;
    json(res, { error: err.message }, STATUS_OF[err.code]);
  }
}
