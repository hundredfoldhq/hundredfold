import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GATEWAY_TOKEN } from "../../accounts/__tests__/accounts-harness.js";
import { startBoardHarness, type BoardHarness, type Member } from "../../accounts/__tests__/board-harness.js";
import { seedMessage, seedSession, seedTurn } from "../../sessions/__tests__/helpers/usage-analytics-seed.js";
import { USAGE_FILTERS } from "../../shared/usage-analytics-wire.js";

/**
 * `GET /api/usage/analytics` through the real request handler on a real HTTP server: who may call it, what it
 * refuses, and the shape of what it answers against `shared/usage-analytics-wire.ts`.
 */
let h: BoardHarness;
let member: Member;
const at = (iso: string): number => Date.parse(iso);
const url = (query: string) => `/api/usage/analytics?${query}`;
const OK = "from=2025-03-10&to=2025-03-12&tz=UTC";

beforeAll(async () => {
  h = await startBoardHarness();
  member = await h.join("viewer@example.test", "viewer", "ops", "Vic Viewer");
  // alice, the harness's one employee, is in `ops`.
  seedSession(h.db, { id: "secret-session-id", engine: "claude", model: "sonnet", employee: "alice", source: "web", title: "TITLE-SENTINEL", createdAt: "2025-03-10T09:00:00Z" });
  seedSession(h.db, { id: "other-session-id", engine: "codex", employee: null, source: "cron", createdAt: "2025-03-11T09:00:00Z" });
  seedMessage(h.db, { sessionId: "secret-session-id", role: "user", content: "CONTENT-SENTINEL", at: at("2025-03-10T09:00:01Z") });
  seedMessage(h.db, { sessionId: "secret-session-id", role: "assistant", content: "CONTENT-SENTINEL", at: at("2025-03-10T09:01:00Z") });
  seedTurn(h.db, { sessionId: "secret-session-id", engine: "claude", account: "claude", model: "sonnet", employee: "alice", source: "web", atMs: at("2025-03-10T09:01:00Z"), input: 100, output: 10, cacheRead: 1000, cost: 0.5, durationMs: 1200 });
  seedTurn(h.db, { sessionId: "other-session-id", engine: "codex", account: "codex@dev@box", model: null, employee: null, source: "cron", atMs: at("2025-03-11T09:01:00Z"), cost: 0.25 });
}, 60_000);
afterAll(async () => { await h.close(); });

describe("who may call it", () => {
  it("answers the operator", async () => {
    const reply = await h.operator("GET", url(OK));
    expect(reply.status).toBe(200);
    expect(reply.body.totals).toMatchObject({ turns: 2, turnsWithoutTokens: 1, sessions: 2, messages: { toAgents: 1, fromAgents: 1 } });
  });

  it("answers 401 to a request with no credentials", async () => {
    const reply = await h.request("GET", url(OK));
    expect(reply.status).toBe(401);
    expect(reply.text).not.toContain("secret-session-id");
  });

  it("answers 401 to a wrong token", async () => {
    const reply = await h.request("GET", url(OK), { headers: { authorization: "Bearer not-the-token" } });
    expect(reply.status).toBe(401);
  });

  it("refuses a board member, who never reaches the general API", async () => {
    const reply = await h.as(member, "GET", url(OK));
    expect(reply.status).toBe(403);
    expect(reply.body).toEqual({ error: "Not available to board members" });
    expect(reply.text).not.toMatch(/sentinel|secret-session/i);
  });

  it("is not in the remote MCP connector's profile, and cost report, its neighbour, is", async () => {
    const { remoteMcpRouteAllowed } = await import("../remote-mcp/rules.js");
    expect(remoteMcpRouteAllowed("GET", "/api/usage/analytics")).toBe(false);
    expect(remoteMcpRouteAllowed("GET", "/api/cost/report")).toBe(true);
  });

  it("is refused to a department-scoped session by the route table, not by accident", async () => {
    const { REFUSED_ROUTES } = await import("../department-scope/rules.js");
    expect(REFUSED_ROUTES["/api/usage/analytics"]).toBeTruthy();
  });

  it("takes GET only", async () => {
    expect((await h.operator("POST", url(OK), {})).status).not.toBe(200);
  });
});

