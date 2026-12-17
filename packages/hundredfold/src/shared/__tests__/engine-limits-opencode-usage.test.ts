import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TEST_HOME = path.join(os.tmpdir(), "hundredfold-go-usage-limits-test");
vi.mock("../paths.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../paths.js")>()),
  HUNDREDFOLD_HOME: path.join(os.tmpdir(), "hundredfold-go-usage-limits-test"),
}));

import type { Employee, EngineLimitEngineSnapshot, HundredfoldConfig, ProviderUsage } from "../types.js";
import { readEngineHealth } from "../engine-health.js";
import { recordMeteredExhaustion } from "../engine-health-meter.js";
import { collectOpencodeAccounts } from "../engine-limits-opencode-accounts.js";
import { OPENCODE_UNMETERED_REASON } from "../engine-limits-opencode.js";
import { collectGoUsage, collectOpenrouterUsage, goProvidersInUse, openrouterProvidersInUse, providerHealthBuckets, withEngineUsage } from "../engine-limits-opencode-usage.js";
import { forgetGoUsageCacheForTest, parseGoUsage, unavailableUsage } from "../opencode-go-usage.js";
import { forgetOpenrouterUsageCacheForTest } from "../openrouter-usage.js";

const NOW = new Date("2026-11-22T12:00:00Z");
const HOUR = 3_600_000;

function cfg(opencode: Record<string, unknown> = {}): HundredfoldConfig {
  return { engines: { default: "claude", claude: {}, opencode: { bin: process.execPath, model: "opencode-go/flash", ...opencode } }, connectors: {} } as unknown as HundredfoldConfig;
}
const employee = (name: string, model: string, engine = "opencode") => ({ name, engine, model }) as unknown as Employee;

function reading(rolling: number, weekly: number, monthly: number, weeklyLimited = false): ProviderUsage {
  const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR).toISOString();
  return {
    source: "OpenCode Go usage API", status: "ok", fetchedAt: NOW.toISOString(),
    windows: parseGoUsage({ usage: {
      rolling: { status: rolling >= 100 ? "rate-limited" : "ok", percent: rolling, resetsAt: at(3) },
      weekly: { status: weeklyLimited || weekly >= 100 ? "rate-limited" : "ok", percent: weekly, resetsAt: at(48) },
      monthly: { status: "ok", percent: monthly, resetsAt: at(300) },
    } })!,
  };
}

const ACCOUNTS = {
  main: { provider: "opencode-go" },
  second: { provider: "go-second", base: "opencode-go", keyEnv: "GO_SECOND_KEY", usageLimits: { monthlyUsd: { "*": 60 } } },
};

beforeEach(() => { fs.mkdirSync(path.join(TEST_HOME, "tmp"), { recursive: true }); forgetGoUsageCacheForTest(); forgetOpenrouterUsageCacheForTest(); });
afterEach(() => fs.rmSync(TEST_HOME, { recursive: true, force: true }));

describe("goProvidersInUse", () => {
  it("names the built-in provider the default model runs on, and each declared Go account's", () => {
    expect(goProvidersInUse(cfg(), { employees: [] })).toEqual(["opencode-go"]);
    expect(goProvidersInUse(cfg({ accounts: ACCOUNTS }), { employees: [] })).toEqual(["go-second", "opencode-go"]);
  });

  it("adds a provider an opencode employee is pinned to, and ignores other engines' employees and other providers", () => {
    const config = cfg({ model: "openrouter/x" });
    expect(goProvidersInUse(config, { employees: [] })).toEqual([]);
    expect(goProvidersInUse(config, { employees: [employee("a", "opencode-go/flash"), employee("b", "opencode-go/flash", "claude"), employee("c", "openrouter/y")] })).toEqual(["opencode-go"]);
  });
});

