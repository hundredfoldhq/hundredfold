import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HundredfoldConfig } from "../types.js";

// The Limits body end to end, with every engine's CLI a path in this suite's own directory: what this machine has installed plays no part.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-dashboard-limits-"));
process.env.HUNDREDFOLD_HOME = home;
const cli = (name: string) => path.join(home, "bin", name);
const config = {
  engines: {
    default: "claude",
    ...Object.fromEntries(["claude", "codex", "antigravity", "grok", "pi", "hermes", "opencode", "musecode"].map((name) => [name, { bin: cli(name) }])),
  },
} as unknown as HundredfoldConfig;

beforeAll(() => {
  vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(home, "claude"));
  vi.stubEnv("CODEX_HOME", path.join(home, "codex"));
  vi.stubEnv("XDG_DATA_HOME", path.join(home, "data"));
  vi.stubEnv("HUNDREDFOLD_CLAUDE_USAGE_API", "off");
});
afterAll(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("the dashboard's Limits", () => {
  it("answers for one engine asked by name with its login, installed or not", async () => {
    const { collectEngineLimits } = await import("../engine-limits.js");
    const limits = await collectEngineLimits(config, { engine: "grok" });
    expect(limits.logins?.map((login) => login.key)).toEqual(["grok"]);
  });

  it("shows an engine installed while the gateway runs as installed on the gateway, not as a remote host's", async () => {
    const { collectDashboardEngineLimits } = await import("../engine-limits.js");
    expect(Object.keys((await collectDashboardEngineLimits(config, [])).engines)).toEqual([]);

    fs.mkdirSync(path.dirname(cli("codex")), { recursive: true });
    fs.writeFileSync(cli("codex"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    fs.mkdirSync(path.join(home, "codex"), { recursive: true });
    fs.writeFileSync(path.join(home, "codex", "auth.json"), JSON.stringify({ auth_mode: "apikey" }));

    const { engines, logins } = await collectDashboardEngineLimits(config, []);
    expect(engines.codex).toMatchObject({ available: true });
    expect(engines.codex!.unsupportedReason ?? "").not.toMatch(/remote host/);
    expect(logins?.map((login) => login.engine)).toEqual(["codex"]);
  });
});