describe("what it answers", () => {
  it("is exactly the wire type: every field, and none more", async () => {
    const { body } = await h.operator("GET", url(OK));
    const keys = (value: object) => Object.keys(value).sort();
    const spend = ["cost", "tokens", "turns", "turnsWithoutTokens"];
    expect(keys(body)).toEqual(["accounts", "buckets", "byAccount", "byEngine", "byModel", "messageKindsSince", "options", "range", "tokensSince", "totals"]);
    expect(body.range).toEqual({ from: "2025-03-10", to: "2025-03-12", timeZone: "UTC", bucket: "day" });
    expect(typeof body.tokensSince).toBe("string");
    const activity = ["sessions", "activeMs", "messages", "messageKinds", "problems", "comments"];
    expect(keys(body.totals)).toEqual([...spend, ...activity].sort());
    expect(keys(body.totals.tokens)).toEqual(["cacheRead", "cacheWrite", "input", "output", "total"]);
    expect(keys(body.totals.messages)).toEqual(["fromAgents", "toAgents"]);
    expect(body.buckets).toHaveLength(3);
    for (const bucket of body.buckets) expect(keys(bucket)).toEqual([...spend, ...activity, "start", "end"].sort());
    for (const group of [...body.byEngine, ...body.byModel]) expect(keys(group)).toEqual([...spend, "key", "perBucket"].sort());
    for (const group of body.byAccount) {
      expect(keys(group)).toEqual([...spend, "key", "perBucket", "engine", "byModel"].sort());
      for (const model of group.byModel) expect(keys(model)).toEqual([...spend, "key"].sort());
    }
    for (const account of body.accounts) expect(keys(account)).toEqual(["engine", "host", "key", "name"]);
    expect(keys(body.options)).toEqual([...USAGE_FILTERS].sort());
    // The gateway's own Claude login has no name and no host; another machine's login is named by its host.
    expect(body.accounts).toEqual([{ key: "claude", engine: "claude", name: null, host: null }, { key: "codex@dev@box", engine: "codex", name: null, host: "dev@box" }]);
    expect(body.byAccount.map((g: { engine: string; key: string; turns: number }) => [g.engine, g.key, g.turns])).toEqual([["claude", "claude", 1], ["codex", "codex@dev@box", 1]]);
    expect(body.options).toEqual({ engine: ["claude", "codex"], account: ["claude", "codex@dev@box"], model: ["sonnet", "__none__"], employee: ["alice", "__none__"], department: ["__none__", "ops"].sort((a, b) => (a === "__none__" ? 1 : b === "__none__" ? -1 : a.localeCompare(b))), source: ["cron", "web"] });
    expect(body.byModel.map((g: { key: string }) => g.key)).toEqual(["sonnet", "__none__"]);
  });

  it("holds no message text, title or session id", async () => {
    const reply = await h.operator("GET", url(OK));
    expect(reply.text).not.toMatch(/CONTENT-SENTINEL|TITLE-SENTINEL|secret-session-id|other-session-id/);
  });

  it("takes every filter alone, repeated, and combined, through the query string", async () => {
    const totals = async (query: string) => (await h.operator("GET", url(`${OK}&${query}`))).body.totals;
    expect(await totals("engine=claude")).toMatchObject({ turns: 1, sessions: 1 });
    expect(await totals("engine=claude&engine=codex")).toMatchObject({ turns: 2, sessions: 2 });
    expect(await totals("engine=claude&engine=claude")).toMatchObject({ turns: 1 });
    expect(await totals("account=claude")).toMatchObject({ turns: 1, sessions: 1 });
    expect(await totals("account=claude&account=codex%40dev%40box")).toMatchObject({ turns: 2, sessions: 2 });
    expect(await totals("account=__none__")).toMatchObject({ turns: 0, sessions: 0 });
    expect(await totals("account=claude%3Agone")).toMatchObject({ turns: 0, sessions: 0 });
    expect(await totals("account=claude&engine=codex")).toMatchObject({ turns: 0 });
    expect(await totals("model=sonnet")).toMatchObject({ turns: 1 });
    expect(await totals("model=__none__")).toMatchObject({ turns: 1, sessions: 1 });
    expect(await totals("employee=alice")).toMatchObject({ turns: 1 });
    expect(await totals("employee=__none__")).toMatchObject({ turns: 1, sessions: 1 });
    expect(await totals("department=ops")).toMatchObject({ turns: 1, sessions: 1 });
    expect(await totals("department=__none__")).toMatchObject({ turns: 1, sessions: 1 });
    expect(await totals("source=cron")).toMatchObject({ turns: 1 });
    expect(await totals("engine=claude&source=cron")).toMatchObject({ turns: 0, sessions: 0 });
    expect(await totals("engine=codex&employee=__none__&source=cron")).toMatchObject({ turns: 1, sessions: 1 });
    expect(await totals("engine=nothing")).toMatchObject({ turns: 0 });
  });

  it("buckets by week and month, and in the zone asked for", async () => {
    const week = await h.operator("GET", url("from=2025-03-10&to=2025-03-23&tz=UTC&bucket=week"));
    expect(week.body.buckets.map((b: { start: string; end: string; turns: number }) => [b.start, b.end, b.turns])).toEqual([["2025-03-10", "2025-03-16", 2], ["2025-03-17", "2025-03-23", 0]]);
    const month = await h.operator("GET", url("from=2025-02-20&to=2025-03-31&tz=UTC&bucket=month"));
    expect(month.body.buckets.map((b: { start: string; turns: number }) => [b.start, b.turns])).toEqual([["2025-02-20", 0], ["2025-03-01", 2]]);
    // 23:30 UTC on 10 March is already the 11th in Tokyo.
    seedTurn(h.db, { sessionId: "gone", atMs: at("2025-03-10T23:30:00Z"), input: 1, output: 1 });
    const tokyo = await h.operator("GET", url("from=2025-03-10&to=2025-03-11&tz=Asia/Tokyo"));
    expect(tokyo.body.buckets.map((b: { start: string; turns: number }) => [b.start, b.turns])).toEqual([["2025-03-10", 1], ["2025-03-11", 2]]);
    h.db.prepare("DELETE FROM turn_usage WHERE session_id = 'gone'").run();
  });

  it("answers 400 buckets and refuses 401", async () => {
    const ok = await h.operator("GET", url("from=2025-01-01&to=2026-02-04&tz=UTC"));
    expect(ok.status).toBe(200);
    expect(ok.body.buckets).toHaveLength(400);
    const refused = await h.operator("GET", url("from=2025-01-01&to=2026-02-05&tz=UTC"));
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/401 day buckets/);
    expect((await h.operator("GET", url("from=2025-01-01&to=2026-02-05&tz=UTC&bucket=week"))).status).toBe(200);
  });

  it("ignores a parameter it does not know", async () => {
    expect((await h.operator("GET", url(`${OK}&unknown=1`))).status).toBe(200);
  });
});

