import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestHome } from "./helpers/turn-parity-harness.js";
import { seedMessage, seedSession, seedTurn } from "./helpers/usage-analytics-seed.js";
import { USAGE_FILTERS, USAGE_MAX_SERIES, USAGE_NONE, type UsageAnalytics, type UsageFilter, type UsageSpend, type UsageTokens } from "../../shared/usage-analytics-wire.js";
import type { ClaudeAccountInfo } from "../../shared/engine-limits-accounts.js";
import { describeUsageAccounts } from "../usage-analytics-accounts.js";

/**
 * The per-account figures of `readUsageAnalytics`: what each login spent, on which models, in which bucket, the names
 * the accounts go by, and that every figure is a sum of the same ledger rows (docs/design/usage-analytics.md, "Accounts").
 */

createTestHome("hundredfold-usage-accounts-");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;
let store: typeof import("../usage-analytics-store.js");
let buckets: typeof import("../usage-analytics-buckets.js");

beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  store = await import("../usage-analytics-store.js");
  buckets = await import("../usage-analytics-buckets.js");
}, 60_000);

const DEPARTMENTS = new Map([["alice", "ops"], ["bob", "design"]]);
const at = (iso: string): number => Date.parse(iso);
const wipe = () => db.exec("DELETE FROM turn_usage; DELETE FROM messages; DELETE FROM sessions; DELETE FROM engine_spend");

/** The logins the current config and roster know: the gateway's own, a named profile, and a login on another machine. */
const CLAUDE_ACCOUNTS: ClaudeAccountInfo[] = [
  { key: "claude", label: "claude", location: { kind: "local" }, profile: null, employees: [] },
  { key: "claude:work", label: "Work", location: { kind: "local" }, profile: { dir: "/profiles/work", key: "work" }, employees: [] },
  { key: "claude@dev@box:0a1b2c3d", label: "Box login", location: { kind: "remote", host: "box" }, profile: null, remote: { destination: "dev@box", configDir: "/p" }, employees: [] },
];

interface Query {
  from?: string;
  to?: string;
  bucket?: "day" | "week" | "month";
  filters?: Partial<Record<UsageFilter, string[]>>;
  claudeAccounts?: ClaudeAccountInfo[];
}

function run({ from = "2025-03-10", to = "2025-03-12", bucket = "day", filters = {}, claudeAccounts = CLAUDE_ACCOUNTS }: Query = {}): Promise<UsageAnalytics> {
  const plan = buckets.planUsageBuckets(from, to, "UTC", bucket);
  if ("error" in plan) throw new Error(plan.error);
  return store.readUsageAnalytics(db, { from, to, timeZone: "UTC", bucket, buckets: plan, filters, departments: DEPARTMENTS, claudeAccounts });
}

interface Turn { engine: string; account: string | null; model: string | null; day: string; input: number; output: number; cacheRead?: number; cost?: number | null; turns?: number; employee?: string; session?: string }

/** Nine logins over three engines, on three days, with turns of no known account and of a model never named. */
const TURNS: Turn[] = [
  { engine: "claude", account: "claude", model: "opus", day: "10", input: 100, output: 10, cacheRead: 1000, cost: 1 },
  { engine: "claude", account: "claude", model: "sonnet", day: "11", input: 60, output: 6, cost: 0.5 },
  { engine: "claude", account: "claude:work", model: "opus", day: "10", input: 40, output: 4, cost: 0.4, employee: "alice" },
  { engine: "claude", account: "claude:work", model: "opus", day: "12", input: 30, output: 3, cacheRead: 300, cost: null, employee: "alice" },
  { engine: "claude", account: "claude:work", model: null, day: "12", input: 5, output: 1, turns: 0, employee: "alice" },
  { engine: "claude", account: "claude:friend", model: "sonnet", day: "11", input: 20, output: 2, cost: 0.2, employee: "bob" },
  { engine: "claude", account: "claude@dev@box:0a1b2c3d", model: "opus", day: "12", input: 15, output: 1, cost: 0.15 },
  { engine: "claude", account: null, model: "opus", day: "10", input: 9, output: 1, cost: 0.09 },
  { engine: "claude", account: null, model: null, day: "11", input: 0, output: 0, cost: 0.03 },
  { engine: "codex", account: "codex", model: "gpt-5", day: "11", input: 200, output: 20, cost: 0.25 },
  { engine: "codex", account: "codex@dev@box", model: "gpt-5", day: "12", input: 7, output: 1 },
  { engine: "opencode", account: "opencode/anthropic", model: "anthropic/sonnet", day: "10", input: 11, output: 2, cost: 0.02 },
  { engine: "opencode", account: "opencode/zen@dev@box", model: "zen/kimi", day: "11", input: 12, output: 3 },
  { engine: "opencode", account: null, model: "kimi", day: "12", input: 3, output: 1, cost: 0.01 },
  // A turn that reported no token count.
  { engine: "claude", account: "claude", model: "opus", day: "12", input: 0, output: 0, cost: 0.2 },
];

