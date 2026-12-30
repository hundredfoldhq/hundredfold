import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readLaunch } from "../../engines/__tests__/helpers/read-launch.js";
import { buildSshSpawnArgs, type SshSpawnOpts } from "../../engines/remote-stage.js";
import { sessionIdentityEnv } from "../../sessions/identity-env.js";
import { envName } from "../../shared/codename-env.js";
import { formatProcessRef, processStartTime } from "../process-identity.js";
import { remoteSessionPrelude, serverWaitCap, sessionLaunch, setSessionGrantsReader, startsInScope } from "../session-launch.js";

const GRANTS = { gateway: "0a1b2c3d", backend: "enforced", wrap: null } as const;
const args = ["--model", "a model", "it's"];

const remote: SshSpawnOpts = {
  destination: "agent@build-box",
  tunnelPort: 40000,
  gatewayPort: 7000,
  remoteCwd: "/srv/work",
  sessionId: "1f2e3d4c-0000",
  remoteEnv: { MARK: "x" },
  bin: "/usr/bin/claude",
  args,
};

afterEach(() => {
  setSessionGrantsReader(null);
  vi.restoreAllMocks();
});

describe("whether a start gets a scope that a stop then ends", () => {
  it.each([
    ["the host limits its sessions", { ...GRANTS, limited: true }, true],
    ["the host has not answered yet", GRANTS, true],
    ["the host has no session limit", { ...GRANTS, limited: false }, false],
    ["the host only runs a command", { ...GRANTS, backend: "command" as const, limited: true }, false],
    ["work grants are off", null, false],
  ])("%s", (_when, grants, expected) => {
    setSessionGrantsReader(() => grants);
    expect(startsInScope("agent@build-box")).toBe(expected);
    expect(startsInScope()).toBe(expected && process.platform !== "win32");
  });
});

