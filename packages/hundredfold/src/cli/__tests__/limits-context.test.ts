import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Claude Code measures a snapshot's `used_percentage` against its auto-compact window, so `hundredfold limits` must
 *  not print that figure as a share of the model's context window. */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-limits-context-"));
const collect = vi.fn();
vi.mock("../../shared/engine-limits.js", () => ({ collectEngineLimits: (...args: unknown[]) => collect(...args) }));
vi.mock("../../shared/config.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../shared/config.js")>()), loadConfig: () => ({ engines: {} }) }));
vi.mock("../../shared/models.js", async (importOriginal) => {
  const none = async () => {};
  return { ...(await importOriginal<typeof import("../../shared/models.js")>()), refreshPiModels: none, refreshOpencodeModels: none, refreshGrokModels: none, refreshMusecodeModels: none, refreshHermesModels: none };
});

const { runLimits } = await import("../limits.js");

let out: string[];
beforeEach(() => {
  out = [];
  collect.mockReset();
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(args.map(String).join(" ")); });
});
afterEach(() => vi.restoreAllMocks());

async function contextLine(context: object): Promise<string | undefined> {
  const at = "2026-12-12T12:00:00.000Z";
  collect.mockResolvedValue({
    generatedAt: at, default: "claude",
    engines: { claude: { name: "claude", available: true, status: "snapshot", source: "statusline", refreshedAt: at, models: [], context } },
  });
  await runLimits({});
  return out.find((line) => line.includes("Context:"))?.trim();
}

describe("hundredfold limits context line", () => {
  it("reports the share of the model's window from the token count, not Claude Code's auto-compact percentage", async () => {
    const line = await contextLine({ usedPercent: 50, totalInputTokens: 200_000, contextWindowSize: 1_000_000 });
    expect(line).toBe(`Context: 20% of ${(1_000_000).toLocaleString()} tokens`);
  });

  it("does not attach the window size to a percentage it cannot recompute", async () => {
    expect(await contextLine({ usedPercent: 50, contextWindowSize: 1_000_000 })).toBe("Context: 50%");
  });

  it("says unknown when the snapshot has no usage at all", async () => {
    expect(await contextLine({ contextWindowSize: 1_000_000 })).toBe("Context: unknown");
  });
});
