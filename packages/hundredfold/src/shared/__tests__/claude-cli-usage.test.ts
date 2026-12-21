import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearClaudeCliUsageCache,
  parseClaudeResetText,
  parseClaudeUsageText,
  readClaudeCliUsage,
  readClaudeCliUsageAt,
  usageFromTextOutput,
} from "../claude-cli-usage.js";
import { claudeProfileFromDir } from "../claude-profile.js";
import { windowsFromClaudeUsage } from "../engine-limits-claude-usage.js";
import { CLI_RATE_LIMITS, CLI_USAGE_TEXT } from "./helpers/claude-cli-fixtures.js";
import { installFakeClaude, removeFakeClaude, type FakeClaude } from "./helpers/fake-claude-cli.js";

const NOW = Date.parse("2026-12-21T15:57:00Z");

describe("parseClaudeResetText", () => {
  it("reads month, day and 12-hour time in the stated zone", () => {
    expect(parseClaudeResetText("Dec 21, 5:10pm (Europe/London)", NOW)).toBe("2026-12-21T17:10:00.000Z");
    expect(parseClaudeResetText("Dec 28, 6am (Europe/London)", NOW)).toBe("2026-12-28T06:00:00.000Z");
    expect(parseClaudeResetText("Dec 22, 12am (Europe/London)", NOW)).toBe("2026-12-22T00:00:00.000Z");
    expect(parseClaudeResetText("Dec 22, 12pm (Europe/London)", NOW)).toBe("2026-12-22T12:00:00.000Z");
  });

  it("applies the zone's own offset, summer time included", () => {
    const june = Date.parse("2026-06-30T10:00:00Z");
    expect(parseClaudeResetText("Jul 4, 5pm (Europe/London)", june)).toBe("2026-07-04T16:00:00.000Z");
    expect(parseClaudeResetText("Jul 4, 5pm (America/Los_Angeles)", june)).toBe("2026-07-05T00:00:00.000Z");
  });

  it("takes next year for a date that has already wrapped round the calendar", () => {
    expect(parseClaudeResetText("Jan 2, 6am (Europe/London)", NOW)).toBe("2027-01-02T06:00:00.000Z");
  });

  it("leaves the reset unset rather than guess", () => {
    // No zone, an unknown zone, an abbreviation that names no IANA zone.
    expect(parseClaudeResetText("Dec 28, 6am", NOW)).toBeUndefined();
    expect(parseClaudeResetText("Dec 28, 6am (Mars/Olympus)", NOW)).toBeUndefined();
    expect(parseClaudeResetText("Dec 28, 6am (PST)", NOW)).toBeUndefined();
    // Another layout, a time with no date, a nonsense date.
    expect(parseClaudeResetText("6am (Europe/London)", NOW)).toBeUndefined();
    expect(parseClaudeResetText("28 Dec 06:00 (Europe/London)", NOW)).toBeUndefined();
    expect(parseClaudeResetText("Decoy 28, 6am (Europe/London)", NOW)).toBeUndefined();
    expect(parseClaudeResetText("Dec. 28, 6am (Europe/London)", NOW)).toBe("2026-12-28T06:00:00.000Z");
    expect(parseClaudeResetText("December 28, 6am (Europe/London)", NOW)).toBe("2026-12-28T06:00:00.000Z");
    expect(parseClaudeResetText("Dec 32, 6am (Europe/London)", NOW)).toBeUndefined();
    expect(parseClaudeResetText("Feb 30, 6am (Europe/London)", NOW)).toBeUndefined();
    expect(parseClaudeResetText("Dec 28, 13pm (Europe/London)", NOW)).toBeUndefined();
    expect(parseClaudeResetText("", NOW)).toBeUndefined();
  });

  it("leaves a reset unset when a clock change skips or repeats that wall time", () => {
    const fall = Date.parse("2026-10-30T12:00:00Z");
    // Spring forward (Mar 8, 2026, 2am-3am does not exist) and fall back (Nov 1, 2026, 1am-2am happens twice).
    expect(parseClaudeResetText("Mar 8, 2:30am (America/New_York)", Date.parse("2026-03-05T12:00:00Z"))).toBeUndefined();
    expect(parseClaudeResetText("Nov 1, 1:30am (America/New_York)", fall)).toBeUndefined();
    expect(parseClaudeResetText("Nov 1, 3:30am (America/New_York)", fall)).toBe("2026-11-01T08:30:00.000Z");
  });

  it("rejects a date nowhere near now", () => {
    expect(parseClaudeResetText("Dec 10, 6am (Europe/London)", NOW)).toBeUndefined();
    expect(parseClaudeResetText("Aug 10, 6am (Europe/London)", NOW)).toBeUndefined();
  });
});

