import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HundredfoldConfig } from "../types.js";
import type { ClaudeCredentialStatus } from "../claude-auth.js";

/**
 * The catalogue is read from the Claude CLI, which holds the login (claude-models.test.ts
 * runs that exchange against a stand-in binary); this file pins what the registry does with the answer.
 *
 * "0 models — no usable OAuth token; run `claude login`" fired every
 * six hours for a month on a healthy gateway, because an access token that
 * expired between launches (the file's normal state — the CLI refreshes it on
 * the next launch) was reported the same way as a login that was actually
 * gone. A warning that is usually wrong is not a signal; and the catalog the
 * gateway had already discovered was thrown away each time it fired.
 */

const hoisted = vi.hoisted(() => ({
  discovered: { models: [] as { id: string; label: string; supportsEffort: boolean; effortLevels: string[] }[] } as { models: { id: string; label: string; supportsEffort: boolean; effortLevels: string[] }[]; authenticated?: boolean; aliasTargets?: Record<string, string> },
  status: { state: "access-expired" } as ClaudeCredentialStatus,
  windows: new Map<string, number>(),
}));

vi.mock("../logger.js", () => ({ logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("../resolve-bin.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../resolve-bin.js")>()),
  resolveBin: vi.fn((name: string, override?: string) => override?.trim() || name),
  isInstalled: vi.fn(() => true),
}));
vi.mock("../claude-models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude-models.js")>()),
  discoverClaudeEffortLevels: vi.fn(async () => []),
  discoverClaudeModels: vi.fn(async () => hoisted.discovered),
}));
vi.mock("../claude-context-windows.js", () => ({ learnedClaudeContextWindows: vi.fn(() => new Map(hoisted.windows)) }));
vi.mock("../claude-auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude-auth.js")>()),
  readClaudeCredentialStatus: vi.fn(() => hoisted.status),
}));

import { logger } from "../logger.js";
import { getModelRegistry, refreshClaudeModels, setDiscoveredClaudeModelsForTest } from "../models.js";
import { discoverClaudeModels } from "../claude-models.js";
import { ClaudeCatalogReadError } from "../claude-models.js";
import { describeZeroModels } from "../claude-auth.js";

const config = {
  gateway: { port: 7777, host: "127.0.0.1" },
  engines: { default: "claude", claude: { bin: "claude", model: "opus" } },
  connectors: {},
} as unknown as HundredfoldConfig;

const sonnet5 = { id: "claude-sonnet-5", label: "Sonnet 5", supportsEffort: true, effortLevels: ["low", "high"] };

beforeEach(() => {
  setDiscoveredClaudeModelsForTest(null);
  hoisted.discovered = { models: [] };
  hoisted.status = { state: "access-expired" };
  hoisted.windows = new Map();
  vi.mocked(logger.info).mockClear();
  vi.mocked(logger.warn).mockClear();
});

