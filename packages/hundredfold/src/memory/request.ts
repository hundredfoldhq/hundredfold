/** One memory request from a caller who is known. */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Database } from "better-sqlite3";
import { readJsonBody } from "../gateway/http-helpers.js";
import type { BoardHost } from "../gateway/private-boards.js";
import { json } from "../gateway/route-helpers.js";
import type { MemoryCaller } from "./access.js";
import type { Presenting } from "./present.js";
import { notAllowed, type About } from "./refusals.js";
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
  /** What making a personal board takes, for a first deposit. */
  host: BoardHost;
  /** The id in the path; empty on a route that has none. */
  id: string;
  /** The body, already read whole; empty on a GET. */
  input: Record<string, unknown>;
  query: URLSearchParams;
  /**
   * The same request, with who is asking and what they may use asked afresh, for a route that has awaited. Undefined
   * once it has been answered that nobody is asking or memory is off.
   */
  again(): (MemoryCall & { answer(run: () => void): Promise<void> }) | undefined;
}

/** The account of a person's request; a session is refused. */
export function personOnly(call: MemoryCall, message: string, about: About = {}): string | undefined {
  if (call.caller.kind !== "person") throw notAllowed(message, about);
  return call.caller.userId;
}

const PAUSE_MS = 5;

/**
 * Run `run` over the items a batch at a time, pausing between batches so that the gateway answers others, and asking
 * again after each pause who is calling and what they may use. Answers the request as it stands after the last batch, or
 * undefined once it has been answered that nobody is asking or memory is off.
 */
export async function inBatches<T>(
  call: MemoryCall,
  { items, size }: { items: readonly T[]; size: number },
  run: (now: MemoryCall, batch: readonly T[]) => void,
): Promise<MemoryCall | undefined> {
  let now = call;
  for (let from = 0; from < items.length; from += size) {
    if (from > 0) {
      // A pause and not `setImmediate`: a request takes several turns of the loop, and would wait a batch for each.
      await new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
      const again = now.again();
      if (!again) return undefined;
      now = again;
    }
    run(now, items.slice(from, from + size));
  }
  return now;
}

const badBody = (error: string) => ({ error, code: "bad_request" });

/** The body, an object. Undefined once it has been answered as unreadable. */
export async function objectBody(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<Record<string, unknown> | undefined> {
  const parsed = await readJsonBody(req, res, {
    maxBytes,
    invalidJsonResponse: badBody("Invalid JSON in request body"),
    tooLargeResponse: { error: "Payload too large", code: "too_long" },
  });
  if (!parsed.ok) return undefined;
  const { body } = parsed;
  if (typeof body === "object" && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  json(res, badBody("the body must be a JSON object"), 400);
  return undefined;
}
