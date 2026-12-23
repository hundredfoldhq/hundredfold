import path from "node:path";
import { canReadSession } from "../../calendar/privacy/session-access.js";
import { getFile, type FileMeta } from "../../sessions/file-registry.js";
import { getSession } from "../../sessions/registry.js";
import { initDb } from "../../shared/db.js";
import { UPLOADS_DIR } from "../../shared/paths.js";
import { json } from "../route-helpers.js";
import type { GateRequest } from "./gate.js";

/**
 * FR-018 for managed files named by id (`attachments` on a spawn, a message or a delegation).
 * The route hands the receiving session the file itself, so a scoped caller may name only a file
 * its department already holds: one a session bound to D has on a message (its own published
 * files, and those attached to a message stored with them, which an agent's send is not), or one
 * stored under such a session's upload directory (the pictures its tool calls returned).
 */

interface Holder {
  id: string;
  workItemId: string | null;
}

/** The session whose upload directory (`uploads/<date>/<session id>/`) the file is stored in. */
function uploadHolder(file: FileMeta): Holder | undefined {
  if (!file.path) return undefined;
  const dir = path.dirname(path.resolve(file.path));
  if (path.dirname(path.dirname(dir)) !== path.resolve(UPLOADS_DIR)) return undefined;
  const session = getSession(path.basename(dir));
  return session ? { id: session.id, workItemId: session.workItemId ?? null } : undefined;
}

/** D's sessions that hold the file. */
function holders(file: FileMeta, department: string): Holder[] {
  // The descriptor as `buildMessageMedia` stores it; a quote inside any other value is escaped, so only a `url` matches.
  const url = `"url":${JSON.stringify(`/api/files/${file.id}`)}`;
  const onMessages = initDb().prepare(
    `SELECT s.id AS id, s.work_item_id AS workItemId FROM sessions s WHERE s.scope_department = ?
       AND EXISTS (SELECT 1 FROM messages m WHERE m.session_id = s.id AND instr(m.media, ?) > 0)`,
  ).all(department, url) as Holder[];
  const stored = uploadHolder(file);
  if (stored && getSession(stored.id)?.scopeDepartment === department) onMessages.push(stored);
  return onMessages;
}

function mayAttach(g: GateRequest, fileId: string): boolean {
  const file = getFile(fileId);
  if (!file) return false;
  const visibility = g.deps.visibility();
  return holders(file, g.caller.department).some((session) => canReadSession(visibility, session));
}

/**
 * Refuse a body that names a file D does not hold, answering true. A foreign id and an unknown
 * one get the same answer, so the refusal does not say which files exist. Anything that is not
 * a list of ids is the route's to answer.
 */
export function refuseForeignAttachments(g: GateRequest, body: Record<string, unknown>): boolean {
  if (!Array.isArray(body.attachments)) return false;
  const ids = new Set(body.attachments.filter((id): id is string => typeof id === "string").map((id) => id.trim()));
  ids.delete("");
  const unresolvedAttachments = [...ids].filter((id) => !mayAttach(g, id));
  if (unresolvedAttachments.length === 0) return false;
  json(g.res, { error: "One or more managed attachments could not be resolved", unresolvedAttachments }, 400);
  return true;
}
