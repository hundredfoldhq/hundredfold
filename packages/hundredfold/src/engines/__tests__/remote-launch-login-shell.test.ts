import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The remote launch line, run for real under each shell a host may log in with: what the agent gets as argv and
 * environment has to be what it was given, whichever shell read the line first. No ssh: the line is what sshd would
 * hand `<login shell> -c`. `fish` cases run where `fish` is on PATH.
 */

/** What the stubbed `ssh` answers the facts probe with. */
const hoisted = vi.hoisted(() => ({ facts: "" }));
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: ((command: string, args: readonly string[], options: object) =>
      command === "ssh" ? actual.spawn("printf", ["%s", hoisted.facts], { stdio: "pipe" }) : actual.spawn(command, args as string[], { stdio: "pipe", ...options })) as typeof actual.spawn,
  };
});

const { buildSshSpawnArgs, buildExportsFile, gatherFacts, clearRemoteFactsCache, forgetRemoteFacts, shqAnyShell } = await import("../remote-stage.js");
const { getPackageVersion } = await import("../../shared/version.js");

function which(name: string): string | undefined {
  const found = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).stdout?.trim();
  return found || undefined;
}

const isWindows = process.platform === "win32";
const BASH = isWindows ? undefined : which("bash");
const FISH = isWindows ? undefined : which("fish");
const LOGIN_SHELLS = [
  { name: "sh", bin: "sh", flags: ["-c"] },
  ...(BASH ? [{ name: "bash", bin: BASH, flags: ["--norc", "-c"] }] : []),
  ...(FISH ? [{ name: "fish", bin: FISH, flags: ["--no-config", "-c"] }] : []),
];

const NASTY = [
  "it's", "a\\b", "a\\\\b", "q'\\''q", "say \"hi\"", "$HOME $(id) `id`", "line one\nline two\\\nline three",
  "ends in a backslash\\", "\\'", "'", "", "\\n %s *", "two  spaces; a | b > c & d",
];

describe("shqAnyShell", () => {
  it("leaves fish nothing to read as an escape: a backslash or a quote is only ever inside double quotes", () => {
    for (const value of NASTY) {
      const word = shqAnyShell(value);
      expect(word.slice(1, -1).replace(/'"(?:\\\\|')+"'/g, ""), JSON.stringify(value)).not.toMatch(/[\\']/);
    }
  });

  it.skipIf(isWindows).each(LOGIN_SHELLS)("reads back byte for byte under $name", ({ bin, flags }) => {
    for (const value of NASTY) {
      const out = execFileSync(bin, [...flags, `printf %s ${shqAnyShell(value)}`], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      expect(out, JSON.stringify(value)).toBe(value);
    }
  });
});

/** `word` is one quoted word holding nothing `fish` reads as an escape, so it says the same to every login shell. */
const ONE_WORD = /^'(?:[^\\']|'"(?:\\\\|')+"')*'$/;

describe("the remote launch line, as the login shell reads it", () => {
  it.each([false, true])("is `exec`, a POSIX shell and the whole line as one word (scoped: %s)", (scopedLoginEnv) => {
    const command = buildSshSpawnArgs({
      destination: "unread-box", tunnelPort: 1, gatewayPort: 1, remoteCwd: "/srv/it's a\\dir", sessionId: null, remoteEnv: { MARK: "a\\b" },
      bin: "/usr/bin/agent", args: NASTY, envFile: "/srv/env.sh", pidFile: "/srv/engine.pid", scopedLoginEnv,
    }).at(-1)!;
    expect(command.startsWith("exec sh -c ")).toBe(true);
    expect(command.slice("exec sh -c ".length)).toMatch(ONE_WORD);
  });
});