describe("parseClaudeUsageText", () => {
  it("reads the session, the all-models week and a per-model week from the /usage screen", () => {
    const rateLimits = parseClaudeUsageText(CLI_USAGE_TEXT, NOW);
    expect(rateLimits).toEqual({
      limits: [
        { kind: "session", percent: 29, resets_at: "2026-12-21T17:10:00.000Z" },
        { kind: "weekly_all", percent: 90, resets_at: "2026-12-21T20:00:00.000Z" },
        { kind: "weekly_scoped", percent: 2, resets_at: "2026-12-21T20:00:00.000Z", scope: { model: { display_name: "Fable" } } },
      ],
    });
    // Into the windows the Engines page draws, the same code the structured reading goes through.
    expect(windowsFromClaudeUsage(rateLimits!).map((w) => [w.name, w.usedPercent, w.windowDurationMins, w.resetsAtIso])).toEqual([
      ["5h", 29, 300, "2026-12-21T17:10:00.000Z"],
      ["7d", 90, 10_080, "2026-12-21T20:00:00.000Z"],
      ["7d Fable", 2, undefined, "2026-12-21T20:00:00.000Z"],
    ]);
  });

  it("keeps a reading whose reset it cannot place, with no reset", () => {
    const rateLimits = parseClaudeUsageText("Current session: 41% used · resets soon (Europe/London)", NOW);
    expect(rateLimits).toEqual({ limits: [{ kind: "session", percent: 41 }] });
    expect(windowsFromClaudeUsage(rateLimits!)[0]).toMatchObject({ name: "5h", usedPercent: 41, resetsAt: undefined });
  });

  it("yields nothing for text it does not recognise, never a wrong number", () => {
    expect(parseClaudeUsageText("", NOW)).toBeUndefined();
    expect(parseClaudeUsageText("Usage is not available for API accounts.", NOW)).toBeUndefined();
    // A changed layout: percent spelled another way, or the order of words changed.
    expect(parseClaudeUsageText("Session usage: 41%\nWeekly usage: 12%", NOW)).toBeUndefined();
    expect(parseClaudeUsageText("Current session: 41 percent used", NOW)).toBeUndefined();
    expect(parseClaudeUsageText("Current session: used 41%", NOW)).toBeUndefined();
    // A percentage that cannot be one.
    expect(parseClaudeUsageText("Current session: 140% used · resets Dec 21, 5pm (Europe/London)", NOW)).toBeUndefined();
  });

  it("skips a line it cannot read and reads the ones it can", () => {
    const text = ["Current session: soon% used", "Current week (all models): 19% used · day 1 of 7 · resets Dec 28, 6am (Europe/London)"].join("\n");
    expect(parseClaudeUsageText(text, NOW)).toEqual({ limits: [{ kind: "weekly_all", percent: 19, resets_at: "2026-12-28T06:00:00.000Z" }] });
  });
});

describe("usageFromTextOutput", () => {
  const printed = (extra: Record<string, unknown>) => JSON.stringify({ is_error: false, local_command: "usage", num_turns: 0, result: CLI_USAGE_TEXT, ...extra });

  it("reads the local command's result", () => {
    expect(usageFromTextOutput(printed({}), NOW)?.limits).toHaveLength(3);
  });

  it("refuses anything that is not the usage screen", () => {
    expect(usageFromTextOutput(printed({ local_command: undefined }), NOW)).toBeUndefined();
    expect(usageFromTextOutput(printed({ num_turns: 1 }), NOW)).toBeUndefined();
    expect(usageFromTextOutput(printed({ is_error: true }), NOW)).toBeUndefined();
    expect(usageFromTextOutput(printed({ result: 42 }), NOW)).toBeUndefined();
    expect(usageFromTextOutput("not json", NOW)).toBeUndefined();
    expect(usageFromTextOutput("[]", NOW)).toBeUndefined();
  });
});

