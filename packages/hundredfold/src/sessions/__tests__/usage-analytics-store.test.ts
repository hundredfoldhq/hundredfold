import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestHome } from "./helpers/turn-parity-harness.js";
import { seedMessage, seedSession, seedTurn } from "./helpers/usage-analytics-seed.js";
import { USAGE_FILTERS, USAGE_NONE, type UsageAnalytics, type UsageFilter, type UsageGroup, type UsageSpend } from "../../shared/usage-analytics-wire.js";

/**
 * What `readUsageAnalytics` answers, from rows seeded straight into the tables, against a second, plain-JS reading
 * of the same rows (the oracle) so that no filter is judged by the SQL it is written in.
 */

createTestHome("hundredfold-usage-analytics-");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;
let store: typeof import("../usage-analytics-store.js");
let buckets: typeof import("../usage-analytics-buckets.js");

beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  store = await import("../usage-analytics-store.js");
  buckets = await import("../usage-analytics-buckets.js");
}, 60_000);

const DEPARTMENTS = new Map([["alice", "ops"], ["bob", "design"], ["carol", "ops"]]);
const at = (iso: string): number => Date.parse(iso);

interface Query {
  from?: string;
  to?: string;
  tz?: string;
  bucket?: "day" | "week" | "month";
  filters?: Partial<Record<UsageFilter, string[]>>;
}

function run(query: Query = {}, pace: import("../usage-analytics-pace.js").PaceOptions = {}): Promise<UsageAnalytics> {
  const { from = "2025-03-10", to = "2025-03-12", tz = "UTC", bucket = "day", filters = {} } = query;
  const plan = buckets.planUsageBuckets(from, to, tz, bucket);
  if ("error" in plan) throw new Error(plan.error);
  return store.readUsageAnalytics(db, { from, to, timeZone: tz, bucket, buckets: plan, filters, departments: DEPARTMENTS }, pace);
}

const wipe = () => db.exec("DELETE FROM turn_usage; DELETE FROM messages; DELETE FROM sessions; DELETE FROM engine_spend; DELETE FROM message_events; DELETE FROM work_item_comments");

/** The sums of the buckets, the engines and the models each equal the totals, kind by kind. */
function expectReconciled({ totals, buckets: rows, byEngine, byModel }: UsageAnalytics): void {
  const sum = (list: Array<UsageSpend>) => {
    const acc = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, turns: 0, turnsWithoutTokens: 0, cost: 0 as number, costed: false };
    for (const row of list) {
      acc.input += row.tokens.input; acc.output += row.tokens.output; acc.cacheRead += row.tokens.cacheRead; acc.cacheWrite += row.tokens.cacheWrite;
      acc.total += row.tokens.total; acc.turns += row.turns; acc.turnsWithoutTokens += row.turnsWithoutTokens;
      if (row.cost !== null) { acc.cost += row.cost; acc.costed = true; }
    }
    return acc;
  };
  const expected = sum([totals]);
  for (const part of [rows, byEngine, byModel] as UsageSpend[][]) {
    const got = sum(part);
    expect(got).toMatchObject({ input: expected.input, output: expected.output, cacheRead: expected.cacheRead, cacheWrite: expected.cacheWrite, total: expected.total, turns: expected.turns, turnsWithoutTokens: expected.turnsWithoutTokens, costed: expected.costed });
    expect(got.cost).toBeCloseTo(expected.cost, 9);
  }
  // Each figure's total is its four kinds.
  for (const spend of [totals, ...rows, ...byEngine, ...byModel]) expect(spend.tokens.total).toBe(spend.tokens.input + spend.tokens.output + spend.tokens.cacheRead + spend.tokens.cacheWrite);
  expect(rows.reduce((n, b) => n + b.sessions, 0)).toBe(totals.sessions);
  expect(rows.reduce((n, b) => n + b.activeMs, 0)).toBe(totals.activeMs);
  expect(rows.reduce((n, b) => n + b.messages.toAgents, 0)).toBe(totals.messages.toAgents);
  expect(rows.reduce((n, b) => n + b.messages.fromAgents, 0)).toBe(totals.messages.fromAgents);
}

describe("an empty database", () => {
  beforeEach(wipe);

  it("answers every bucket with zeros, a null cost and nothing to filter by", async () => {
    const answer = await run({ from: "2025-03-10", to: "2025-03-16", bucket: "day" });
    expect(answer.range).toEqual({ from: "2025-03-10", to: "2025-03-16", timeZone: "UTC", bucket: "day" });
    expect(answer.tokensSince).toBeNull();
    expect(answer.buckets).toHaveLength(7);
    const zero = { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: null, turns: 0, turnsWithoutTokens: 0, sessions: 0, activeMs: 0, messages: { toAgents: 0, fromAgents: 0 } };
    for (const bucket of answer.buckets) expect(bucket).toMatchObject(zero);
    expect(answer.totals).toMatchObject(zero);
    expect(answer.messageKindsSince).toBeNull();
    expect(answer.totals.messageKinds).toEqual({ operatorToAgent: 0, agentToOperator: 0, agentToAgent: 0, systemToAgent: 0, unrecorded: 0 });
    expect(answer.totals.problems).toEqual({ notDelivered: 0, turnError: 0, limitStop: 0 });
    expect(answer.totals.comments).toEqual({ byOperator: 0, byAgents: 0 });
    expect(answer.byEngine).toEqual([]);
    expect(answer.byModel).toEqual([]);
    expect(answer.options).toEqual({ engine: [], account: [], model: [], employee: [], department: [], source: [] });
  });

  it("answers the same, with every filter set", async () => {
    const answer = await run({ filters: { engine: ["claude"], model: ["sonnet"], employee: ["alice"], department: ["ops"], source: ["web"] } });
    expect(answer.buckets).toHaveLength(3);
    expect(answer.totals.turns).toBe(0);
    expect(answer.totals.cost).toBeNull();
  });
});

