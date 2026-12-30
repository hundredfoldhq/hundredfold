import type { ServerResponse } from "node:http";
import { initDb } from "../shared/db.js";
import { rosterClaudeAccounts } from "../shared/engine-limits-accounts.js";
import {
  USAGE_BUCKETS,
  USAGE_FILTERS,
  type UsageBucketSize,
  type UsageFilter,
} from "../shared/usage-analytics-wire.js";
import { planUsageBuckets } from "../sessions/usage-analytics-buckets.js";
import { UsageAnalyticsCancelled } from "../sessions/usage-analytics-pace.js";
import { readUsageAnalytics } from "../sessions/usage-analytics-store.js";
import type { Visibility } from "../calendar/privacy/readable.js";
import type { ApiContext } from "./api.js";
import { badRequest, json, type ParsedRoute } from "./route-helpers.js";

/**
 * `GET /api/usage/analytics` (docs/design/usage-analytics.md): tokens, cost, sessions, time and messages over a
 * range of local days, bucketed and filterable. Read-only, and the operator's: department-scoped sessions are refused
 * it in department-scope/rules.ts, board members never reach it (the member router has no such route) and the remote
 * MCP connector's profile does not list it. The answer holds counts, durations, costs and the names in `options`,
 * never message text, titles or session ids. It runs in slices, giving way to the rest of the gateway between
 * statements, one request at a time (sessions/usage-analytics-pace.ts).
 */

const MAX_FILTER_VALUES = 50;
const MAX_VALUE_LENGTH = 200;

type Parsed =
  | { ok: true; from: string; to: string; timeZone: string; bucket: UsageBucketSize; filters: Partial<Record<UsageFilter, string[]>> }
  | { ok: false; error: string };

/** One value, present exactly once. */
function single(url: URL, name: string, required: boolean): { value?: string; error?: string } {
  const all = url.searchParams.getAll(name);
  if (all.length > 1) return { error: `${name} must be given once` };
  if (all.length === 0) return required ? { error: `${name} is required` } : {};
  const value = all[0]!.trim();
  return value === "" ? { error: `${name} must not be empty` } : { value };
}

/** Each filter's values, de-duplicated, or why one is refused. */
function parseFilters(url: URL): { filters: Partial<Record<UsageFilter, string[]>> } | { error: string } {
  const filters: Partial<Record<UsageFilter, string[]>> = {};
  for (const name of USAGE_FILTERS) {
    const raw = url.searchParams.getAll(name);
    if (raw.length === 0) continue;
    const values = new Set<string>();
    for (const entry of raw) {
      const value = entry.trim();
      if (value === "" || /[\x00-\x1f\x7f]/.test(value)) return { error: `${name} must not be empty or hold control characters` };
      if (value.length > MAX_VALUE_LENGTH) return { error: `${name} values are at most ${MAX_VALUE_LENGTH} characters` };
      values.add(value);
    }
    if (values.size > MAX_FILTER_VALUES) return { error: `${name} takes at most ${MAX_FILTER_VALUES} values` };
    filters[name] = [...values];
  }
  return { filters };
}

function parseQuery(url: URL): Parsed {
  const named = { from: single(url, "from", true), to: single(url, "to", true), tz: single(url, "tz", true), bucket: single(url, "bucket", false) };
  for (const part of Object.values(named)) if (part.error) return { ok: false, error: part.error };
  const bucket = (named.bucket.value ?? "day") as UsageBucketSize;
  if (!(USAGE_BUCKETS as readonly string[]).includes(bucket)) return { ok: false, error: `bucket must be one of ${USAGE_BUCKETS.join(", ")}` };
  const parsed = parseFilters(url);
  if ("error" in parsed) return { ok: false, error: parsed.error };
  return { ok: true, from: named.from.value!, to: named.to.value!, timeZone: named.tz.value!, bucket, filters: parsed.filters };
}

async function getUsageAnalytics(res: ServerResponse, url: URL, context: ApiContext, visibility: () => Visibility): Promise<void> {
  const parsed = parseQuery(url);
  if (!parsed.ok) return badRequest(res, parsed.error);
  const buckets = planUsageBuckets(parsed.from, parsed.to, parsed.timeZone, parsed.bucket);
  if ("error" in buckets) return badRequest(res, buckets.error);
  const { orgRegistry } = await import("./org-registry.js");
  const departments = new Map<string, string>();
  // An agent of a private board the reader is not on counts as in no department: naming its own would name the board.
  const boards = visibility();
  for (const [name, employee] of orgRegistry(context.getConfig())) departments.set(name, boards.canReadBoard(employee.department) ? employee.department ?? "" : "");
  // Someone clicking through filters leaves requests behind: one whose client has gone is dropped, queued or running.
  let gone = res.destroyed;
  res.on("close", () => { gone = !res.writableFinished; });
  try {
    // The accounts are named as Limits names them, from the current config and roster.
    const claudeAccounts = rosterClaudeAccounts(context.getConfig());
    json(res, await readUsageAnalytics(initDb(), { ...parsed, buckets, departments, claudeAccounts }, { cancelled: () => gone }));
  } catch (error) {
    if (!(error instanceof UsageAnalyticsCancelled)) throw error;
  }
}

/** `/api/usage/analytics`. See route-helpers.ts for the domain-module contract. */
export async function handleUsageAnalyticsApi(res: ServerResponse, route: ParsedRoute, context: ApiContext, visibility: () => Visibility): Promise<boolean> {
  if (route.method !== "GET" || route.pathname !== "/api/usage/analytics") return false;
  await getUsageAnalytics(res, route.url, context, visibility);
  return true;
}
