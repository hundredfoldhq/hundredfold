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

/** The `employee` and `department` value for sessions that have none, the `model` value for turns whose model was never named, and the `account` value for turns recorded before the gateway kept which login they ran on. */
export const USAGE_NONE = "__none__";

/** The most buckets one answer holds. A range that needs more is refused, so the caller picks a wider bucket. */
export const USAGE_MAX_BUCKETS = 400;

/** How many groups of each ranking carry `perBucket`. The rest of a bucket is its own total less theirs. */
export const USAGE_MAX_SERIES = 7;

/** The query parameters that filter. Each may repeat: values of one are OR-ed, the filters are AND-ed. */
export const USAGE_FILTERS = ["engine", "account", "model", "employee", "department", "source"] as const;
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

/**
 * Who a message was from and to. Written down when the message is sent, so older messages have no kind.
 * - `operatorToAgent`: typed or spoken by the operator.
 * - `agentToOperator`: an agent's reply in a session no other session is waiting on.
 * - `agentToAgent`: a message one session sent another, a brief that started a delegated or spawned session, a child's report to its parent, and a reply in a session that reports to another.
 * - `systemToAgent`: what the gateway itself sent an agent: the prompt that starts a Todo's session or a scheduled run, an inbound connector message, and the notices it relays.
 */
export const MESSAGE_KINDS = ["operatorToAgent", "agentToOperator", "agentToAgent", "systemToAgent"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/**
 * Things that went wrong, counted and never described. A message that did not reach its session (`notDelivered`: a queued
 * one withdrawn, cancelled or replaced, a scheduled one that failed, a send a guard refused), a turn that ended in an
 * error (`turnError`), and a turn stopped by a rate or usage limit (`limitStop`).
 */
export const PROBLEM_KINDS = ["notDelivered", "turnError", "limitStop"] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** Messages by kind, plus the ones sent before kinds were written down. */
export type MessageKindCounts = Record<MessageKind, number> & { unrecorded: number };

/** Todo comments, by who wrote them. System comments are left out. */
export interface UsageComments {
  byOperator: number;
  byAgents: number;
}

/** What is counted from sessions and messages, plus the time engines spent on turns. */
export interface UsageActivity {
  /** Sessions started. */
  sessions: number;
  /** Wall-clock time an engine was working on a turn, in milliseconds. */
  activeMs: number;
  /** Every message row in an agent's session by its role, as before kinds: "user" rows to agents, "assistant" rows from them. */
  messages: { toAgents: number; fromAgents: number };
  /** The same messages by who sent them and to whom. `unrecorded` is `messages` from before `messageKindsSince`. */
  messageKinds: MessageKindCounts;
  problems: Record<ProblemKind, number>;
  /** Todo comments. They follow the date, employee and department filters, and ignore the others, which comments have no value for. */
  comments: UsageComments;
}

export interface UsageBucket extends UsageSpend, UsageActivity {
  /** First local day of the bucket, YYYY-MM-DD. The first bucket starts at `range.from` even mid-week or mid-month. */
  start: string;
  /** Last local day of the bucket, inclusive. */
  end: string;
}

export interface UsageGroup extends UsageSpend {
  /** The engine, model or account, or `USAGE_NONE` for turns whose model was never named or whose account is not known. */
  key: string;
  /** Its tokens in each of `buckets`, in the same order. Null past the first `USAGE_MAX_SERIES` of a ranking. */
  perBucket: UsageTokens[] | null;
}

/** One login's share. `byEngine`'s figures for an engine are the sum of its accounts' here. */
export interface UsageAccountGroup extends UsageGroup {
  /** The engine the login is for. An engine can have a `USAGE_NONE` account of its own, so `engine` and `key` together are unique. */
  engine: string;
  /** What it spent on each model, largest first. */
  byModel: Array<UsageSpend & { key: string }>;
}

/** What an account key stands for. */
export interface UsageAccount {
  key: string;
  engine: string;
  /**
   * What tells it from the other logins of its machine, never the destination again: the name config gives it, else an
   * opencode login's provider, else a Claude login's profile directory name, else null. Where two logins of an engine
   * would share a name and a host, the suffix of the key is the name of those.
   */
  name: string | null;
  /** The ssh destination of a login on another machine, `user@host`, or `host` when no user is set, whatever the engine. Null for the gateway's own machine. */
  host: string | null;
}

export interface UsageAnalytics {
  range: { from: string; to: string; timeZone: string; bucket: UsageBucketSize };
  /** When the oldest recorded token count was recorded (ISO-8601), or null when there is none. Earlier days have none. */
  tokensSince: string | null;
  /** When message kinds and problems began to be recorded (ISO-8601), or null when nothing ever was. Earlier messages are `unrecorded`. */
  messageKindsSince: string | null;
  totals: UsageSpend & UsageActivity;
  /** Every bucket of the range in order, empty ones included. */
  buckets: UsageBucket[];
  /** Largest first. */
  byEngine: UsageGroup[];
  byModel: UsageGroup[];
  /** Every engine's logins, largest first. */
  byAccount: UsageAccountGroup[];
  /** One for each key in `byAccount` and `options.account`, `USAGE_NONE` aside. */
  accounts: UsageAccount[];
  /** What each filter can be set to: every value seen in the date range, whatever the other filters say. */
  options: Record<UsageFilter, string[]>;
}