function seed(turns: Turn[] = TURNS): void {
  seedSession(db, { id: "alice-chat", engine: "claude", employee: "alice", createdAt: "2025-03-10T08:00:00Z" });
  seedSession(db, { id: "bob-chat", engine: "claude", employee: "bob", createdAt: "2025-03-11T08:00:00Z" });
  seedSession(db, { id: "plain", engine: "codex", createdAt: "2025-03-11T09:00:00Z" });
  for (const id of ["alice-chat", "bob-chat", "plain"]) seedMessage(db, { sessionId: id, role: "user", at: at("2025-03-11T10:00:00Z") });
  for (const t of turns) {
    const noTokens = t.input === 0 && t.output === 0;
    seedTurn(db, {
      sessionId: t.session ?? (t.employee === "bob" ? "bob-chat" : t.employee === "alice" ? "alice-chat" : "plain"), engine: t.engine, account: t.account, model: t.model,
      employee: t.employee ?? null, atMs: at(`2025-03-${t.day}T12:00:00Z`), turns: t.turns ?? 1, durationMs: 100,
      input: noTokens ? null : t.input, output: noTokens ? null : t.output, cacheRead: noTokens ? null : (t.cacheRead ?? 0), cacheWrite: noTokens ? null : 0, cost: t.cost ?? null,
    });
  }
}

type Figures = UsageSpend & { key?: string };

function sum(list: Figures[]) {
  const acc = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, turns: 0, turnsWithoutTokens: 0, cost: 0, costed: false };
  for (const row of list) {
    acc.input += row.tokens.input; acc.output += row.tokens.output; acc.cacheRead += row.tokens.cacheRead; acc.cacheWrite += row.tokens.cacheWrite; acc.total += row.tokens.total;
    acc.turns += row.turns; acc.turnsWithoutTokens += row.turnsWithoutTokens;
    if (row.cost !== null) { acc.cost += row.cost; acc.costed = true; }
  }
  return acc;
}

const sumTokens = (list: UsageTokens[]): UsageTokens => ({
  input: list.reduce((n, t) => n + t.input, 0), output: list.reduce((n, t) => n + t.output, 0), cacheRead: list.reduce((n, t) => n + t.cacheRead, 0),
  cacheWrite: list.reduce((n, t) => n + t.cacheWrite, 0), total: list.reduce((n, t) => n + t.total, 0),
});

