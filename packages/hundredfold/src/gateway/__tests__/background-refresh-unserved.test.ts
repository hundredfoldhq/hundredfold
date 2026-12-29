import { afterEach, describe, expect, it, vi } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";

/** After the models are discovered, the refresh warns about fallback links their engine does not serve. */

const calls = vi.hoisted(() => ({ order: [] as string[] }));
const warnUnservedLinks = vi.hoisted(() => vi.fn());
const roster = vi.hoisted(() => new Map([["dev", { name: "dev" }]]));
const registry = vi.hoisted(() => ({ claude: { name: "claude" } }));

vi.mock("../../shared/models.js", () => {
  const refresh = (name: string) => async () => { calls.order.push(name); return false; };
  return {
    refreshAntigravityModels: refresh("antigravity"), refreshClaudeModels: refresh("claude"), refreshCodexModels: refresh("codex"),
    refreshGrokModels: refresh("grok"), refreshHermesModels: refresh("hermes"), refreshPiModels: refresh("pi"),
    refreshOpencodeModels: refresh("opencode"), refreshMusecodeModels: refresh("musecode"),
    getModelRegistry: () => registry,
  };
});
vi.mock("../../shared/fallback-chain-served.js", () => ({ warnUnservedLinks }));
vi.mock("../org-registry.js", () => ({ orgRegistry: () => roster }));
vi.mock("../engine-limits-feed.js", () => ({ engineLimitsFeed: { warm: async () => undefined } }));
vi.mock("../../sessions/login-watch.js", () => ({ checkEngineLogins: async () => undefined }));
vi.mock("../../sessions/claude-auth-watch.js", () => ({ observeClaudeCredentialsValid: () => undefined }));
vi.mock("../../shared/claude-cli-usage.js", async (importOriginal) => ({
  // Only the constant is real: nothing here may start the CLI.
  CLAUDE_USAGE_TTL_MS: (await importOriginal<typeof import("../../shared/claude-cli-usage.js")>()).CLAUDE_USAGE_TTL_MS,
  readClaudeCliUsage: async () => undefined,
}));
vi.mock("../../shared/opencode-catalogue.js", () => ({ onLateOpencodeDetails: () => () => undefined }));
vi.mock("../../engines/opencode-launch.js", () => ({ opencodeDiscoveryEnv: () => ({}) }));

const { startBackgroundRefreshes } = await import("../background-refresh.js");

const config = { engines: { default: "claude" } } as unknown as HundredfoldConfig;

afterEach(() => { warnUnservedLinks.mockReset(); calls.order.length = 0; });

describe("startBackgroundRefreshes", () => {
  it("warns about unserved fallback links once the discovery has settled, with the live registry and roster", async () => {
    const emitted: string[] = [];
    const refreshes = startBackgroundRefreshes(() => config, (event) => { emitted.push(event); });
    await vi.waitFor(() => expect(warnUnservedLinks).toHaveBeenCalledTimes(1));
    const [givenConfig, givenRegistry, givenRoster] = warnUnservedLinks.mock.calls[0];
    expect([givenConfig, givenRegistry, [...givenRoster]]).toEqual([config, registry, [...roster.values()]]);
    expect(calls.order).toHaveLength(8);
    expect(emitted).toContain("engines:updated");
    refreshes.stop();
  });

  it("never lets a failing check break the refresh", async () => {
    warnUnservedLinks.mockImplementation(() => { throw new Error("boom"); });
    const refreshes = startBackgroundRefreshes(() => config, () => undefined);
    await vi.waitFor(() => expect(warnUnservedLinks).toHaveBeenCalledTimes(1));
    refreshes.stop();
  });
});
