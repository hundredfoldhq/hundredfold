import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * `claudeResetsAtSeconds` is awaited while a turn is settling, so what it does
 * when its sources are absent, stale, switched off, or broken matters as much as
 * what it returns when they answer. The CLI exchange is the only seam it needs
 * mocking at (it runs against a stand-in binary in claude-cli-usage.test.ts);
 * everything else is a real file on a temp home.
 */
const controlRequest = vi.fn<(options: unknown) => Promise<ClaudeControlResult>>();
vi.mock("../claude-cli-control.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude-cli-control.js")>()),
  claudeControlRequest: (options: unknown) => controlRequest(options),
}));
import type { ClaudeControlResult } from "../claude-cli-control.js";

let claudeResetsAtSeconds: (nowMs?: number) => Promise<number | undefined>;
let clearClaudeCliUsageCache: () => void;
let TEST_ROOT: string;
let CLAUDE_DIR: string;

const NOW_MS = Date.parse("2026-08-19T12:00:00.000Z");
const FUTURE = Math.floor(Date.parse("2026-08-19T17:00:00.000Z") / 1000);
const PAST = Math.floor(Date.parse("2026-08-19T07:00:00.000Z") / 1000);

/** The CLI reports these rate limits. */
function answerWith(rateLimits: Record<string, unknown>): void {
  controlRequest.mockResolvedValue({ ok: true, response: { rate_limits: rateLimits } });
}

function usageResponse(resetsAtIso: string): void {
  answerWith({ limits: [{ kind: "session", percent: 100, resets_at: resetsAtIso }] });
}

function writeSnapshot(resetsAt: number): void {
  fs.writeFileSync(
    path.join(CLAUDE_DIR, "statusline.json"),
    JSON.stringify({ rate_limits: { five_hour: { used_percentage: 100, resets_at: resetsAt } } }),
  );
}

beforeAll(async () => {
  TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-claude-reset-"));
  CLAUDE_DIR = path.join(TEST_ROOT, "home", "tmp", "engine-limits", "claude");
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  process.env.HUNDREDFOLD_HOME = path.join(TEST_ROOT, "home"); // frozen into paths.ts at the import below
  ({ claudeResetsAtSeconds } = await import("../engine-reset-times.js"));
  ({ clearClaudeCliUsageCache } = await import("../claude-cli-usage.js"));
});

afterAll(() => {
  delete process.env.HUNDREDFOLD_HOME;
  delete process.env.HUNDREDFOLD_CLAUDE_USAGE_API;
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  for (const file of fs.readdirSync(CLAUDE_DIR)) fs.rmSync(path.join(CLAUDE_DIR, file));
  delete process.env.HUNDREDFOLD_CLAUDE_USAGE_API;
  controlRequest.mockReset();
  controlRequest.mockResolvedValue({ ok: false, reason: "unavailable" });
  clearClaudeCliUsageCache();
});

