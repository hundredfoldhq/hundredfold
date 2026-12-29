/**
 * The memory API (specs/017-memory-stores/contracts/memory-api.md), phase 1. Every route answers 404 while memory is
 * off. Who may call, and what they may use, is `access.ts`'s and `scope.ts`'s to say.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, matchRoute, notFound } from "../gateway/route-helpers.js";
import { CALLER_SESSION_HEADER, TOOL_CALL_HEADER } from "../mcp/identity.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { memoryCaller, type MemoryCaller } from "./access.js";
import { archiveEntry, editEntry, readEntry, restoreEntry } from "./entry-routes.js";
import { adopt, ADOPT_BODY_BYTES, reindex, status } from "./operator-routes.js";
import { presentEntry } from "./present.js";
import { provenanceViewer } from "./provenance.js";
import { forbidden, IDENTIFY_SESSION, NO_MEMORY, Refused } from "./refusals.js";
import { requestAccess } from "./request-access.js";
import { objectBody, type MemoryCall } from "./request.js";
import { memoryService } from "./runtime.js";
import { recall, scope, writeEntry } from "./store-routes.js";
import { MemoryError, type MemoryErrorCode } from "./types.js";

export interface MemoryApiDeps {
  getConfig(): HundredfoldConfig;
  home: string;
}

interface Target {
  method: string;
  pathname: string;
}

interface MemoryRoute {
  method: string;
  pattern: string;
  /** What kind of request it is, as a refusal records it. */
  kind: string;
  /** How much body it takes, when more than one entry's. */
  maxBytes?: number;
  /** Anything it changes, it changes before it first awaits. */
  run(call: MemoryCall): void | Promise<void>;
}

const ROUTES: readonly MemoryRoute[] = [
  { method: "GET", pattern: "/api/memory/scope", kind: "scope", run: scope },
  { method: "POST", pattern: "/api/memory/recall", kind: "recall", run: recall },
  { method: "POST", pattern: "/api/memory/entries", kind: "write", run: writeEntry },
  { method: "GET", pattern: "/api/memory/entries/:id", kind: "read", run: readEntry },
  { method: "PATCH", pattern: "/api/memory/entries/:id", kind: "edit", run: editEntry },
  { method: "POST", pattern: "/api/memory/entries/:id/archive", kind: "archive", run: archiveEntry },
  { method: "POST", pattern: "/api/memory/entries/:id/restore", kind: "restore", run: restoreEntry },
  { method: "GET", pattern: "/api/memory/status", kind: "status", run: status },
  { method: "POST", pattern: "/api/memory/adopt", kind: "adopt", maxBytes: ADOPT_BODY_BYTES, run: adopt },
  { method: "POST", pattern: "/api/memory/reindex", kind: "reindex", run: reindex },
];

interface Found {
  route: MemoryRoute;
  id: string;
}

function find({ method, pathname }: Target): Found | undefined {
  for (const route of ROUTES) {
    const params = route.method === method ? matchRoute(route.pattern, pathname) : null;
    if (params) return { route, id: params.id ?? "" };
  }
  return undefined;
}

/** Nobody is known to have asked, so it is logged and not recorded. */
function refuseUnknown(res: ServerResponse, route: MemoryRoute): void {
  logger.warn(`Refused ${route.method} ${route.pattern}: the request names no session this gateway can verify, and no signed-in person`);
  json(res, { error: IDENTIFY_SESSION, code: "identify_session" }, 403);
}

/**
 * A request that claims to be a session and does not verify, on a memory route: answered here as memory answers it,
 * ahead of the gateway's own refusal of such a request. False while memory is off and for any other request.
 */
export function refuseUnverifiedMemoryCaller(req: IncomingMessage, res: ServerResponse, target: Target, deps: MemoryApiDeps): boolean {
  if (req.headers[CALLER_SESSION_HEADER] === undefined && req.headers[TOOL_CALL_HEADER] === undefined) return false;
  const found = find(target);
  if (!found || !memoryOn(deps.getConfig()) || memoryCaller(initDb(), req.headers, deps.home)) return false;
  refuseUnknown(res, found.route);
  return true;
}

