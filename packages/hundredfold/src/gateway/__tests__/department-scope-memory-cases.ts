import { context } from "./department-scope-harness.js";
import type { CaseBuilder, Req } from "./department-scope-matrix-cases.js";

/**
 * The memory rows of the scoped-caller table. The routes answer 404 while memory is off, so the first of these rows
 * turns it on; they are last in the table for that reason.
 */

const UNKNOWN = "mem_000000000000";
const UNAVAILABLE = /not available to this session/;

let on = false;
function memoryOn(): void {
  if (on) return;
  on = true;
  const plain = context.getConfig;
  context.getConfig = () => ({ ...plain(), memory: { enabled: true, backend: { type: "mem0", url: "http://127.0.0.1:1", apiKey: "test-key" } } });
}

/** One entry in the store of side-project, the caller's department, and one in engineering's. */
async function entries(): Promise<{ mine: string; theirs: string }> {
  memoryOn();
  const { memoryService } = await import("../../memory/runtime.js");
  const write = (department: string) => {
    const store = `board:${department}`;
    return memoryService().write({ stores: [store], store, text: "a matrix entry", by: { kind: "person", id: "@operator" } }).id;
  };
  return { mine: write("side-project"), theirs: write("engineering") };
}

const byId = (method: string, suffix: string, allowStatus: number, body?: unknown): CaseBuilder => async () => {
  const { mine, theirs } = await entries();
  const at = (id: string): Req => [method, `/api/memory/entries/${id}${suffix}`, body];
  return { allow: at(mine), allowStatus, refuse: { kind: "unknown", req: at(theirs), like: at(UNKNOWN), ids: [theirs, UNKNOWN] } };
};

const naming = (route: string, allowStatus: number, body: Record<string, unknown>): CaseBuilder => () => {
  memoryOn();
  return {
    allow: ["POST", route, body],
    allowStatus,
    refuse: { kind: "forbidden", req: ["POST", route, { ...body, store: "board:engineering" }], reason: UNAVAILABLE },
  };
};

/** The page's lists are a person's: a session is refused each, whatever it asks. */
const forPeople = (route: string, reason = /for people/): CaseBuilder => () => {
  memoryOn();
  return { allow: ["GET", route], allowStatus: 403, refuse: { kind: "forbidden", req: ["GET", route], reason } };
};

/** A route no session is served, whatever store it names. */
const operators = (route: string, body: Record<string, unknown>): CaseBuilder => () => {
  memoryOn();
  return { allow: ["POST", route, body], allowStatus: 403, refuse: { kind: "forbidden", req: ["POST", route, body], reason: /for the operator/ } };
};

export const MEMORY_CASES: Record<string, CaseBuilder> = {
  "GET /api/memory/scope": () => {
    memoryOn();
    const check = (body: { writeStore: { id: string }; recall: Array<{ id: string }> }) => {
      if (body.writeStore.id !== "board:side-project" || body.recall.some((store) => store.id === "board:engineering")) throw new Error("another department's store");
    };
    return { allow: ["GET", "/api/memory/scope"], allowStatus: 200, refuse: { kind: "narrowed", req: ["GET", "/api/memory/scope"], check } };
  },
  // No session reads the status.
  "GET /api/memory/status": () => {
    memoryOn();
    return { allow: ["GET", "/api/memory/status"], allowStatus: 403, refuse: { kind: "forbidden", req: ["GET", "/api/memory/status"], reason: /for the operator/ } };
  },
  "POST /api/memory/recall": naming("/api/memory/recall", 200, { query: "matrix" }),
  "POST /api/memory/adopt": operators("/api/memory/adopt", { store: "company", namespace: "a-bank", entries: [] }),
  "POST /api/memory/reindex": operators("/api/memory/reindex", {}),
  "POST /api/memory/entries": naming("/api/memory/entries", 201, { text: "a matrix fact" }),
  "GET /api/memory/entries/:id": byId("GET", "", 200),
  "PATCH /api/memory/entries/:id": byId("PATCH", "", 200, { text: "edited", version: 1 }),
  "POST /api/memory/entries/:id/archive": byId("POST", "/archive", 200, { version: 1 }),
  // Restoring is a person's, so a session is refused its own department's entry too.
  "POST /api/memory/entries/:id/restore": byId("POST", "/restore", 403, { version: 1 }),
  "GET /api/memory/entries": forPeople("/api/memory/entries"),
  "GET /api/memory/stores": forPeople("/api/memory/stores"),
  "GET /api/memory/activity": forPeople("/api/memory/activity"),
  // A session pins in its own store.
  "PUT /api/memory/entries/:id/pin": byId("PUT", "/pin", 200, { pinned: true }),
  // These are for people.
  "POST /api/memory/entries/:id/move": byId("POST", "/move", 403, { store: "company", version: 1 }),
  "DELETE /api/memory/entries/:id": byId("DELETE", "", 403, { version: 1, confirm: true }),
  // Moving many at once is the operator's, and the review list is for people.
  "POST /api/memory/moves": operators("/api/memory/moves", { to: "company", ids: [UNKNOWN], dryRun: true }),
  "GET /api/memory/review": forPeople("/api/memory/review", /review list is for people/),
  "POST /api/memory/review/decide": () => {
    memoryOn();
    const request: Req = ["POST", "/api/memory/review/decide", { decisions: [{ id: "mss_000000000000", decision: "reject" }] }];
    return { allow: request, allowStatus: 403, refuse: { kind: "forbidden", req: request, reason: /for people/ } };
  },
  // A session suggests for its own department's entry, and another's is as one there is none of.
  "POST /api/memory/suggestions": async () => {
    const { mine, theirs } = await entries();
    const at = (entryId: string): Req => ["POST", "/api/memory/suggestions", { entryId, target: "company" }];
    return { allow: at(mine), allowStatus: 201, refuse: { kind: "unknown", req: at(theirs), like: at(UNKNOWN), ids: [theirs, UNKNOWN] } };
  },
};
