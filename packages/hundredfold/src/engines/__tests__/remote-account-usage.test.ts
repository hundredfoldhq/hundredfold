import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLI_RATE_LIMITS, CLI_USAGE_TEXT } from "../../shared/__tests__/helpers/claude-cli-fixtures.js";
import { installFakeClaude, removeFakeClaude } from "../../shared/__tests__/helpers/fake-claude-cli.js";

/**
 * A remote Claude account's reading (FR-072). This instance has no remote
 * host, so the SSH side is a fake: it answers the Claude CLI commands the
 * gateway sends, and one test runs the real command line through `sh` against a
 * stand-in CLI. The gateway reads no token on the host and never has one.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-remote-account-"));
process.env.HUNDREDFOLD_HOME = tmp;
const { readRemoteAccountUsage } = await import("../remote-account-usage.js");
const { clearAccountReadings, lastAccountReading } = await import("../../shared/account-readings.js");
const { claudeResetsAtSeconds } = await import("../../shared/engine-reset-times.js");
const { readEngineHealth, recordEngineUnavailable } = await import("../../shared/engine-health.js");

const ACCOUNT = { key: "claude@ops@studio", label: "ops@studio", location: { kind: "remote" as const, host: "studio" }, profile: null, remote: { destination: "ops@studio", configDir: "/home/ops/.claude-work" }, employees: ["hound"] };
const facts = { home: "/home/ops", stageDir: "/home/ops/.hundredfold-remote", nodeBin: "/usr/bin/node", claudeBin: "/usr/local/bin/claude", hundredfoldVersion: "0.34.0", entryDir: "/x" };

const NOW = Date.parse("2026-12-21T15:57:00Z");

type Ran = { destination: string; command: string; stdin?: string };

/** The script inside a `sh -c '<script>'` command line, as the host's shell reads it. */
function scriptOf(command: string): string {
  const match = /^sh -c '(.*)'$/s.exec(command);
  return match ? match[1]!.replaceAll("'\\''", "'") : command;
}

/** What a host's CLI does, as the gateway's SSH `run` sees it: stdout and an exit code for each command it is sent. */
interface HostCli {
  rateLimits?: unknown;
  /** Answer get_usage as an older release does, and print `usageText` for /usage. */
  unsupported?: boolean;
  usageText?: string;
  /** Exit non-zero from every command. */
  fails?: boolean;
  plan?: string;
}

function controlLine(requestId: string, body: Record<string, unknown>): string {
  return `${JSON.stringify({ type: "system" })}\n${JSON.stringify({ type: "control_response", response: { request_id: requestId, ...body } })}\n`;
}

