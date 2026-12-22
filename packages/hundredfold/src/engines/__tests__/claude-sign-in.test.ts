import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// The shared setup stubs this module for every other suite.
vi.unmock("../claude-sign-in.js");
const spawnPty = vi.hoisted(() => vi.fn(() => { throw new Error("a terminal was opened"); }));
vi.mock("node-pty", () => ({ spawn: spawnPty }));

import { HookRegistry } from "../../gateway/hook-registry.js";
import { InteractiveClaudeEngine } from "../claude-interactive.js";
import { PtyLifecycleManager } from "../pty-lifecycle.js";
import { assertClaudeSignedIn, claudeSignedOut } from "../claude-sign-in.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-claude-sign-in-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

let made = 0;
/** A stand-in CLI that prints `output` for `auth status` and exits with `code`, as the real one does. */
function fakeClaude(output: string, code: number): string {
  const bin = path.join(dir, `claude-${++made}`);
  fs.writeFileSync(bin, `#!/bin/sh\n[ "$1 $2" = "auth status" ] || exit 9\ncat <<'OUT'\n${output}\nOUT\nexit ${code}\n`, { mode: 0o755 });
  return bin;
}

describe.skipIf(process.platform === "win32")("claudeSignedOut", () => {
  it("is true when the CLI says so, though it also exits non-zero", async () => {
    expect(await claudeSignedOut(fakeClaude('{"loggedIn":false,"authMethod":"none"}', 1))).toBe(true);
  });

  it.each([
    ["signed in", '{"loggedIn":true,"authMethod":"api_key_helper"}', 0],
    ["a CLI without the command", "error: unknown command 'auth'", 1],
    ["output of another shape", '{"status":"ok"}', 0],
    ["null", "null", 0],
  ])("is false for %s", async (_name, output, code) => {
    expect(await claudeSignedOut(fakeClaude(output, code))).toBe(false);
  });

  it("is false when there is no such binary", async () => {
    expect(await claudeSignedOut(path.join(dir, "absent"))).toBe(false);
  });
});

describe.skipIf(process.platform === "win32")("assertClaudeSignedIn", () => {
  const signedOut = '{"loggedIn":false}';

  it("says what to run, and names the account when it is not the default one", async () => {
    const bin = fakeClaude(signedOut, 1);
    await expect(assertClaudeSignedIn(bin, { PATH: process.env.PATH })).rejects.toThrow(/not signed in\. .*claude auth login/);
    await expect(assertClaudeSignedIn(bin, { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: "/accounts/second" })).rejects.toThrow("/accounts/second");
  });

  it("lets a signed-in launch through", async () => {
    await expect(assertClaudeSignedIn(fakeClaude('{"loggedIn":true}', 0), { PATH: process.env.PATH })).resolves.toBeUndefined();
  });

  it("stops a turn before a terminal is opened for it", async () => {
    const engine = new InteractiveClaudeEngine(new PtyLifecycleManager({ maxLivePtys: 4 }), new HookRegistry());
    const turn = (bin: string) => engine.run({ prompt: "hello", cwd: dir, bin, sessionId: `s-${path.basename(bin)}` });
    const message = async (bin: string) => turn(bin).then((result) => String(result.error), (err: Error) => err.message);

    expect(await message(fakeClaude(signedOut, 1))).toContain("not signed in");
    expect(spawnPty).not.toHaveBeenCalled();
    // The same turn signed in does get that far, so the refusal is what stopped it.
    expect(await message(fakeClaude('{"loggedIn":true}', 0))).toContain("a terminal was opened");
  });
});