describe("an engine start while work grants are off", () => {
  it("is the command and environment it was", () => {
    const env = { PATH: "/usr/bin" };
    const launch = sessionLaunch("/bin/sh", args, "s1", env);
    expect(launch).toEqual({ bin: "/bin/sh", args });
    expect(launch.args).toBe(args);
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  it("is the remote command it was", () => {
    expect(remoteSessionPrelude("agent@build-box", "s1")).toBe("");
    const off = buildSshSpawnArgs(remote);
    expect(readLaunch(off.at(-1)!)).toBe(`cd '/srv/work' && exec env MARK='x' '/usr/bin/claude' '--model' 'a model' 'it'\\''s'`);
  });
});

describe("an engine start on a host with a backend", () => {
  // A start that is run here is given the `command` backend: it asks this machine for no unit, whatever is set up on it.
  const on = (host: string, backend: "enforced" | "command" = "command"): void =>
    setSessionGrantsReader((asked) => (asked === host ? { ...GRANTS, backend } : null));

  it.skipIf(process.platform === "win32")("goes through a shell that becomes the engine, with the same arguments", () => {
    on("local");
    const launch = sessionLaunch("/usr/bin/printf", ["%s|", ...args], "1f2e3d4c-0000");
    expect(launch.bin).toMatch(/\/(bash|sh)$/);
    expect(launch.args.slice(launch.args.indexOf("-c") + 2)).toEqual(["sh", "/usr/bin/printf", "%s|", ...args]);
    const out = execFileSync(launch.bin, launch.args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    expect(out).toBe("--model|a model|it's|");
  });

  it.skipIf(process.platform === "win32")("names the engine as the host reads it", async () => {
    setSessionGrantsReader(() => ({ ...GRANTS, backend: "command" }));
    const launch = sessionLaunch("/bin/sh", ["-c", `echo "$${envName("ENGINE_PID")}"; read -r _`], "1f2e3d4c-0000");
    const child = spawn(launch.bin, launch.args, { stdio: ["pipe", "pipe", "ignore"] });
    const [said] = (await once(child.stdout, "data")) as [Buffer];
    const expected = formatProcessRef({ pid: child.pid!, start: processStartTime(child.pid!)! });
    child.stdin.end("\n");
    await once(child, "close");
    expect(said.toString().trim()).toBe(expected);
  });

  it.skipIf(!fs.existsSync("/bin/bash"))("keeps environment names that are not shell names, and reads no start-up file", () => {
    on("local");
    const launch = sessionLaunch("/usr/bin/env", [], "1f2e3d4c-0000");
    const env = { PATH: "/usr/bin:/bin", "a.b": "1", "BASH_FUNC_x%%": "() { :; }", BASH_ENV: "/nowhere/startup" };
    const out = execFileSync(launch.bin, launch.args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "inherit"] });
    expect(out.split("\n")).toEqual(expect.arrayContaining(["a.b=1", "BASH_FUNC_x%%=() { :; }"]));
  });

  // Bash reads `~/.bashrc` for one command too when it is the first shell and its input is a socket, as Node's pipes are.
  it.skipIf(!fs.existsSync("/bin/bash"))("does not run the user's .bashrc", async () => {
    on("local");
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "hf-bashrc-"));
    fs.writeFileSync(path.join(home, ".bashrc"), "echo printed\nexport LEAKED=1\n");
    const launch = sessionLaunch("/usr/bin/env", [], "1f2e3d4c-0000");
    const child = spawn(launch.bin, launch.args, { env: { PATH: "/usr/bin:/bin", HOME: home, SSH_CLIENT: "::1 1 22" }, stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    child.stdin.end();
    await once(child, "close");
    fs.rmSync(home, { recursive: true, force: true });
    expect(out).toContain(`HOME=${home}`);
    expect(out).not.toMatch(/printed|LEAKED/);
  });

  it.skipIf(process.platform === "win32")("gives the engine its session's capability by its environment, and no command line holds it", () => {
    const env: Record<string, string> = { PATH: "/usr/bin:/bin", ...sessionIdentityEnv("1f2e3d4c-0000") };
    const capability = env[envName("SESSION_CAPABILITY")]!;
    expect(capability).toBeTruthy();
    for (const backend of ["enforced", "command"] as const) {
      on("local", backend);
      const launch = sessionLaunch("/usr/bin/env", [], "1f2e3d4c-0000", env);
      expect(launch.bin).not.toBe("/usr/bin/env");
      expect([launch.bin, ...launch.args].join("\n")).not.toContain(capability);
    }
    const { bin, args: words } = sessionLaunch("/usr/bin/env", [], "1f2e3d4c-0000", env);
    const given = execFileSync(bin, words, { encoding: "utf8", env, stdio: ["ignore", "pipe", "inherit"] }).split("\n");
    expect(given).toContain(`${envName("SESSION_CAPABILITY")}=${capability}`);
  });

  it("leaves a missing engine to fail as a spawn", () => {
    on("local");
    expect(sessionLaunch("/nowhere/engine", args, "s1")).toEqual({ bin: "/nowhere/engine", args });
  });

  it("puts the allowance in front of a remote session's exec, and only there", () => {
    on("agent@build-box", "enforced");
    const command = buildSshSpawnArgs(remote).at(-1)!;
    expect(command).toContain(`export ${envName("GRANTS_GATEWAY")}=0a1b2c3d`);
    expect(command.indexOf("StartTransientUnit")).toBeLessThan(command.lastIndexOf("exec env "));
    expect(sessionLaunch("/bin/sh", args, "s1").args).toBe(args);
    expect(buildSshSpawnArgs({ ...remote, sessionId: null }).at(-1)).not.toContain("StartTransientUnit");
  });

  it("tells a remote session what starts hundredfold there, on a host that is not ready or does not wrap too", () => {
    const cli = ["/usr/bin/node", "/opt/app/bin/hundredfold.js"];
    const told = `export ${envName("GRANT_CLI")}='${JSON.stringify(cli)}'`;
    setSessionGrantsReader(() => ({ ...GRANTS, backend: "command", cli }));
    expect(remoteSessionPrelude("agent@build-box", "s1")).toContain(told);
    setSessionGrantsReader(() => ({ ...GRANTS, backend: "command", wrap: { rules: [], cli } }));
    expect(remoteSessionPrelude("agent@build-box", "s1")).toContain(told);
    setSessionGrantsReader(() => ({ ...GRANTS, backend: "command" }));
    expect(remoteSessionPrelude("agent@build-box", "s1")).not.toContain(`export ${envName("GRANT_CLI")}`);
  });
});

describe("an OpenCode server session", () => {
  it.each([["2.6.7", true], ["2.7.0", true], ["3.0.0", true], ["2.0.32", false], ["1.19.6", false], [undefined, false]])(
    "on version %s has its grant waits capped: %s",
    (version, capped) => {
      setSessionGrantsReader(() => GRANTS);
      expect(serverWaitCap(undefined, version)).toEqual(capped ? { [envName("GRANT_MAX_WAIT_MINUTES")]: "4" } : {});
    },
  );

  it("is told nothing while the host has no backend", () => {
    expect(serverWaitCap(undefined, "2.7.0")).toEqual({});
  });
});
