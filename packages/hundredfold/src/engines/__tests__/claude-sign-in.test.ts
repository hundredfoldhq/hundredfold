import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// The shared setup stubs this module for every other suite.
vi.unmock("../claude-sign-in.js");
const spawnPty = vi.hoisted(() => vi.fn(() => { throw new Error("a terminal was opened"); }));
vi.mock("node-pty", () => ({ spawn: spawnPty }));

import { HookRegistry } from "../../gateway/hook-registry.js";
import { isClaudeAuthFailure } from "../../sessions/claude-auth-watch.js";
import { classifyEngineFailureText } from "../../shared/engine-failure.js";
import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { assertClaudeSignedIn, claudeSignedOut } from "../claude-sign-in.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-claude-sign-in-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let made = 0;
/** A stand-in CLI that prints `output` for `auth status` and exits with `code`, as the real one does. */
function fakeClaude(output: string, code: number): string {
  return fakeCli(`[ "$1 $2" = "auth status" ] || exit 9\ncat <<'OUT'\n${output}\nOUT\nexit ${code}`);
}

function fakeCli(script: string): string {
  const bin = path.join(dir, `claude-${++made}`);
  fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return bin;
}

const here = { env: { PATH: process.env.PATH }, cwd: dir };

describe.skipIf(process.platform === "win32")("claudeSignedOut", () => {
  it("is true when the CLI says so, though it also exits non-zero", async () => {
    expect(await claudeSignedOut(fakeClaude('{"loggedIn":false,"authMethod":"none"}', 1), here)).toBe(true);
  });

  it.each([
    ["signed in", '{"loggedIn":true,"authMethod":"api_key_helper"}', 0],
    ["a CLI without the command", "error: unknown command 'auth'", 1],
    ["output of another shape", '{"status":"ok"}', 0],
    ["null", "null", 0],
  ])("is false for %s", async (_name, output, code) => {
    expect(await claudeSignedOut(fakeClaude(output, code), here)).toBe(false);
  });

  it("is false when there is no such binary", async () => {
    expect(await claudeSignedOut(path.join(dir, "absent"), here)).toBe(false);
  });

  it("asks from the launch's folder, whose own settings can hold the sign-in", async () => {
    const bin = fakeCli(`if [ -f .claude/settings.json ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; fi`);
    const project = fs.mkdtempSync(path.join(dir, "project-"));
    fs.mkdirSync(path.join(project, ".claude"));
    fs.writeFileSync(path.join(project, ".claude", "settings.json"), "{}");
    expect(await claudeSignedOut(bin, { ...here, cwd: project })).toBe(false);
    expect(await claudeSignedOut(bin, here)).toBe(true);
  });

  it("asks with the flags that choose the launch's settings, ahead of the command, and with no others", async () => {
    const seen = path.join(dir, "seen");
    const bin = fakeCli(`echo "$@" > '${seen}'; echo '{"loggedIn":true}'`);
    await claudeSignedOut(bin, { ...here, cliFlags: ["--verbose", "--settings", "own.json", "--setting-sources=user", "--add-dir", "x"] });
    expect(fs.readFileSync(seen, "utf8").trim()).toBe("--settings own.json --setting-sources=user auth status");
  });
});

const newEngine = () => new InteractiveClaudeEngine(new PtyLifecycleManager({ maxLivePtys: 4 }), new HookRegistry());

describe.skipIf(process.platform === "win32")("assertClaudeSignedIn", () => {
  const signedOut = '{"loggedIn":false}';

  it("gives a command that signs in the account the turn runs on", async () => {
    const bin = fakeClaude(signedOut, 1);
    await expect(assertClaudeSignedIn(bin, here)).rejects.toThrow(/not signed in\. .*run `claude auth login`/);
    await expect(assertClaudeSignedIn(bin, { ...here, env: { ...here.env, CLAUDE_CONFIG_DIR: "/accounts/second" } }))
      .rejects.toThrow("`CLAUDE_CONFIG_DIR=/accounts/second claude auth login`");
  });

  it("lets a signed-in launch through", async () => {
    await expect(assertClaudeSignedIn(fakeClaude('{"loggedIn":true}', 0), here)).resolves.toBeUndefined();
  });

  it("stops a turn before a terminal is opened for it", async () => {
    const engine = newEngine();
    const turn = (bin: string) => engine.run({ prompt: "hello", cwd: dir, bin, sessionId: `s-${path.basename(bin)}` });

    // A result and not a rejection: the login watch and the retry guards read results.
    const { error } = await turn(fakeClaude(signedOut, 1));
    expect(isClaudeAuthFailure(error)).toBe(true);
    expect(classifyEngineFailureText(error).classes).toContain("auth-terminal");
    expect(spawnPty).not.toHaveBeenCalled();
    // The same turn signed in does get that far, so the refusal is what stopped it.
    await expect(turn(fakeClaude('{"loggedIn":true}', 0))).rejects.toThrow("a terminal was opened");
  });

  it("asks a quick turn about the user's settings alone, the only ones it starts with", async () => {
    spawnPty.mockClear();
    const bin = fakeCli(`case "$*" in "--setting-sources user auth status") echo '{"loggedIn":false}';; *) echo '{"loggedIn":true}';; esac`);
    const turn = (quick: boolean) => newEngine().run({ prompt: "hello", cwd: dir, bin, sessionId: `quick-${quick}`, quick });

    expect(isClaudeAuthFailure((await turn(true)).error)).toBe(true);
    expect(spawnPty).not.toHaveBeenCalled();
    await expect(turn(false)).rejects.toThrow("a terminal was opened");
  });

  it("opens nothing for a turn stopped while the CLI was still answering", async () => {
    spawnPty.mockClear();
    const asked = path.join(dir, "asked");
    const answer = path.join(dir, "answer");
    // Only the sign-in question hangs: the engine also asks for `--version` first, and waits for that.
    const bin = fakeCli(`[ "$1 $2" = "auth status" ] || exit 9\n: > '${asked}'; while [ ! -f '${answer}' ]; do sleep 0.05; done; echo '{"loggedIn":true}'`);
    const engine = newEngine();
    const turn = engine.run({ prompt: "delete everything", cwd: dir, bin, sessionId: "stopped" });
    await vi.waitFor(() => expect(fs.existsSync(asked)).toBe(true), { timeout: 10_000 });
    engine.kill("stopped");
    fs.writeFileSync(answer, "");

    expect((await turn).error).toMatch(/^Interrupted/);
    expect(spawnPty).not.toHaveBeenCalled();
  });
});
