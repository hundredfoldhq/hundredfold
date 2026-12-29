import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { envName } from "../../shared/codename-env.js";
import { DEFAULT_HEAVY_RULES } from "../heavy-defaults.js";
import { writeHostHealth, writePolicy } from "../host-state.js";
import { applyGrant, isGranted, type ShellCallInput } from "../opencode-grant.js";
import { remoteSessionPrelude, setSessionGrantsReader } from "../session-launch.js";
import type { HostPolicy } from "../types.js";

const GATEWAY = "0a1b2c3d";
const MINUTE = 60_000;

/** What every agent's rules start with on 1.x. */
const BUILT_IN = [
  { permission: "doom_loop", pattern: "*", action: "ask" }, { permission: "external_directory", pattern: "*", action: "ask" },
  { permission: "external_directory", pattern: "/tmp/opencode/*", action: "allow" },
];

const policy = (over: Partial<HostPolicy> = {}): HostPolicy => ({
  version: 1, backend: "enforced", grantCpus: null, grantSize: null, sessionCpus: null, sessionsCpus: null,
  containerCpus: null, atOnce: null, waitMinutes: null, runMinutes: null, command: null, wrap: true,
  heavy: [...DEFAULT_HEAVY_RULES], ...over,
});

describe.skipIf(process.platform === "win32")("a shell call of an OpenCode session on a host with work grants", () => {
  let dir: string;
  // Both are there, as the words a session is given are.
  const install = fs.mkdtempSync(path.join(os.tmpdir(), "hf-oc-cli-"));
  const CLI = [process.execPath, path.join(install, "hundredfold.js")];
  fs.writeFileSync(CLI[1]!, "");
  afterAll(() => { fs.rmSync(install, { recursive: true, force: true }); });
  const env = { [envName("GRANTS_GATEWAY")]: GATEWAY, [envName("GRANT_CLI")]: JSON.stringify(CLI), PATH: path.dirname(process.execPath) };

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-oc-grant-")); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  const ready = (over: Partial<HostPolicy> = {}, state: "ready" | "not-working" = "ready"): void => {
    writePolicy(dir, GATEWAY, policy(over));
    writeHostHealth(dir, { state, reason: null, checkedAt: 0, bootId: null, policy: "" });
  };
  const noRules = async () => [];
  const call = async (input: ShellCallInput, more: Record<string, string> = {}, rules: () => Promise<unknown> = noRules): Promise<ShellCallInput> => {
    await applyGrant(input, rules, { ...env, ...more }, dir);
    return input;
  };
  const wrapped = expect.stringMatching(/ grant run --auto --shell 'pnpm test'$/);

  it("is left as it was in a session that was given no gateway", async () => {
    ready();
    const input = { command: "pnpm test", timeout: 1000 };
    await applyGrant(input, noRules, { PATH: env.PATH }, dir);
    expect(input).toEqual({ command: "pnpm test", timeout: 1000 });
  });

  it("runs a heavy command through a grant, with time for the wait and the run", async () => {
    ready();
    const input = await call({ command: "pnpm test", timeout: 1000 });
    expect(input.command).toEqual(wrapped);
    expect(input.command).toBe(`${CLI.join(" ")} grant run --auto --shell 'pnpm test'`);
    expect(input.timeout).toBe((25 + 60 + 5) * MINUTE);
  });

  it("takes the policy's wait and run, and the longest of the rules a line matches", async () => {
    ready({ waitMinutes: 10, runMinutes: 20, heavy: [{ match: "pnpm test", cpus: null, runMinutes: 90 }, { match: "pnpm lint", cpus: null, runMinutes: null }] });
    expect((await call({ command: "pnpm lint" })).timeout).toBe((10 + 20 + 5) * MINUTE);
    expect((await call({ command: "pnpm lint && pnpm test" })).timeout).toBe((10 + 90 + 5) * MINUTE);
  });

  it.each([
    ["hundredfold grant run --wait 1m --time 2m -- pnpm test", 8 * MINUTE],
    ["hundredfold grant run --wait=30s --time=1h --shell 'pnpm test'", 30_000 + 65 * MINUTE],
    ["cd web && hundredfold grant run --cpus 4 -- cargo build", 90 * MINUTE],
    ["hundredfold grant run --time 1m -- a && hundredfold grant run --time 1m -- b", (25 + 1 + 25 + 1 + 5) * MINUTE],
    ["hundredfold grant run -- pytest $(cat files)", 90 * MINUTE],
    ["out=$(hundredfold grant run \\\n  --time 3h -- make b)", (25 + 180 + 5) * MINUTE],
    ["# build in \\\nhundredfold grant run --time 3h -- make $(cat t)", (25 + 180 + 5) * MINUTE],
    ["echo a\\\\\nhundredfold grant run --time 3h -- make $(cat t)", (25 + 180 + 5) * MINUTE],
    ["hundredfold grant run \\\n  --time 3h -- make b &\nwait", (25 + 180 + 5) * MINUTE],
  ])("gives a grant typed by hand, %j, its own time", async (command, timeout) => {
    ready();
    const input = await call({ command, timeout: 1000 });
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
    "cat > n.md <<'EOF'\nit's done\nEOF\nhundredfold grant run -- pnpm test",
    "# it's slow\nif true; then\nhundredfold grant run -- pnpm test\nfi",
    "if true; then hundredfold grant run --shell 'pnpm test\ntail log'; fi",
  ])("gives the grant in %j its time", async (command) => {
    ready();
    expect(await call({ command, timeout: 1000 })).toEqual({ command, timeout: 90 * MINUTE });
  });

  it.each([
    'echo "$(date) hundredfold grant run"',
    "echo $(date) 'hundredfold grant run'",
    "if true; then grep -r 'hundredfold grant run' .; fi",
  ])("finds no grant in %j", (command) => {
    expect(isGranted(command)).toBe(false);
  });

  it("does not rewrite without the words that start hundredfold here", async () => {
    ready();
    const gone = JSON.stringify(["/nowhere/node", CLI[1]]);
    for (const words of ["", "not json", "{}", "[1]", gone, JSON.stringify([CLI[0], "/nowhere/hundredfold.js"])]) {
      expect((await call({ command: "pnpm test" }, { [envName("GRANT_CLI")]: words })).command, words).toBe("pnpm test");
    }
  });

  it("reads the state folder the session was given, whatever the account's home looks like from in here", async () => {
    ready();
    const input: ShellCallInput = { command: "pnpm test" };
    await applyGrant(input, noRules, { ...env, [envName("GRANTS_STATE_DIR")]: dir });
    expect(input.command).toEqual(wrapped);
  });

  it("gives all of OpenCode's foreground time and no more where the gateway caps the wait", async () => {
    ready();
    expect((await call({ command: "pnpm test", timeout: 1000 }, { [envName("GRANT_MAX_WAIT_MINUTES")]: "4" })).timeout).toBe(10 * MINUTE);
  });

  it("rewrites a background command and gives it no timeout", async () => {
    ready();
    const input = await call({ command: "pnpm test", background: true });
    expect(input.command).toEqual(wrapped);
    expect(input.timeout).toBeUndefined();
  });

  it("leaves what is not heavy alone, timeout included", async () => {
    ready();
    expect(await call({ command: "git status", timeout: 1000 })).toEqual({ command: "git status", timeout: 1000 });
    expect(await call({ command: "hundredfold grant list" })).toEqual({ command: "hundredfold grant list" });
  });

  it("does not rewrite with wrapping off, on a host that is not ready, or without a policy", async () => {
    expect(await call({ command: "pnpm test" })).toEqual({ command: "pnpm test" });
    ready({ wrap: false });
    expect(await call({ command: "pnpm test" })).toEqual({ command: "pnpm test" });
    ready({}, "not-working");
    expect(await call({ command: "pnpm test" })).toEqual({ command: "pnpm test" });
  });

  it("rewrites in a remote session that was started before its host was ready", async () => {
    // What the gateway says of a host that has answered, and cannot run grants yet. `command`: this machine is asked for no unit.
    setSessionGrantsReader(() => ({ gateway: GATEWAY, backend: "command", wrap: null, cli: CLI }));
    const start = `${remoteSessionPrelude("agent@build-box", "s1")}exec "$0" -p 'JSON.stringify(process.env)'`;
    setSessionGrantsReader(null);
    const session = JSON.parse(execFileSync("/bin/sh", ["-c", start, process.execPath], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "inherit"] })) as Record<string, string>;
    const command = async () => {
      const input: ShellCallInput = { command: "pnpm test" };
      await applyGrant(input, noRules, session, dir);
      return input.command;
    };
    ready({}, "not-working");
    expect(await command()).toBe("pnpm test");
    ready();
    expect(await command()).toBe(`${CLI.join(" ")} grant run --auto --shell 'pnpm test'`);
  });

  it("needs no check of a command host", async () => {
    writePolicy(dir, GATEWAY, policy({ backend: "command", command: ["run-it"] }));
    expect((await call({ command: "pnpm test" })).command).toEqual(wrapped);
  });

  it.each([
    ["a 1.x deny on bash", [{ permission: "bash", pattern: "git push *", action: "deny" }]],
    ["a 1.x ask on every tool", [{ permission: "*", pattern: "*", action: "ask" }]],
    ["a 2.x deny on the shell", [{ action: "shell", resource: "git push *", effect: "deny" }]],
    ["a 2.x ask on a tool pattern", [{ action: "*", resource: "rm *", effect: "allow" }, { action: "sh*", resource: "rm *", effect: "ask" }]],
    ["a 1.x deny on files outside the project", [...BUILT_IN, { permission: "external_directory", pattern: "*", action: "deny" }]],
    ["a 1.x ask on them, written as the built-in one", [...BUILT_IN, { permission: "external_directory", pattern: "*", action: "ask" }]],
    ["the same beside an ask on repeated calls", [...BUILT_IN, ...BUILT_IN]],
    ["a 1.x ask on some of them", [...BUILT_IN, { permission: "external_directory", pattern: "/etc/*", action: "ask" }]],
    ["an ask on them where the built-in one is not known", [BUILT_IN[1]]],
    ["a 2.x ask on them", [{ action: "external_directory", resource: "*", effect: "ask" }]],
    ["a rule it cannot read", [{ resource: "*" }]],
    ["no list of rules", undefined],
  ])("leaves a heavy line as typed with %s, and times a grant typed by hand all the same", async (_what, rules) => {
    ready();
    expect(await call({ command: "pnpm test", timeout: 1000 }, {}, async () => rules)).toEqual({ command: "pnpm test", timeout: 1000 });
    expect((await call({ command: "hundredfold grant run -- pnpm test" }, {}, async () => rules)).timeout).toBe(90 * MINUTE);
  });

  it("leaves a heavy line as typed when the rules cannot be asked for, and wraps under rules that restrict other tools", async () => {
    ready();
    expect((await call({ command: "pnpm test" }, {}, async () => { throw new Error("no server"); })).command).toBe("pnpm test");
    const elsewhere = [
      { action: "*", resource: "*", effect: "allow" }, { action: "read", resource: "*.txt", effect: "ask" },
      ...BUILT_IN, { permission: "read", pattern: "*.env", action: "ask" },
      { permission: "*", pattern: "*", action: "allow" }, { permission: "question", pattern: "*", action: "deny" },
    ];
    expect((await call({ command: "pnpm test" }, {}, async () => elsewhere)).command).toEqual(wrapped);
  });

  it("knows a granted line", () => {
    expect(isGranted("/usr/bin/node /opt/app/bin/hundredfold.js grant run --auto --shell 'pnpm test'")).toBe(true);
    expect(isGranted("echo hundredfold grant run")).toBe(false);
    expect(isGranted(undefined)).toBe(false);
  });
});
