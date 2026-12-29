import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { envName } from "../../shared/codename-env.js";
import { DEFAULT_HEAVY_RULES } from "../heavy-defaults.js";
import { writeHostHealth, writePolicy } from "../host-state.js";
import { applyGrant, isGranted, type ShellCallInput } from "../opencode-grant.js";
import type { HostPolicy } from "../types.js";

const GATEWAY = "0a1b2c3d";
const MINUTE = 60_000;

const policy = (over: Partial<HostPolicy> = {}): HostPolicy => ({
  version: 1, backend: "enforced", grantCpus: null, grantSize: null, sessionCpus: null, sessionsCpus: null,
  containerCpus: null, atOnce: null, waitMinutes: null, runMinutes: null, command: null, wrap: true,
  heavy: [...DEFAULT_HEAVY_RULES], ...over,
});

describe.skipIf(process.platform === "win32")("a shell call of an OpenCode session on a host with work grants", () => {
  let dir: string;
  const CLI = ["/opt/node24/bin/node", "/opt/app/bin/hundredfold.js"];
  const env = { [envName("GRANTS_GATEWAY")]: GATEWAY, [envName("GRANT_CLI")]: JSON.stringify(CLI), PATH: path.dirname(process.execPath) };

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-oc-grant-")); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const ready = (over: Partial<HostPolicy> = {}, state: "ready" | "not-working" = "ready"): void => {
    writePolicy(dir, GATEWAY, policy(over));
    writeHostHealth(dir, { state, reason: null, checkedAt: 0, bootId: null, policy: "" });
  };
  const call = (input: ShellCallInput, more: Record<string, string> = {}): ShellCallInput => {
    applyGrant(input, { ...env, ...more }, dir);
    return input;
  };
  const wrapped = expect.stringMatching(/ grant run --auto --shell 'pnpm test'$/);

  it("is left as it was in a session that was given no gateway", () => {
    ready();
    const input = { command: "pnpm test", timeout: 1000 };
    applyGrant(input, { PATH: env.PATH }, dir);
    expect(input).toEqual({ command: "pnpm test", timeout: 1000 });
  });

  it("runs a heavy command through a grant, with time for the wait and the run", () => {
    ready();
    const input = call({ command: "pnpm test", timeout: 1000 });
    expect(input.command).toEqual(wrapped);
    expect(input.command).toBe(`${CLI.join(" ")} grant run --auto --shell 'pnpm test'`);
    expect(input.timeout).toBe((25 + 60 + 5) * MINUTE);
  });

  it("takes the policy's wait and run, and the longest of the rules a line matches", () => {
    ready({ waitMinutes: 10, runMinutes: 20, heavy: [{ match: "pnpm test", cpus: null, runMinutes: 90 }, { match: "pnpm lint", cpus: null, runMinutes: null }] });
    expect(call({ command: "pnpm lint" }).timeout).toBe((10 + 20 + 5) * MINUTE);
    expect(call({ command: "pnpm lint && pnpm test" }).timeout).toBe((10 + 90 + 5) * MINUTE);
  });

  it.each([
    ["hundredfold grant run --wait 1m --time 2m -- pnpm test", 8 * MINUTE],
    ["hundredfold grant run --wait=30s --time=1h --shell 'pnpm test'", 30_000 + 65 * MINUTE],
    ["cd web && hundredfold grant run --cpus 4 -- cargo build", 90 * MINUTE],
    ["hundredfold grant run --time 1m -- a && hundredfold grant run --time 1m -- b", (25 + 1 + 25 + 1 + 5) * MINUTE],
    ["hundredfold grant run -- pytest $(cat files)", 90 * MINUTE],
  ])("gives a grant typed by hand, %j, its own time", (command, timeout) => {
    ready();
    const input = call({ command, timeout: 1000 });
    expect(input.command).toBe(command);
    expect(input.timeout).toBe(timeout);
  });

  // The reader does not follow these, and each still waits for its grant.
  it.each([
    'out=$(hundredfold grant run -- pnpm test 2>&1); echo "$out" | tail',
    'echo "$(hundredfold grant run -- pnpm test)"',
    "echo `hundredfold grant run -- pnpm test`",
    "(hundredfold grant run -- pnpm test)",
    "{ hundredfold grant run -- pnpm test; }",
    "if hundredfold grant run -- pnpm test; then echo ok; fi",
    "for d in a b; do hundredfold grant run -- pnpm test; done",
    "! hundredfold grant run -- pnpm test",
  ])("gives the grant in %j its time", (command) => {
    ready();
    expect(call({ command, timeout: 1000 })).toEqual({ command, timeout: 90 * MINUTE });
  });

  it.each([
    'echo "$(date) hundredfold grant run"',
    "echo $(date) 'hundredfold grant run'",
    "if true; then grep -r 'hundredfold grant run' .; fi",
  ])("finds no grant in %j", (command) => {
    expect(isGranted(command)).toBe(false);
  });

  it("does not rewrite without the words that start hundredfold here", () => {
    ready();
    for (const words of ["", "not json", "{}", "[1]"]) {
      expect(call({ command: "pnpm test" }, { [envName("GRANT_CLI")]: words }).command, words).toBe("pnpm test");
    }
  });

  it("reads the state folder the session was given, whatever the account's home looks like from in here", () => {
    ready();
    const input: ShellCallInput = { command: "pnpm test" };
    applyGrant(input, { ...env, [envName("GRANTS_STATE_DIR")]: dir });
    expect(input.command).toEqual(wrapped);
  });

  it("gives all of OpenCode's foreground time and no more where the gateway caps the wait", () => {
    ready();
    expect(call({ command: "pnpm test", timeout: 1000 }, { [envName("GRANT_MAX_WAIT_MINUTES")]: "4" }).timeout).toBe(10 * MINUTE);
  });

  it("rewrites a background command and gives it no timeout", () => {
    ready();
    const input = call({ command: "pnpm test", background: true });
    expect(input.command).toEqual(wrapped);
    expect(input.timeout).toBeUndefined();
  });

  it("leaves what is not heavy alone, timeout included", () => {
    ready();
    expect(call({ command: "git status", timeout: 1000 })).toEqual({ command: "git status", timeout: 1000 });
    expect(call({ command: "hundredfold grant list" })).toEqual({ command: "hundredfold grant list" });
  });

  it("does not rewrite with wrapping off, on a host that is not ready, or without a policy", () => {
    expect(call({ command: "pnpm test" })).toEqual({ command: "pnpm test" });
    ready({ wrap: false });
    expect(call({ command: "pnpm test" })).toEqual({ command: "pnpm test" });
    ready({}, "not-working");
    expect(call({ command: "pnpm test" })).toEqual({ command: "pnpm test" });
  });

  it("needs no check of a command host", () => {
    writePolicy(dir, GATEWAY, policy({ backend: "command", command: ["run-it"] }));
    expect(call({ command: "pnpm test" }).command).toEqual(wrapped);
  });

  it("knows a granted line", () => {
    expect(isGranted("/usr/bin/node /opt/app/bin/hundredfold.js grant run --auto --shell 'pnpm test'")).toBe(true);
    expect(isGranted("echo hundredfold grant run")).toBe(false);
    expect(isGranted(undefined)).toBe(false);
  });
});
