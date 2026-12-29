import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSshSpawnArgs, type SshSpawnOpts } from "../../engines/remote-stage.js";
import { envName } from "../../shared/codename-env.js";
import { remoteSessionPrelude, sessionLaunch, setSessionGrantsReader } from "../session-launch.js";

const GRANTS = { gateway: "0a1b2c3d" };
const args = ["--model", "a model", "it's"];

const remote: SshSpawnOpts = {
  destination: "agent@build-box",
  tunnelPort: 40000,
  gatewayPort: 7000,
  remoteCwd: "/srv/work",
  remoteEnv: { [envName("SESSION_ID")]: "1f2e3d4c-0000" },
  bin: "/usr/bin/claude",
  args,
};

afterEach(() => {
  setSessionGrantsReader(() => null);
  vi.restoreAllMocks();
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
    expect(off.at(-1)).toBe(`cd '/srv/work' && exec env ${envName("SESSION_ID")}='1f2e3d4c-0000' '/usr/bin/claude' '--model' 'a model' 'it'\\''s'`);
  });
});

describe("an engine start on a host with a backend", () => {
  const on = (host: string): void => setSessionGrantsReader((asked) => (asked === host ? GRANTS : null));

  it.skipIf(process.platform === "win32")("goes through a shell that becomes the engine, with the same arguments", () => {
    on("local");
    const launch = sessionLaunch("/usr/bin/printf", ["%s|", ...args], "1f2e3d4c-0000");
    expect(launch.bin).toBe("/bin/sh");
    expect(launch.args.slice(2)).toEqual(["sh", "/usr/bin/printf", "%s|", ...args]);
    const out = execFileSync(launch.bin, launch.args, { encoding: "utf8" });
    expect(out).toBe("--model|a model|it's|");
  });

  it("leaves a missing engine to fail as a spawn", () => {
    on("local");
    expect(sessionLaunch("/nowhere/engine", args, "s1")).toEqual({ bin: "/nowhere/engine", args });
  });

  it("puts the allowance in front of a remote session's exec, and only there", () => {
    on("agent@build-box");
    const command = buildSshSpawnArgs(remote).at(-1)!;
    expect(command).toContain(`export ${envName("GRANTS_GATEWAY")}=0a1b2c3d`);
    expect(command.indexOf("StartTransientUnit")).toBeLessThan(command.lastIndexOf("exec env "));
    expect(sessionLaunch("/bin/sh", args, "s1").args).toBe(args);
    expect(buildSshSpawnArgs({ ...remote, remoteEnv: {} }).at(-1)).not.toContain("StartTransientUnit");
  });

  it.skipIf(process.platform === "win32")("leaves a remote command that sh can run", () => {
    on("agent@build-box");
    const command = buildSshSpawnArgs({ ...remote, remoteCwd: "/tmp", bin: "/usr/bin/printf", args: ["ran:%s", "it's"] }).at(-1)!;
    // No bus to reach, so no scope is made: what is checked is that the whole line parses and reaches the engine.
    const env = { PATH: "/usr/bin:/bin", XDG_RUNTIME_DIR: "/nowhere" };
    expect(execFileSync("/bin/sh", ["-c", command], { encoding: "utf8", env })).toBe("ran:it's");
  });
});
