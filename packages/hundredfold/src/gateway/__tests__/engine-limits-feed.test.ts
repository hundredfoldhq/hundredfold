import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { baseSnapshot } from "../../shared/engine-limits-util.js";
import type { EngineLogin } from "../../shared/engine-logins.js";
import { UNREACHABLE } from "../../shared/engine-logins.js";
import type { Employee, EngineLimitEngineSnapshot, HundredfoldConfig } from "../../shared/types.js";
import { EngineLimitsFeed, type LimitsSources } from "../engine-limits-feed.js";
import { HOST_SILENT, keepSnapshot, keepUsage, NO_FIGURES, READ_FAILED, SLOW_ENGINE, SLOW_HOST, USAGE_UNANSWERED } from "../engine-limits-held.js";

/**
 * `GET /api/engine-limits` answers from the limits feed. These drive it with
 * collectors that are deliberately slow, failing or silent: no answer may wait
 * on one, and a late reading holds up its own card or row only.
 */

const config = {
  engines: { default: "claude", claude: { bin: "claude", model: "opus", fallback: ["codex"] }, codex: { bin: "codex", model: "gpt-5.5" } },
} as unknown as HundredfoldConfig;

const remoteEmployee = { name: "remote-dev", engine: "claude", remoteHost: "buildbox", remoteCwd: "/srv/work" } as unknown as Employee;
const REMOTE_ACCOUNT = "claude@buildbox";

function reading(name: string, over: Partial<EngineLimitEngineSnapshot> = {}): EngineLimitEngineSnapshot {
  return { name, available: true, status: "live", source: "test", refreshedAt: new Date().toISOString(), models: [], windows: [{ name: "5h", usedPercent: 40 }], ...over };
}

function login(key: string, engine: string, location: "local" | "remote", over: Partial<EngineLogin> = {}): EngineLogin {
  return { key, engine, account: engine, host: location === "local" ? "gateway" : "buildbox", location, auth: "oauth", state: "ok", checkedAt: new Date().toISOString(), detail: "Signed in.", renew: "", ...over };
}

function never<T>(): Promise<T> {
  return new Promise<T>(() => {});
}

function fakes(over: Partial<LimitsSources> = {}) {
  return {
    usage: vi.fn<LimitsSources["usage"]>(over.usage ?? (async () => new Map())),
    engine: vi.fn<LimitsSources["engine"]>(over.engine ?? (async (_config, name) => reading(name))),
    account: vi.fn<LimitsSources["account"]>(over.account ?? (async () => ({ snapshot: reading("claude"), reachable: true }))),
    logins: vi.fn<LimitsSources["logins"]>(over.logins ?? (async (_config, _engines, options) =>
      (options?.employees?.length ? [login(REMOTE_ACCOUNT, "claude", "remote")] : [login("claude", "claude", "local"), login("codex", "codex", "local")]))),
    // Which CLIs this machine has is not what these tests are about: everything asked about is installed unless one says otherwise.
    installed: vi.fn<LimitsSources["installed"]>(over.installed ?? ((_config, engines) => new Set(engines))),
  };
}

/** The feed once every read it started has settled. */
async function settled(feed: EngineLimitsFeed, employees: Employee[] = []) {
  return vi.waitFor(() => {
    const response = feed.read(config, { employees });
    expect(response.refreshing).toBeUndefined();
    return response;
  });
}

describe("which engines are answered for", () => {
  it("is the configured set with its accounts and logins, or the one engine asked for by name", async () => {
    const sources = fakes();
    const feed = new EngineLimitsFeed(sources);
    feed.read(config);
    const all = await settled(feed);
    expect(Object.keys(all.engines)).toEqual(["claude", "codex"]);
    expect(all.accounts).toBeUndefined();
    expect(sources.engine.mock.calls.map(([, name]) => name)).toEqual(["claude", "codex"]);

    const one = feed.read(config, { engine: "grok" });
    expect(Object.keys(one.engines)).toEqual(["grok"]);
    expect(one.logins).toEqual([]);
    expect(feed.read(config, { engine: "nonesuch" }).engines.nonesuch).toMatchObject({ unsupportedReason: "Unknown engine." });
  });
});

