import type { JsonObject } from "../shared/types.js";

/** What a side session's row carries of the app waiting on it: the preset, the callback, its payload, and that the result
 *  was taken. Its own small module, so the session registry can leave them out of a copy. */

export const APP_PRESET = "appPreset";

const SIDE_SESSION_KEYS = new Set([APP_PRESET, "appCallback", "appPayload", "appSettled"]);

/** `meta` for a session no app waits on. */
export function withoutSideSessionMeta(meta: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(meta).filter(([key]) => !SIDE_SESSION_KEYS.has(key)));
}
