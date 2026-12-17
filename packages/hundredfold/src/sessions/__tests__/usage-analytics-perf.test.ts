import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";

/**
 * The cost of the usage analytics queries on a large database. Off by default: it seeds a file database with
 * 500,000 messages and 100,000 turns, which is not a unit test's business.
 *
 *   USAGE_ANALYTICS_BENCH=1 npx vitest run src/sessions/__tests__/usage-analytics-perf.test.ts
 *
 * It prints the one-off index build and, for the unfiltered request and four filtered ones, the longest the event
 * loop was held at a stretch and how long the whole answer took, and holds them to the limits in the design doc:
 * no block over 50 ms, the answer within a second. Run it on a quiet host: the figures include whatever else runs.
 * USAGE_ANALYTICS_CONTENT sets the length of a message's text (300 by default): index builds read past it.
 */
const enabled = process.env.USAGE_ANALYTICS_BENCH === "1";
const MESSAGES = Number(process.env.USAGE_ANALYTICS_MESSAGES ?? 500_000);
const TURNS = Number(process.env.USAGE_ANALYTICS_TURNS ?? 100_000);
const SESSIONS = Number(process.env.USAGE_ANALYTICS_SESSIONS ?? 20_000);
const DAY = 86_400_000;

// USAGE_ANALYTICS_DIR keeps the seeded database between runs: seeding is most of the time a run takes.
if (enabled) {
  const dir = process.env.USAGE_ANALYTICS_DIR;
  if (dir) fs.mkdirSync(path.join(dir, "home"), { recursive: true });
  process.env.HUNDREDFOLD_HOME = dir ? path.join(dir, "home") : fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-usage-bench-"));
}

/** To the console and, when USAGE_ANALYTICS_LOG names a file, to that file too (a runner may drop the console of a passing test). */
function report(line: string): void {
  console.log(`[usage-analytics] ${line}`);
  if (process.env.USAGE_ANALYTICS_LOG) fs.appendFileSync(process.env.USAGE_ANALYTICS_LOG, `${line}\n`);
}

