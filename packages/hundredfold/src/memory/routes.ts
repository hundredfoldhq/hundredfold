/**
 * The memory API (specs/017-memory-stores/contracts/memory-api.md). Every route answers 404 while memory is off. Who may
 * call, and what they may use, is `access.ts`'s and `scope.ts`'s to say. A board member has those that are a person's
 * on routes of their own (accounts/member-memory.ts).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { json, matchRoute, notFound } from "../gateway/route-helpers.js";
import { CALLER_SESSION_HEADER, TOOL_CALL_HEADER } from "../mcp/identity.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { memoryOn } from "../shared/memory-config.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { memoryCaller, type MemoryCaller } from "./access.js";
import { pinnedBySession } from "./activity.js";
import { bulkMove, MOVES_BODY_BYTES } from "./bulk-move.js";
import { findEntry } from "./entries.js";
import { archiveEntry, deleteEntry, editEntry, moveEntry, pinEntry, readEntry, restoreEntry } from "./entry-routes.js";
import { adopt, ADOPT_BODY_BYTES, reindex, status } from "./operator-routes.js";
import { listActivity, listEntries, listStores } from "./page-routes.js";
import { presentEntry } from "./present.js";
import { provenanceViewer } from "./provenance.js";
import { ANOTHER_STORE, forbidden, IDENTIFY_SESSION, NO_MEMORY, notAllowed, Refused } from "./refusals.js";
import { requestAccess } from "./request-access.js";
import { objectBody, type MemoryCall } from "./request.js";
import { DECIDE_BODY_BYTES, decideReview, listReview, postSuggestion } from "./review-routes.js";
import { memoryService } from "./runtime.js";
import { privateRead, recall, scope, writeEntry } from "./store-routes.js";
import { COMPANY_STORE, MemoryError, type MemoryErrorCode } from "./types.js";

export interface MemoryApiDeps {
  getConfig(): HundredfoldConfig;
  home: string;
  /** Says that a personal board was made for a first deposit. */
  emit?: GatewayEmit;
}

interface Target {
  method: string;
  pathname: string;
}

export interface MemoryRoute {
  method: string;
  pattern: string;
  /** What kind of request it is, as a refusal records it. */
  kind: string;
  /** A board member has it too, by their role on each store. */
  member?: true;
  /** How much body it takes, when more than one entry's. */
  maxBytes?: number;
  /**
   * Anything it changes, it changes before it first awaits, or asks again who is calling after each await and before
   * the next change.
   */
  run(call: MemoryCall): void | Promise<void>;
}

export const MEMORY_ROUTES: readonly MemoryRoute[] = [
  { method: "GET", pattern: "/api/memory/scope", kind: "scope", run: scope },
  { method: "POST", pattern: "/api/memory/recall", kind: "recall", run: recall },
  { method: "GET", pattern: "/api/memory/entries", kind: "list", member: true, run: listEntries },
  { method: "POST", pattern: "/api/memory/entries", kind: "write", member: true, run: writeEntry },
  { method: "GET", pattern: "/api/memory/stores", kind: "stores", member: true, run: listStores },
  { method: "GET", pattern: "/api/memory/activity", kind: "activity", member: true, run: listActivity },
  { method: "GET", pattern: "/api/memory/entries/:id", kind: "read", member: true, run: readEntry },
  { method: "PATCH", pattern: "/api/memory/entries/:id", kind: "edit", member: true, run: editEntry },
  { method: "DELETE", pattern: "/api/memory/entries/:id", kind: "delete", member: true, run: deleteEntry },
  { method: "POST", pattern: "/api/memory/entries/:id/archive", kind: "archive", member: true, run: archiveEntry },
  { method: "POST", pattern: "/api/memory/entries/:id/restore", kind: "restore", member: true, run: restoreEntry },
  { method: "PUT", pattern: "/api/memory/entries/:id/pin", kind: "pin", member: true, run: pinEntry },
  { method: "POST", pattern: "/api/memory/entries/:id/move", kind: "move", member: true, run: moveEntry },
  { method: "POST", pattern: "/api/memory/moves", kind: "moves", maxBytes: MOVES_BODY_BYTES, run: bulkMove },
  { method: "GET", pattern: "/api/memory/review", kind: "review", member: true, run: listReview },
  { method: "POST", pattern: "/api/memory/review/decide", kind: "decide", member: true, maxBytes: DECIDE_BODY_BYTES, run: decideReview },
  { method: "POST", pattern: "/api/memory/suggestions", kind: "suggest", member: true, run: postSuggestion },
  { method: "GET", pattern: "/api/memory/status", kind: "status", run: status },
  { method: "POST", pattern: "/api/memory/adopt", kind: "adopt", maxBytes: ADOPT_BODY_BYTES, run: adopt },
  { method: "POST", pattern: "/api/memory/reindex", kind: "reindex", run: reindex },
];

interface Found {
  route: MemoryRoute;
  id: string;
}

