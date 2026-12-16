import type Database from "better-sqlite3";

/**
 * Rows for the usage analytics tests, written straight to the tables: the ledger's writer is another change, and
 * what matters here is what the queries read. Every value has a default, so a test names only what it is about.
 */

let counter = 0;
const next = (): number => ++counter;

export interface SeedSession {
  id?: string;
  engine?: string;
  model?: string | null;
  employee?: string | null;
  source?: string;
  title?: string | null;
  /** ISO-8601 or epoch ms. */
  createdAt?: string | number;
  workItemId?: string | null;
  parentSessionId?: string | null;
}

export function seedSession(db: Database.Database, input: SeedSession = {}): string {
  const id = input.id ?? `session-${next()}`;
  const created = typeof input.createdAt === "number" ? new Date(input.createdAt).toISOString() : input.createdAt ?? new Date(0).toISOString();
  db.prepare(
    `INSERT INTO sessions (id, engine, source, source_ref, employee, model, title, work_item_id, parent_session_id, created_at, last_activity)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, input.engine ?? "claude", input.source ?? "web", `ref-${id}`, input.employee ?? null, input.model ?? null,
    input.title ?? null, input.workItemId ?? null, input.parentSessionId ?? null, created, created,
  );
  return id;
}

export interface SeedTurn {
  turnId?: string;
  sessionId?: string;
  engine?: string;
  /** The login the turn ran on; NULL (the default) is not known. */
  account?: string | null;
  model?: string | null;
  employee?: string | null;
  source?: string;
  atMs: number;
  turns?: number;
  durationMs?: number | null;
  input?: number | null;
  output?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
  cost?: number | null;
}

export function seedTurn(db: Database.Database, input: SeedTurn): void {
  db.prepare(
    `INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, duration_ms,
                             input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, account)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.turnId ?? `turn-${next()}`, input.sessionId ?? "gone", input.engine ?? "claude", input.model ?? null, input.employee ?? null,
    input.source ?? "web", input.atMs, input.turns ?? 1, input.durationMs ?? null,
    input.input ?? null, input.output ?? null, input.cacheRead ?? null, input.cacheWrite ?? null, input.cost ?? null, input.account ?? null,
  );
}

export interface SeedMessage {
  sessionId: string;
  role?: string;
  content?: string;
  at: number;
  seq?: number | null;
  toolCall?: string | null;
  blocks?: string | null;
  partial?: number | null;
}

export function seedMessage(db: Database.Database, input: SeedMessage): void {
  db.prepare(
    "INSERT INTO messages (id, session_id, role, content, timestamp, seq, tool_call, blocks, partial) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    `message-${next()}`, input.sessionId, input.role ?? "user", input.content ?? "text", input.at,
    input.seq ?? null, input.toolCall ?? null, input.blocks ?? null, input.partial ?? null,
  );
}