/** The CLI is a stand-in script (helpers/fake-claude-cli.ts): a shebang cannot run on Windows. */
describe.skipIf(process.platform === "win32")("readClaudeCliUsage, against a stand-in CLI", () => {
  let fake: FakeClaude;
  let profileDir: string;

  beforeAll(() => {
    fake = installFakeClaude();
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-usage-profile-"));
  });
  afterAll(() => {
    removeFakeClaude(fake);
    fs.rmSync(profileDir, { recursive: true, force: true });
  });
  beforeEach(() => {
    clearClaudeCliUsageCache();
    fake.set({});
    fake.reset();
  });

  const read = (extra: Partial<Parameters<typeof readClaudeCliUsage>[0]> = {}) =>
    readClaudeCliUsage({ bin: fake.bin, env: { PATH: process.env.PATH }, ...extra });

  it("asks for get_usage and takes the account's rate_limits as data", async () => {
    fake.set({ control: { get_usage: { subscription_type: "team", rate_limits_available: true, rate_limits: CLI_RATE_LIMITS } } });

    const usage = await read();

    expect(usage).toEqual(CLI_RATE_LIMITS);
    expect(windowsFromClaudeUsage(usage!).map((w) => [w.name, w.usedPercent, w.resetsAtIso])).toEqual([
      ["5h", 29, "2026-12-21T17:10:00+00:00"],
      ["7d", 90, "2026-12-21T20:00:00+00:00"],
      ["7d Fable", 2, "2026-12-21T20:00:00+00:00"],
    ]);
    expect(fake.launches().map((l) => (l.request as { request: { subtype: string } }).request.subtype)).toEqual(["get_usage"]);
  });

  it("is unavailable for a CLI that is not signed in", async () => {
    fake.set({ control: { get_usage: { rate_limits_available: false, rate_limits: null } } });
    expect(await read()).toBeUndefined();
  });

  it("falls back to the /usage text for a release that does not know get_usage", async () => {
    fake.set({ unsupported: ["get_usage"], usageText: CLI_USAGE_TEXT });

    const usage = await read({ nowMs: NOW });

    expect(windowsFromClaudeUsage(usage!).map((w) => [w.name, w.usedPercent, w.resetsAtIso])).toEqual([
      ["5h", 29, "2026-12-21T17:10:00.000Z"],
      ["7d", 90, "2026-12-21T20:00:00.000Z"],
      ["7d Fable", 2, "2026-12-21T20:00:00.000Z"],
    ]);
    const [, text] = fake.launches();
    expect(text!.argv).toEqual(["-p", "/usage", "--output-format", "json", "--no-session-persistence", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}']);
    expect(text!.argv).not.toContain("--bare");
  });

  it("is unavailable when the /usage text is in a format it does not recognise", async () => {
    fake.set({ unsupported: ["get_usage"], usageText: "Usage: 29 of 100 messages this session\nWeekly: 90 of 100" });
    expect(await read({ nowMs: NOW })).toBeUndefined();
  });

  it("is unavailable when /usage turned out to be a model turn, whatever it printed", async () => {
    const turn = JSON.stringify({ is_error: false, num_turns: 1, result: CLI_USAGE_TEXT });
    fake.set({ unsupported: ["get_usage"], usageRaw: turn });
    expect(await read({ nowMs: NOW })).toBeUndefined();
  });

  describe("degrades to unavailable, never throws", () => {
    it("with no binary", async () => {
      expect(await readClaudeCliUsage({ bin: path.join(profileDir, "no-such-claude"), env: { PATH: process.env.PATH } })).toBeUndefined();
    });

    it("when the CLI exits non-zero", async () => {
      fake.set({ behaviour: "exit1" });
      expect(await read()).toBeUndefined();
    });

    it("when the CLI answers get_usage with an error", async () => {
      fake.set({ failing: ["get_usage"], usageText: CLI_USAGE_TEXT });
      expect(await read()).toBeUndefined();
      // An error is not an unsupported request: the text screen is not tried.
      expect(fake.launches().every((l) => l.argv.includes("--input-format"))).toBe(true);
    });

    it("when the CLI prints garbage", async () => {
      fake.set({ behaviour: "garbage" });
      expect(await read()).toBeUndefined();
    });

    it("when the usage text route exits non-zero", async () => {
      fake.set({ unsupported: ["get_usage"] });
      expect(await read()).toBeUndefined();
    });
  });

  it("reads nothing at all when HUNDREDFOLD_CLAUDE_USAGE_API is off", async () => {
    fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } } });
    expect(await read({ env: { PATH: process.env.PATH, HUNDREDFOLD_CLAUDE_USAGE_API: "off" } })).toBeUndefined();
    expect(fake.launches()).toEqual([]);
  });

  describe("named profiles", () => {
    it("runs the CLI under the profile's CLAUDE_CONFIG_DIR and keeps its reading apart from the default's", async () => {
      const profile = claudeProfileFromDir(profileDir);
      fake.set({
        control: { get_usage: { rate_limits: { limits: [{ kind: "session", percent: 12 }] } } },
        controlByConfigDir: { [profile.dir]: { get_usage: { rate_limits: { limits: [{ kind: "session", percent: 71 }] } } } },
      });
      const env = { PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: "the-default-accounts-token" };

      const friend = await readClaudeCliUsage({ bin: fake.bin, profile, env });
      const operator = await readClaudeCliUsage({ bin: fake.bin, env });

      expect(windowsFromClaudeUsage(friend!)[0]!.usedPercent).toBe(71);
      expect(windowsFromClaudeUsage(operator!)[0]!.usedPercent).toBe(12);
      const [friendLaunch, operatorLaunch] = fake.launches();
      expect(friendLaunch).toMatchObject({ configDir: profile.dir, oauthEnv: null });
      expect(operatorLaunch).toMatchObject({ configDir: null, oauthEnv: "the-default-accounts-token" });
    });
  });

  describe("caching", () => {
    it("starts the CLI once for the readings asked for inside the minute, and again after it", async () => {
      fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } } });
      const t0 = 1_000_000;

      const first = await read({ nowMs: t0 });
      const second = await read({ nowMs: t0 + 59_000 });
      expect(second).toEqual(first);
      expect(fake.launches()).toHaveLength(1);

      await read({ nowMs: t0 + 61_000 });
      expect(fake.launches()).toHaveLength(2);
    });

    it("does not start it twice for requests that overlap", async () => {
      fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } } });
      const all = await Promise.all([read(), read(), read()]);
      expect(all.every((usage) => usage !== undefined)).toBe(true);
      expect(fake.launches()).toHaveLength(1);
    });

    it("says when the CLI was asked, however old the reading it hands out", async () => {
      fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } } });
      const t0 = 2_000_000;
      const first = await readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: t0 });
      const later = await readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: t0 + 50_000 });
      expect(first.askedAtMs).toBe(t0);
      expect(later).toEqual(first);
      expect(fake.launches()).toHaveLength(1);
    });

    it("shares the asked-at of a read already out with the requests that join it", async () => {
      fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } } });
      const [a, b] = await Promise.all([
        readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: 7_000_000 }),
        readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: 7_000_900 }),
      ]);
      expect(b.askedAtMs).toBe(a.askedAtMs);
    });

    it("asks again for a deliberate refresh, whatever is kept, so a login made since is seen", async () => {
      fake.set({ control: { get_usage: { rate_limits: null } } });
      expect(await read({ nowMs: 9_000_000 })).toBeUndefined();
      fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } } });
      expect(await read({ nowMs: 9_005_000 })).toBeUndefined();
      expect(await read({ nowMs: 9_006_000, fresh: true })).toEqual(CLI_RATE_LIMITS);
      expect(fake.launches()).toHaveLength(2);
    });

    it("keeps a refresh's reading when an older read that it overtook finishes after it", async () => {
      fake.set({ control: { get_usage: { rate_limits: { limits: [{ kind: "session", percent: 10 }] } } }, answerDelayMs: 1_500 });
      const older = readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: 9_100_000 });
      await vi.waitFor(() => expect(fake.launches()).toHaveLength(1));
      fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } } });
      const refreshed = await readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: 9_101_000, fresh: true });
      expect((await older).askedAtMs).toBe(9_100_000);

      const kept = await readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: 9_102_000 });
      expect(kept).toEqual(refreshed);
      expect(kept.value).toEqual(CLI_RATE_LIMITS);
      expect(fake.launches()).toHaveLength(2);
    });

    it("keeps an overtaken read's reading when the refresh that overtook it failed", async () => {
      fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } }, answerDelayMs: 1_500 });
      const older = readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: 9_200_000 });
      await vi.waitFor(() => expect(fake.launches()).toHaveLength(1));
      fake.set({ behaviour: "exit1" });
      expect((await readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: 9_201_000, fresh: true })).value).toBeUndefined();
      await older;

      const kept = await readClaudeCliUsageAt({ bin: fake.bin, env: { PATH: process.env.PATH }, nowMs: 9_202_000 });
      expect(kept).toEqual({ value: CLI_RATE_LIMITS, askedAtMs: 9_200_000 });
      expect(fake.launches()).toHaveLength(2);
    });

    it("does not retry a failed read on every request, and does after half a minute", async () => {
      fake.set({ behaviour: "exit1" });
      const t0 = 5_000_000;

      expect(await read({ nowMs: t0 })).toBeUndefined();
      expect(await read({ nowMs: t0 + 10_000 })).toBeUndefined();
      expect(fake.launches()).toHaveLength(1);

      fake.set({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } } });
      expect(await read({ nowMs: t0 + 31_000 })).toEqual(CLI_RATE_LIMITS);
    });
  });
});