function find({ method, pathname }: Target): Found | undefined {
  for (const route of MEMORY_ROUTES) {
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
  not_archived: 409,
  namespace_in_use: 409,
};

/** A session can take off an agent's pin in the store it pins in, and then make its change. Any other is a person's. */
function pinnedRefusal({ db, id, access }: MemoryCall): string {
  const row = findEntry(db, id);
  return row && access.pin.includes(row.store) && pinnedBySession(db, id)
    ? "This entry is pinned. Unpin it first, then change it."
    : "This entry is pinned, so only a person may change it.";
}

/** What the service would not do, as the contract says it. */
function serviceAnswer(call: MemoryCall, error: MemoryError): void {
  if (error.code === "pinned") throw forbidden("not_allowed", pinnedRefusal(call), { entryId: call.id });
  const current = error.current ? { ...privateRead(call, [error.current.store]), current: presentEntry(call.presenting, error.current) } : {};
  json(call.res, { error: error.message, code: error.code, ...current }, STATUS[error.code]);
}

function refuse(call: MemoryCall, route: MemoryRoute, refusal: Refused): void {
  const { record, unnamed } = refusal.about;
  if (record) {
    // Over nothing that can be named, a person's line is the company's readers' to see.
    const { store, target, entryId } = unnamed ? { store: COMPANY_STORE, target: ANOTHER_STORE, entryId: undefined } : refusal.about;
    call.service.recordRefusal({
      store: call.access.filedUnder(store ?? null), by: call.access.by, rule: refusal.code,
      request: { kind: route.kind, route: `${route.method} ${route.pattern}` }, target, entryId,
    });
  }
  json(call.res, { error: refusal.message, code: refusal.code }, refusal.status);
}

/** A session that has no memory is refused everything but the question of what it has (FR-005c). */
function mustHaveMemory(call: MemoryCall, route: MemoryRoute): void {
  if (call.caller.kind !== "session") return;
  // A held session has no memory at all (FR-015a).
  if (!call.access.scope) throw notAllowed("Memory is not available to this session.");
  const { noMemory } = call.access.scope;
  if (noMemory === null || route.kind === "scope") return;
  // It may read no store, so an entry it asks for is named no more than one that is not there.
  throw notAllowed(NO_MEMORY[noMemory], call.id ? { unnamed: true } : {});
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

export interface Asking {
  req: IncomingMessage;
  res: ServerResponse;
  getConfig(): HundredfoldConfig;
  emit?: GatewayEmit;
  /** Who is asking as things stand, or null when nobody is known. */
  identify(): MemoryCaller | null;
  id: string;
  query: URLSearchParams;
}

/** The request as it stands now, or undefined once it has been answered that nobody asks or memory is off. */
function open(asking: Asking, route: MemoryRoute, input: Record<string, unknown>): ReturnType<MemoryCall["again"]> {
  const { res, id, query } = asking;
  const config = asking.getConfig();
  if (!memoryOn(config)) return void notFound(res);
  const caller = asking.identify();
  if (!caller) return void refuseUnknown(res, route);
  const db = initDb();
  const call: NonNullable<ReturnType<MemoryCall["again"]>> = {
    res, db, caller, input, id, query,
    host: { getConfig: asking.getConfig, emit: asking.emit },
    service: memoryService(),
    access: requestAccess(db, caller),
    presenting: { db, config, viewer: provenanceViewer(db, caller) },
    again: () => open(asking, route, input),
    answer: (run) => answer(call, { ...route, run: () => run() }),
  };
  return call;
}

/** Answer one memory route for whoever `identify` finds. Memory is on and someone was asking when this is called. */
export async function serveMemoryRoute(asking: Asking, route: MemoryRoute): Promise<void> {
  // Only a person is given room for a large body.
  const room = route.maxBytes !== undefined && asking.identify()?.kind === "person" ? route.maxBytes : undefined;
  const input = route.method === "GET" ? {} : await objectBody(asking.req, asking.res, room);
  if (!input) return;
  // A body can be long in coming: who is asking, and what they may use, is decided only once it is all here, and
  // nothing is awaited between that and what the request changes (plan M14: a store closes at once).
  const call = open(asking, route, input);
  if (call) await answer(call, route);
}

/** Answer a memory route; false when the request is none. */
export async function handleMemoryApi(req: IncomingMessage, res: ServerResponse, target: Target, deps: MemoryApiDeps): Promise<boolean> {
  const found = find(target);
  if (!found) return false;
  if (!memoryOn(deps.getConfig())) {
    notFound(res);
    return true;
  }
  const identify = (): MemoryCaller | null => memoryCaller(initDb(), req.headers, deps.home);
  if (!identify()) {
    refuseUnknown(res, found.route);
    return true;
  }
  const query = new URL(req.url || "/", "http://localhost").searchParams;
  await serveMemoryRoute({ req, res, getConfig: deps.getConfig, emit: deps.emit, identify, id: found.id, query }, found.route);
  return true;
}