/** The sums the design promises, for whatever the filters were. */
function expectReconciled(answer: UsageAnalytics): void {
  const totals = sum([answer.totals]);
  const accounts = sum(answer.byAccount);
  const { cost: _accountsCost, ...accountFigures } = accounts;
  const { cost: _totalsCost, ...totalFigures } = totals;
  expect(accountFigures).toEqual(totalFigures);
  expect(accounts.cost).toBeCloseTo(totals.cost, 9);
  // Per engine: the accounts of an engine are the engine's row.
  expect(answer.byAccount.map((a) => a.engine).filter((e, i, all) => all.indexOf(e) === i).sort()).toEqual(answer.byEngine.map((e) => e.key).sort());
  for (const engine of answer.byEngine) {
    const own = sum(answer.byAccount.filter((a) => a.engine === engine.key));
    const { cost: engineCost, ...engineFigures } = sum([engine]);
    const { cost: ownCost, ...ownFigures } = own;
    expect(ownFigures, engine.key).toEqual(engineFigures);
    expect(ownCost, engine.key).toBeCloseTo(engineCost, 9);
  }
  // Each model inside an account is the account.
  for (const account of answer.byAccount) {
    const models = sum(account.byModel);
    expect(models, `${account.engine} ${account.key}`).toMatchObject({ input: account.tokens.input, output: account.tokens.output, cacheRead: account.tokens.cacheRead, cacheWrite: account.tokens.cacheWrite, turns: account.turns, turnsWithoutTokens: account.turnsWithoutTokens });
    expect(models.cost).toBeCloseTo(account.cost ?? 0, 9);
    expect(account.byModel.map((m) => m.key)).toEqual([...new Set(account.byModel.map((m) => m.key))]);
    expect(account.byModel.map((m) => m.tokens.total)).toEqual([...account.byModel.map((m) => m.tokens.total)].sort((a, b) => b - a));
  }
  // `perBucket` is the group's tokens, in each bucket, for the first USAGE_MAX_SERIES of each ranking only.
  for (const [name, ranking] of [["byEngine", answer.byEngine], ["byModel", answer.byModel], ["byAccount", answer.byAccount]] as const) {
    ranking.forEach((group, index) => {
      if (index >= USAGE_MAX_SERIES) return expect(group.perBucket, `${name} #${index}`).toBeNull();
      expect(group.perBucket, `${name} ${group.key}`).toHaveLength(answer.buckets.length);
      expect(sumTokens(group.perBucket!), `${name} ${group.key}`).toEqual(group.tokens);
    });
    expect(ranking.map((g) => g.tokens.total), name).toEqual([...ranking.map((g) => g.tokens.total)].sort((a, b) => b - a));
  }
  // A group's tokens in a bucket are at most the bucket's; the first seven of a ranking and the rest of the bucket make the bucket.
  answer.buckets.forEach((bucket, index) => {
    for (const ranking of [answer.byEngine, answer.byModel, answer.byAccount]) {
      const inBucket = sumTokens(ranking.flatMap((g) => (g.perBucket ? [g.perBucket[index]!] : [])));
      expect(inBucket.total).toBeLessThanOrEqual(bucket.tokens.total);
    }
  });
  const keys = new Set([...answer.byAccount.filter((a) => a.key !== USAGE_NONE).map((a) => a.key), ...answer.options.account.filter((key) => key !== USAGE_NONE)]);
  expect(answer.accounts.map((a) => a.key).sort()).toEqual([...keys].sort());
}