describe("bucketing", () => {
  beforeEach(wipe);

  const turn = (iso: string, extra: Record<string, unknown> = {}) => seedTurn(db, { atMs: at(iso), input: 10, output: 1, durationMs: 100, cost: 0.01, ...extra });

  it("counts a turn in the day it ended, a bucket's first instant inclusive and its end exclusive", async () => {
    turn("2025-03-10T00:00:00.000Z");
    turn("2025-03-10T23:59:59.999Z");
    turn("2025-03-11T00:00:00.000Z");
    turn("2025-03-12T23:59:59.999Z");
    turn("2025-03-13T00:00:00.000Z"); // after the range
    turn("2025-03-09T23:59:59.999Z"); // before it
    expect((await run()).buckets.map((b) => b.turns)).toEqual([2, 1, 1]);
    expect((await run()).totals.turns).toBe(4);
  });

  it("buckets by week from Monday, the first bucket starting at `from` in the middle of a week", async () => {
    // 2025-03-12 is a Wednesday.
    for (const day of ["12", "14", "16", "17", "23", "24"]) turn(`2025-03-${day}T12:00:00Z`);
    const answer = await run({ from: "2025-03-12", to: "2025-03-24", bucket: "week" });
    expect(answer.buckets.map((b) => [b.start, b.end, b.turns])).toEqual([
      ["2025-03-12", "2025-03-16", 3], ["2025-03-17", "2025-03-23", 2], ["2025-03-24", "2025-03-24", 1],
    ]);
  });

  it("buckets by month, the first starting at `from` and the last ending at `to`", async () => {
    for (const day of ["2025-01-20", "2025-01-31", "2025-02-01", "2025-02-28", "2025-03-01", "2025-03-05"]) turn(`${day}T12:00:00Z`);
    const answer = await run({ from: "2025-01-15", to: "2025-03-10", bucket: "month" });
    expect(answer.buckets.map((b) => [b.start, b.end, b.turns])).toEqual([
      ["2025-01-15", "2025-01-31", 2], ["2025-02-01", "2025-02-28", 2], ["2025-03-01", "2025-03-10", 2],
    ]);
  });

  it("puts a turn either side of local midnight in the day it fell in there, in a zone far from UTC", async () => {
    // Kiritimati is UTC+14: local midnight is 10:00 UTC.
    turn("2025-06-14T09:59:59.999Z");
    turn("2025-06-14T10:00:00.000Z");
    expect((await run({ from: "2025-06-13", to: "2025-06-15", tz: "Pacific/Kiritimati" })).buckets.map((b) => [b.start, b.turns])).toEqual([["2025-06-13", 0], ["2025-06-14", 1], ["2025-06-15", 1]]);
    // Pago Pago is UTC-11: local midnight is 11:00 UTC.
    wipe();
    turn("2025-06-15T10:59:59.999Z");
    turn("2025-06-15T11:00:00.000Z");
    expect((await run({ from: "2025-06-14", to: "2025-06-16", tz: "Pacific/Pago_Pago" })).buckets.map((b) => [b.start, b.turns])).toEqual([["2025-06-14", 1], ["2025-06-15", 1], ["2025-06-16", 0]]);
  });

  it("counts a turn in a 23-hour day in that day, and one at its last minute too", async () => {
    // London, 30 March 2025: 00:00 GMT to 00:00 BST, 23 hours.
    turn("2025-03-29T23:59:59.999Z");
    turn("2025-03-30T00:00:00.000Z");
    turn("2025-03-30T22:59:59.999Z");
    turn("2025-03-30T23:00:00.000Z");
    expect((await run({ from: "2025-03-29", to: "2025-03-31", tz: "Europe/London" })).buckets.map((b) => [b.start, b.turns])).toEqual([["2025-03-29", 1], ["2025-03-30", 2], ["2025-03-31", 1]]);
  });

  it("counts a turn in a 25-hour day in that day, the repeated hour included", async () => {
    // London, 26 October 2025: 00:00 BST to 00:00 GMT the next day, 25 hours, with 01:00 to 02:00 local twice.
    turn("2025-10-25T22:59:59.999Z");
    turn("2025-10-25T23:00:00.000Z");
    turn("2025-10-26T00:30:00.000Z"); // 01:30 BST
    turn("2025-10-26T01:30:00.000Z"); // 01:30 GMT
    turn("2025-10-26T23:59:59.999Z"); // 23:59 GMT: still the 26th
    turn("2025-10-27T00:00:00.000Z");
    const answer = await run({ from: "2025-10-25", to: "2025-10-27", tz: "Europe/London" });
    expect(answer.buckets.map((b) => [b.start, b.turns])).toEqual([["2025-10-25", 1], ["2025-10-26", 4], ["2025-10-27", 1]]);
  });

  it("buckets sessions by when they started and messages by when they were sent, in the zone too", async () => {
    const early = seedSession(db, { createdAt: "2025-06-14T09:59:59.999Z" });
    const late = seedSession(db, { createdAt: "2025-06-14T10:00:00.000Z" });
    seedMessage(db, { sessionId: early, role: "user", at: at("2025-06-14T09:59:59.999Z") });
    seedMessage(db, { sessionId: late, role: "assistant", at: at("2025-06-14T10:00:00.000Z") });
    const answer = await run({ from: "2025-06-13", to: "2025-06-15", tz: "Pacific/Kiritimati" });
    expect(answer.buckets.map((b) => [b.sessions, b.messages.toAgents, b.messages.fromAgents])).toEqual([[0, 0, 0], [1, 1, 0], [1, 0, 1]]);
  });

  it("bounds sessions and messages by the range as it does turns", async () => {
    const session = seedSession(db, { createdAt: "2025-03-09T23:59:59.999Z" });
    seedSession(db, { createdAt: "2025-03-13T00:00:00.000Z" });
    seedMessage(db, { sessionId: session, at: at("2025-03-09T23:59:59.999Z") });
    seedMessage(db, { sessionId: session, at: at("2025-03-13T00:00:00.000Z") });
    const answer = await run();
    expect(answer.totals.sessions).toBe(0);
    expect(answer.totals.messages).toEqual({ toAgents: 0, fromAgents: 0 });
  });
});

describe("what a turn adds up to", () => {
  beforeEach(wipe);

  it("sums every kind of token, the cost, the time and the turns", async () => {
    seedTurn(db, { atMs: at("2025-03-10T09:00:00Z"), input: 100, output: 10, cacheRead: 1000, cacheWrite: 5, cost: 0.5, durationMs: 1500 });
    seedTurn(db, { atMs: at("2025-03-10T10:00:00Z"), input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.25, durationMs: 500 });
    const { totals } = await run();
    expect(totals.tokens).toEqual({ input: 101, output: 12, cacheRead: 1003, cacheWrite: 9, total: 1125 });
    expect(totals.cost).toBeCloseTo(0.75, 10);
    expect(totals.turns).toBe(2);
    expect(totals.turnsWithoutTokens).toBe(0);
    expect(totals.activeMs).toBe(2000);
  });

  it("counts a turn whose engine reported no tokens, in turns and in turnsWithoutTokens, and in no token sum", async () => {
    seedTurn(db, { atMs: at("2025-03-10T09:00:00Z"), input: 100, output: 10, cost: 0.5 });
    seedTurn(db, { atMs: at("2025-03-10T10:00:00Z"), cost: 0.25, durationMs: 700 });
    seedTurn(db, { atMs: at("2025-03-10T11:00:00Z"), cost: null });
    const { totals } = await run();
    expect(totals).toMatchObject({ turns: 3, turnsWithoutTokens: 2, activeMs: 700, tokens: { input: 100, output: 10, total: 110 } });
    expect(totals.cost).toBeCloseTo(0.75, 10);
  });

  it("answers a null cost when no turn has one, and zero when one cost zero", async () => {
    seedTurn(db, { atMs: at("2025-03-10T09:00:00Z"), input: 1, output: 1, cost: null });
    expect((await run()).totals.cost).toBeNull();
    seedTurn(db, { atMs: at("2025-03-11T09:00:00Z"), input: 1, output: 1, cost: 0 });
    const answer = await run();
    expect(answer.totals.cost).toBe(0);
    expect(answer.buckets.map((b) => b.cost)).toEqual([null, 0, null]);
  });

  it("counts the second row of a turn's other model in its tokens but not its turns or time", async () => {
    seedTurn(db, { turnId: "t1", atMs: at("2025-03-10T09:00:00Z"), model: "opus", input: 10, output: 1, turns: 1, durationMs: 900, cost: 0.2 });
    seedTurn(db, { turnId: "t1", atMs: at("2025-03-10T09:00:00Z"), model: "haiku", input: 4, output: 1, turns: 0, durationMs: null, cost: 0.01 });
    const answer = await run();
    expect(answer.totals).toMatchObject({ turns: 1, activeMs: 900, tokens: { input: 14, output: 2 } });
    expect(answer.byModel.map((g) => [g.key, g.tokens.total, g.turns])).toEqual([["opus", 11, 1], ["haiku", 5, 0]]);
  });

  it("names a turn's engine and model, and a model never named as __none__, largest first", async () => {
    seedTurn(db, { atMs: at("2025-03-10T09:00:00Z"), engine: "claude", model: "sonnet", input: 100, output: 0 });
    seedTurn(db, { atMs: at("2025-03-10T09:01:00Z"), engine: "claude", model: "opus", input: 500, output: 0 });
    seedTurn(db, { atMs: at("2025-03-10T09:02:00Z"), engine: "codex", model: null, input: 300, output: 0 });
    seedTurn(db, { atMs: at("2025-03-10T09:03:00Z"), engine: "codex", model: null, input: 1, output: 0 });
    const answer = await run();
    expect(answer.byEngine.map((g) => [g.key, g.tokens.total, g.turns])).toEqual([["claude", 600, 2], ["codex", 301, 2]]);
    expect(answer.byModel.map((g) => [g.key, g.tokens.total])).toEqual([["opus", 500], ["__none__", 301], ["sonnet", 100]]);
  });

  it("orders groups with equal tokens by turns, then name", async () => {
    seedTurn(db, { atMs: at("2025-03-10T09:00:00Z"), engine: "b-engine", input: 5, output: 0 });
    seedTurn(db, { atMs: at("2025-03-10T09:01:00Z"), engine: "a-engine", input: 5, output: 0 });
    seedTurn(db, { atMs: at("2025-03-10T09:02:00Z"), engine: "c-engine", input: 5, output: 0 });
    seedTurn(db, { atMs: at("2025-03-10T09:03:00Z"), engine: "c-engine", input: 0, output: 0 });
    expect((await run()).byEngine.map((g) => g.key)).toEqual(["c-engine", "a-engine", "b-engine"]);
  });

  it("reports when the oldest token count was recorded, not the oldest turn, whatever the range", async () => {
    seedTurn(db, { atMs: at("2024-05-01T00:00:00Z"), cost: 0.1 }); // a backfilled cost: no tokens
    seedTurn(db, { atMs: at("2024-06-01T10:00:00Z"), input: 1, output: 1 });
    seedTurn(db, { atMs: at("2024-07-01T00:00:00Z"), input: 1, output: 1 });
    expect((await run()).tokensSince).toBe("2024-06-01T10:00:00.000Z");
    expect((await run({ from: "2024-07-01", to: "2024-07-01" })).tokensSince).toBe("2024-06-01T10:00:00.000Z");
    // A turn that reports only a cache read has tokens too, and moves it.
    seedTurn(db, { atMs: at("2024-05-15T00:00:00Z"), cacheRead: 7 });
    expect((await run()).tokensSince).toBe("2024-05-15T00:00:00.000Z");
  });
});