describe("an engine asked for by name", () => {
  it("lists its own logins even when the configured set has already been read", async () => {
    const feed = new EngineLimitsFeed(fakes({
      logins: async (_config, engines) => engines.map((engine) => login(engine, engine, "local")),
    }));
    feed.read(config);
    await settled(feed);

    await vi.waitFor(() => expect(feed.read(config, { engine: "grok" }).logins!.map((row) => row.key)).toEqual(["grok"]));
    expect(feed.read(config).logins!.map((row) => row.key)).toEqual(["claude", "codex"]);
  });
});

describe("a provider's own usage reading", () => {
  const answered = { source: "go", status: "ok" as const, provider: "opencode-go", fetchedAt: "2026-01-01T00:00:00.000Z", windows: [{ name: "5h", usedPercent: 12 }] };
  const failed = (code: "unauthorized" | "key-expired" | "no-subscription" | "timeout" | "network" | "rate-limited" | "http-error") =>
    ({ source: "go", status: "unavailable" as const, provider: "opencode-go", fetchedAt: "2026-01-01T00:01:00.000Z", unavailable: { code, message: code } });
  const held = reading("opencode", { status: "snapshot", windows: undefined, providerUsage: answered });
  const unmetered = (code: Parameters<typeof failed>[0]) => reading("opencode", { status: "unsupported", windows: undefined, providerUsage: failed(code) });

  it.each(["unauthorized", "key-expired", "no-subscription"] as const)("shows a refused key (%s) instead of the old figures", (code) => {
    const next = unmetered(code);
    expect(keepSnapshot(held, next)).toBe(next);
    expect(keepUsage({ usage: new Map([["opencode-go", answered]]), held: new Set() }, new Map([["opencode-go", failed(code)]])).usage.get("opencode-go")).toEqual(failed(code));
  });

  it.each(["timeout", "network", "rate-limited", "http-error"] as const)("keeps the last figures when the provider did not answer (%s)", (code) => {
    expect(keepSnapshot(held, unmetered(code))).toEqual({ ...held, outOfDate: USAGE_UNANSWERED });
    const kept = keepUsage({ usage: new Map([["opencode-go", answered]]), held: new Set() }, new Map([["opencode-go", failed(code)]]));
    expect(kept.usage.get("opencode-go")).toBe(answered);
    expect([...kept.held]).toEqual(["opencode-go"]);
  });

  it("keeps the provider's last figures beside fresh metered ones", () => {
    const metered = reading("opencode", { status: "snapshot", providerUsage: failed("timeout") });
    expect(keepSnapshot(held, metered)).toEqual({ ...metered, providerUsage: answered, outOfDate: USAGE_UNANSWERED });
  });
});

