import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";

/**
 * An open Claude login outage closes on proof the login works. The CLI's model list and account come from local
 * files, so a dead token still reads as signed in there; the plan usage, which the CLI asks Anthropic for as the
 * account, is the proof.
 */

const observeClaudeCredentialsValid = vi.hoisted(() => vi.fn());
const readClaudeCliUsage = vi.hoisted(() => vi.fn());

vi.mock("../../shared/models.js", () => ({ getModelRegistry: () => ({}) }));
vi.mock("../../shared/fallback-chain-served.js", () => ({ warnUnservedLinks: () => undefined }));
vi.mock("../org-registry.js", () => ({ orgRegistry: () => new Map() }));
vi.mock("../engine-limits-feed.js", () => ({ engineLimitsFeed: { warm: async () => undefined } }));
vi.mock("../../sessions/login-watch.js", () => ({ checkEngineLogins: async () => undefined }));
vi.mock("../../sessions/claude-auth-watch.js", () => ({ observeClaudeCredentialsValid }));
vi.mock("../../shared/claude-cli-usage.js", async (importOriginal) => ({
  // Only the constant is real: nothing here may start the CLI.
  CLAUDE_USAGE_TTL_MS: (await importOriginal<typeof import("../../shared/claude-cli-usage.js")>()).CLAUDE_USAGE_TTL_MS,
  readClaudeCliUsage,
}));
vi.mock("../../shared/opencode-catalogue.js", () => ({ onLateOpencodeDetails: () => () => undefined }));
vi.mock("../../engines/opencode-launch.js", () => ({ opencodeDiscoveryEnv: () => ({}) }));
vi.mock("../../shared/resolve-bin.js", () => ({ resolveBin: (_name: string, override?: string) => override ?? "claude" }));

const { confirmClaudeLogin } = await import("../background-refresh.js");
const config = { engines: { default: "claude", claude: { bin: "/opt/claude" } } } as unknown as HundredfoldConfig;

beforeEach(() => { observeClaudeCredentialsValid.mockReset(); readClaudeCliUsage.mockReset(); });

describe("confirmClaudeLogin", () => {
  it("tells the auth watch the login works when the CLI reports the plan usage", async () => {
    readClaudeCliUsage.mockResolvedValue({ limits: [] });
    await confirmClaudeLogin(config);
    expect(readClaudeCliUsage).toHaveBeenCalledWith({ bin: "/opt/claude" });
    expect(observeClaudeCredentialsValid).toHaveBeenCalledTimes(1);
  });

  it("says nothing when the CLI has no usage to report: a model list is no proof of a working token", async () => {
    readClaudeCliUsage.mockResolvedValue(undefined);
    await confirmClaudeLogin(config);
    expect(observeClaudeCredentialsValid).not.toHaveBeenCalled();
  });

  it("never rejects", async () => {
    readClaudeCliUsage.mockRejectedValue(new Error("spawn failed"));
    await expect(confirmClaudeLogin(config)).resolves.toBeUndefined();
    expect(observeClaudeCredentialsValid).not.toHaveBeenCalled();
  });
});