describe("messages", () => {
  beforeEach(wipe);

  it("counts what is sent to a session as to agents and a turn's reply as from agents, and nothing else", async () => {
    const s = seedSession(db, { createdAt: "2025-03-10T08:00:00Z" });
    const base = at("2025-03-10T09:00:00Z");
    seedMessage(db, { sessionId: s, role: "user", at: base });
    seedMessage(db, { sessionId: s, role: "user", at: base + 1 });
    seedMessage(db, { sessionId: s, role: "assistant", at: base + 2 });
    // Not counted: progress text and a settled stream row (seq set), a live partial row, a tool call, a block card,
    // a system notification, and any other role.
    seedMessage(db, { sessionId: s, role: "assistant", at: base + 3, seq: 1 });
    seedMessage(db, { sessionId: s, role: "assistant", at: base + 4, seq: 2, partial: 1 });
    seedMessage(db, { sessionId: s, role: "assistant", at: base + 5, seq: 3, toolCall: "Bash" });
    seedMessage(db, { sessionId: s, role: "assistant", at: base + 6, blocks: '[{"id":"b1"}]' });
    seedMessage(db, { sessionId: s, role: "assistant", at: base + 7, blocks: '[{"id":"b2"}]', seq: 4, partial: 1 });
    seedMessage(db, { sessionId: s, role: "notification", at: base + 8 });
    seedMessage(db, { sessionId: s, role: "system", at: base + 9 });
    expect((await run()).totals.messages).toEqual({ toAgents: 2, fromAgents: 1 });
  });

  it("counts a message copied with its chat once, where it was sent, and the copy's own messages as its own", async () => {
    const original = seedSession(db, { employee: "alice", createdAt: "2025-03-10T08:00:00Z" });
    const copy = seedSession(db, { employee: "bob", createdAt: "2025-03-12T08:00:00.500Z" });
    for (const sessionId of [original, copy]) {
      seedMessage(db, { sessionId, role: "user", at: at("2025-03-10T09:00:00Z") });
      seedMessage(db, { sessionId, role: "assistant", at: at("2025-03-10T09:01:00Z") });
    }
    seedMessage(db, { sessionId: copy, role: "user", at: at("2025-03-12T08:00:00.500Z") });
    const answer = await run();
    expect(answer.buckets.map((b) => [b.messages.toAgents, b.messages.fromAgents])).toEqual([[1, 1], [0, 0], [1, 0]]);
    expect((await run({ filters: { employee: ["bob"] } })).totals.messages).toEqual({ toAgents: 1, fromAgents: 0 });
  });
});

describe("message kinds, problems and comments", () => {
  beforeEach(wipe);

  const event = (sessionId: string, kind: string, when: string) => db.prepare("INSERT INTO message_events (at_ms, session_id, kind) VALUES (?, ?, ?)").run(at(when), sessionId, kind);
  const comment = (n: number, authorKind: string, author: string, when: string, deleted: string | null = null) =>
    db.prepare("INSERT INTO work_item_comments (id, work_item_id, author_kind, author, body, created_at, deleted_at) VALUES (?, 'wi_x', ?, ?, 'x', ?, ?)")
      .run(`wic_${String(n).padStart(12, "0")}`, authorKind, author, when, deleted);
  const kinds = (answer: UsageAnalytics) => answer.buckets.map((b) => b.messageKinds);

  it("counts each kind and each problem on the day it happened, in the zone too", async () => {
    const s = seedSession(db, { employee: "alice", createdAt: "2025-03-10T08:00:00Z" });
    event(s, "operatorToAgent", "2025-03-10T09:00:00Z");
    event(s, "operatorToAgent", "2025-03-10T09:01:00Z");
    event(s, "agentToOperator", "2025-03-10T09:02:00Z");
    event(s, "agentToAgent", "2025-03-11T09:00:00Z");
    event(s, "systemToAgent", "2025-03-11T09:01:00Z");
    event(s, "notDelivered", "2025-03-11T10:00:00Z");
    event(s, "turnError", "2025-03-12T10:00:00Z");
    event(s, "limitStop", "2025-03-12T10:01:00Z");
    event(s, "somethingElse", "2025-03-12T10:02:00Z");
    const answer = await run();
    expect(kinds(answer).map((k) => [k.operatorToAgent, k.agentToOperator, k.agentToAgent, k.systemToAgent])).toEqual([[2, 1, 0, 0], [0, 0, 1, 1], [0, 0, 0, 0]]);
    expect(answer.buckets.map((b) => [b.problems.notDelivered, b.problems.turnError, b.problems.limitStop])).toEqual([[0, 0, 0], [1, 0, 0], [0, 1, 1]]);
    expect(answer.totals.messageKinds).toEqual({ operatorToAgent: 2, agentToOperator: 1, agentToAgent: 1, systemToAgent: 1, unrecorded: 0 });
    expect(answer.totals.problems).toEqual({ notDelivered: 1, turnError: 1, limitStop: 1 });
    expect(answer.messageKindsSince).toBe("2025-03-10T09:00:00.000Z");
    // A zone a day ahead puts the 22:30 event of the 10th on the 11th.
    event(s, "agentToOperator", "2025-03-10T22:30:00Z");
    const ahead = await run({ tz: "Pacific/Auckland", from: "2025-03-10", to: "2025-03-12" });
    expect(ahead.totals.messageKinds.agentToOperator).toBe(2);
    expect(ahead.buckets[0]!.messageKinds.agentToOperator).toBe(1);
  });

  it("shows the messages sent before kinds were written down as unrecorded, and only those", async () => {
    const s = seedSession(db, { createdAt: "2025-03-09T08:00:00Z" });
    seedMessage(db, { sessionId: s, role: "user", at: at("2025-03-10T09:00:00Z") });
    seedMessage(db, { sessionId: s, role: "assistant", at: at("2025-03-10T09:01:00Z") });
    // Recording began at noon on the 11th: the message before it is unrecorded, the one after is a kind.
    seedMessage(db, { sessionId: s, role: "user", at: at("2025-03-11T09:00:00Z") });
    seedMessage(db, { sessionId: s, role: "user", at: at("2025-03-11T13:00:00Z") });
    event(s, "operatorToAgent", "2025-03-11T12:00:00Z");
    event(s, "operatorToAgent", "2025-03-11T13:00:00Z");
    const answer = await run();
    expect(answer.buckets.map((b) => [b.messageKinds.unrecorded, b.messageKinds.operatorToAgent])).toEqual([[2, 0], [1, 2], [0, 0]]);
    expect(answer.totals.messageKinds.unrecorded).toBe(3);
    // `messages` keeps counting every row, as before.
    expect(answer.totals.messages).toEqual({ toAgents: 3, fromAgents: 1 });
  });

  it("counts the first message of a new install by its kind alone, though its event is written just after it", async () => {
    event("", "recordingStarted", "2025-03-10T08:00:00Z");
    const s = seedSession(db, { createdAt: "2025-03-10T08:30:00Z" });
    seedMessage(db, { sessionId: s, role: "user", at: at("2025-03-10T09:00:00.000Z") });
    event(s, "operatorToAgent", "2025-03-10T09:00:00.004Z");
    const answer = await run();
    expect(answer.totals.messageKinds).toEqual({ operatorToAgent: 1, agentToOperator: 0, agentToAgent: 0, systemToAgent: 0, unrecorded: 0 });
    expect(answer.messageKindsSince).toBe("2025-03-10T08:00:00.000Z");
  });

  it("counts nothing but unrecorded messages while nothing has been recorded", async () => {
    const s = seedSession(db, { createdAt: "2025-03-09T08:00:00Z" });
    seedMessage(db, { sessionId: s, role: "user", at: at("2025-03-10T09:00:00Z") });
    seedMessage(db, { sessionId: s, role: "assistant", at: at("2025-03-11T09:00:00Z") });
    const answer = await run();
    expect(answer.totals.messageKinds).toEqual({ operatorToAgent: 0, agentToOperator: 0, agentToAgent: 0, systemToAgent: 0, unrecorded: 2 });
    expect(answer.messageKindsSince).toBeNull();
  });

  it("filters kinds and problems by the session they happened in, and leaves out a session that is gone", async () => {
    const a = seedSession(db, { employee: "alice", engine: "claude", createdAt: "2025-03-10T08:00:00Z" });
    const b = seedSession(db, { employee: "bob", engine: "codex", createdAt: "2025-03-10T08:00:00Z" });
    event(a, "operatorToAgent", "2025-03-10T09:00:00Z");
    event(b, "operatorToAgent", "2025-03-10T09:00:00Z");
    event(b, "turnError", "2025-03-10T09:05:00Z");
    event("gone", "turnError", "2025-03-10T09:06:00Z");
    expect((await run()).totals.problems.turnError).toBe(1);
    const bob = await run({ filters: { employee: ["bob"] } });
    expect([bob.totals.messageKinds.operatorToAgent, bob.totals.problems.turnError]).toEqual([1, 1]);
    const claude = await run({ filters: { engine: ["claude"] } });
    expect([claude.totals.messageKinds.operatorToAgent, claude.totals.problems.turnError]).toEqual([1, 0]);
    const ops = await run({ filters: { department: ["design"] } });
    expect(ops.totals.messageKinds.operatorToAgent).toBe(1);
  });

  it("counts Todo comments by who wrote them, leaves out system and deleted ones, and follows the employee and department filters", async () => {
    db.pragma("foreign_keys = OFF");
    comment(1, "operator", "operator", "2025-03-10T09:00:00.000Z");
    comment(2, "employee", "alice", "2025-03-10T10:00:00.000Z");
    comment(3, "employee", "bob", "2025-03-11T10:00:00.000Z");
    comment(4, "system", "system", "2025-03-11T10:00:00.000Z");
    comment(5, "employee", "alice", "2025-03-11T11:00:00.000Z", "2025-03-11T12:00:00.000Z");
    comment(6, "operator", "operator", "2025-03-13T00:00:00.000Z");
    const answer = await run();
    expect(answer.buckets.map((b) => [b.comments.byOperator, b.comments.byAgents])).toEqual([[1, 1], [0, 1], [0, 0]]);
    expect(answer.totals.comments).toEqual({ byOperator: 1, byAgents: 2 });
    expect((await run({ filters: { employee: ["alice"] } })).totals.comments).toEqual({ byOperator: 0, byAgents: 1 });
    expect((await run({ filters: { department: ["design"] } })).totals.comments).toEqual({ byOperator: 0, byAgents: 1 });
    expect((await run({ filters: { employee: [USAGE_NONE] } })).totals.comments).toEqual({ byOperator: 1, byAgents: 0 });
    // Engine, model, login and source say nothing about a comment, so they leave the count alone.
    expect((await run({ filters: { engine: ["claude"] } })).totals.comments).toEqual({ byOperator: 1, byAgents: 2 });
  });
});