function host(cli: HostCli = {}) {
  const ran: Ran[] = [];
  const run = vi.fn(async (destination: string, args: string[], opts?: { stdin?: string }) => {
    const command = scriptOf(args.join(" "));
    ran.push({ destination, command, stdin: opts?.stdin });
    if (cli.fails) return { code: 1, stdout: "", stderr: "" };
    if (command.includes("auth status")) return { code: 0, stdout: JSON.stringify({ subscriptionType: cli.plan ?? "max" }), stderr: "" };
    if (opts?.stdin) {
      const request = JSON.parse(opts.stdin) as { request_id: string; request: { subtype: string } };
      if (cli.unsupported) return { code: 0, stdout: controlLine(request.request_id, { subtype: "error", error: "unsupported", error_code: "unsupported_request" }), stderr: "" };
      return { code: 0, stdout: controlLine(request.request_id, { subtype: "success", response: { rate_limits: cli.rateLimits ?? null } }), stderr: "" };
    }
    if (command.includes("/usage")) {
      return { code: 0, stdout: JSON.stringify({ local_command: "usage", num_turns: 0, is_error: false, result: cli.usageText ?? "" }), stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "" };
  });
  return { run, ran };
}

beforeEach(() => {
  clearAccountReadings();
  delete process.env.HUNDREDFOLD_CLAUDE_USAGE_API;
});

describe("the gateway's side of the reading", () => {
  const usage = { limits: [{ kind: "session", percent: 64, resets_at: "2099-01-01T00:00:00Z" }] };

  function deps(cli: HostCli = { rateLimits: usage }, over: Partial<Parameters<typeof readRemoteAccountUsage>[1] & object> = {}) {
    const fake = host(cli);
    return {
      probe: vi.fn(async () => true),
      facts: vi.fn(async () => facts),
      run: fake.run,
      ran: fake.ran,
      now: () => Date.now(),
      ...over,
    };
  }

  it("reads a reachable host through its own Claude CLI under the account's CLAUDE_CONFIG_DIR, and no token is ever read", async () => {
    const d = deps();
    const { snapshot, reachable } = await readRemoteAccountUsage(ACCOUNT, d);
    expect(reachable).toBe(true);
    expect(snapshot).toMatchObject({ status: "live", accountPlan: "max", source: "claude cli usage (over ssh)" });
    expect(snapshot.windows?.[0]?.usedPercent).toBe(64);

    const commands = d.ran.map((call) => call.command);
    expect(commands).toContain(`env -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_BASE_URL CLAUDE_CONFIG_DIR='/home/ops/.claude-work' '/usr/local/bin/claude' auth status`);
    const usageCall = d.ran.find((call) => call.stdin)!;
    expect(usageCall.destination).toBe("ops@studio");
    expect(usageCall.command).toContain(`env -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_BASE_URL CLAUDE_CONFIG_DIR='/home/ops/.claude-work' '/usr/local/bin/claude' '-p' '--input-format' 'stream-json' '--output-format' 'stream-json' '--verbose' '--no-session-persistence' '--strict-mcp-config' '--settings' '{"disableAllHooks":true}'`);
    expect(usageCall.command).not.toContain("--bare");
    expect(JSON.parse(usageCall.stdin!)).toMatchObject({ type: "control_request", request: { subtype: "get_usage" } });
    // Nothing the gateway runs on the host reads, prints or handles a credential.
    for (const command of commands) {
      expect(command).not.toContain(facts.nodeBin);
      expect(command).not.toContain(".credentials.json");
      expect(command).not.toContain("find-generic-password");
    }
    expect(d.ran.every((call) => !call.stdin || !/token|credential/i.test(call.stdin))).toBe(true);
  });

  it("runs the host's CLI in a scratch directory it removes, and ends it on the host after 25 seconds, whatever the ssh client does", async () => {
    const d = deps();
    await readRemoteAccountUsage(ACCOUNT, d);
    const command = d.ran.find((call) => call.stdin)!.command;
    const parts = command.split("; ");
    expect(parts.slice(0, 3)).toEqual(['d=$(mktemp -d) || exit 1', 'cd "$d" || exit 1', 'exec 3<&0']);
    // The request stays on fd 3 for the background CLI, which would otherwise read /dev/null.
    expect(parts[3]).toMatch(/^env .* <&3 3<&- & p=\$!$/);
    expect(parts.slice(4)).toEqual(['exec 3<&-', '(sleep 25', 'kill $p', 'sleep 1', 'kill -9 $p) >/dev/null 2>&1 & w=$!', 'wait $p', 'rc=$?', 'kill $w 2>/dev/null', 'cd /', 'rm -rf "$d"', 'exit $rc']);
  });

  it("starts the CLI as the host's default login with the host's own config dir unset when none is configured", async () => {
    const d = deps();
    await readRemoteAccountUsage({ ...ACCOUNT, remote: { destination: "ops@studio", configDir: undefined } } as never, d);
    const command = d.ran.find((call) => call.stdin)!.command;
    expect(command).toContain("env -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_BASE_URL -u CLAUDE_CONFIG_DIR '/usr/local/bin/claude'");
  });

  it("clears the account's health record when the reading shows headroom, as the board-walk tick reads it", async () => {
    recordEngineUnavailable(ACCOUNT.key, "usage limit", Date.now() / 1000 + 4 * 24 * 3600, new Date(Date.now() - 5 * 60_000));

    await readRemoteAccountUsage(ACCOUNT, deps());

    expect(readEngineHealth()[ACCOUNT.key]).toMatchObject({ state: "ok", clearedAt: expect.any(String) });
  });

  it("leaves the record alone when the reading still shows the limit", async () => {
    recordEngineUnavailable(ACCOUNT.key, "usage limit", Date.now() / 1000 + 4 * 24 * 3600, new Date(Date.now() - 5 * 60_000));
    const spent = { limits: [{ kind: "session", percent: 100, resets_at: "2099-01-01T00:00:00Z" }] };

    await readRemoteAccountUsage(ACCOUNT, deps({ rateLimits: spent }));

    expect(readEngineHealth()[ACCOUNT.key]?.state).toBe("exhausted");
  });

  it("never wakes a host: one probe, no facts, no commands, and the last reading with its age", async () => {
    await readRemoteAccountUsage(ACCOUNT, deps());
    const asleep = deps({ rateLimits: usage }, { probe: vi.fn(async () => false) });
    const { snapshot, reachable } = await readRemoteAccountUsage(ACCOUNT, asleep);
    expect(reachable).toBe(false);
    expect(asleep.probe).toHaveBeenCalledTimes(1);
    expect(asleep.facts).not.toHaveBeenCalled();
    expect(asleep.run).not.toHaveBeenCalled();
    expect(snapshot).toMatchObject({ status: "live", stale: true });
    expect(snapshot.refreshedAt).toBe(lastAccountReading(ACCOUNT.key)!.snapshot.refreshedAt);
  });

  it("a host never read and asleep shows no reading", async () => {
    const { snapshot, reachable } = await readRemoteAccountUsage(ACCOUNT, deps({ rateLimits: usage }, { probe: vi.fn(async () => false) }));
    expect(reachable).toBe(false);
    expect(snapshot.windows ?? []).toEqual([]);
  });

  describe("shows no reading, and never a made-up one, when the host's CLI cannot report", () => {
    const unavailable = (snapshot: { status: string; windows?: unknown[]; unsupportedReason?: string }) => {
      expect(snapshot.status).toBe("static");
      expect(snapshot.windows ?? []).toEqual([]);
      expect(snapshot.unsupportedReason).toContain("Claude CLI did not report usage");
    };

    it("when it is not signed in (no rate limits)", async () => {
      unavailable((await readRemoteAccountUsage(ACCOUNT, deps({ rateLimits: null }))).snapshot);
    });

    it("when its commands fail", async () => {
      unavailable((await readRemoteAccountUsage(ACCOUNT, deps({ fails: true }))).snapshot);
    });

    it("when the host has no Claude CLI", async () => {
      const d = deps({ rateLimits: usage }, { facts: vi.fn(async () => ({ ...facts, claudeBin: undefined })) });
      unavailable((await readRemoteAccountUsage(ACCOUNT, d)).snapshot);
      expect(d.run).not.toHaveBeenCalled();
    });

    it("when it prints a /usage screen in a format it does not know", async () => {
      unavailable((await readRemoteAccountUsage(ACCOUNT, deps({ unsupported: true, usageText: "42 of 100 messages used" }))).snapshot);
    });

    it("when HUNDREDFOLD_CLAUDE_USAGE_API is off, without running the usage command", async () => {
      process.env.HUNDREDFOLD_CLAUDE_USAGE_API = "off";
      const d = deps();
      unavailable((await readRemoteAccountUsage(ACCOUNT, d)).snapshot);
      expect(d.ran.some((call) => call.stdin)).toBe(false);
    });
  });

  it("reads the /usage text of a host whose CLI predates get_usage", async () => {
    const d = deps({ unsupported: true, usageText: CLI_USAGE_TEXT }, { now: () => NOW });
    const { snapshot } = await readRemoteAccountUsage(ACCOUNT, d);
    expect(snapshot.status).toBe("live");
    expect(snapshot.windows?.map((window) => [window.name, window.usedPercent, window.resetsAtIso])).toEqual([
      ["5h", 29, "2026-12-21T17:10:00.000Z"],
      ["7d", 90, "2026-12-21T20:00:00.000Z"],
      ["7d Fable", 2, "2026-12-21T20:00:00.000Z"],
    ]);
    const text = d.ran.find((call) => call.command.includes("/usage"))!;
    expect(text.command).toContain(`env -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN -u ANTHROPIC_BASE_URL CLAUDE_CONFIG_DIR='/home/ops/.claude-work' '/usr/local/bin/claude' '-p' '/usage' '--output-format' 'json' '--no-session-persistence' '--strict-mcp-config' '--settings' '{"disableAllHooks":true}'`);
  });

  it("answers a remote account's backoff reset from its last reading", async () => {
    await readRemoteAccountUsage(ACCOUNT, deps());
    expect(await claudeResetsAtSeconds(Date.now(), { remoteAccount: ACCOUNT.key })).toBe(Date.parse("2099-01-01T00:00:00Z") / 1000);
    expect(await claudeResetsAtSeconds(Date.now(), { remoteAccount: "claude@nobody" })).toBeUndefined();
  });

  describe.skipIf(process.platform === "win32")("the real command line, run through sh against a stand-in CLI", () => {
    /** The host's login shell exports another account's token, an API key and a config dir of its own. */
    const hostEnv = { PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: "other-accounts-token", ANTHROPIC_API_KEY: "key", ANTHROPIC_BASE_URL: "http://elsewhere.test", CLAUDE_CONFIG_DIR: "/the/hosts/own/dir" };

    function ssh(env: NodeJS.ProcessEnv) {
      return (_destination: string, args: string[], opts?: { stdin?: string }) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn("sh", ["-c", args.join(" ")], { env, stdio: ["pipe", "pipe", "pipe"] });
        let stdout = "";
        child.stdout.on("data", (d) => { stdout += String(d); });
        child.on("close", (code) => resolve({ code, stdout, stderr: "" }));
        child.stdin.end(opts?.stdin ?? "");
      });
    }

    async function readThroughSh(account: typeof ACCOUNT, fake: ReturnType<typeof installFakeClaude>) {
      return readRemoteAccountUsage(account, { probe: async () => true, facts: async () => ({ ...facts, claudeBin: fake.bin }), run: ssh(hostEnv), now: () => Date.now() });
    }

    it("starts the CLI under the account's config dir, as no other login, in a scratch directory it removes", async () => {
      const fake = installFakeClaude({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } }, authStatus: { subscriptionType: "max" } });
      const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-remote-config-"));
      try {
        const { snapshot } = await readThroughSh({ ...ACCOUNT, remote: { destination: "ops@studio", configDir } }, fake);

        expect(snapshot.windows?.map((window) => [window.name, window.usedPercent])).toEqual([["5h", 29], ["7d", 90], ["7d Fable", 2]]);
        const launches = fake.launches();
        const usageLaunch = launches.find((launch) => launch.request)!;
        expect(usageLaunch.configDir).toBe(configDir);
        expect(usageLaunch.oauthEnv).toBeNull();
        expect(usageLaunch.anthropicEnv).toEqual([]);
        // The plan is read as that login too.
        expect(launches.filter((launch) => launch.argv[0] === "auth").every((launch) => launch.configDir === configDir && launch.oauthEnv === null)).toBe(true);
        expect(usageLaunch.cwd).not.toBe(process.cwd());
        expect(fs.existsSync(usageLaunch.cwd)).toBe(false);
      } finally {
        removeFakeClaude(fake);
        fs.rmSync(configDir, { recursive: true, force: true });
      }
    });

    it("reads the host's default login, not whichever config dir its shell exports, when none is configured", async () => {
      const fake = installFakeClaude({ control: { get_usage: { rate_limits: CLI_RATE_LIMITS } }, authStatus: { subscriptionType: "max" } });
      try {
        await readThroughSh({ ...ACCOUNT, remote: { destination: "ops@studio", configDir: undefined } } as never, fake);
        const usageLaunch = fake.launches().find((launch) => launch.request)!;
        expect(usageLaunch.configDir).toBeNull();
        expect(usageLaunch.oauthEnv).toBeNull();
      } finally {
        removeFakeClaude(fake);
      }
    });
  });

  describe("a plan with no five-hour limit", () => {
    // A live usage response from an account with no five-hour limit, trimmed to
    // the keys the reader looks at; ids and unrelated fields are left out. It
    // carries no `session` entry in `limits` at all, and a null `five_hour`
    // beside a populated `seven_day`.
    const noFiveHourPayload = {
      five_hour: null,
      seven_day: { utilization: 39.0, resets_at: "2099-01-10T14:00:00.720649+00:00" },
      seven_day_opus: null,
      seven_day_sonnet: null,
      limits: [
        { kind: "weekly_all", group: "weekly", percent: 39, severity: "normal", resets_at: "2099-01-10T14:00:00.720649+00:00", scope: null, is_active: true },
        { kind: "weekly_scoped", group: "weekly", percent: 0, severity: "normal", resets_at: "2099-01-10T14:00:00+00:00", scope: { model: { id: null, display_name: "Fable" }, surface: null }, is_active: false },
      ],
    };

    it("shows no 5h window, and gives the backoff no 5h reset", async () => {
      const { snapshot } = await readRemoteAccountUsage(ACCOUNT, deps({ rateLimits: noFiveHourPayload }));
      expect(snapshot.windows?.map((window) => window.name)).toEqual(["7d", "7d Fable"]);
      expect(await claudeResetsAtSeconds(Date.now(), { remoteAccount: ACCOUNT.key })).toBeUndefined();
    });

    it("still shows a real 0% five-hour window after a reset, and its reset to the backoff", async () => {
      const afterReset = {
        five_hour: { utilization: 0, resets_at: "2099-01-01T05:00:00Z" },
        seven_day: { utilization: 39.0, resets_at: "2099-01-10T14:00:00Z" },
        limits: [
          { kind: "session", group: "session", percent: 0, severity: "normal", resets_at: "2099-01-01T05:00:00Z", scope: null, is_active: true },
          { kind: "weekly_all", group: "weekly", percent: 39, severity: "normal", resets_at: "2099-01-10T14:00:00Z", scope: null, is_active: true },
        ],
      };
      const { snapshot } = await readRemoteAccountUsage(ACCOUNT, deps({ rateLimits: afterReset }));
      expect(snapshot.windows?.map((window) => [window.name, window.usedPercent])).toEqual([["5h", 0], ["7d", 39]]);
      expect(await claudeResetsAtSeconds(Date.now(), { remoteAccount: ACCOUNT.key })).toBe(Date.parse("2099-01-01T05:00:00Z") / 1000);
    });
  });
});

const { cachedRemoteAccountReader, clearRemoteAccountReaderCache } = await import("../remote-account-usage.js");

describe("the cached reader the Engines page uses", () => {
  const live = { name: "claude", available: true, status: "live" as const, source: "t", refreshedAt: new Date().toISOString(), models: [] };

  it("never makes a request wait on a slow host beyond its budget, and serves the reading once it lands", async () => {
    clearRemoteAccountReaderCache();
    let finish!: (r: { snapshot: typeof live; reachable: boolean }) => void;
    const read = vi.fn(() => new Promise<{ snapshot: typeof live; reachable: boolean }>((resolve) => { finish = resolve; }));
    const reader = cachedRemoteAccountReader(read, 20);
    const first = await reader({} as never, ACCOUNT);
    expect(first.snapshot.status).toBe("static");
    // A second request while the first read is still out does not start another.
    await reader({} as never, ACCOUNT);
    expect(read).toHaveBeenCalledTimes(1);
    finish({ snapshot: live, reachable: true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await reader({} as never, ACCOUNT)).snapshot.status).toBe("live");
    expect(read).toHaveBeenCalledTimes(1);
  });
});