describe("collectGoUsage", () => {
  it("is unavailable with no-key, never a zero, for a provider whose key cannot be found, without asking the provider", async () => {
    const fetchImpl = vi.fn();
    const usage = await collectGoUsage(cfg({ accounts: ACCOUNTS }), { employees: [], env: {}, processEnv: { XDG_DATA_HOME: path.join(TEST_HOME, "none") }, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect([...usage.keys()]).toEqual(["go-second", "opencode-go"]);
    for (const reading of usage.values()) expect(reading).toMatchObject({ status: "unavailable", unavailable: { code: "no-key" } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reads each account with its own key and turns the monthly percentage into dollars only where an allowance is configured", async () => {
    const seen: string[] = [];
    const fetchImpl = vi.fn(async (_url: unknown, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).Authorization));
      return new Response(JSON.stringify({ usage: { monthly: { status: "ok", percent: 25, resetsAt: "2026-12-01T00:00:00Z" } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const usage = await collectGoUsage(cfg({ accounts: ACCOUNTS }), { employees: [], env: { GO_SECOND_KEY: "second-key" }, processEnv: { XDG_DATA_HOME: path.join(TEST_HOME, "none") }, fetchImpl });
    expect(seen).toEqual(["Bearer second-key"]);
    expect(usage.get("go-second")).toMatchObject({ status: "ok", monthlyLimitUsd: 60, consumedUsd: 15, remainingUsd: 45 });
    expect(usage.get("opencode-go")?.unavailable?.code).toBe("no-key");
  });
});

describe("dollar figures", () => {
  it("are left out when no allowance is configured for the provider, whatever percentage the provider reports", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ usage: { monthly: { status: "ok", percent: 25, resetsAt: "2026-12-01T00:00:00Z" } } }), { status: 200 })) as unknown as typeof fetch;
    const usage = await collectGoUsage(cfg({ accounts: { other: { provider: "go-other", base: "opencode-go", keyEnv: "GO_OTHER_KEY" } } }), { employees: [], env: { GO_OTHER_KEY: "other-key" }, processEnv: { XDG_DATA_HOME: path.join(TEST_HOME, "none") }, fetchImpl });
    const reading = usage.get("go-other")!;
    expect(reading.status).toBe("ok");
    expect(reading).not.toHaveProperty("monthlyLimitUsd");
    expect(reading).not.toHaveProperty("consumedUsd");
    expect(reading).not.toHaveProperty("remainingUsd");
  });

  it("name the provider each reading is for", async () => {
    const usage = await collectGoUsage(cfg({ accounts: ACCOUNTS }), { employees: [], env: {}, processEnv: { XDG_DATA_HOME: path.join(TEST_HOME, "none") } });
    expect([...usage].map(([provider, reading]) => [provider, reading.provider])).toEqual([["go-second", "go-second"], ["opencode-go", "opencode-go"]]);
  });
});

describe("the provider's reading on the snapshots", () => {
  const unmetered = (): EngineLimitEngineSnapshot => ({
    name: "opencode", available: true, status: "unsupported", source: "model-registry", refreshedAt: NOW.toISOString(), defaultModel: "opencode-go/flash", models: [],
    unsupportedReason: "OpenCode exposes no account quota endpoint",
  });

  it("turns an engine with nothing metered into a snapshot carrying the provider's windows", () => {
    const snap = withEngineUsage(unmetered(), cfg(), new Map([["opencode-go", reading(30, 40, 50)]]));
    expect(snap.status).toBe("snapshot");
    expect(snap.unsupportedReason).toBeUndefined();
    expect(snap.providerUsage?.windows?.map((w) => [w.name, w.usedPercent])).toEqual([["5h", 30], ["7d", 40], ["30d", 50]]);
  });

  it("keeps the engine as it was and carries the reason when the reading is unavailable", () => {
    const snap = withEngineUsage(unmetered(), cfg(), new Map([["opencode-go", unavailableUsage("forbidden", NOW)]]));
    expect(snap.status).toBe("unsupported");
    expect(snap.providerUsage?.unavailable?.code).toBe("forbidden");
  });

  it("no longer says there is no quota endpoint once a reading exists, still points at the allowance setting, and keeps any other reason", () => {
    const generic = { ...unmetered(), unsupportedReason: OPENCODE_UNMETERED_REASON };
    const unavailable = new Map([["opencode-go", unavailableUsage("no-key", NOW)]]);
    const note = withEngineUsage(generic, cfg(), unavailable).unsupportedReason;
    expect(note).not.toContain("no account quota endpoint");
    expect(note).toContain("engines.opencode.usageLimits.monthlyUsd");
    expect(withEngineUsage(unmetered(), cfg(), unavailable).unsupportedReason).toBe("OpenCode exposes no account quota endpoint");
  });

  it("leaves a provider a declared account covers to that account's card", () => {
    const snap = withEngineUsage(unmetered(), cfg({ accounts: ACCOUNTS }), new Map([["opencode-go", reading(1, 1, 1)]]));
    expect(snap.providerUsage).toBeUndefined();
  });

  it("puts each account's own reading on its snapshot, and a provider with none on none", () => {
    const engine = { ...unmetered(), buckets: [] };
    const accounts = collectOpencodeAccounts(cfg({ accounts: ACCOUNTS }), engine, {
      employees: [], env: {}, health: {}, now: NOW,
      providerUsage: new Map([["go-second", reading(10, 20, 30)], ["opencode-go", unavailableUsage("unauthorized", NOW)]]),
    })!;
    const byProvider = Object.fromEntries(accounts.map((a) => [a.provider, a]));
    expect(byProvider["go-second"]).toMatchObject({ status: "snapshot", providerUsage: { status: "ok" } });
    expect(byProvider["opencode-go"]).toMatchObject({ status: "unsupported", providerUsage: { unavailable: { code: "unauthorized" } } });
  });
});

describe("feeding engine health without counting twice", () => {
  const ledgerBucket = (id: string, used: number) => ({ id, windows: [{ name: "5h", usedPercent: used, resetsAt: (NOW.getTime() + 9 * HOUR) / 1000 }] });

  it("replaces a provider's ledger buckets with the provider's own windows where it answered", () => {
    const buckets = providerHealthBuckets(
      [ledgerBucket("opencode-go/flash", 100), ledgerBucket("openrouter/x", 5)],
      new Map([["opencode-go", reading(10, 20, 30)]]),
    );
    expect(buckets.map((b) => b.id)).toEqual(["openrouter/x", "opencode-go/*"]);
    expect(buckets[1]!.windows!.map((w) => w.usedPercent)).toEqual([10, 20, 30]);
  });

  it("keeps the ledger's buckets for a provider whose reading is unavailable", () => {
    const buckets = providerHealthBuckets([ledgerBucket("opencode-go/flash", 100)], new Map([["opencode-go", unavailableUsage("network", NOW)]]));
    expect(buckets.map((b) => b.id)).toEqual(["opencode-go/flash"]);
  });

  it("holds the provider out until the provider's own reset when it says a window is spent, even at a rounded percentage", () => {
    const usage = reading(20, 99, 40, true);
    recordMeteredExhaustion(providerHealthBuckets([], new Map([["opencode-go", usage]])), NOW);
    expect(readEngineHealth(NOW)["opencode/opencode-go"]).toMatchObject({ state: "exhausted", window: "7d", until: new Date(NOW.getTime() + 48 * HOUR).toISOString() });
  });

  it("records nothing for a provider under its limits, and an old ledger spend a fresh reading says is gone no longer holds it", () => {
    recordMeteredExhaustion(providerHealthBuckets([ledgerBucket("opencode-go/flash", 100)], new Map([["opencode-go", reading(10, 20, 30)]])), NOW);
    expect(readEngineHealth(NOW)["opencode/opencode-go"]).toBeUndefined();
  });
});

describe("OpenRouter's reading", () => {
  const unmetered = (): EngineLimitEngineSnapshot => ({
    name: "opencode", available: true, status: "unsupported", source: "model-registry", refreshedAt: NOW.toISOString(), defaultModel: "openrouter/x", models: [],
    unsupportedReason: "OpenCode exposes no account quota endpoint",
  });
  const ROUTER_ACCOUNTS = { router: { provider: "router-b", base: "openrouter", keyEnv: "ROUTER_B_KEY" } };
  const NO_STORE = { XDG_DATA_HOME: path.join(TEST_HOME, "none") };
  const openrouterAnswer = (): typeof fetch => vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(
    new URL(String(url)).pathname.endsWith("/key")
      ? { data: { usage: 3.5, limit: null, limit_remaining: null } }
      : { data: { total_credits: 10, total_usage: 6 } },
  ), { status: 200 })) as unknown as typeof fetch;

  it("names the providers in use: each declared account's, and the built-in one when a model runs on it", () => {
    expect(openrouterProvidersInUse(cfg(), { employees: [] })).toEqual([]);
    expect(openrouterProvidersInUse(cfg({ accounts: ROUTER_ACCOUNTS }), { employees: [] })).toEqual(["router-b"]);
    expect(openrouterProvidersInUse(cfg({ model: "openrouter/some-model" }), { employees: [] })).toEqual(["openrouter"]);
    expect(openrouterProvidersInUse(cfg({ accounts: ROUTER_ACCOUNTS }), { employees: [employee("dev", "openrouter/x"), employee("other", "openrouter/y", "claude")] })).toEqual(["openrouter", "router-b"]);
  });

  it("does not count Go providers, and Go does not count OpenRouter's", () => {
    expect(goProvidersInUse(cfg({ model: "openrouter/x", accounts: ROUTER_ACCOUNTS }), { employees: [] })).toEqual([]);
    expect(openrouterProvidersInUse(cfg({ accounts: ACCOUNTS }), { employees: [] })).toEqual([]);
  });

  it("reads each account with its own key, as dollars with no window, tagged with its provider", async () => {
    const fetchImpl = openrouterAnswer();
    const usage = await collectOpenrouterUsage(cfg({ accounts: ROUTER_ACCOUNTS }), { employees: [], env: { ROUTER_B_KEY: "router-key" }, processEnv: NO_STORE, fetchImpl });
    expect(usage.get("router-b")).toMatchObject({
      status: "ok", provider: "router-b", windows: [], credit: { keyUsedUsd: 3.5, totalUsd: 10, usedUsd: 6, remainingUsd: 4 },
    });
    for (const [, init] of vi.mocked(fetchImpl).mock.calls) expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer router-key" });
  });

  it("is unavailable with no-key, never a zero spend, when no key can be found, without asking the provider", async () => {
    const fetchImpl = vi.fn();
    const usage = await collectOpenrouterUsage(cfg({ accounts: ROUTER_ACCOUNTS }), { employees: [], env: {}, processEnv: NO_STORE, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(usage.get("router-b")).toMatchObject({ status: "unavailable", provider: "router-b", unavailable: { code: "no-key" } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reads nothing when OpenRouter is not configured", async () => {
    const fetchImpl = vi.fn();
    expect((await collectOpenrouterUsage(cfg({ accounts: ACCOUNTS }), { employees: [], fetchImpl: fetchImpl as unknown as typeof fetch })).size).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("puts the reading on the engine when the default provider is OpenRouter and no account covers it, and leaves a covered one to its card", () => {
    const credit = { keyUsedUsd: 3.5 };
    const reading: ProviderUsage = { source: "OpenRouter usage API", status: "ok", fetchedAt: NOW.toISOString(), windows: [], provider: "openrouter", credit };
    const snap = withEngineUsage(unmetered(), cfg({ model: "openrouter/x" }), new Map([["openrouter", reading]]));
    expect(snap).toMatchObject({ status: "snapshot", providerUsage: { credit } });
    const covered = withEngineUsage(unmetered(), cfg({ model: "openrouter/x", accounts: { main: { provider: "openrouter" } } }), new Map([["openrouter", reading]]));
    expect(covered.providerUsage).toBeUndefined();
  });

  it("shows OpenRouter on the engine's own card when only an employee runs on it, beside a default provider an account covers", () => {
    const credit = { keyUsedUsd: 3.5 };
    const reading: ProviderUsage = { source: "OpenRouter usage API", status: "ok", fetchedAt: NOW.toISOString(), windows: [], provider: "openrouter", credit };
    const goReading = { ...reading, provider: "opencode-go", windows: [], credit: undefined };
    const config = cfg({ model: "opencode-go/flash", accounts: { go: { provider: "opencode-go" } } });
    const snap = withEngineUsage({ ...unmetered(), defaultModel: "opencode-go/flash" }, config, new Map([["openrouter", reading], ["opencode-go", goReading]]));
    expect(snap).toMatchObject({ status: "snapshot", providerUsage: { provider: "openrouter", credit } });
    // The default provider's own reading, when no account covers it, keeps the field.
    const bare = withEngineUsage({ ...unmetered(), defaultModel: "opencode-go/flash" }, cfg(), new Map([["openrouter", reading], ["opencode-go", goReading]]));
    expect(bare.providerUsage?.provider).toBe("opencode-go");
    // And an account that declares OpenRouter keeps it for its own card.
    const declared = withEngineUsage(unmetered(), cfg({ model: "opencode-go/flash", accounts: { main: { provider: "openrouter" } } }), new Map([["openrouter", reading]]));
    expect(declared.providerUsage).toBeUndefined();
  });

  it("puts the reading on the account's snapshot", () => {
    const reading: ProviderUsage = { source: "OpenRouter usage API", status: "ok", fetchedAt: NOW.toISOString(), windows: [], provider: "router-b", credit: { keyUsedUsd: 3.5 } };
    const [account] = collectOpencodeAccounts(cfg({ accounts: ROUTER_ACCOUNTS }), { ...unmetered(), buckets: [] }, { employees: [], env: {}, health: {}, now: NOW, providerUsage: new Map([["router-b", reading]]) })!;
    expect(account).toMatchObject({ provider: "router-b", status: "snapshot", providerUsage: { credit: { keyUsedUsd: 3.5 } } });
  });

  it("leaves its ledger buckets in the health meter: a reading in dollars has no window to replace them with", () => {
    const bucket = { id: "openrouter/x", windows: [{ name: "30d", usedPercent: 90 }] };
    const reading: ProviderUsage = { source: "OpenRouter usage API", status: "ok", fetchedAt: NOW.toISOString(), windows: [], provider: "openrouter", credit: { keyUsedUsd: 1 } };
    expect(providerHealthBuckets([bucket], new Map([["openrouter", reading]]))).toEqual([bucket]);
  });
});