describe("byAccount, accounts and perBucket", () => {
  beforeEach(() => { wipe(); seed(); });

  it("lists every login of every engine, largest first, with the models each spent on", async () => {
    const answer = await run();
    expect(answer.byAccount.map((a) => [a.engine, a.key, a.tokens.total, a.turns])).toEqual([
      ["claude", "claude", 1176, 3],
      ["claude", "claude:work", 383, 2],
      ["codex", "codex", 220, 1],
      ["claude", "claude:friend", 22, 1],
      ["claude", "claude@dev@box:0a1b2c3d", 16, 1],
      ["opencode", "opencode/zen@dev@box", 15, 1],
      ["opencode", "opencode/anthropic", 13, 1],
      ["claude", USAGE_NONE, 10, 2],
      ["codex", "codex@dev@box", 8, 1],
      ["opencode", USAGE_NONE, 4, 1],
    ]);
    const claude = answer.byAccount.find((a) => a.key === "claude")!;
    expect(claude.byModel.map((m) => [m.key, m.tokens.total, m.turns])).toEqual([["opus", 1110, 2], ["sonnet", 66, 1]]);
    // A login's own `__none__` model is a model never named, and an engine can have a `__none__` account of its own.
    expect(answer.byAccount.find((a) => a.engine === "claude" && a.key === USAGE_NONE)!.byModel.map((m) => m.key).sort()).toEqual([USAGE_NONE, "opus"].sort());
    expect(answer.byAccount.find((a) => a.engine === "opencode" && a.key === USAGE_NONE)!.byModel.map((m) => m.key)).toEqual(["kimi"]);
    expectReconciled(answer);
  });

  it("counts a turn on a login in that login only, from the account the row carries", async () => {
    const answer = await run({ filters: { account: ["claude:work"] } });
    expect(answer.byAccount.map((a) => a.key)).toEqual(["claude:work"]);
    expect(answer.totals.turns).toBe(2);
    expect(answer.totals.tokens.total).toBe(44 + 333 + 6);
    expect(answer.byEngine.map((e) => e.key)).toEqual(["claude"]);
    // The options are still what the range holds, not what the filter leaves.
    expect(answer.options.account).toEqual((await run()).options.account);
    expectReconciled(answer);
  });

  it("names each account as Limits does, and a gone one by its key", async () => {
    const answer = await run();
    const byKey = Object.fromEntries(answer.accounts.map((a) => [a.key, a]));
    expect(byKey["claude"]).toEqual({ key: "claude", engine: "claude", name: null, host: null });
    expect(byKey["claude:work"]).toEqual({ key: "claude:work", engine: "claude", name: "Work", host: null });
    expect(byKey["claude@dev@box:0a1b2c3d"]).toEqual({ key: "claude@dev@box:0a1b2c3d", engine: "claude", name: "Box login", host: "dev@box" });
    // Removed from config: its history stays, named by its key's suffix.
    expect(byKey["claude:friend"]).toEqual({ key: "claude:friend", engine: "claude", name: "friend", host: null });
    expect(byKey["codex"]).toEqual({ key: "codex", engine: "codex", name: null, host: null });
    expect(byKey["codex@dev@box"]).toEqual({ key: "codex@dev@box", engine: "codex", name: null, host: "dev@box" });
    expect(byKey["opencode/anthropic"]).toEqual({ key: "opencode/anthropic", engine: "opencode", name: "anthropic", host: null });
    expect(byKey["opencode/zen@dev@box"]).toEqual({ key: "opencode/zen@dev@box", engine: "opencode", name: "zen", host: "dev@box" });
    expect(answer.accounts.some((a) => a.key === USAGE_NONE)).toBe(false);
    // Without a roster every account is read from its key.
    const bare = Object.fromEntries((await run({ claudeAccounts: [] })).accounts.map((a) => [a.key, a]));
    expect(bare["claude:work"]).toMatchObject({ name: "work" });
    expect(bare["claude@dev@box:0a1b2c3d"]).toEqual({ key: "claude@dev@box:0a1b2c3d", engine: "claude", name: null, host: "dev@box" });
  });

  describe("telling logins apart", () => {
    const named = (keys: string[], roster: ClaudeAccountInfo[] = []) =>
      describeUsageAccounts(keys.map((key) => ({ engine: key.startsWith("opencode") ? "opencode" : key.split(/[@:/]/)[0]!, key })), roster).map(({ key, name, host }) => [key, name, host]);

    it("answers the destination as host, and leaves the name to config, a provider or a profile directory", () => {
      expect(named(["claude@ann@box", "claude@bob@box", "claude@box", "claude@ann@fe80::12"])).toEqual([
        ["claude@ann@box", null, "ann@box"], ["claude@bob@box", null, "bob@box"], ["claude@box", null, "box"], ["claude@ann@fe80::12", null, "ann@fe80::12"],
      ]);
    });

    it("tells two users of one machine apart, whatever the engine", () => {
      expect(named(["codex@ann@box", "codex@bob@box", "opencode/zen@ann@box", "opencode/zen@bob@box", "opencode/zen"])).toEqual([
        ["codex@ann@box", null, "ann@box"], ["codex@bob@box", null, "bob@box"],
        ["opencode/zen@ann@box", "zen", "ann@box"], ["opencode/zen@bob@box", "zen", "bob@box"], ["opencode/zen", "zen", null],
      ]);
    });

    it("names the roster's remote logins by config, else by the directory they run in, never by the destination again", () => {
      const remote = (key: string, label: string, configDir?: string): ClaudeAccountInfo =>
        ({ key, label, location: { kind: "remote", host: "box" }, profile: null, remote: { destination: "ann@box", ...(configDir ? { configDir } : {}) }, employees: [] });
      expect(named(["claude@ann@box", "claude@ann@box:0a1b2c3d", "claude@ann@box:1a1b2c3d"], [
        remote("claude@ann@box", "ann@box"),
        remote("claude@ann@box:0a1b2c3d", "ann@box (.claude-x)", "/home/ann/.claude-x"),
        remote("claude@ann@box:1a1b2c3d", "Build box", "/home/ann/.claude-y"),
      ])).toEqual([["claude@ann@box", null, "ann@box"], ["claude@ann@box:0a1b2c3d", ".claude-x", "ann@box"], ["claude@ann@box:1a1b2c3d", "Build box", "ann@box"]]);
    });

    it("names a removed login by its key's suffix when it would share its name and machine with another", () => {
      // The roster knows two directories with one last segment; a removed login of the same machine has no name to give.
      const local = (key: string, dir: string): ClaudeAccountInfo => ({ key, label: path.basename(dir), location: { kind: "local" }, profile: { dir, key: key.slice(7) }, employees: [] });
      expect(named(["claude:aaaa1111", "claude:bbbb2222", "claude:cccc3333"], [local("claude:aaaa1111", "/a/.claude-x"), local("claude:bbbb2222", "/b/.claude-x")])).toEqual([
        ["claude:aaaa1111", "aaaa1111", null], ["claude:bbbb2222", "bbbb2222", null], ["claude:cccc3333", "cccc3333", null],
      ]);
      expect(named(["claude@ann@box", "claude@ann@box:0a1b2c3d", "claude@ann@fe80::12", "claude@ann@fe80::12:0a1b2c3d"])).toEqual([
        ["claude@ann@box", null, "ann@box"], ["claude@ann@box:0a1b2c3d", "0a1b2c3d", "ann@box"],
        ["claude@ann@fe80::12", null, "ann@fe80::12"], ["claude@ann@fe80::12:0a1b2c3d", "0a1b2c3d", "ann@fe80::12"],
      ]);
    });

    it("never gives two accounts of an engine one name and machine", () => {
      const all = describeUsageAccounts(
        ["claude:aaaa1111", "claude:bbbb2222", "claude@ann@box", "claude@ann@box:0a1b2c3d", "claude@bob@box", "codex@ann@box", "codex@bob@box", "codex"].map((key) => ({ engine: key.split(/[@:]/)[0]!, key })),
        [{ key: "claude:aaaa1111", label: "bbbb2222", location: { kind: "local" }, profile: null, employees: [] }],
      );
      expect(new Set(all.map((a) => JSON.stringify([a.engine, a.name, a.host]))).size).toBe(all.length);
    });
  });

  it("offers every account the range holds, with the unknown one last", async () => {
    const { options } = await run();
    expect(options.account).toEqual(["claude", "claude:friend", "claude:work", "claude@dev@box:0a1b2c3d", "codex", "codex@dev@box", "opencode/anthropic", "opencode/zen@dev@box", USAGE_NONE]);
    expect((await run({ from: "2025-03-10", to: "2025-03-10" })).options.account).toEqual(["claude", "claude:work", "opencode/anthropic", USAGE_NONE]);
  });

  it("selects turns of no known account with __none__, across engines, and nothing for an account nobody ran on", async () => {
    const none = await run({ filters: { account: [USAGE_NONE] } });
    expect(none.byAccount.map((a) => [a.engine, a.key]).sort()).toEqual([["claude", USAGE_NONE], ["opencode", USAGE_NONE]]);
    expect(none.totals.turns).toBe(3);
    expect(none.accounts).toEqual((await run()).accounts);
    expectReconciled(none);

    const unknown = await run({ filters: { account: ["claude:never"] } });
    expect(unknown.byAccount).toEqual([]);
    expect(unknown.byEngine).toEqual([]);
    expect(unknown.totals).toMatchObject({ turns: 0, cost: null, sessions: 0, messages: { toAgents: 0, fromAgents: 0 } });
    // An account it has history of but that no config names any more still filters.
    const removed = await run({ filters: { account: ["claude:friend"] }, claudeAccounts: [] });
    expect(removed.byAccount.map((a) => a.key)).toEqual(["claude:friend"]);
    expect(removed.accounts.find((a) => a.key === "claude:friend")?.name).toBe("friend");
    // Together with a known one.
    const both = await run({ filters: { account: [USAGE_NONE, "codex"] } });
    expect(both.byAccount.map((a) => `${a.engine}:${a.key}`).sort()).toEqual(["claude:__none__", "codex:codex", "opencode:__none__"]);
    expectReconciled(both);
  });

  it("counts sessions and messages by account as those with a ledger row on it, not by what the session runs on now", async () => {
    // `plain` is a codex session; the only turn of it on claude:work is the one added here.
    expect((await run({ filters: { account: ["claude:work"] } })).totals.sessions).toBe(1); // alice-chat, which has its two rows on the login
    seedTurn(db, { sessionId: "plain", engine: "claude", account: "claude:work", model: "opus", atMs: at("2025-03-11T13:00:00Z"), input: 1, output: 1 });
    const answer = await run({ filters: { account: ["claude:work"] } });
    expect(answer.totals.sessions).toBe(2);
    expect(answer.totals.messages.toAgents).toBe(2);
    // A session's own engine says where it runs now, which says nothing of the account.
    expect((await run({ filters: { account: ["codex"] } })).totals.sessions).toBe(1);
  });

  it("holds for any combination of filters", async () => {
    const sets: Array<Partial<Record<UsageFilter, string[]>>> = [
      {}, { engine: ["claude"] }, { engine: ["claude", "codex"] }, { account: ["claude"] }, { account: ["claude", "claude:work", "opencode/anthropic"] },
      { account: [USAGE_NONE] }, { account: ["claude:never"] }, { model: ["opus"] }, { model: [USAGE_NONE] }, { employee: ["alice"] }, { employee: [USAGE_NONE] },
      { department: ["ops"] }, { source: ["web"] }, { engine: ["opencode"], account: [USAGE_NONE, "opencode/zen@dev@box"] }, { account: ["claude"], model: ["opus"], employee: [USAGE_NONE] },
    ];
    for (const filters of sets) {
      const answer = await run({ filters });
      expectReconciled(answer);
      // Every filter value that leaves rows is one the options offered.
      for (const filter of USAGE_FILTERS) for (const group of filter === "account" ? answer.byAccount : []) expect(answer.options.account).toContain(group.key);
    }
  });

  it("splits a week or a month of buckets the same way, and gives the first seven groups their buckets", async () => {
    for (const bucket of ["day", "week", "month"] as const) expectReconciled(await run({ bucket }));
    const answer = await run();
    expect(answer.byAccount.length).toBeGreaterThan(USAGE_MAX_SERIES);
    expect(answer.byAccount.filter((a) => a.perBucket !== null)).toHaveLength(USAGE_MAX_SERIES);
    const claude = answer.byAccount.find((a) => a.key === "claude")!;
    expect(claude.perBucket!.map((t) => t.total)).toEqual([1110, 66, 0]);
    // The turn with no token count adds none.
    expect(claude.turnsWithoutTokens).toBe(1);
  });

  it("answers the same with an empty roster as with one, apart from the names", async () => {
    const withRoster = await run();
    const without = await run({ claudeAccounts: [] });
    expect(without.byAccount).toEqual(withRoster.byAccount);
    expect(without.totals).toEqual(withRoster.totals);
  });

  it("holds no session id, title or message text", async () => {
    db.prepare("UPDATE sessions SET title = 'TITLE-SENTINEL ' || id").run();
    db.prepare("UPDATE messages SET content = 'CONTENT-SENTINEL'").run();
    const text = JSON.stringify(await run());
    for (const secret of ["TITLE-SENTINEL", "CONTENT-SENTINEL", "alice-chat", "bob-chat", "plain"]) expect(text, secret).not.toContain(secret);
  });
});