describe("the \"did not answer\" note on an opencode account", () => {
  const withAccount = {
    engines: { default: "claude", claude: { bin: "claude", model: "opus" }, opencode: { bin: "opencode", model: "opencode-go/flash", accounts: { "go-a": { provider: "opencode-go" } } } },
  } as unknown as HundredfoldConfig;
  const opencodeEmployee = { name: "go-dev", engine: "opencode", model: "opencode-go/flash" } as unknown as Employee;
  const usageOf = (status: "ok" | "unavailable") => new Map([["opencode-go", status === "ok"
    ? { source: "go", status, provider: "opencode-go", fetchedAt: new Date().toISOString(), windows: [{ name: "5h", usedPercent: 2 }] }
    : { source: "go", status, provider: "opencode-go", fetchedAt: new Date().toISOString(), unavailable: { code: "timeout" as const, message: "timeout" } }]]);
  const accountCard = (feed: EngineLimitsFeed) => feed.read(withAccount, { employees: [opencodeEmployee] }).accounts?.opencode?.[0];

  it("is said while the latest read went unanswered, and gone once a read answers", async () => {
    let answer: "ok" | "unavailable" = "ok";
    const sources = fakes({
      usage: async () => usageOf(answer),
      engine: async (_config, name) => reading(name, name === "opencode" ? { status: "snapshot", windows: undefined } : {}),
    });
    const feed = new EngineLimitsFeed(sources);
    /** A deliberate refresh under `next`'s answer, once everything it started has settled. */
    const refreshed = async (next: typeof answer) => {
      answer = next;
      feed.refresh(withAccount, { employees: [opencodeEmployee] });
      await vi.waitFor(() => expect(feed.read(withAccount, { employees: [opencodeEmployee] }).refreshing).toBeUndefined());
    };

    await refreshed("ok");
    expect(accountCard(feed)).toMatchObject({ providerUsage: { status: "ok" } });
    expect(accountCard(feed)?.outOfDate).toBeUndefined();

    await refreshed("unavailable");
    expect(accountCard(feed)?.outOfDate).toBe(USAGE_UNANSWERED);
    expect(accountCard(feed)).toMatchObject({ providerUsage: { status: "ok" } });   // the last answered figures stay

    await refreshed("ok");
    expect(accountCard(feed)?.outOfDate).toBeUndefined();
    expect(accountCard(feed)).toMatchObject({ providerUsage: { status: "ok" } });
  });
});

describe("a slow collector", () => {
  it("never delays an answer, and only its own card says it is loading", async () => {
    const sources = fakes({ engine: async (_config, name) => (name === "codex" ? never() : reading(name)) });
    const feed = new EngineLimitsFeed(sources, { slowMs: 50 });

    const cold = feed.read(config);
    expect(cold.engines.claude).toMatchObject({ pending: true });
    expect(cold.engines.codex).toMatchObject({ pending: true });
    expect(cold.refreshing).toBe(true);
    // Nothing has been started on the caller's own tick.
    expect(sources.engine).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(feed.read(config).engines.claude!.windows).toEqual([{ name: "5h", usedPercent: 40 }]));
    expect(feed.read(config).engines.claude!.pending).toBeUndefined();
    await vi.waitFor(() => expect(feed.read(config).engines.codex).toMatchObject({ pending: true, outOfDate: SLOW_ENGINE }));
  });

  it("is read once however many requests overlap it", async () => {
    const sources = fakes({ engine: () => never() });
    const feed = new EngineLimitsFeed(sources);
    for (let i = 0; i < 5; i++) feed.read(config);
    await vi.waitFor(() => expect(sources.engine).toHaveBeenCalledTimes(2));
    feed.read(config);
    feed.refresh(config);
    void feed.warm(config);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sources.engine.mock.calls.filter(([, name]) => name === "claude")).toHaveLength(1);
    expect(sources.engine.mock.calls.filter(([, name]) => name === "codex")).toHaveLength(1);
  });

  it("asks each engine's collector afresh on a deliberate refresh, and from its cache otherwise", async () => {
    const sources = fakes();
    const feed = new EngineLimitsFeed(sources);
    feed.read(config);
    await settled(feed);
    expect(sources.engine.mock.calls.map(([, name, , opts]) => [name, opts?.fresh])).toEqual([["claude", false], ["codex", false]]);
    expect(sources.usage.mock.calls.every(([, , opts]) => opts?.fresh === false)).toBe(true);

    sources.engine.mockClear();
    sources.usage.mockClear();
    feed.refresh(config);
    await settled(feed);
    expect(sources.engine.mock.calls.map(([, name, , opts]) => [name, opts?.fresh])).toEqual([["claude", true], ["codex", true]]);
    expect(sources.usage.mock.calls.every(([, , opts]) => opts?.fresh === true)).toBe(true);
  });

  it("for a remote account or host leaves the gateway's own cards and rows in place", async () => {
    const sources = fakes({
      account: () => never(),
      logins: async (_config, _engines, options) => (options?.employees?.length ? never() : [login("claude", "claude", "local")]),
    });
    const feed = new EngineLimitsFeed(sources, { slowMs: 50 });
    feed.read(config, { employees: [remoteEmployee] });

    await vi.waitFor(() => {
      const response = feed.read(config, { employees: [remoteEmployee] });
      const [own, remote] = response.accounts!.claude!;
      expect(own!.windows).toHaveLength(1);
      expect(remote).toMatchObject({ account: REMOTE_ACCOUNT, pending: true, outOfDate: SLOW_HOST });
      expect(remote!.noReading).toBeUndefined();
      expect(response.logins!.map((row) => row.key)).toEqual(["claude"]);
      expect(response.loginsPending).toEqual(["buildbox"]);
    });
  });
});