const STATUS: Record<MemoryErrorCode, number> = {
  bad_request: 400, too_long: 413, not_found: 404, store_not_available: 403, store_closed: 409, pinned: 403, version_conflict: 409,
  namespace_in_use: 409,
};

/** What the service would not do, as the contract says it. */
function serviceAnswer(call: MemoryCall, error: MemoryError): void {
  if (error.code === "pinned") throw forbidden("not_allowed", "This entry is pinned, so only a person may change it.", { entryId: call.id });
  const current = error.current ? { current: presentEntry(call.presenting, error.current) } : {};
  json(call.res, { error: error.message, code: error.code, ...current }, STATUS[error.code]);
}

function refuse(call: MemoryCall, route: MemoryRoute, refusal: Refused): void {
  const { record, store, target, entryId } = refusal.about;
  if (record) {
    call.service.recordRefusal({
      store: call.access.filedUnder(store ?? null), by: call.access.by, rule: refusal.code,
      request: { kind: route.kind, route: `${route.method} ${route.pattern}` }, target, entryId,
    });
  }
  json(call.res, { error: refusal.message, code: refusal.code }, refusal.status);
}

/** A session that has no memory is refused everything but the question of what it has (plan M14). */
function mustHaveMemory(call: MemoryCall, route: MemoryRoute): void {
  if (call.caller.kind !== "session") return;
  // A held session has no memory at all (FR-015a).
  if (!call.access.scope) throw forbidden("not_allowed", "Memory is not available to this session.");
  const { noMemory } = call.access.scope;
  if (noMemory === null || route.kind === "scope") return;
  // Only an entry that is there is named in the record: an id is whatever the request says it is.
  const entryId = call.id && call.service.storeOf(call.id) !== null ? call.id : undefined;
  throw forbidden(noMemory === "private" ? "private_mark" : "not_allowed", NO_MEMORY[noMemory], { entryId });
}

async function answer(call: MemoryCall, route: MemoryRoute): Promise<void> {
  try {
    mustHaveMemory(call, route);
    try {
      await route.run(call);
    } catch (error) {
      if (!(error instanceof MemoryError)) throw error;
      serviceAnswer(call, error);
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    refuse(call, route, error);
  }
}

function callOf(res: ServerResponse, caller: MemoryCaller, found: Found, config: HundredfoldConfig, input: Record<string, unknown>): MemoryCall {
  const db = initDb();
  return {
    res, db, caller, input, id: found.id,
    service: memoryService(),
    access: requestAccess(db, caller),
    presenting: { db, config, viewer: provenanceViewer(db, caller) },
  };
}

/** Answer a memory route; false when the request is none. */
export async function handleMemoryApi(req: IncomingMessage, res: ServerResponse, target: Target, deps: MemoryApiDeps): Promise<boolean> {
  const found = find(target);
  if (!found) return false;
  if (!memoryOn(deps.getConfig())) {
    notFound(res);
    return true;
  }
  // Who is asking as the request arrives: only a person is given room for a large body.
  const first = memoryCaller(initDb(), req.headers, deps.home);
  if (!first) {
    refuseUnknown(res, found.route);
    return true;
  }
  const input = found.route.method === "GET" ? {} : await objectBody(req, res, found.route.maxBytes !== undefined && first.kind === "person" ? found.route.maxBytes : undefined);
  if (!input) return true;
  // A body can be long in coming: who is asking, and what they may use, is decided only once it is all here, and
  // nothing is awaited between that and what the request changes (plan M14: a store closes at once).
  const config = deps.getConfig();
  const caller = memoryCaller(initDb(), req.headers, deps.home);
  if (!memoryOn(config)) notFound(res);
  else if (!caller) refuseUnknown(res, found.route);
  else await answer(callOf(res, caller, found, config, input), found.route);
  return true;
}
