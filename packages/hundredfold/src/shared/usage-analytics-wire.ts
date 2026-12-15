/**
 * Usage analytics: what `GET /api/usage/analytics` takes and answers, shared by the gateway and the web.
 * See docs/design/usage-analytics.md for what each figure means.
 *
 * Like `fallback-chain-wire.ts`, this module is a pure leaf with no imports: `packages/web` aliases it as
 * `@hundredfold/usage-analytics-wire`.
 */

export const USAGE_BUCKETS = ["day", "week", "month"] as const;
export type UsageBucketSize = (typeof USAGE_BUCKETS)[number];

/** Where a session came from, first match wins in this order (see `usageSourceSql`). `cron` is all that starts by itself: cron jobs, calendar runs and board hooks. */
export const USAGE_SOURCES = ["cron", "connector", "todo", "agent", "web"] as const;
export type UsageSource = (typeof USAGE_SOURCES)[number];

/** The `employee` and `department` value for sessions that have none, and the `model` value for turns whose model was never named. */
export const USAGE_NONE = "__none__";

/** The most buckets one answer holds. A range that needs more is refused, so the caller picks a wider bucket. */
export const USAGE_MAX_BUCKETS = 400;

/** The query parameters that filter. Each may repeat: values of one are OR-ed, the filters are AND-ed. */
export const USAGE_FILTERS = ["engine", "model", "employee", "department", "source"] as const;
export type UsageFilter = (typeof USAGE_FILTERS)[number];

/** Tokens by kind. The four kinds never overlap, so `total` is their sum. */
export interface UsageTokens {
  /** Input tokens neither read from nor written to a cache. */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
}

/** What the per-turn ledger adds up to. */
export interface UsageSpend {
  tokens: UsageTokens;
  /** Recorded cost in US dollars. Null when nothing here has a known cost, which is not the same as free. */
  cost: number | null;
  turns: number;
  /** Of `turns`, those whose engine reported no token count. They are missing from `tokens`. */
  turnsWithoutTokens: number;
}

/** What is counted from sessions and messages, plus the time engines spent on turns. */
export interface UsageActivity {
  /** Sessions started. */
  sessions: number;
  /** Wall-clock time an engine was working on a turn, in milliseconds. */
  activeMs: number;
  messages: { toAgents: number; fromAgents: number };
}

export interface UsageBucket extends UsageSpend, UsageActivity {
  /** First local day of the bucket, YYYY-MM-DD. The first bucket starts at `range.from` even mid-week or mid-month. */
  start: string;
  /** Last local day of the bucket, inclusive. */
  end: string;
}

export interface UsageGroup extends UsageSpend {
  /** The engine or model id, or `USAGE_NONE` for turns whose model was never named. */
  key: string;
}

export interface UsageAnalytics {
  range: { from: string; to: string; timeZone: string; bucket: UsageBucketSize };
  /** When the oldest recorded token count was recorded (ISO-8601), or null when there is none. Earlier days have none. */
  tokensSince: string | null;
  totals: UsageSpend & UsageActivity;
  /** Every bucket of the range in order, empty ones included. */
  buckets: UsageBucket[];
  /** Largest first. */
  byEngine: UsageGroup[];
  byModel: UsageGroup[];
  /** What each filter can be set to: every value seen in the date range, whatever the other filters say. */
  options: Record<UsageFilter, string[]>;
}