describe("what a worse read may not replace", () => {
  it("keeps the last figures, with their age, when a read returns none or fails", async () => {
    let next: () => EngineLimitEngineSnapshot = () => reading("claude", { refreshedAt: "2026-01-01T00:00:00.000Z" });
    const feed = new EngineLimitsFeed(fakes({ engine: async () => next() }), { revalidateMs: 60_000 });
    feed.read(config);
    await settled(feed);

    next = () => reading("claude", { status: "static", windows: undefined });
    feed.refresh(config);
    expect((await settled(feed)).engines.claude).toMatchObject({ outOfDate: NO_FIGURES, refreshedAt: "2026-01-01T00:00:00.000Z", windows: [{ usedPercent: 40 }] });

    next = () => { throw new Error("secret diagnostic"); };
    feed.refresh(config);
    const failed = await settled(feed);
    expect(failed.engines.claude).toMatchObject({ outOfDate: READ_FAILED, windows: [{ usedPercent: 40 }] });
    expect(JSON.stringify(failed)).not.toContain("secret diagnostic");

    next = () => reading("claude", { windows: [{ name: "5h", usedPercent: 55 }] });
    feed.refresh(config);
    const recovered = (await settled(feed)).engines.claude!;
    expect(recovered.windows).toEqual([{ name: "5h", usedPercent: 55 }]);
    expect(recovered.outOfDate).toBeUndefined();
  });

  it("keeps a silent host's login rows and says it did not answer", async () => {
    let silent = false;
    const feed = new EngineLimitsFeed(fakes({
      logins: async (_config, _engines, options) => {
        if (!options?.employees?.length) return [];
        return [login(REMOTE_ACCOUNT, "claude", "remote", silent ? { state: "unknown", auth: "unknown", detail: UNREACHABLE } : {})];
      },
    }));
    feed.read(config, { employees: [remoteEmployee] });
    await settled(feed, [remoteEmployee]);

    silent = true;
    feed.refresh(config, { employees: [remoteEmployee] });
    expect((await settled(feed, [remoteEmployee])).logins).toEqual([expect.objectContaining({ state: "ok", outOfDate: HOST_SILENT })]);
  });
});