describe("every 400", () => {
  const bad: Array<[string, string, RegExp]> = [
    ["no from", "to=2025-03-12&tz=UTC", /from is required/],
    ["no to", "from=2025-03-10&tz=UTC", /to is required/],
    ["no tz", "from=2025-03-10&to=2025-03-12", /tz is required/],
    ["an empty from", "from=&to=2025-03-12&tz=UTC", /from must not be empty/],
    ["from twice", "from=2025-03-10&from=2025-03-11&to=2025-03-12&tz=UTC", /from must be given once/],
    ["tz twice", "from=2025-03-10&to=2025-03-12&tz=UTC&tz=Europe/London", /tz must be given once/],
    ["a from that is not a day", "from=2025-02-30&to=2025-03-12&tz=UTC", /from must be a day/],
    ["a from with a time", "from=2025-03-10T00:00:00Z&to=2025-03-12&tz=UTC", /from must be a day/],
    ["a to that is not a day", "from=2025-03-10&to=tomorrow&tz=UTC", /to must be a day/],
    ["from after to", "from=2025-03-12&to=2025-03-10&tz=UTC", /from must not be after to/],
    ["an unknown time zone", "from=2025-03-10&to=2025-03-12&tz=Mars/Phobos", /tz must be an IANA time zone/],
    ["an offset for a time zone", "from=2025-03-10&to=2025-03-12&tz=%2B01:00", /tz must be an IANA time zone/],
    ["an unknown bucket", `${OK}&bucket=year`, /bucket must be one of day, week, month/],
    ["an empty bucket", `${OK}&bucket=`, /bucket must not be empty/],
    ["bucket twice", `${OK}&bucket=day&bucket=week`, /bucket must be given once/],
    ["more than 400 buckets", "from=2020-01-01&to=2025-03-12&tz=UTC", /more than the 400 allowed/],
    ["an empty filter value", `${OK}&engine=`, /engine must not be empty/],
    ["a blank filter value among others", `${OK}&engine=claude&engine=%20`, /engine must not be empty/],
    ["a control character in a filter", `${OK}&model=a%00b`, /model must not be empty or hold control characters/],
    ["an empty account", `${OK}&account=`, /account must not be empty/],
    ["an overlong filter value", `${OK}&employee=${"x".repeat(201)}`, /employee values are at most 200 characters/],
    ["too many filter values", `${OK}&${Array.from({ length: 51 }, (_, i) => `source=v${i}`).join("&")}`, /source takes at most 50 values/],
  ];

  it.each(bad)("answers 400 and says why for %s", async (_name, query, message) => {
    const reply = await h.operator("GET", url(query));
    expect(reply.status).toBe(400);
    expect(Object.keys(reply.body)).toEqual(["error"]);
    expect(reply.body.error).toMatch(message);
  });
});