describe("rows of the sessions table that no engine runs in", () => {
  beforeEach(wipe);

  it("leaves terminals and a remote connector's anchor out of the sessions and the options", async () => {
    const createdAt = "2025-03-10T08:00:00Z";
    const chat = seedSession(db, { engine: "claude", model: "opus", createdAt });
    seedSession(db, { engine: "terminal", source: "terminal", parentSessionId: chat, createdAt });
    seedSession(db, { engine: "codex", source: "remote-mcp", createdAt });
    const answer = await run();
    expect(answer.totals.sessions).toBe(1);
    expect(answer.options).toMatchObject({ engine: ["claude"], source: ["web"] });
    expect((await run({ filters: { source: ["agent", "connector"] } })).totals.sessions).toBe(0);
  });
});

describe("the seed the filters are judged against", () => {
  beforeEach(wipe);

  interface SeedSessionRow { id: string; engine: string; model: string | null; employee: string | null; source: string; createdAt: string; workItemId?: string; parent?: string }
  interface SeedTurnRow { session: string; engine: string; account: string | null; model: string | null; employee: string | null; source: string; at: string; turns: number; ms: number | null; input: number | null; output: number | null; cacheRead: number | null; cost: number | null }
  interface SeedMessageRow { session: string; role: string; at: string; seq?: number }

  const sessions: SeedSessionRow[] = [
    { id: "s-web", engine: "claude", model: "sonnet", employee: "alice", source: "web", createdAt: "2025-03-10T10:00:00Z" },
    { id: "s-cron", engine: "codex", model: null, employee: "bob", source: "cron", createdAt: "2025-03-10T11:00:00Z" },
    { id: "s-agent", engine: "opencode", model: "kimi", employee: null, source: "delegation", createdAt: "2025-03-11T00:10:00Z" },
    { id: "s-chat", engine: "claude", model: null, employee: "alice", source: "telegram", createdAt: "2025-03-11T09:00:00Z" },
    { id: "s-todo", engine: "claude", model: "sonnet", employee: "carol", source: "web", createdAt: "2025-03-12T09:00:00Z", workItemId: "OPS-1" },
    { id: "s-ghost", engine: "codex", model: "gpt-5", employee: "ghost", source: "web", createdAt: "2025-03-12T10:00:00Z" },
  ];
  const turns: SeedTurnRow[] = [
    { session: "s-web", engine: "claude", account: "claude", model: "sonnet", employee: "alice", source: "web", at: "2025-03-10T12:00:00Z", turns: 1, ms: 1000, input: 100, output: 10, cacheRead: 1000, cost: 0.5 },
    { session: "s-cron", engine: "codex", account: "codex", model: "gpt-5", employee: "bob", source: "cron", at: "2025-03-10T13:00:00Z", turns: 1, ms: 2000, input: 200, output: 20, cacheRead: null, cost: 0.25 },
    { session: "s-agent", engine: "opencode", account: null, model: null, employee: null, source: "agent", at: "2025-03-11T09:30:00Z", turns: 1, ms: 500, input: null, output: null, cacheRead: null, cost: null },
    { session: "s-chat", engine: "claude", account: "claude:work", model: "opus", employee: "alice", source: "connector", at: "2025-03-11T10:00:00Z", turns: 1, ms: 100, input: 50, output: 5, cacheRead: 7, cost: 0.1 },
    { session: "s-chat", engine: "claude", account: "claude:work", model: "haiku", employee: "alice", source: "connector", at: "2025-03-11T10:00:00Z", turns: 0, ms: null, input: 5, output: 1, cacheRead: null, cost: null },
    // The codex session s-cron also ran a turn on claude, so it matches an engine filter for claude, and a model one for sonnet.
    { session: "s-cron", engine: "claude", account: "claude", model: "sonnet", employee: "bob", source: "cron", at: "2025-03-12T08:00:00Z", turns: 1, ms: null, input: 10, output: 1, cacheRead: null, cost: null },
    { session: "s-todo", engine: "claude", account: "claude:work", model: "sonnet", employee: "carol", source: "todo", at: "2025-03-12T09:30:00Z", turns: 1, ms: 300, input: 20, output: 2, cacheRead: 3, cost: 0.05 },
    // A turn of a session that is gone, and of an employee the org no longer has.
    { session: "deleted-session", engine: "codex", account: "codex", model: "gpt-5", employee: "ghost", source: "web", at: "2025-03-12T10:30:00Z", turns: 1, ms: 50, input: 1, output: 1, cacheRead: null, cost: 0.01 },
  ];
  const messages: SeedMessageRow[] = [
    { session: "s-web", role: "user", at: "2025-03-10T10:00:01Z" },
    { session: "s-web", role: "assistant", at: "2025-03-10T10:00:30Z" },
    { session: "s-web", role: "assistant", at: "2025-03-10T10:00:20Z", seq: 1 },
    { session: "s-cron", role: "user", at: "2025-03-10T11:00:01Z" },
    { session: "s-cron", role: "user", at: "2025-03-11T11:00:00Z" },
    { session: "s-cron", role: "assistant", at: "2025-03-11T11:00:30Z" },
    { session: "s-agent", role: "user", at: "2025-03-11T00:30:00Z" },
    { session: "s-agent", role: "assistant", at: "2025-03-11T01:00:00Z" },
    { session: "s-chat", role: "user", at: "2025-03-11T10:00:00Z" },
    { session: "s-chat", role: "assistant", at: "2025-03-12T00:00:00Z" },
    { session: "s-todo", role: "user", at: "2025-03-12T09:00:01Z" },
    { session: "s-todo", role: "assistant", at: "2025-03-12T09:30:00Z" },
    { session: "s-ghost", role: "user", at: "2025-03-12T10:00:01Z" },
    { session: "s-ghost", role: "assistant", at: "2025-03-12T10:30:00Z" },
  ];

  beforeEach(() => {
    for (const s of sessions) seedSession(db, { id: s.id, engine: s.engine, model: s.model, employee: s.employee, source: s.source === "telegram" ? "telegram" : s.source, createdAt: s.createdAt, workItemId: s.workItemId ?? null });
    for (const t of turns) seedTurn(db, { sessionId: t.session, engine: t.engine, account: t.account, model: t.model, employee: t.employee, source: t.source, atMs: at(t.at), turns: t.turns, durationMs: t.ms, input: t.input, output: t.output, cacheRead: t.cacheRead, cost: t.cost });
    for (const m of messages) seedMessage(db, { sessionId: m.session, role: m.role, at: at(m.at), ...(m.seq ? { seq: m.seq } : {}) });
  });

  /** The same answer read in plain JS from the seed arrays above, by the definitions in docs/design/usage-analytics.md. */
  function oracle(filters: Partial<Record<UsageFilter, string[]>>, range = { from: "2025-03-10", to: "2025-03-12" }) {
    const plan = buckets.planUsageBuckets(range.from, range.to, "UTC", "day") as import("../usage-analytics-buckets.js").UsageBucketPlan[];
    const lo = plan[0]!.lo;
    const departmentOf = (employee: string | null) => (employee ? DEPARTMENTS.get(employee) : undefined) ?? USAGE_NONE;
    const sourceOf = (s: SeedSessionRow) => (s.source === "cron" ? "cron" : !["web", "delegation", "talk", "terminal"].includes(s.source) ? "connector" : s.workItemId ? "todo" : s.source === "delegation" ? "agent" : "web");
    const matches = (filter: UsageFilter, values: string[], row: { engine: string; account?: string | null; model: string | null; employee: string | null; source: string }, ranOn: SeedTurnRow[]): boolean => {
      const has = (value: string | null, none: boolean) => (value === null || value === "" ? values.includes(USAGE_NONE) && none : values.includes(value));
      switch (filter) {
        case "engine": return values.includes(row.engine) || ranOn.some((t) => values.includes(t.engine));
        // A session row has no account: only its ledger rows say which login it ran on.
        case "account": return (row.account !== undefined && has(row.account, true)) || ranOn.some((t) => has(t.account, true));
        case "model": return has(row.model, true) || ranOn.some((t) => has(t.model, true));
        case "employee": return has(row.employee, true);
        case "department": return values.includes(departmentOf(row.employee));
        case "source": return values.includes(row.source);
      }
    };
    const active = USAGE_FILTERS.filter((f) => (filters[f]?.length ?? 0) > 0);
    const ledgerOk = (t: SeedTurnRow) => active.every((f) => matches(f, filters[f]!, t, []));
    const sessionOk = (s: SeedSessionRow) => {
      const ran = turns.filter((t) => t.session === s.id && at(t.at) >= lo);
      return active.every((f) => matches(f, filters[f]!, { engine: s.engine, model: s.model, employee: s.employee, source: sourceOf(s) }, f === "engine" || f === "account" || f === "model" ? ran : []));
    };
    const bucketOf = (ms: number) => plan.findIndex((b) => ms >= b.lo && ms < b.hi);
    const perBucket = plan.map(() => ({ turns: 0, tokens: 0, input: 0, sessions: 0, to: 0, from: 0, ms: 0 }));
    for (const t of turns.filter(ledgerOk)) {
      const b = bucketOf(at(t.at));
      if (b < 0) continue;
      perBucket[b]!.turns += t.turns;
      perBucket[b]!.input += t.input ?? 0;
      perBucket[b]!.tokens += (t.input ?? 0) + (t.output ?? 0) + (t.cacheRead ?? 0);
      perBucket[b]!.ms += t.ms ?? 0;
    }
    const okSessions = new Set(sessions.filter(sessionOk).map((s) => s.id));
    for (const s of sessions.filter(sessionOk)) { const b = bucketOf(at(s.createdAt)); if (b >= 0) perBucket[b]!.sessions++; }
    for (const m of messages.filter((m) => okSessions.has(m.session) && !m.seq)) {
      const b = bucketOf(at(m.at));
      if (b < 0) continue;
      if (m.role === "user") perBucket[b]!.to++;
      else perBucket[b]!.from++;
    }
    return perBucket;
  }

  const read = (answer: UsageAnalytics) => answer.buckets.map((b) => ({ turns: b.turns, tokens: b.tokens.total, input: b.tokens.input, sessions: b.sessions, to: b.messages.toAgents, from: b.messages.fromAgents, ms: b.activeMs }));

  it("answers the unfiltered figures as written out by hand", async () => {
    const answer = await run();
    expect(answer.buckets.map((b) => [b.start, b.turns, b.sessions, b.messages.toAgents, b.messages.fromAgents])).toEqual([
      ["2025-03-10", 2, 2, 2, 1], ["2025-03-11", 2, 2, 3, 2], ["2025-03-12", 3, 2, 2, 3],
    ]);
    expect(answer.totals).toMatchObject({ turns: 7, turnsWithoutTokens: 1, sessions: 6, activeMs: 3950, messages: { toAgents: 7, fromAgents: 6 } });
    expect(answer.totals.tokens).toEqual({ input: 386, output: 40, cacheRead: 1010, cacheWrite: 0, total: 1436 });
    expect(answer.totals.cost).toBeCloseTo(0.91, 10);
    expect(answer.byEngine.map((g) => [g.key, g.turns])).toEqual([["claude", 4], ["codex", 2], ["opencode", 1]]);
    expect(answer.tokensSince).toBe("2025-03-10T12:00:00.000Z");
  });

  it("offers every value seen in the range, whatever the filters say", async () => {
    const expected = {
      engine: ["claude", "codex", "opencode"],
      account: ["claude", "claude:work", "codex", USAGE_NONE],
      model: ["gpt-5", "haiku", "kimi", "opus", "sonnet", USAGE_NONE],
      employee: ["alice", "bob", "carol", "ghost", USAGE_NONE],
      department: ["design", "ops", USAGE_NONE],
      source: ["agent", "connector", "cron", "todo", "web"],
    };
    expect((await run()).options).toEqual(expected);
    expect((await run({ filters: { engine: ["opencode"], source: ["agent"] } })).options).toEqual(expected);
    // A value outside the range is not offered.
    expect((await run({ from: "2025-03-10", to: "2025-03-10" })).options).toEqual({
      engine: ["claude", "codex"], account: ["claude", "codex"], model: ["gpt-5", "sonnet"], employee: ["alice", "bob"], department: ["design", "ops"], source: ["cron", "web"],
    });
  });

  const cases: Array<[string, Partial<Record<UsageFilter, string[]>>]> = [
    ["engine", { engine: ["claude"] }],
    ["engine that a session ran on, but did not name", { engine: ["opencode"] }],
    ["account", { account: ["claude:work"] }],
    ["account of the gateway's own login", { account: ["claude"] }],
    ["account a session ran on but its own row does not say", { account: ["codex"] }],
    ["no account", { account: [USAGE_NONE] }],
    ["no account or a login", { account: [USAGE_NONE, "claude:work"] }],
    ["an account that nothing ran on", { account: ["claude:gone"] }],
    ["account and engine", { account: ["claude", "codex"], engine: ["codex"] }],
    ["model", { model: ["sonnet"] }],
    ["model a session did not name itself", { model: ["opus"] }],
    ["employee", { employee: ["alice"] }],
    ["department", { department: ["ops"] }],
    ["source", { source: ["cron"] }],
    ["source todo", { source: ["todo"] }],
    ["repeated engine values, OR-ed", { engine: ["claude", "opencode"] }],
    ["repeated employee values, OR-ed", { employee: ["alice", "bob"] }],
    ["repeated department values, OR-ed", { department: ["ops", "design"] }],
    ["no employee", { employee: [USAGE_NONE] }],
    ["no employee or alice", { employee: [USAGE_NONE, "alice"] }],
    ["no department", { department: [USAGE_NONE] }],
    ["no department or ops", { department: [USAGE_NONE, "ops"] }],
    ["no model", { model: [USAGE_NONE] }],
    ["no model or opus", { model: [USAGE_NONE, "opus"] }],
    ["engine and source, AND-ed", { engine: ["claude"], source: ["web"] }],
    ["model and employee", { model: ["sonnet"], employee: ["alice", "carol"] }],
    ["department and engine", { department: ["ops"], engine: ["codex", "opencode"] }],
    ["a value that matches nothing", { engine: ["no-such-engine"] }],
    ["two filters that match nothing together", { engine: ["opencode"], department: ["ops"] }],
    ["all five", { engine: ["claude"], model: ["sonnet"], employee: ["alice"], department: ["ops"], source: ["web"] }],
  ];

  it.each(cases)("filters tokens, sessions and messages by %s as the oracle reads them", async (_name, filters) => {
    expect(read(await run({ filters }))).toEqual(oracle(filters));
  });

  it("reads an engine filter on a session as set to it, or ran on it", async () => {
    // s-cron is a codex session whose turns include one on claude, so claude includes it and its messages.
    const claude = await run({ filters: { engine: ["claude"] } });
    expect(claude.totals.sessions).toBe(4); // s-web, s-cron, s-chat, s-todo
    // s-agent has no model and its turn ran on no named model: a model filter for sonnet leaves it out; opencode keeps it.
    expect((await run({ filters: { engine: ["opencode"] } })).totals).toMatchObject({ sessions: 1, messages: { toAgents: 1, fromAgents: 1 } });
  });

  it("reads a model filter on a session as set to it, or ran on it", async () => {
    // s-chat names no model; its ledger rows say opus and haiku.
    expect((await run({ filters: { model: ["opus"] } })).totals).toMatchObject({ sessions: 1, messages: { toAgents: 1, fromAgents: 1 } });
    // s-cron names none and ran on sonnet in the range.
    expect((await run({ filters: { model: ["sonnet"] } })).totals.sessions).toBe(3); // s-web, s-cron, s-todo
  });

  it("resolves a department through the org when the query runs", async () => {
    const ops = await run({ filters: { department: ["ops"] } });
    expect(ops.totals.turns).toBe(oracleTurns({ department: ["ops"] }));
    // alice and carol are in ops, bob in design, ghost in none.
    expect((await run({ filters: { department: ["ops"] } })).byEngine.map((g) => g.key)).toEqual(["claude"]);
    expect((await run({ filters: { department: [USAGE_NONE] } })).totals).toMatchObject({ turns: 2, sessions: 2 });
  });

  function oracleTurns(filters: Partial<Record<UsageFilter, string[]>>): number {
    return oracle(filters).reduce((sum, b) => sum + b.turns, 0);
  }

  it("leaves a ledger row whose session is gone in the totals, and counts no session for it", async () => {
    const withGhost = await run({ filters: { employee: ["ghost"] } });
    expect(withGhost.totals).toMatchObject({ turns: 1, sessions: 1 });
    db.prepare("DELETE FROM sessions WHERE id = 's-ghost'").run();
    db.prepare("DELETE FROM messages WHERE session_id = 's-ghost'").run();
    expect((await run({ filters: { employee: ["ghost"] } })).totals).toMatchObject({ turns: 1, sessions: 0, messages: { toAgents: 0, fromAgents: 0 } });
  });

  const reconcileSets: Array<Partial<Record<UsageFilter, string[]>>> = [{}, { engine: ["claude"] }, { employee: [USAGE_NONE] }, { department: ["ops", "design"] }, { source: ["web", "cron"], model: ["sonnet", "gpt-5"] }];

  it.each(reconcileSets)("sums the tokens of buckets, engines and models to the totals, for %j", async (filters) => {
    expectReconciled(await run({ filters }));
  });

  it("holds no message text, title or session id, only the figures and the names in options", async () => {
    db.prepare("UPDATE sessions SET title = 'TITLE-SENTINEL ' || id").run();
    db.prepare("UPDATE messages SET content = 'CONTENT-SENTINEL'").run();
    db.prepare("UPDATE turn_usage SET turn_id = 'TURNID-SENTINEL-' || id").run();
    const text = JSON.stringify(await run());
    for (const secret of ["TITLE-SENTINEL", "CONTENT-SENTINEL", "TURNID-SENTINEL", "s-web", "s-cron", "s-agent", "s-chat", "s-todo", "s-ghost", "deleted-session"]) expect(text, secret).not.toContain(secret);
  });

  it("answers exactly the fields of the wire types, no more and no fewer", async () => {
    const answer = await run();
    const keys = (value: object) => Object.keys(value).sort();
    const spend = ["cost", "tokens", "turns", "turnsWithoutTokens"];
    expect(keys(answer)).toEqual(["accounts", "buckets", "byAccount", "byEngine", "byModel", "messageKindsSince", "options", "range", "tokensSince", "totals"]);
    expect(keys(answer.range)).toEqual(["bucket", "from", "timeZone", "to"]);
    const activity = ["sessions", "activeMs", "messages", "messageKinds", "problems", "comments"];
    expect(keys(answer.totals)).toEqual([...spend, ...activity].sort());
    expect(keys(answer.totals.messages)).toEqual(["fromAgents", "toAgents"]);
    expect(keys(answer.totals.messageKinds)).toEqual(["agentToAgent", "agentToOperator", "operatorToAgent", "systemToAgent", "unrecorded"]);
    expect(keys(answer.totals.problems)).toEqual(["limitStop", "notDelivered", "turnError"]);
    expect(keys(answer.totals.comments)).toEqual(["byAgents", "byOperator"]);
    expect(keys(answer.totals.tokens)).toEqual(["cacheRead", "cacheWrite", "input", "output", "total"]);
    for (const bucket of answer.buckets) expect(keys(bucket)).toEqual([...spend, ...activity, "start", "end"].sort());
    for (const group of [...answer.byEngine, ...answer.byModel] as UsageGroup[]) expect(keys(group)).toEqual([...spend, "key", "perBucket"].sort());
    for (const group of answer.byAccount) {
      expect(keys(group)).toEqual([...spend, "key", "perBucket", "engine", "byModel"].sort());
      for (const model of group.byModel) expect(keys(model)).toEqual([...spend, "key"].sort());
    }
    for (const account of answer.accounts) expect(keys(account)).toEqual(["engine", "host", "key", "name"]);
    expect(keys(answer.options)).toEqual([...USAGE_FILTERS].sort());
    for (const value of Object.values(answer.options)) expect(value.every((entry) => typeof entry === "string")).toBe(true);
  });

  it("leaves nothing behind on the connection, and answers the same twice", async () => {
    const first = await run({ filters: { engine: ["claude"] } });
    expect(await run({ filters: { engine: ["claude"] } })).toEqual(first);
    for (const table of ["usage_slices", "usage_matching_sessions", "usage_ran_engine", "usage_ran_account", "usage_ran_model"]) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM temp.${table}`).get(), table).toEqual({ n: 0 });
    }
  });

  it("clears its scratch tables when a query fails", async () => {
    const plan = buckets.planUsageBuckets("2025-03-10", "2025-03-12", "UTC", "day") as import("../usage-analytics-buckets.js").UsageBucketPlan[];
    const broken = { from: "2025-03-10", to: "2025-03-12", timeZone: "UTC", bucket: "day" as const, buckets: plan, filters: { engine: ["claude"] }, departments: DEPARTMENTS };
    db.exec("DROP TABLE turn_usage");
    try {
      await expect(store.readUsageAnalytics(db, broken)).rejects.toThrow();
    } finally {
      db.exec(`CREATE TABLE turn_usage (id INTEGER PRIMARY KEY AUTOINCREMENT, turn_id TEXT NOT NULL, session_id TEXT NOT NULL, engine TEXT NOT NULL, model TEXT, employee TEXT, source TEXT NOT NULL, at_ms INTEGER NOT NULL, turns INTEGER NOT NULL, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, cost REAL, account TEXT); CREATE INDEX idx_turn_usage_at ON turn_usage (at_ms)`);
      store.ensureUsageAnalyticsIndexes(db);
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM temp.usage_matching_sessions").get()).toEqual({ n: 0 });
  });
});

describe("sessions that ran on an engine or model", () => {
  beforeEach(wipe);
  const day = at("2025-03-11T00:00:00Z");

  it("leaves out a session whose only turn on the engine came before the range", async () => {
    seedSession(db, { id: "earlier", engine: "codex", model: "gpt-5", createdAt: day + 1000 });
    seedMessage(db, { sessionId: "earlier", role: "user", at: day + 2000 });
    seedTurn(db, { sessionId: "earlier", engine: "claude", model: "sonnet", atMs: at("2025-03-01T00:00:00Z") });
    seedTurn(db, { sessionId: "earlier", engine: "codex", model: "gpt-5", atMs: day + 3000 });
    for (const filters of [{ engine: ["claude"] }, { model: ["sonnet"] }]) {
      expect((await run({ filters })).totals).toMatchObject({ sessions: 0, messages: { toAgents: 0, fromAgents: 0 } });
    }
    // It did run on codex and gpt-5 within the range.
    for (const filters of [{ engine: ["codex"] }, { model: ["gpt-5"] }]) expect((await run({ filters })).totals.sessions).toBe(1);
  });

  it("finds a turn at the start of the range, and not one a millisecond before", async () => {
    const from = at("2025-03-10T00:00:00Z");
    for (const [id, atMs] of [["on-start", from], ["before-start", from - 1]] as const) {
      seedSession(db, { id, engine: "codex", createdAt: from + 5000 });
      seedTurn(db, { sessionId: id, engine: "claude", model: "sonnet", atMs });
    }
    expect((await run({ filters: { engine: ["claude"] } })).totals.sessions).toBe(1);
  });

  it("reads across many pages of turns, ties at a page's edge included", async () => {
    const turn = db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns) VALUES (?, ?, ?, ?, 'web', ?, 1)");
    const late = ["late-a", "late-b", "late-c", "late-d"];
    db.transaction(() => {
      for (const id of late) seedSession(db, { id, engine: "codex", createdAt: day + 1000 });
      for (let i = 0; i < 4500; i++) turn.run(`filler-${i}`, "filler", "codex", "gpt-5", day + Math.floor(i / 3)); // three turns at every instant
      for (const [id, i] of [["late-a", 1999], ["late-b", 2000], ["late-c", 2001], ["late-d", 4499]] as const) turn.run(`claude-${id}`, id, "claude", "sonnet", day + Math.floor(i / 3));
    })();
    expect((await run({ filters: { engine: ["claude"] } })).totals.sessions).toBe(4);
    expect((await run({ filters: { model: ["sonnet"] } })).totals.sessions).toBe(4);
  });

  it("answers a range long before the ledger without reading a turn per day since", async () => {
    seedSession(db, { id: "old", engine: "codex", createdAt: at("2020-01-02T09:00:00Z") });
    seedTurn(db, { sessionId: "old", engine: "claude", model: "sonnet", atMs: at("2025-03-11T09:00:00Z") });
    seedSession(db, { id: "older", engine: "codex", createdAt: at("2020-01-02T10:00:00Z") });
    const answer = await run({ from: "2020-01-01", to: "2020-01-03", filters: { engine: ["claude"] } });
    expect(answer.totals.sessions).toBe(1);
  });

  it("reads the ledger by its time index, whatever the planner knows about the engine", () => {
    const query = { from: "2025-03-10", to: "2025-03-12", timeZone: "UTC", bucket: "day" as const, buckets: buckets.planUsageBuckets("2025-03-10", "2025-03-12", "UTC", "day") as import("../usage-analytics-buckets.js").UsageBucketPlan[], filters: { engine: ["claude"] }, departments: DEPARTMENTS };
    const { ranOnPage, ranOnRead } = store.usageAnalyticsStatements(query);
    // Both name the time index, so no ANALYZE is needed for the at_ms bound to be used.
    for (const statement of [ranOnPage, ranOnRead]) {
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).all(...statement.params) as Array<{ detail: string }>).map((row) => row.detail);
      expect(plan.filter((line) => /turn_usage/.test(line))).toEqual([expect.stringMatching(/idx_turn_usage_at \(at_ms>\? AND at_ms<\?\)$/)]);
    }
  });
});

describe("sharing the gateway", () => {
  beforeEach(wipe);
  const seed = () => {
    for (const [i, engine] of ["claude", "codex", "claude", "opencode"].entries()) {
      seedSession(db, { id: `w${i}`, engine, employee: i % 2 ? "bob" : "alice", createdAt: at(`2025-03-1${i % 3}T09:00:00Z`) });
      seedMessage(db, { sessionId: `w${i}`, role: "user", at: at(`2025-03-1${i % 3}T09:00:01Z`) });
      seedTurn(db, { sessionId: `w${i}`, engine, model: i % 2 ? "m1" : null, employee: i % 2 ? "bob" : "alice", source: "web", atMs: at(`2025-03-1${i % 3}T10:00:00Z`), input: 10 * (i + 1), output: i, cost: 0.1 * i, durationMs: 100 });
    }
  };
  const everyStatement = { sliceMs: 0 };

  it("answers the same when it gives way after every statement as when it never does", async () => {
    seed();
    for (const filters of [{}, { engine: ["claude"] }, { model: ["__none__"], department: ["ops"] }]) {
      expect(await run({ filters }, everyStatement)).toEqual(await run({ filters }, { sliceMs: 60_000 }));
    }
  });

  it("really lets the event loop run between statements", async () => {
    seed();
    let turns = 0;
    let running = true;
    const spin = () => { turns++; if (running) setImmediate(spin); };
    setImmediate(spin);
    await run({}, everyStatement);
    running = false;
    expect(turns).toBeGreaterThan(5);
  });

  it("gives each of two overlapping requests, of different filters and ranges, its own answer", async () => {
    seed();
    const first = { filters: { engine: ["claude"] } };
    const second = { from: "2025-03-09", to: "2025-03-16", tz: "Asia/Tokyo", bucket: "week" as const, filters: { employee: ["bob"], model: ["m1"] } };
    const alone = [await run(first, everyStatement), await run(second, everyStatement)];
    const together = await Promise.all([run(first, everyStatement), run(second, everyStatement), run({}, everyStatement)]);
    expect(together[0]).toEqual(alone[0]);
    expect(together[1]).toEqual(alone[1]);
    expect(together[2]).toEqual(await run({}, everyStatement));
    expect(alone[0]!.byEngine.map((g) => g.key)).toEqual(["claude"]);
    expect(alone[1]!.byEngine.map((g) => g.key).sort()).toEqual(["codex", "opencode"]);
  });

  it("runs one request at a time: the second starts only when the first is done", async () => {
    seed();
    const order: string[] = [];
    const first = run({}, { sliceMs: 0, onPause: () => { order.push("first paused"); } }).then(() => order.push("first done"));
    const second = run({}, { sliceMs: 0, onPause: () => { order.push("second paused"); } }).then(() => order.push("second done"));
    await Promise.all([first, second]);
    expect(order.indexOf("first done")).toBeLessThan(order.indexOf("second paused"));
  });

  it("goes on to the next request when one throws, and leaves its scratch tables empty", async () => {
    seed();
    const failing = run({ filters: { engine: ["claude"] } }, { sliceMs: 0, onPause: () => { throw new Error("boom"); } });
    const next = run({}, everyStatement);
    await expect(failing).rejects.toThrow("boom");
    expect((await next).totals.turns).toBe(4);
    expect(db.prepare("SELECT COUNT(*) AS n FROM temp.usage_slices").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM temp.usage_ran_engine").get()).toEqual({ n: 0 });
  });

  it("drops a request whose client has gone before it starts, and stops one that goes while it runs", async () => {
    seed();
    const { UsageAnalyticsCancelled } = await import("../usage-analytics-pace.js");
    let paused = 0;
    const blocker = run({}, { sliceMs: 0 });
    const abandoned = run({}, { sliceMs: 0, cancelled: () => true, onPause: () => { paused++; } });
    await expect(abandoned).rejects.toBeInstanceOf(UsageAnalyticsCancelled);
    await blocker;
    expect(paused).toBe(0);

    let gone = false;
    const leaving = run({ filters: { engine: ["claude"] } }, { sliceMs: 0, cancelled: () => gone, onPause: () => { gone = true; } });
    await expect(leaving).rejects.toBeInstanceOf(UsageAnalyticsCancelled);
    expect((await run({}, everyStatement)).totals.turns).toBe(4);
    expect(db.prepare("SELECT COUNT(*) AS n FROM temp.usage_slices").get()).toEqual({ n: 0 });
  });

  it("keeps the sums in step when turns are recorded while it is paused", async () => {
    seed();
    let recorded = 0;
    const answer = await run({}, {
      sliceMs: 0,
      onPause: () => {
        recorded++;
        seedTurn(db, { engine: ["claude", "codex", "opencode"][recorded % 3]!, model: recorded % 2 ? "m1" : "m2", atMs: at(`2025-03-1${recorded % 3}T11:00:00Z`), input: recorded, output: 1, cost: 0.01 });
      },
    });
    expect(recorded).toBeGreaterThan(10);
    expectReconciled(answer);
    // Some of what was recorded in the meantime was read, and none of it twice.
    expect(answer.totals.turns).toBeGreaterThanOrEqual(4);
    expect(answer.totals.turns).toBeLessThanOrEqual(4 + recorded);
    expectReconciled(await run());
  });
});

describe("query plans", () => {
  beforeEach(wipe);
  const details = (statement: { sql: string; params: unknown[] }) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${statement.sql}`).all(...statement.params) as Array<{ detail: string }>).map((row) => row.detail);
  const query = async (filters: Partial<Record<UsageFilter, string[]>>) => {
    await run({ filters }); // makes the scratch tables the statements name
    const plan = buckets.planUsageBuckets("2025-03-10", "2025-03-12", "UTC", "day") as import("../usage-analytics-buckets.js").UsageBucketPlan[];
    return { from: "2025-03-10", to: "2025-03-12", timeZone: "UTC", bucket: "day" as const, buckets: plan, filters, departments: DEPARTMENTS };
  };

  it.each([[{}], [{ engine: ["claude"] }], [{ department: ["ops"], model: ["sonnet"], employee: ["alice"], source: ["web"] }]])(
    "counts messages from the covering index alone, never the message table, with filters %j",
    async (filters) => {
      const plan = details(store.usageAnalyticsStatements(await query(filters)).messages);
      expect(plan.filter((line) => /\bmessages\b|\bm\b/.test(line))).toEqual([expect.stringMatching(/^SEARCH m USING COVERING INDEX idx_messages_counted \(timestamp>\? AND timestamp<\?\)$/)]);
      expect(plan.join(" ")).not.toMatch(/SCAN m|idx_messages_session/);
    },
  );

  it.each([[{}], [{ engine: ["claude"], employee: ["alice"] }], [{ account: ["claude:work", USAGE_NONE] }]])("reads the ledger by its engine, account, model and time range, from the index alone, with filters %j", async (filters) => {
    const plan = details(store.usageAnalyticsStatements(await query(filters)).ledger);
    expect(plan[0]).toBe("SEARCH b USING INTEGER PRIMARY KEY (rowid>? AND rowid<?)");
    expect(plan.filter((line) => /\btu\b/.test(line))).toEqual(["SEARCH tu USING COVERING INDEX idx_turn_usage_engine_account_model_at (engine=? AND account=? AND model=? AND at_ms>? AND at_ms<?)"]);
  });

  it.each([[{}], [{ source: ["web"] }], [{ account: ["claude:work"] }], [{ account: [USAGE_NONE], engine: ["codex"] }]])("reads sessions started by index range, with filters %j", async (filters) => {
    const plan = details(store.usageAnalyticsStatements(await query(filters)).sessions);
    expect(plan[0]).toBe("SEARCH b USING INTEGER PRIMARY KEY (rowid>? AND rowid<?)");
    expect(plan.join(" | ")).toMatch(/SEARCH s USING (COVERING )?INDEX idx_sessions_created_at \(created_at>\? AND created_at<\?\)/);
    expect(plan.join(" | ")).not.toMatch(/SCAN s/);
  });

  it("finds the employees and sources of the range by hopping an index, not by reading the ledger", async () => {
    for (const [sql, index] of [
      ["SELECT MIN(employee) AS value FROM turn_usage WHERE employee > ?", "idx_turn_usage_employee_at"],
      ["SELECT 1 FROM turn_usage WHERE employee = ? AND at_ms >= ? AND at_ms < ? LIMIT 1", "idx_turn_usage_employee_at"],
      ["SELECT MIN(source) AS value FROM turn_usage WHERE source > ?", "idx_turn_usage_source_at"],
      ["SELECT MIN(account) AS value FROM turn_usage WHERE engine = ? AND account > ?", "idx_turn_usage_engine_account_model_at"],
      ["SELECT MIN(model) AS value FROM turn_usage WHERE engine = ? AND account IS ? AND model > ?", "idx_turn_usage_engine_account_model_at"],
      ["SELECT 1 AS found FROM turn_usage WHERE engine = ? AND account IS ? AND model IS NULL AND at_ms >= ? AND at_ms < ? LIMIT 1", "idx_turn_usage_engine_account_model_at"],
      ["SELECT 1 AS found FROM turn_usage WHERE engine = ? AND account IS ? AND model = ? AND at_ms >= ? AND at_ms < ? LIMIT 1", "idx_turn_usage_engine_account_model_at"],
      ["SELECT at_ms AS at FROM turn_usage WHERE input_tokens IS NOT NULL OR output_tokens IS NOT NULL OR cache_read_tokens IS NOT NULL OR cache_write_tokens IS NOT NULL ORDER BY at_ms LIMIT 1", "idx_turn_usage_with_tokens"],
    ] as const) {
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split("?").length - 1).fill("x")) as Array<{ detail: string }>).map((row) => row.detail).join(" | ");
      expect(plan, sql).toContain(index);
      if (sql.includes("at_ms >= ?")) expect(plan, sql).toMatch(/at_ms>\? AND at_ms<\?/); // A lookup that names the range must seek it, not read the history it has before it.
      expect(plan, sql).not.toMatch(/SCAN turn_usage(?! USING)/); // The first-token lookup scans its own index, and stops at the first entry.
    }
  });
});

afterEach(() => { /* each describe wipes in its own beforeEach */ });
