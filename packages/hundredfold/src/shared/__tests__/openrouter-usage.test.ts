import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchOpenrouterUsage, forgetOpenrouterUsageCacheForTest, OPENROUTER_USAGE_FAILURE_TTL_MS, OPENROUTER_USAGE_TTL_MS,
  parseCredits, parseKey, readOpenrouterUsage,
} from "../openrouter-usage.js";

const KEY = "sk-or-test-0123456789abcdef";
const KEY_BODY = { data: { label: "sk-or-v1-abc...def", usage: 18.483818677, limit: null, limit_remaining: null, creator_user_id: "user_x", is_free_tier: false } };
const CREDITS_BODY = { data: { total_credits: 30, total_usage: 28.888123929 } };

/** A fetch answering each endpoint with its own status and body. */
function routes(answers: Record<string, { status?: number; body?: unknown }>): typeof fetch {
  return vi.fn(async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname.replace("/api/v1", "");
    const answer = answers[path] ?? { status: 404 };
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}
const ok = () => routes({ "/key": { body: KEY_BODY }, "/credits": { body: CREDITS_BODY } });

beforeEach(() => forgetOpenrouterUsageCacheForTest());
afterEach(() => vi.restoreAllMocks());

describe("parseKey", () => {
  it("reads the key's spend, and its own limit and what is left of it when it has one", () => {
    expect(parseKey(KEY_BODY)).toEqual({ keyUsedUsd: 18.484 });
    expect(parseKey({ data: { usage: 4, limit: 25, limit_remaining: 21 } })).toEqual({ keyUsedUsd: 4, keyLimitUsd: 25, keyRemainingUsd: 21 });
  });

  it("is not a reading without a spend figure, or with a negative one", () => {
    for (const body of [undefined, null, "x", [], {}, { data: null }, { data: {} }, { data: { usage: "4" } }, { data: { usage: -1 } }]) expect(parseKey(body)).toBeUndefined();
  });

  it("does not carry the key's label or the owner's ids out", () => {
    expect(JSON.stringify(parseKey(KEY_BODY))).not.toMatch(/sk-or|user_x/);
  });
});

describe("parseCredits", () => {
  it("reads credits bought and used, and works out what is left", () => {
    expect(parseCredits(CREDITS_BODY)).toEqual({ totalUsd: 30, usedUsd: 28.888, remainingUsd: 1.112 });
  });

  it("never reports less than nothing left", () => {
    expect(parseCredits({ data: { total_credits: 5, total_usage: 5.2 } })?.remainingUsd).toBe(0);
  });

  it("rejects bodies of the wrong shape", () => {
    for (const body of [undefined, {}, { data: {} }, { data: { total_credits: 5 } }, { data: { total_usage: 5 } }]) expect(parseCredits(body)).toBeUndefined();
  });
});

describe("fetchOpenrouterUsage", () => {
  it("asks both endpoints with the key as a bearer token and returns the dollars, with no window", async () => {
    const fetchImpl = ok();
    const usage = await fetchOpenrouterUsage(KEY, { fetchImpl, now: new Date("2026-12-17T12:00:00Z") });
    expect(usage).toEqual({
      source: "OpenRouter usage API", status: "ok", fetchedAt: "2026-12-17T12:00:00.000Z", windows: [],
      credit: { keyUsedUsd: 18.484, totalUsd: 30, usedUsd: 28.888, remainingUsd: 1.112 },
    });
    const calls = vi.mocked(fetchImpl).mock.calls;
    expect(calls.map(([url]) => String(url)).sort()).toEqual(["https://openrouter.ai/api/v1/credits", "https://openrouter.ai/api/v1/key"]);
    for (const [, init] of calls) {
      expect((init as RequestInit).headers).toMatchObject({ Authorization: `Bearer ${KEY}`, "User-Agent": expect.stringMatching(/\S/) });
      expect((init as RequestInit).redirect).toBe("error");
    }
    expect(JSON.stringify(usage)).not.toContain(KEY);
  });

  it("still shows the key's own figures when the credits endpoint would not answer", async () => {
    const usage = await fetchOpenrouterUsage(KEY, { fetchImpl: routes({ "/key": { body: KEY_BODY }, "/credits": { status: 403 } }) });
    expect(usage.status).toBe("ok");
    expect(usage.credit).toEqual({ keyUsedUsd: 18.484 });
  });

  it.each([
    [401, "unauthorized"], [403, "forbidden"], [429, "rate-limited"], [500, "http-error"], [404, "http-error"],
  ])("reads a %i from the key endpoint as %s, never as a zero spend", async (status, code) => {
    const usage = await fetchOpenrouterUsage(KEY, { fetchImpl: routes({ "/key": { status }, "/credits": { body: CREDITS_BODY } }) });
    expect(usage).toMatchObject({ status: "unavailable", unavailable: { code } });
    expect(usage.credit).toBeUndefined();
    expect(usage.unavailable?.message).not.toContain(KEY);
  });

  it("reads an unintelligible body as bad-response", async () => {
    const usage = await fetchOpenrouterUsage(KEY, { fetchImpl: routes({ "/key": { body: { data: {} } }, "/credits": { body: CREDITS_BODY } }) });
    expect(usage.unavailable?.code).toBe("bad-response");
  });

  it("reads a thrown failure as network, and a timeout as timeout, without the key in either message", async () => {
    const network = await fetchOpenrouterUsage(KEY, { fetchImpl: (async () => { throw new Error(`boom ${KEY}`); }) as unknown as typeof fetch });
    expect(network.unavailable?.code).toBe("network");
    expect(JSON.stringify(network)).not.toContain(KEY);
    const timeout = await fetchOpenrouterUsage(KEY, { fetchImpl: (async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); }) as unknown as typeof fetch });
    expect(timeout.unavailable?.code).toBe("timeout");
  });
});

describe("readOpenrouterUsage", () => {
  it("reuses a reading until its time is up, and a failure for a shorter while", async () => {
    let now = 1_000_000;
    const fetchImpl = ok();
    await readOpenrouterUsage(KEY, { fetchImpl, nowMs: () => now });
    await readOpenrouterUsage(KEY, { fetchImpl, nowMs: () => now + OPENROUTER_USAGE_TTL_MS - 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);   // one key read and one credits read
    now += OPENROUTER_USAGE_TTL_MS;
    await readOpenrouterUsage(KEY, { fetchImpl, nowMs: () => now });
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    const down = routes({ "/key": { status: 500 }, "/credits": { status: 500 } });
    await readOpenrouterUsage("another-key", { fetchImpl: down, nowMs: () => now });
    await readOpenrouterUsage("another-key", { fetchImpl: down, nowMs: () => now + OPENROUTER_USAGE_FAILURE_TTL_MS - 1 });
    expect(down).toHaveBeenCalledTimes(2);
    await readOpenrouterUsage("another-key", { fetchImpl: down, nowMs: () => now + OPENROUTER_USAGE_FAILURE_TTL_MS });
    expect(down).toHaveBeenCalledTimes(4);
  });

  it("shares one request pair between concurrent reads, and skips the cache when asked", async () => {
    const fetchImpl = ok();
    await Promise.all([readOpenrouterUsage(KEY, { fetchImpl }), readOpenrouterUsage(KEY, { fetchImpl })]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await readOpenrouterUsage(KEY, { fetchImpl, fresh: true });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });
});