describe("refreshClaudeModels", () => {
  const served = () => getModelRegistry(config).claude.models.map((m) => m.id);

  it("serves a catalog the signed-in CLI listed", async () => {
    hoisted.discovered = { models: [sonnet5], authenticated: true };
    await refreshClaudeModels(config);
    expect(served()).toContain("claude-sonnet-5");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("names an alias target with no price, though the signed-out list is not kept", async () => {
    hoisted.discovered = { models: [sonnet5], authenticated: true };
    await refreshClaudeModels(config);
    hoisted.discovered = { models: [sonnet5], authenticated: false, aliasTargets: { opus: "claude-opus-99" } };
    await refreshClaudeModels(config);
    expect(vi.mocked(logger.warn).mock.calls.map(([message]) => message)).toContainEqual(expect.stringContaining('"opus" to "claude-opus-99"'));
  });

  it("asks the CLI at the configured binary, never anything else", async () => {
    hoisted.discovered = { models: [sonnet5], authenticated: true };
    await refreshClaudeModels(config);
    expect(vi.mocked(discoverClaudeModels).mock.calls.at(-1)?.[0]).toEqual({ bin: "claude" });
  });

  it("serves a first catalog from a CLI that reports no account, and says so", async () => {
    hoisted.discovered = { models: [sonnet5], authenticated: false };
    hoisted.status = { state: "refresh-expired" };
    await refreshClaudeModels(config);
    expect(served()).toContain("claude-sonnet-5");
    expect(vi.mocked(logger.warn).mock.calls.at(-1)?.[0]).toContain("Claude model discovery reported no signed-in account");
  });

  it("keeps the fuller catalog it holds when the CLI is then signed out and lists only the aliases", async () => {
    hoisted.discovered = { models: [sonnet5], authenticated: true };
    await refreshClaudeModels(config);

    hoisted.discovered = { models: [{ id: "opus", label: "Opus", supportsEffort: true, effortLevels: [] }], authenticated: false };
    hoisted.status = { state: "missing", path: "/home/h/.claude/.credentials.json" };
    await refreshClaudeModels(config);

    expect(served()).toContain("claude-sonnet-5");
    expect(vi.mocked(logger.warn).mock.calls.at(-1)?.[0])
      .toBe("Claude model discovery reported no signed-in account — no Claude credentials at /home/h/.claude/.credentials.json. Run `claude auth login` on this host; keeping the last discovered catalog.");
  });

  it("keeps the last catalog and says the CLI will refresh when only the access token has lapsed", async () => {
    hoisted.discovered = { models: [sonnet5] };
    await refreshClaudeModels(config);

    hoisted.discovered = { models: [] };
    await refreshClaudeModels(config);

    expect(served()).toContain("claude-sonnet-5");
    expect(logger.warn).not.toHaveBeenCalled();
    expect(vi.mocked(logger.info).mock.calls.at(-1)?.[0])
      .toBe("Claude model discovery returned 0 models — the access token on disk has expired; Claude Code refreshes it on its next launch; keeping the last discovered catalog.");
  });

  it("warns, with the fix, when the login is actually gone", async () => {
    hoisted.status = { state: "missing", path: "/home/h/.claude/.credentials.json" };
    await refreshClaudeModels(config);
    expect(vi.mocked(logger.warn).mock.calls.at(-1)?.[0])
      .toBe("Claude model discovery returned 0 models — no Claude credentials at /home/h/.claude/.credentials.json. Run `claude auth login` on this host; falling back to the offline alias catalog.");
  });

  it("keeps the last catalog, and says why, when the CLI cannot list its models; serves the aliases when it never had one", async () => {
    vi.mocked(discoverClaudeModels).mockRejectedValueOnce(new ClaudeCatalogReadError("timeout"));
    await refreshClaudeModels(config);
    expect(served()).not.toContain("claude-sonnet-5");
    expect(served()).toEqual(expect.arrayContaining(["opus", "sonnet", "fable", "haiku"]));
    expect(vi.mocked(logger.warn).mock.calls.at(-1)?.[0]).toBe("Claude model discovery failed: the Claude CLI did not list its models (timeout); using the offline alias catalog.");

    hoisted.discovered = { models: [sonnet5], authenticated: true };
    await refreshClaudeModels(config);
    vi.mocked(discoverClaudeModels).mockRejectedValueOnce(new ClaudeCatalogReadError("exited"));
    await refreshClaudeModels(config);

    expect(served()).toContain("claude-sonnet-5");
    expect(vi.mocked(logger.warn).mock.calls.at(-1)?.[0]).toBe("Claude model discovery failed: the Claude CLI did not list its models (exited); keeping the last discovered catalog.");
  });

  it("keeps the CLI's own effort options for the offline aliases when it then cannot list its models", async () => {
    const { discoverClaudeEffortLevels } = await import("../claude-models.js");
    vi.mocked(discoverClaudeEffortLevels).mockResolvedValueOnce(["low", "medium", "turbo"]);
    vi.mocked(discoverClaudeModels).mockRejectedValueOnce(new ClaudeCatalogReadError("exited"));
    await refreshClaudeModels(config);
    expect(getModelRegistry(config).claude.models.find((m) => m.id === "opus")?.effortLevels).toEqual(["low", "medium", "turbo"]);
  });

  it("shares one CLI start between reads that overlap", async () => {
    hoisted.discovered = { models: [sonnet5], authenticated: true };
    vi.mocked(discoverClaudeModels).mockClear();
    await Promise.all(Array.from({ length: 10 }, () => refreshClaudeModels(config)));
    expect(discoverClaudeModels).toHaveBeenCalledTimes(1);
    await refreshClaudeModels(config);
    expect(discoverClaudeModels).toHaveBeenCalledTimes(2);
  });
});

describe("a reload that changes the binary", () => {
  const withBin = (bin: string) => ({ ...config, engines: { ...config.engines, claude: { bin, model: "opus" } } }) as unknown as HundredfoldConfig;
  const served = () => getModelRegistry(config).claude.models.map((m) => m.id);
  const fromA = { id: "claude-from-a", label: "From A", supportsEffort: true, effortLevels: ["low"] };
  const fromB = { id: "claude-from-b", label: "From B", supportsEffort: true, effortLevels: ["low"] };

  it("asks the new binary even while the old one's read is running, and the old answer never lands over it", async () => {
    let answerA!: (value: typeof hoisted.discovered) => void;
    vi.mocked(discoverClaudeModels).mockClear();
    vi.mocked(discoverClaudeModels)
      .mockImplementationOnce(() => new Promise((resolve) => { answerA = resolve; }))
      .mockImplementationOnce(async () => ({ models: [fromB], authenticated: true }));

    const readA = refreshClaudeModels(withBin("/opt/a/claude"));
    await vi.waitFor(() => expect(discoverClaudeModels).toHaveBeenCalledTimes(1));
    const readB = refreshClaudeModels(withBin("/opt/b/claude"));
    await readB;
    expect(vi.mocked(discoverClaudeModels).mock.calls.map(([options]) => options.bin)).toEqual(["/opt/a/claude", "/opt/b/claude"]);
    expect(served()).toContain("claude-from-b");

    answerA({ models: [fromA], authenticated: true });
    await readA;
    expect(served()).toContain("claude-from-b");
    expect(served()).not.toContain("claude-from-a");
  });

  it("still shares a read of the same binary", async () => {
    hoisted.discovered = { models: [fromA], authenticated: true };
    vi.mocked(discoverClaudeModels).mockClear();
    await Promise.all([refreshClaudeModels(withBin("/opt/a/claude")), refreshClaudeModels(withBin("/opt/a/claude"))]);
    expect(discoverClaudeModels).toHaveBeenCalledTimes(1);
  });
});

describe("context windows sessions report", () => {
  const windowOf = (id: string) => getModelRegistry(config).claude.models.find((m) => m.id === id)?.contextWindow;
  const catalog = {
    models: [
      { id: "opus", label: "Opus 5.5", supportsEffort: true, effortLevels: ["low"] },
      { id: "claude-opus-5-5", label: "Opus 5.5", supportsEffort: true, effortLevels: ["low"] },
    ],
    authenticated: true,
    aliasTargets: { opus: "claude-opus-5-5" },
  };

  afterEach(() => { vi.useRealTimers(); });

  it("reach the registry without another catalogue discovery, an alias taking its target's", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    setDiscoveredClaudeModelsForTest(catalog);
    expect(windowOf("opus")).toBeUndefined();

    // A first session on the model reports its window; nothing rediscovers the catalogue.
    hoisted.windows = new Map([["claude-opus-5-5", 1_000_000]]);
    vi.advanceTimersByTime(31_000);
    expect(windowOf("claude-opus-5-5")).toBe(1_000_000);
    expect(windowOf("opus")).toBe(1_000_000);
    expect(discoverClaudeModels).not.toHaveBeenCalledWith(expect.objectContaining({ contextWindows: expect.anything() }));
  });

  it("are read again at most every half minute, not on every registry read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { learnedClaudeContextWindows } = await import("../claude-context-windows.js");
    setDiscoveredClaudeModelsForTest(catalog);
    windowOf("opus");
    vi.mocked(learnedClaudeContextWindows).mockClear();
    for (let i = 0; i < 20; i++) windowOf("opus");
    expect(learnedClaudeContextWindows).not.toHaveBeenCalled();
    vi.advanceTimersByTime(31_000);
    windowOf("opus");
    expect(learnedClaudeContextWindows).toHaveBeenCalledTimes(1);
  });
});

describe("describeZeroModels", () => {
  it("only tells the operator to log in when logging in is the fix", () => {
    expect(describeZeroModels({ state: "access-expired" })).toMatchObject({ level: "info" });
    expect(describeZeroModels({ state: "refresh-expired" })).toMatchObject({ level: "warn", text: expect.stringContaining("claude auth login") });
    expect(describeZeroModels({ state: "unknown" })).toMatchObject({ level: "warn", text: expect.stringContaining("claude auth login") });
    expect(describeZeroModels({ state: "ok" }).text).not.toContain("auth login");
    expect(describeZeroModels({ state: "env" }).text).not.toContain("auth login");
  });
});