describe("a client that goes away", () => {
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const get = (query: string, signal?: AbortSignal) => fetch(`${h.baseUrl}${url(query)}`, { headers: { authorization: `Bearer ${GATEWAY_TOKEN}` }, ...(signal ? { signal } : {}) });

  it("is not answered, nor started, when it leaves while it waits its turn", async () => {
    const { runOneAtATime } = await import("../../sessions/usage-analytics-pace.js");
    // Something already holds the one place: the requests below queue behind it.
    let release!: () => void;
    const held = runOneAtATime(() => new Promise<void>((resolve) => { release = resolve; }));
    const started = vi.spyOn(h.db, "prepare");
    const startedRequests = () => started.mock.calls.filter(([sql]) => String(sql).includes("INSERT INTO usage_slices")).length;
    try {
      const left = new AbortController();
      const leaving = get(OK, left.signal).catch((error: Error) => error.name);
      const staying = get(`${OK}&engine=claude`);
      await sleep(150); // both have reached the gateway and wait
      left.abort();
      await sleep(150); // and the gateway has seen the first one close
      expect(startedRequests()).toBe(0);
      release();
      await held;
      const answer = await staying;
      expect(answer.status).toBe(200);
      expect(await leaving).toBe("AbortError");
      // Only the one whose client stayed ran.
      expect(startedRequests()).toBe(1);
    } finally {
      started.mockRestore();
    }
  });

  it("leaves the gateway answering the next request, and no scratch rows behind", async () => {
    const left = new AbortController();
    const leaving = get(OK, left.signal).catch((error: Error) => error.name);
    left.abort();
    await leaving;
    expect((await h.operator("GET", url(OK))).status).toBe(200);
    for (const table of ["usage_slices", "usage_matching_sessions", "usage_ran_engine", "usage_ran_account", "usage_ran_model"]) {
      expect((h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    }
  });
});