describe("claudeResetsAtSeconds", () => {
  it("reads the session window's reset from the CLI's usage reading", async () => {
    usageResponse("2026-08-19T17:00:00.000Z");
    expect(await claudeResetsAtSeconds(NOW_MS)).toBe(FUTURE);
    expect(controlRequest).toHaveBeenCalledWith(expect.objectContaining({ subtype: "get_usage" }));
  });

  it("falls back to the on-disk snapshot when the CLI has nothing", async () => {
    writeSnapshot(FUTURE);
    expect(await claudeResetsAtSeconds(NOW_MS)).toBe(FUTURE);
  });

  it("states nothing when no source has a reading", async () => {
    expect(await claudeResetsAtSeconds(NOW_MS)).toBeUndefined();
  });

  it("discards a reset that has already passed", async () => {
    usageResponse("2026-08-19T07:00:00.000Z");
    writeSnapshot(PAST);
    expect(await claudeResetsAtSeconds(NOW_MS)).toBeUndefined();
  });

  it("stays off the CLI when HUNDREDFOLD_CLAUDE_USAGE_API is off", async () => {
    process.env.HUNDREDFOLD_CLAUDE_USAGE_API = "off";
    usageResponse("2026-08-19T17:00:00.000Z");
    expect(await claudeResetsAtSeconds(NOW_MS)).toBeUndefined();
    expect(controlRequest).not.toHaveBeenCalled();
  });

  it("resolves rather than throwing when the CLI exchange blows up", async () => {
    controlRequest.mockRejectedValue(new Error("spawn failed"));
    await expect(claudeResetsAtSeconds(NOW_MS)).resolves.toBeUndefined();
  });

  it("resolves rather than hanging when the CLI times out", async () => {
    controlRequest.mockResolvedValue({ ok: false, reason: "timeout" });
    await expect(claudeResetsAtSeconds(NOW_MS)).resolves.toBeUndefined();
  });

  it("waits no longer than the old request did for a CLI that hangs, then answers from the snapshot", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      controlRequest.mockReturnValue(new Promise<ClaudeControlResult>(() => undefined));
      writeSnapshot(FUTURE);
      const answer = claudeResetsAtSeconds(NOW_MS);
      await vi.advanceTimersByTimeAsync(3_499);
      let settled = false;
      void answer.then(() => { settled = true; });
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await answer).toBe(FUTURE);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still reaches the snapshot after the CLI exchange throws", async () => {
    controlRequest.mockRejectedValue(new Error("spawn failed"));
    writeSnapshot(FUTURE);
    expect(await claudeResetsAtSeconds(NOW_MS)).toBe(FUTURE);
  });

  describe("a five-hour bucket the account does not have", () => {
    function zeroSessionResponse(percent = 0): void {
      answerWith({
        limits: [
          { kind: "session", percent, resets_at: "2026-08-19T17:00:00.000Z" },
          { kind: "weekly_all", percent: 40, resets_at: "2026-08-24T12:00:00.000Z" },
        ],
      });
    }

    function writeAccountSnapshot(rateLimits: Record<string, unknown>, ageMs: number): void {
      const file = path.join(CLAUDE_DIR, "statusline.json");
      fs.writeFileSync(file, JSON.stringify({ rate_limits: rateLimits }));
      const at = new Date(NOW_MS - ageMs);
      fs.utimesSync(file, at, at);
    }

    const weeklyOnly = { seven_day: { used_percentage: 40, resets_at: FUTURE + 5 * 86_400 } };

    it("gives no reset when the snapshot sees only a weekly limit", async () => {
      zeroSessionResponse();
      writeAccountSnapshot(weeklyOnly, 10 * 60_000);
      expect(await claudeResetsAtSeconds(NOW_MS)).toBeUndefined();
    });

    it("keeps the reset when the snapshot carries a five-hour window", async () => {
      zeroSessionResponse();
      writeAccountSnapshot({ ...weeklyOnly, five_hour: { used_percentage: 0, resets_at: FUTURE } }, 10 * 60_000);
      expect(await claudeResetsAtSeconds(NOW_MS)).toBe(FUTURE);
    });

    it("gives no reset however old the weekly-only snapshot is", async () => {
      zeroSessionResponse();
      writeAccountSnapshot(weeklyOnly, 30 * 60 * 60_000);
      expect(await claudeResetsAtSeconds(NOW_MS)).toBeUndefined();
    });

    it("keeps the reset when the snapshot's five_hour entry is empty or has null fields", async () => {
      zeroSessionResponse();
      writeAccountSnapshot({ ...weeklyOnly, five_hour: { used_percentage: null, resets_at: null } }, 10 * 60_000);
      expect(await claudeResetsAtSeconds(NOW_MS)).toBe(FUTURE);
      writeAccountSnapshot({ ...weeklyOnly, five_hour: {} }, 10 * 60_000);
      expect(await claudeResetsAtSeconds(NOW_MS)).toBe(FUTURE);
    });

    it("keeps the reset of a five-hour reading above zero, however small", async () => {
      zeroSessionResponse(0.4);
      writeAccountSnapshot(weeklyOnly, 10 * 60_000);
      expect(await claudeResetsAtSeconds(NOW_MS)).toBe(FUTURE);
    });
  });
});
