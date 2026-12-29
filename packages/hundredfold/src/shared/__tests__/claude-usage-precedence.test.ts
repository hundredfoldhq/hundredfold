/**
 * Claude limits precedence: which source wins when the CLI's usage reading and
 * its own statusline snapshot disagree.
 *
 * The usage reading can come back well-formed but entirely zeroed
 * for an account it holds no reading for. That is indistinguishable from a
 * genuinely idle account on its own — but not when the CLI, which reads its
 * percentages off the rate-limit headers of real requests, says otherwise.
 * These tests pin that tie-break so the Engines page never renders 0% over a
 * live session that is really at 12%.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HundredfoldConfig, EngineLimitsResponse } from "../types.js";

/** The CLI exchange is the one seam: it runs against a stand-in binary in claude-cli-usage.test.ts. */
const controlRequest = vi.fn<(options: unknown) => Promise<ClaudeControlResult>>();
vi.mock("../claude-cli-control.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude-cli-control.js")>()),
  claudeControlRequest: (options: unknown) => controlRequest(options),
}));
import type { ClaudeControlResult } from "../claude-cli-control.js";

let TEST_ROOT: string;
let CLAUDE_DIR: string;
let collectEngineLimits: (c: HundredfoldConfig, o?: { engine?: string }) => Promise<EngineLimitsResponse>;
let invalidateModelRegistry: () => void;
let clearClaudeCliUsageCache: () => void;

const NODE = process.execPath;

function cfg(): HundredfoldConfig {
  return {
    gateway: { port: 7799, host: "127.0.0.1" },
    engines: { default: "claude", claude: { bin: NODE, model: "opus" } },
    models: {
      claude: { default: "opus", models: [{ id: "opus", supportsEffort: true, effortLevels: ["low"] }] },
    },
    connectors: {},
  } as unknown as HundredfoldConfig;
}

/** A usage-reading payload whose every bucket reads zero, as seen in the wild. */
function zeroedUsagePayload(): Record<string, unknown> {
  return {
    five_hour: { utilization: 0, resets_at: "2026-09-04T12:20:00Z" },
    seven_day: { utilization: 0, resets_at: "2026-09-09T12:00:00Z" },
    limits: [
      { kind: "session", group: "session", percent: 0, resets_at: "2026-09-04T12:20:00Z", scope: null },
      { kind: "weekly_all", group: "weekly", percent: 0, resets_at: "2026-09-09T12:00:00Z", scope: null },
    ],
  };
}

function stubUsageApi(payload: Record<string, unknown>): void {
  controlRequest.mockResolvedValue({ ok: true, response: { rate_limits: payload } });
}

function writeStatusline(fiveHour: number, sevenDay: number): void {
  fs.writeFileSync(
    path.join(CLAUDE_DIR, "session.json"),
    JSON.stringify({
      captured_at: new Date().toISOString(),
      rate_limits: {
        five_hour: { used_percentage: fiveHour, resets_at: 1788520800 },
        seven_day: { used_percentage: sevenDay, resets_at: 1789102800 },
      },
      context_window: { used_percentage: 9, remaining_percentage: 91 },
      cost: { total_cost_usd: 2.44 },
    }),
  );
}

/** A snapshot from an account whose plan has no five-hour limit: the CLI only
 *  ever sees a weekly rate-limit header for it. */
function writeWeeklyOnlyStatusline(sevenDay: number, fiveHour?: unknown, ageMs = 0): void {
  const file = path.join(CLAUDE_DIR, "session.json");
  fs.writeFileSync(
    file,
    JSON.stringify({
      captured_at: new Date(Date.now() - ageMs).toISOString(),
      rate_limits: { ...(fiveHour !== undefined ? { five_hour: fiveHour } : {}), seven_day: { used_percentage: sevenDay, resets_at: 1789102800 } },
    }),
  );
  const at = new Date(Date.now() - ageMs);
  fs.utimesSync(file, at, at);
}

/** The usage reading's view of the same account: a session bucket at zero beside a real weekly one. */
function sessionAtUsagePayload(sessionPercent: number, sessionResetsAt: string | null = "2026-11-06T16:59:59Z"): Record<string, unknown> {
  return {
    limits: [
      { kind: "session", group: "session", percent: sessionPercent, resets_at: sessionResetsAt, scope: null },
      { kind: "weekly_all", group: "weekly", percent: 37, resets_at: "2026-11-12T09:00:00Z", scope: null },
    ],
  };
}

async function claudeSnapshot() {
  const res = await collectEngineLimits(cfg(), { engine: "claude" });
  return res.engines.claude;
}

beforeAll(async () => {
  TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-claude-precedence-"));
  CLAUDE_DIR = path.join(TEST_ROOT, "tmp", "engine-limits", "claude");
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  process.env.HUNDREDFOLD_HOME = TEST_ROOT;
  delete process.env.HUNDREDFOLD_CLAUDE_USAGE_API;
  ({ collectEngineLimits } = await import("../engine-limits.js"));
  ({ invalidateModelRegistry } = await import("../models.js"));
  ({ clearClaudeCliUsageCache } = await import("../claude-cli-usage.js"));
});

afterAll(() => {
  delete process.env.HUNDREDFOLD_HOME;
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  for (const f of fs.readdirSync(CLAUDE_DIR)) fs.rmSync(path.join(CLAUDE_DIR, f));
  invalidateModelRegistry();
  controlRequest.mockReset();
  controlRequest.mockResolvedValue({ ok: false, reason: "unavailable" });
  clearClaudeCliUsageCache();
});

