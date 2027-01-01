import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A fork is a full copy only if it runs under the source session's auto-compact window: under Claude Code's own
 *  default a long transcript is compacted on the fork's first turn, and the duplicate comes back summarized. */

const launched = vi.hoisted(() => ({ headless: [] as NodeJS.ProcessEnv[], pty: [] as NodeJS.ProcessEnv[], onPty: () => {} }));

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync: (_bin: string, _args: string[], opts: { env: NodeJS.ProcessEnv }) => {
    launched.headless.push(opts.env);
    return JSON.stringify({ session_id: "forked-headless" });
  },
}));

vi.mock("node-pty", () => ({
  spawn: (_bin: string, _args: string[], opts: { env: NodeJS.ProcessEnv }) => {
    launched.pty.push(opts.env);
    launched.onPty();
    return { kill: () => {} };
  },
}));

vi.mock("../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("../../shared/resolve-bin.js", () => ({
  resolveBin: (name: string) => name,
}));

import { claudeProjectDir, forkClaudeSession } from "../fork.js";
import { envNamesFor } from "../../shared/codename-env.js";
import type { InteractiveClaudeEngine } from "../../engines/claude-interactive.js";

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-fork-env-"));
  launched.headless.length = 0;
  launched.pty.length = 0;
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

type Mode = "headless" | "interactive";

/** Fork under a named profile rooted in a temp dir, and return the environment `claude` was launched with. */
async function forkEnv(mode: Mode, gatewayEnv: NodeJS.ProcessEnv, scopedSession = false): Promise<NodeJS.ProcessEnv> {
  const claudeProfile = { dir: home, key: "test" };
  const cwd = path.join(home, "work");
  // The interactive fork learns the new session id from the transcript claude writes.
  launched.onPty = () => {
    const projectDir = claudeProjectDir(cwd, claudeProfile);
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, "forked-interactive.jsonl"), "{}\n");
  };
  const interactive = mode === "interactive"
    ? { sourceHundredfoldSessionId: "source", engine: { kill: () => {} } as unknown as InteractiveClaudeEngine }
    : undefined;
  await forkClaudeSession({ engineSessionId: "source-engine-session", cwd, claudeProfile, scopedSession, interactive }, gatewayEnv);
  expect(launched[mode === "headless" ? "headless" : "pty"]).toHaveLength(1);
  return launched[mode === "headless" ? "headless" : "pty"][0]!;
}

describe.each<Mode>(["headless", "interactive"])("%s claude fork auto-compact window", (mode) => {
  it("asks for the 1M ceiling when the gateway has no window of its own", async () => {
    const env = await forkEnv(mode, { PATH: "/usr/bin" });
    expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("1000000");
  });

  it("keeps the gateway's own window", async () => {
    const env = await forkEnv(mode, { PATH: "/usr/bin", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000" });
    expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("300000");
  });

  it("sets it for a department-scoped session, whose allow-list drops the gateway's CLAUDE_CODE_* switches", async () => {
    const env = await forkEnv(mode, { PATH: "/usr/bin", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "300000", SOME_SECRET: "x" }, true);
    expect(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW).toBe("300000");
    expect(env.SOME_SECRET).toBeUndefined();
  });
});

/** The duplicate is nobody's session yet: a gateway started from a session's shell must not lend it that session's identity. */
describe.each<Mode>(["headless", "interactive"])("%s claude fork identity", (mode) => {
  const inherited = envNamesFor(["SESSION_ID", "SESSION_CAPABILITY", "EMPLOYEE"]);

  it.each([false, true])("inherits no session's id, capability or employee from the gateway (scoped: %s)", async (scoped) => {
    const env = await forkEnv(mode, { PATH: "/usr/bin", ...Object.fromEntries(inherited.map((name) => [name, "outer"])) }, scoped);
    for (const name of inherited) expect(env).not.toHaveProperty(name);
    expect(env.PATH).toBe("/usr/bin");
  });
});
