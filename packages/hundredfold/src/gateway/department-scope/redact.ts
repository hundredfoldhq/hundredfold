import type { ServerResponse } from "node:http";
import { getSession } from "../../sessions/registry.js";
import { isTodoId } from "../../work-items/id.js";
import { getWorkItem } from "../../work-items/store.js";
import { scopeDepartmentOfItem } from "../../work-items/department-scope.js";
import { tapSuccess } from "../response-tap.js";
import type { ScopedCaller } from "./caller.js";

/**
 * The backstop behind the gate's per-route narrowing (FR-009, FR-011): whatever a route
 * answers a scoped session, no session outside its department and no Todo outside it
 * is named in the answer. Routes carry ids in many structured places (an event's actor
 * and detail, a run, a Todo's `sourceRef`, a comment's session, a tree's keys), and
 * narrowing each one by hand is where one is missed.
 *
 * Every successful JSON answer to a scoped caller is rewritten before it is sent: a
 * value that IS a session id not bound to the department (the caller's own requester
 * excepted, which it already knows and may reply to) or an existing Todo id outside the
 * department becomes `hidden`, as does such an id standing as one `:`-separated part of a
 * reference (`session:<id>`, `delegate:<id>:...`), and an object entry keyed by one is
 * dropped. Text that merely contains an id (a path, a note, a title, a message) is left as
 * written, so the department's own words are never altered and an altered string cannot
 * tell the caller that some id exists. Error answers are left alone, so an
 * out-of-department id still answers exactly as an unknown one.
 */

const WHOLE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Keys whose values are words people wrote, never references, so they are not even split on `:`. */
const FREE_TEXT = new Set(["title", "body", "content", "text", "snippet", "promptExcerpt", "prompt", "message", "displayMessage", "persona", "description", "note", "summary", "reason", "path", "name"]);
export const HIDDEN = "hidden";

export interface Redactor {
  (value: unknown): unknown;
}

export function departmentRedactor(caller: Pick<ScopedCaller, "department" | "session">): Redactor {
  const verdicts = new Map<string, boolean>();
  const hideSession = (id: string): boolean => {
    const key = id.toLowerCase();
    if (!verdicts.has(key)) {
      const session = getSession(key);
      verdicts.set(key, !!session && session.scopeDepartment !== caller.department && session.id !== caller.session.parentSessionId);
    }
    return verdicts.get(key)!;
  };
  const hideTodo = (id: string): boolean => {
    if (!verdicts.has(id)) {
      const item = isTodoId(id) ? getWorkItem(id) : undefined;
      verdicts.set(id, !!item && scopeDepartmentOfItem(item, getWorkItem) !== caller.department);
    }
    return verdicts.get(id)!;
  };
  const hidden = (part: string): boolean => (WHOLE_UUID.test(part) && hideSession(part)) || (isTodoId(part) && hideTodo(part));
  const scrub = (text: string): string => text.split(":").map((part) => (hidden(part) ? HIDDEN : part)).join(":");
  const hiddenKey = hidden;
  const walk = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") return key && FREE_TEXT.has(key) ? value : scrub(value);
    if (Array.isArray(value)) return value.map((entry) => walk(entry, key));
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [entryKey, entry] of Object.entries(value)) {
      if (hiddenKey(entryKey)) continue;
      out[entryKey] = walk(entry, entryKey);
    }
    return out;
  };
  return (value) => walk(value);
}

/**
 * Route every JSON answer on `res` through `redact` before it is written. Compression is
 * switched off for the request so the body can be read back; a non-JSON or error answer
 * passes through untouched.
 */
export function redactResponses(res: ServerResponse, redact: Redactor): void {
  tapSuccess(res, (body, isJson) => (body !== undefined && isJson ? redactBody(body, redact) : body));
}

/** A JSON body with `redact` applied; one that does not parse is sent as it is. */
function redactBody(body: Buffer | string, redact: Redactor): Buffer | string {
  try {
    return Buffer.from(JSON.stringify(redact(JSON.parse(Buffer.isBuffer(body) ? body.toString("utf-8") : body))));
  } catch {
    return body;
  }
}
