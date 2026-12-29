/** One memory request from a caller who is known. */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Database } from "better-sqlite3";
import { readJsonBody } from "../gateway/http-helpers.js";
import type { MemoryCaller } from "./access.js";
import type { Presenting } from "./present.js";
import { badRequest } from "./refusals.js";
import type { RequestAccess } from "./request-access.js";
import type { MemoryService } from "./service.js";

/** Room for the longest text there may be, escaped. */
const MAX_BODY_BYTES = 64 * 1024;

export interface MemoryCall {
  res: ServerResponse;
  db: Database;
  service: MemoryService;
  caller: MemoryCaller;
  access: RequestAccess;
  presenting: Presenting;
  /** The id in the path; empty on a route that has none. */
  id: string;
  /** The body, an object. Undefined once it has been answered as unreadable. */
  body(): Promise<Record<string, unknown> | undefined>;
}

export async function objectBody(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(req, res, { maxBytes: MAX_BODY_BYTES });
  if (!parsed.ok) return undefined;
  const { body } = parsed;
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw badRequest("the body must be a JSON object");
  return body as Record<string, unknown>;
}