describe("a deliberate refresh", () => {
  it("reads again inside the revalidation window, past the collectors' own caches", async () => {
    const sources = fakes();
    const feed = new EngineLimitsFeed(sources);
    feed.read(config, { employees: [remoteEmployee] });
    await settled(feed, [remoteEmployee]);
    const reads = sources.engine.mock.calls.length;
    feed.read(config, { employees: [remoteEmployee] });
    expect(sources.engine).toHaveBeenCalledTimes(reads);

    expect(feed.refresh(config, { employees: [remoteEmployee] }).refreshing).toBe(true);
    await settled(feed, [remoteEmployee]);
    expect(sources.engine).toHaveBeenCalledTimes(reads * 2);
    expect(sources.account).toHaveBeenLastCalledWith(config, expect.anything(), { wait: true, fresh: true });
    expect(sources.usage).toHaveBeenLastCalledWith(config, expect.anything(), { fresh: true });
  });

  it("runs after a read already under way, which may answer from a cache", async () => {
    const release: Array<() => void> = [];
    const sources = fakes({ engine: (_config, name) => new Promise((resolve) => { release.push(() => resolve(reading(name))); }) });
    const feed = new EngineLimitsFeed(sources);
    feed.read(config);
    await vi.waitFor(() => expect(release).toHaveLength(2));
    feed.refresh(config);
    feed.refresh(config);
    release.splice(0).forEach((done) => done());
    await vi.waitFor(() => expect(release).toHaveLength(2));
    release.splice(0).forEach((done) => done());
    await settled(feed);
    expect(sources.engine).toHaveBeenCalledTimes(4);
  });
});

describe("the engines the instance has and uses", () => {
  const withBlocks = { engines: { default: "claude", claude: {}, codex: {}, grok: {} } } as unknown as HundredfoldConfig;
  const rows: LimitsSources["logins"] = async (_config, engines) => engines.map((engine) => login(engine, engine, "local", engine === "claude" ? {} : { state: "unknown" }));

  // A live quota reading is itself a sign-in, so these engines have none to give.
  const unmetered: LimitsSources["engine"] = async (_config, name) => reading(name, { status: "unsupported", windows: undefined });

  it("leaves out an engine that is not installed, and an installed one nothing uses or signed in to", async () => {
    const feed = new EngineLimitsFeed(fakes({ engine: unmetered, logins: rows, installed: () => new Set(["claude", "codex"]) }));
    feed.read(withBlocks);
    await vi.waitFor(() => expect(feed.read(withBlocks).refreshing).toBeUndefined());
    const response = feed.read(withBlocks);
    expect(Object.keys(response.engines)).toEqual(["claude"]);
    expect(response.logins!.map((row) => row.key)).toEqual(["claude"]);
  });

  it("adds an engine once its login shows a sign-in, and answers for one asked by name whatever its state", async () => {
    const feed = new EngineLimitsFeed(fakes({
      engine: unmetered,
      logins: async (_config, engines) => engines.map((engine) => login(engine, engine, "local", engine === "codex" ? { signedIn: true } : {})),
    }));
    expect(Object.keys(feed.read(withBlocks).engines)).toEqual(["claude"]);
    await vi.waitFor(() => expect(Object.keys(feed.read(withBlocks).engines)).toEqual(["claude", "codex"]));
    expect(Object.keys(feed.read(withBlocks, { engine: "grok" }).engines)).toEqual(["grok"]);
  });
});

describe.skipIf(process.platform === "win32")("an engine installed while the gateway runs", () => {
  it("is shown as installed here at once, not as the reading taken without it", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-feed-install-"));
    const bin = path.join(dir, "codex");
    const installing = {
      engines: { default: "claude", claude: { bin: path.join(dir, "claude"), fallback: ["codex"] }, codex: { bin } },
    } as unknown as HundredfoldConfig;
    // The real presence check and the registry's own snapshot; logins play no part for an engine in use.
    const feed = new EngineLimitsFeed({ engine: async (from, name) => baseSnapshot(from, name), logins: async () => [] }, { revalidateMs: 60_000 });
    try {
      feed.read(installing);
      await vi.waitFor(() => expect(feed.read(installing).refreshing).toBeUndefined());
      expect(Object.keys(feed.read(installing).engines)).toEqual([]);

      fs.writeFileSync(bin, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      await vi.waitFor(() => {
        const { engines, refreshing } = feed.read(installing);
        expect(refreshing).toBeUndefined();
        expect(engines.codex).toMatchObject({ available: true });
        expect(engines.codex!.unsupportedReason ?? "").not.toMatch(/remote host/);
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