describe("collectEngineLimits — claude CLI usage vs statusline precedence", () => {
  it("keeps the statusline percentages when the usage reading reports all zeros", async () => {
    stubUsageApi(zeroedUsagePayload());
    writeStatusline(12, 3);

    const claude = await claudeSnapshot();
    expect(claude.source).toBe("claude-statusline");
    expect(claude.status).toBe("snapshot");
    expect(claude.windows?.map((w) => w.usedPercent)).toEqual([12, 3]);
  });

  it("still prefers the usage reading when it reports real usage", async () => {
    stubUsageApi({
      limits: [
        { kind: "session", percent: 41, resets_at: "2026-09-04T12:20:00Z" },
        { kind: "weekly_scoped", percent: 7, resets_at: null, scope: { model: { display_name: "Fable" } } },
      ],
    });
    writeStatusline(12, 3);

    const claude = await claudeSnapshot();
    expect(claude.source).toBe("claude cli usage");
    expect(claude.status).toBe("live");
    expect(claude.windows?.map((w) => w.name)).toEqual(["5h", "7d Fable"]);
    // Context and cost have no usage-reading equivalent — they still come off disk.
    expect(claude.context?.usedPercent).toBe(9);
    expect(claude.costUsd).toBe(2.44);
  });

  it("lets a zeroed usage reading stand when the statusline agrees the account is idle", async () => {
    stubUsageApi(zeroedUsagePayload());
    writeStatusline(0, 0);

    const claude = await claudeSnapshot();
    expect(claude.source).toBe("claude cli usage");
    expect(claude.status).toBe("live");
  });

  it("lets a zeroed usage reading stand when there is no snapshot to contradict it", async () => {
    stubUsageApi(zeroedUsagePayload());

    const claude = await claudeSnapshot();
    expect(claude.source).toBe("claude cli usage");
    expect(claude.status).toBe("live");
  });
});

describe("collectEngineLimits — claude five-hour window the plan does not have", () => {
  it("drops the usage reading's zero five-hour bucket when the CLI only ever sees a weekly limit", async () => {
    stubUsageApi(sessionAtUsagePayload(0));
    writeWeeklyOnlyStatusline(37);

    const claude = await claudeSnapshot();
    expect(claude.source).toBe("claude cli usage");
    expect(claude.windows?.map((w) => w.name)).toEqual(["7d"]);
  });

  it("keeps a five-hour bucket the usage reading reads above zero", async () => {
    stubUsageApi(sessionAtUsagePayload(100));
    writeWeeklyOnlyStatusline(37);

    const claude = await claudeSnapshot();
    expect(claude.windows?.[0]).toMatchObject({ name: "5h", usedPercent: 100, windowDurationMins: 300 });
  });

  it("keeps the 0% straight after a reset on an account that has a five-hour limit (its snapshot carries five_hour)", async () => {
    stubUsageApi(sessionAtUsagePayload(0, null));
    writeStatusline(0, 37);

    const claude = await claudeSnapshot();
    expect(claude.source).toBe("claude cli usage");
    expect(claude.windows?.map((w) => [w.name, w.usedPercent])).toEqual([["5h", 0], ["7d", 37]]);
  });

  it("keeps the 5h window off however long the account has sat idle since its newest snapshot", async () => {
    stubUsageApi(sessionAtUsagePayload(0));
    writeWeeklyOnlyStatusline(37, undefined, 9 * 60 * 60_000);
    expect((await claudeSnapshot()).windows?.map((w) => w.name)).toEqual(["7d"]);

    writeWeeklyOnlyStatusline(37, undefined, 30 * 24 * 60 * 60_000);
    const claude = await claudeSnapshot();
    expect(claude.source).toBe("claude cli usage");
    expect(claude.windows?.map((w) => w.name)).toEqual(["7d"]);
  });

  it("brings the 5h window back once the newest snapshot carries five_hour", async () => {
    stubUsageApi(sessionAtUsagePayload(0));
    writeWeeklyOnlyStatusline(37);
    expect((await claudeSnapshot()).windows?.map((w) => w.name)).toEqual(["7d"]);

    writeStatusline(0, 37);
    expect((await claudeSnapshot()).windows?.map((w) => [w.name, w.usedPercent])).toEqual([["5h", 0], ["7d", 37]]);
  });

  it("keeps the usage reading's 0% when the snapshot's five_hour entry is empty, null or has null fields", async () => {
    stubUsageApi(sessionAtUsagePayload(0));
    for (const fiveHour of [{}, null, { used_percentage: null, resets_at: null }]) {
      writeWeeklyOnlyStatusline(37, fiveHour);
      const claude = await claudeSnapshot();
      expect(claude.source).toBe("claude cli usage");
      expect(claude.windows?.map((w) => [w.name, w.usedPercent])).toEqual([["5h", 0], ["7d", 37]]);
    }
  });

  it("keeps a five-hour reading above zero, however small, beside a weekly-only snapshot", async () => {
    stubUsageApi(sessionAtUsagePayload(0.4));
    writeWeeklyOnlyStatusline(37);

    const claude = await claudeSnapshot();
    expect(claude.windows?.map((w) => [w.name, w.usedPercent])).toEqual([["5h", 0], ["7d", 37]]);
  });

  it("shows no five-hour window from a statusline snapshot without one", async () => {
    controlRequest.mockResolvedValue({ ok: false, reason: "error" });
    writeWeeklyOnlyStatusline(37);
    expect((await claudeSnapshot()).windows?.map((w) => w.name)).toEqual(["7d"]);

    // An empty bucket has no reading to draw.
    writeWeeklyOnlyStatusline(37, {});
    const claude = await claudeSnapshot();
    expect(claude.source).toBe("claude-statusline");
    expect(claude.windows?.map((w) => w.name)).toEqual(["7d"]);
  });
});