describe.skipIf(!enabled)("usage analytics on a large database", () => {
  let db: ReturnType<typeof import("../../shared/db.js").initDb>;
  let store: typeof import("../usage-analytics-store.js");
  let buckets: typeof import("../usage-analytics-buckets.js");
  const now = Date.UTC(2026, 11, 15, 12);
  const engines = ["claude", "codex", "opencode"];
  // Several logins to an engine, as an instance with named profiles and a remote machine has, and turns of no known account.
  const accounts: Array<Array<string | null>> = [
    ["claude", "claude:work", "claude:friend", "claude@dev@box:prof", null],
    ["codex", "codex@dev@box", null],
    ["opencode/anthropic", "opencode/zen", "opencode/openrouter", null],
  ];
  const accountOf = (i: number): string | null => accounts[i % 3]![Math.floor(i / 3) % accounts[i % 3]!.length] ?? null;
  const models = ["sonnet", "opus", "haiku", "gpt-5", "gpt-5-mini", "deepseek", "kimi", "glm"];
  const employees = Array.from({ length: 20 }, (_, i) => `worker-${i}`);
  const sources = ["web", "cron", "delegation", "telegram", "web"];
  const text = "x".repeat(Number(process.env.USAGE_ANALYTICS_CONTENT ?? 300));

  beforeAll(async () => {
    db = (await import("../../shared/db.js")).initDb();
    store = await import("../usage-analytics-store.js");
    buckets = await import("../usage-analytics-buckets.js");
    if ((db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n >= SESSIONS) return;
    db.exec("DROP INDEX IF EXISTS idx_messages_counted");
    const insertSession = db.prepare("INSERT INTO sessions (id, engine, source, source_ref, employee, model, created_at, last_activity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    const insertMessage = db.prepare("INSERT INTO messages (id, session_id, role, content, timestamp, seq, tool_call) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const insertTurn = db.prepare(
      `INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost, account)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    );
    db.pragma("foreign_keys = OFF"); // the benchmark comments name no Todo
    db.transaction(() => {
      for (let i = 0; i < SESSIONS; i++) {
        const created = new Date(now - Math.floor(((i * 7919) % 1000) / 1000 * 120 * DAY)).toISOString();
        insertSession.run(`s${i}`, engines[i % 3], sources[i % 5], `r${i}`, employees[i % 20], i % 4 === 0 ? null : models[i % 8], created, created);
      }
      for (let i = 0; i < MESSAGES; i++) {
        const at = now - Math.floor(((i * 104729) % 1_000_003) / 1_000_003 * 89 * DAY);
        // 35% user, 30% reply, 25% tool call, 10% progress text.
        const kind = i % 20;
        insertMessage.run(`m${i}`, `s${i % SESSIONS}`, kind < 7 ? "user" : "assistant", text, at, kind >= 13 ? i : null, kind >= 13 && kind < 18 ? "Bash" : null);
      }
      // One event for each counted message (about two in five rows here are), and a comment for every hundred messages.
      const insertEvent = db.prepare("INSERT INTO message_events (at_ms, session_id, kind) VALUES (?, ?, ?)");
      const eventKinds = ["operatorToAgent", "agentToOperator", "agentToAgent", "systemToAgent", "agentToAgent", "agentToOperator", "notDelivered", "turnError"];
      for (let i = 0; i < MESSAGES * 0.4; i++) insertEvent.run(now - Math.floor(((i * 130363) % 1_000_003) / 1_000_003 * 89 * DAY), `s${i % SESSIONS}`, eventKinds[i % eventKinds.length]);
      const insertComment = db.prepare("INSERT INTO work_item_comments (id, work_item_id, author_kind, author, body, created_at) VALUES (?, 'wi_bench', ?, ?, 'x', ?)");
      for (let i = 0; i < MESSAGES / 100; i++) {
        insertComment.run(`wic_${i.toString(16).padStart(12, "0")}`, i % 3 ? "employee" : "operator", i % 3 ? employees[i % 20] : "operator", new Date(now - ((i * 7907) % 89) * DAY).toISOString());
      }
      for (let i = 0; i < TURNS; i++) {
        const at = now - Math.floor(((i * 7907) % 100_003) / 100_003 * 89 * DAY);
        insertTurn.run(`t${i}`, `s${i % SESSIONS}`, engines[i % 3], i % 9 === 0 ? null : models[i % 8], employees[i % 20], sources[i % 5], at, 5000 + (i % 90_000),
          i % 7 === 0 ? null : 1000 + i % 5000, i % 7 === 0 ? null : 500 + i % 900, i % 7 === 0 ? null : (i * 31) % 900_000, i % 7 === 0 ? null : (i * 3) % 40_000, i % 5 === 0 ? null : (i % 300) / 100, accountOf(i));
      }
    })();
  }, 600_000);

  const plan = (range: { from: string; to: string }, filters: Record<string, string[]> = {}) => {
    const buckets_ = buckets.planUsageBuckets(range.from, range.to, "Europe/London", "day") as import("../usage-analytics-buckets.js").UsageBucketPlan[];
    return { from: range.from, to: range.to, timeZone: "Europe/London", bucket: "day" as const, buckets: buckets_, filters, departments: new Map(employees.map((e, i) => [e, `dept-${i % 4}`])) };
  };
  /** Runs the request three times while the event loop is watched, and answers the worst of each figure. */
  const timed = async (query: ReturnType<typeof plan>) => {
    const monitor = monitorEventLoopDelay({ resolution: 1 });
    const result = { totalMs: 0, maxBlockMs: 0, firstTotalMs: 0 };
    for (let i = 0; i < 3; i++) {
      monitor.reset();
      monitor.enable();
      const start = performance.now();
      await store.readUsageAnalytics(db, query);
      const total = performance.now() - start;
      monitor.disable();
      if (i === 0) result.firstTotalMs = total;
      result.totalMs = Math.max(result.totalMs, total);
      result.maxBlockMs = Math.max(result.maxBlockMs, monitor.max / 1e6);
    }
    return result;
  };
  const describeRun = (r: Awaited<ReturnType<typeof timed>>) =>
    `longest block ${r.maxBlockMs.toFixed(0)} ms, whole answer first ${r.firstTotalMs.toFixed(0)} ms and at most ${r.totalMs.toFixed(0)} ms, load average ${os.loadavg().map((n) => n.toFixed(0)).join("/")} on ${os.cpus().length} cores`;

  it("builds its indexes once, and says how long that took", () => {
    const messageCount = (db.prepare("SELECT COUNT(*) AS n FROM messages").get() as { n: number }).n;
    db.exec("DROP INDEX IF EXISTS idx_sessions_created_at; DROP INDEX IF EXISTS idx_messages_counted");
    const start = performance.now();
    store.ensureUsageAnalyticsIndexes(db);
    const indexMs = performance.now() - start;
    const again = performance.now();
    store.ensureUsageAnalyticsIndexes(db);
    const noop = performance.now() - again;
    const counted = (db.prepare("SELECT COUNT(*) AS n FROM messages WHERE seq IS NULL AND tool_call IS NULL AND blocks IS NULL AND role IN ('user', 'assistant')").get() as { n: number }).n;
    report(`${messageCount} messages (${counted} indexed): its indexes built in ${indexMs.toFixed(0)} ms, and a boot that finds them ${noop.toFixed(0)} ms`);
    expect(counted).toBeGreaterThan(0);
  }, 300_000);

  it("answers 90 days without holding the event loop for 50 ms, within a second", async () => {
    const query = plan({ from: "2026-09-17", to: "2026-12-15" });
    const answer = await store.readUsageAnalytics(db, query);
    const result = await timed(query);
    report(`90 days, no filter (${answer.totals.turns} turns, ${answer.totals.messages.toAgents + answer.totals.messages.fromAgents} messages, ${answer.totals.sessions} sessions): ${describeRun(result)}`);
    expect(result.maxBlockMs).toBeLessThan(50);
    expect(result.totalMs).toBeLessThan(1000);
  });

  it.each([
    ["engine", { engine: ["claude"] }],
    ["employee", { employee: ["worker-3", "worker-4"] }],
    ["department", { department: ["dept-1"] }],
    ["model and source", { model: ["sonnet", "opus"], source: ["web"] }],
    ["account", { account: ["claude:work", "codex"] }],
    ["no known account", { account: ["__none__"] }],
    ["account and engine", { account: ["opencode/zen", "claude"], engine: ["claude", "opencode"] }],
  ])("answers 90 days filtered by %s without holding the event loop for 50 ms, within a second", async (_name, filters) => {
    const result = await timed(plan({ from: "2026-09-17", to: "2026-12-15" }, filters));
    report(`90 days, ${_name}: ${describeRun(result)}`);
    expect(result.maxBlockMs).toBeLessThan(50);
    expect(result.totalMs).toBeLessThan(1000);
  });

  it.each([
    ["engine, a day long before the ledger", "2025-01-01", "2025-01-02", { engine: ["claude"] }],
    ["model, a day long before the ledger", "2025-01-01", "2025-01-02", { model: ["sonnet"] }],
    ["engine, one recent day", "2026-12-01", "2026-12-01", { engine: ["claude"] }],
    ["engine and model, a month", "2026-11-15", "2026-12-15", { engine: ["claude"], model: ["sonnet"] }],
    ["account, a day long before the ledger", "2025-01-01", "2025-01-02", { account: ["claude:work"] }],
    ["account, one recent day", "2026-12-01", "2026-12-01", { account: ["claude:work"] }],
  ])("answers %s without holding the event loop for 50 ms, within a second", async (name, from, to, filters) => {
    const result = await timed(plan({ from, to }, filters));
    report(`${name}: ${describeRun(result)}`);
    expect(result.maxBlockMs).toBeLessThan(50);
    expect(result.totalMs).toBeLessThan(1000);
  });

  it("prints the query plans", async () => {
    const statements = store.usageAnalyticsStatements(plan({ from: "2026-09-17", to: "2026-12-15" }));
    // The statements name temp tables a request makes: run one first.
    await store.readUsageAnalytics(db, plan({ from: "2026-09-17", to: "2026-09-18" }));
    for (const [name, statement] of Object.entries(statements)) {
      const rows = db.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).all(...statement.params) as Array<{ detail: string }>;
      report(`plan ${name}: ${rows.map((row) => row.detail).join(" | ")}`);
    }
  });
});
