import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { initDb } from "../shared/db.js";
import { hideSecretValue, scrubSecretValues } from "../shared/secret-values.js";

/**
 * Webhook secrets and the history of calls (research R8). Everything written to the history passes through here, so the
 * masking and cutting of data-model hold for every row.
 */

export const HISTORY_CALLS = 100;
export const HISTORY_MS = 14 * 24 * 60 * 60_000;
export const HISTORY_BODY_BYTES = 64 * 1024;

/** The Cloudflare Access ones are credentials too: `/mcp` accepts its assertion, and any session may read history. */
const MASKED_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "cf-access-jwt-assertion", "cf-access-client-secret"]);

export interface WebhookSecret {
  secret: string;
  createdAt: number;
}

const newSecret = () => randomBytes(32).toString("base64url");

export function secretOf(appId: string, name: string): WebhookSecret | null {
  const row = initDb().prepare("SELECT secret, created_at AS createdAt FROM app_webhook_secrets WHERE app_id = ? AND name = ?").get(appId, name) as WebhookSecret | undefined;
  if (row) hideSecretValue(row.secret);
  return row ?? null;
}

/** The webhook's secret, made now if it has none. */
export function ensureSecret(appId: string, name: string): WebhookSecret {
  const found = secretOf(appId, name);
  if (found) return found;
  initDb().prepare("INSERT OR IGNORE INTO app_webhook_secrets (app_id, name, secret, created_at) VALUES (?, ?, ?, ?)").run(appId, name, newSecret(), Date.now());
  return secretOf(appId, name)!;
}

export function rotateSecret(appId: string, name: string): WebhookSecret {
  // The old one stays hidden: it may still be in a body on its way to the history.
  secretOf(appId, name);
  initDb()
    .prepare("INSERT INTO app_webhook_secrets (app_id, name, secret, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(app_id, name) DO UPDATE SET secret = excluded.secret, created_at = excluded.created_at")
    .run(appId, name, newSecret(), Date.now());
  return secretOf(appId, name)!;
}

/** Hide every stored secret before anything is logged. */
export function loadSecretValues(): void {
  for (const secret of initDb().prepare("SELECT secret FROM app_webhook_secrets").pluck().all() as string[]) hideSecretValue(secret);
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Compared as digests, in constant time; a webhook that does not exist costs the same as a wrong secret. */
export function secretMatches(appId: string, name: string, given: string): boolean {
  const stored = secretOf(appId, name);
  const equal = timingSafeEqual(digest(given), digest(stored?.secret ?? ""));
  return equal && stored !== null;
}

export interface NewCall {
  appId: string;
  name: string;
  at: number;
  method: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  body: Buffer;
  /** The body was cut before it got here, at the request cap. */
  cut?: boolean;
  status: number;
  durationMs: number;
  error?: string;
}

function maskedHeaders(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, MASKED_HEADERS.has(name.toLowerCase()) ? "[masked]" : value]));
}

/** The first 64 KB of the body as text, secrets taken out of the whole of it first so no part of one is left at the cut. */
function historyBody(body: Buffer): { text: string; truncated: boolean } {
  const text = scrubSecretValues(body.toString("utf8"));
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= HISTORY_BODY_BYTES) return { text, truncated: false };
  // A streaming decode leaves out a character the cut went through.
  return { text: new TextDecoder().decode(bytes.subarray(0, HISTORY_BODY_BYTES), { stream: true }), truncated: true };
}

export function recordCall(call: NewCall): void {
  const db = initDb();
  const body = historyBody(call.body);
  db.transaction(() => {
    db.prepare(
      "INSERT INTO app_webhook_calls (id, app_id, name, at, method, headers, query, body, body_truncated, status, duration_ms, error) VALUES (@id, @appId, @name, @at, @method, @headers, @query, @body, @truncated, @status, @durationMs, @error)",
    ).run({
      id: randomUUID(),
      appId: call.appId,
      name: call.name,
      at: call.at,
      method: call.method,
      headers: scrubSecretValues(JSON.stringify(maskedHeaders(call.headers))),
      query: scrubSecretValues(JSON.stringify(call.query)),
      body: body.text,
      truncated: body.truncated || call.cut ? 1 : 0,
      status: call.status,
      durationMs: call.durationMs,
      error: call.error === undefined ? null : scrubSecretValues(call.error).slice(0, 2_000),
    });
    db.prepare(
      "DELETE FROM app_webhook_calls WHERE app_id = @appId AND name = @name AND (at < @oldest OR rowid NOT IN (SELECT rowid FROM app_webhook_calls WHERE app_id = @appId AND name = @name ORDER BY at DESC, rowid DESC LIMIT @keep))",
    ).run({ appId: call.appId, name: call.name, oldest: Date.now() - HISTORY_MS, keep: HISTORY_CALLS });
  })();
}

/** Drop what is past 14 days, for webhooks nothing has called since. */
export function pruneCalls(): void {
  initDb().prepare("DELETE FROM app_webhook_calls WHERE at < ?").run(Date.now() - HISTORY_MS);
}

export interface CallSummary {
  id: string;
  at: number;
  method: string;
  status: number;
  durationMs: number;
  error?: string;
}

export interface CallDetail extends CallSummary {
  headers: Record<string, string>;
  query: Record<string, string>;
  body: string;
  bodyTruncated: boolean;
}

const SUMMARY_COLUMNS = "id, at, method, status, duration_ms AS durationMs, error";

type SummaryRow = Omit<CallSummary, "error"> & { error: string | null };

const summaryOf = ({ error, ...row }: SummaryRow): CallSummary => ({ ...row, ...(error === null ? {} : { error }) });

/** Newest first. */
export function listCalls(appId: string, name: string, limit: number): CallSummary[] {
  const rows = initDb()
    .prepare(`SELECT ${SUMMARY_COLUMNS} FROM app_webhook_calls WHERE app_id = ? AND name = ? AND at >= ? ORDER BY at DESC, rowid DESC LIMIT ?`)
    .all(appId, name, Date.now() - HISTORY_MS, limit) as SummaryRow[];
  return rows.map(summaryOf);
}

export function getCall(appId: string, name: string, id: string): CallDetail | null {
  const row = initDb()
    .prepare(`SELECT ${SUMMARY_COLUMNS}, headers, query, body, body_truncated AS bodyTruncated FROM app_webhook_calls WHERE app_id = ? AND name = ? AND id = ? AND at >= ?`)
    .get(appId, name, id, Date.now() - HISTORY_MS) as (SummaryRow & { headers: string; query: string; body: string; bodyTruncated: number }) | undefined;
  if (!row) return null;
  const { headers, query, body, bodyTruncated, ...summary } = row;
  return { ...summaryOf(summary), headers: JSON.parse(headers), query: JSON.parse(query), body, bodyTruncated: bodyTruncated === 1 };
}