describe.skipIf(isWindows)("the remote launch under the host's login shell", { timeout: 60_000 }, () => {
  let tmp: string;
  let cwd: string;
  let agent: string;
  /** How a launch has to start on the host last set up: every launch checks it, so no case runs under the other shell. */
  let wrapper: string;

  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "launch-shell-")));
    cwd = path.join(tmp, "it's a\\\\work $dir");
    fs.mkdirSync(cwd);
    agent = path.join(tmp, "agent");
    // Node, not a shell script: a shell would drop the odd names before they could be looked at.
    fs.writeFileSync(agent, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd() }));\n`, { mode: 0o755 });
  });
  afterAll(() => { fs.rmSync(tmp, { recursive: true, force: true }); clearRemoteFactsCache(); });

  async function hostWith(bash: string | undefined): Promise<void> {
    clearRemoteFactsCache();
    wrapper = bash ? `exec '${bash}' --norc -p -c ` : "exec sh -c ";
    hoisted.facts = [`home=${tmp}`, `node=${process.execPath}`, `hundredfoldversion=${getPackageVersion()}`, `entrydir=${tmp}`, ...(bash ? [`bash=${bash}`] : [])].join("\n");
    await gatherFacts("box");
  }

  interface Seen { argv: string[]; env: Record<string, string>; cwd: string }

  function launch(shell: (typeof LOGIN_SHELLS)[number], scoped: boolean): Seen {
    const envFile = path.join(tmp, "session's\\env.sh");
    fs.writeFileSync(envFile, buildExportsFile(Object.fromEntries(NASTY.map((value, i) => [`FROM_FILE_${i}`, value]))));
    const pidFile = path.join(tmp, "engine.pid");
    fs.rmSync(pidFile, { force: true });
    const command = buildSshSpawnArgs({
      destination: "box", tunnelPort: 1, gatewayPort: 1, remoteCwd: cwd, sessionId: null, bin: agent, args: NASTY, envFile, pidFile,
      remoteEnv: Object.fromEntries(NASTY.map((value, i) => [`INLINE_${i}`, value])),
      unsetRemoteEnv: ["CLAUDECODE"], pathPrepend: ["/opt/it's\\bin"], allocateTty: false, scopedLoginEnv: scoped,
    }).at(-1)!;
    expect(command.slice(0, wrapper.length), shell.name).toBe(wrapper);
    // `fish` sets USER from the password file, and bash rewrites a function in its own form: both given as the shells write them.
    const login = { PATH: process.env.PATH ?? "", HOME: tmp, USER: os.userInfo().username, LANG: "C", CLAUDECODE: "1", "A.B": "dotted", "BASH_FUNC_fn%%": "() {  :\n}" };
    const res = spawnSync(shell.bin, [...shell.flags, command], { encoding: "utf8", env: login, cwd: tmp, stdio: ["ignore", "pipe", "pipe"] });
    expect(res.status, `${shell.name}: ${res.stderr}`).toBe(0);
    expect(fs.readFileSync(pidFile, "utf8"), shell.name).toMatch(/^\d+\n.+\n$/);
    return JSON.parse(res.stdout) as Seen;
  }

  /** The variables a shell keeps about itself, which differ by shell and are nobody's setting. */
  function settings({ env }: Seen): Record<string, string> {
    const { SHLVL: _level, OLDPWD: _old, _: _last, ...rest } = env;
    return rest;
  }

  const cases = [
    ...(BASH ? [{ host: "with bash", bash: BASH, scoped: false }, { host: "with bash", bash: BASH, scoped: true }] : []),
    { host: "without bash", bash: undefined, scoped: false }, { host: "without bash", bash: undefined, scoped: true },
  ];

  it("still hands the line to the host's bash after its facts are forgotten, as a staged session may", async () => {
    await hostWith("/opt/bin/bash");
    forgetRemoteFacts("box");
    const command = buildSshSpawnArgs({ destination: "box", tunnelPort: 1, gatewayPort: 1, remoteCwd: cwd, sessionId: null, remoteEnv: {}, bin: agent, args: [] }).at(-1)!;
    expect(command.slice(0, wrapper.length)).toBe(wrapper);
  });

  it.each(cases)("gives the agent exactly its argv and variables on a host $host (scoped: $scoped)", async ({ bash, scoped }) => {
    await hostWith(bash);
    for (const shell of LOGIN_SHELLS) {
      const seen = launch(shell, scoped);
      expect(seen.argv, shell.name).toEqual(NASTY);
      expect(seen.cwd, shell.name).toBe(cwd);
      for (const [i, value] of NASTY.entries()) {
        expect(seen.env[`INLINE_${i}`], `${shell.name} inline ${i}`).toBe(value);
        expect(seen.env[`FROM_FILE_${i}`], `${shell.name} file ${i}`).toBe(value);
      }
      expect(seen.env.PATH, shell.name).toBe(`/opt/it's\\bin:${process.env.PATH}`);
      expect(seen.env.CLAUDECODE, shell.name).toBeUndefined();
    }
  });

  // `sh` as the login shell drops the odd names itself before the line is read, so it is not part of this comparison.
  it.skipIf(!BASH)("gives the agent the same environment under every login shell, odd names included, as under bash", async () => {
    await hostWith(BASH);
    const [bash, ...others] = LOGIN_SHELLS.filter((shell) => shell.name !== "sh");
    const expected = settings(launch(bash!, false));
    expect(expected["A.B"]).toBe("dotted");
    expect(expected["BASH_FUNC_fn%%"]).toBeDefined();
    for (const shell of others) expect(settings(launch(shell, false)), shell.name).toEqual(expected);
  });
});
