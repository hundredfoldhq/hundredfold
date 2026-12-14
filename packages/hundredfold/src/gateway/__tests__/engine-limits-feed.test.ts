import { describe, expect, it, vi } from "vitest";
import type { EngineLogin } from "../../shared/engine-logins.js";
import { UNREACHABLE } from "../../shared/engine-logins.js";
import type { Employee, EngineLimitEngineSnapshot, HundredfoldConfig } from "../../shared/types.js";
import { EngineLimitsFeed, type LimitsSources } from "../engine-limits-feed.js";
import { HOST_SILENT, NO_FIGURES, READ_FAILED, SLOW_ENGINE, SLOW_HOST } from "../engine-limits-held.js";

/**
 * `GET /api/engine-limits` answers from the limits feed. These drive it with
 * collectors that are deliberately slow, failing or silent: no answer may wait
 * on one, and a late reading holds up its own card or row only.
 */

const config = {
  engines: { default: "claude", claude: { bin: "claude", model: "opus" }, codex: { bin: "codex", model: "gpt-5.5" } },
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
