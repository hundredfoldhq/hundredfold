import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readLaunch } from "../../engines/__tests__/helpers/read-launch.js";
import { envName } from "../../shared/codename-env.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import type { Session } from "../../shared/types.js";

const ran = vi.fn();
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: ran,
  execFileSync: ran,
  spawn: ran,
}));

const { buildSshSpawnArgs } = await import("../../engines/remote-stage.js");
const { sessionHookReply } = await import("../claude-hook.js");
const { endSessionAllowance } = await import("../end-session.js");
const { remoteSessionPrelude, serverWaitCap, sessionLaunch } = await import("../session-launch.js");
const { leaveSessionScope } = await import("../session-scope.js");

const session = { id: "1f2e3d4c-5b6a-7980-0000-000000000000", employee: null } as unknown as Session;
const remote = { remoteHost: "build-box", remoteUser: "agent" };

/** No test here ever gives the launch code a reader, which is how a gateway without work grants runs. */
describe("with no grants reader", () => {
  it("starts every engine with the command and environment it had", () => {
    const args = ["--model", "a model"];
    const env = { PATH: "/usr/bin", HOME: "/home/someone" };
    const launch = sessionLaunch("/usr/bin/engine", args, session.id, env);
    expect([launch.bin, launch.args === args]).toEqual(["/usr/bin/engine", true]);
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/someone" });
    expect(remoteSessionPrelude("agent@build-box", session.id)).toBe("");
    expect(serverWaitCap(undefined, "2.7.0")).toEqual({});
    const ssh = buildSshSpawnArgs({
      destination: "agent@build-box", tunnelPort: 40000, gatewayPort: 7000, remoteCwd: "/srv/work",
      remoteEnv: { [envName("SESSION_ID")]: session.id }, bin: "/usr/bin/engine", args: [],
    });
    expect(readLaunch(ssh.at(-1)!)).toBe(`cd '/srv/work' && exec env ${envName("SESSION_ID")}='${session.id}' '/usr/bin/engine'`);
  });

  it("answers no hook, asks no host and runs nothing when a session is stopped or a gateway starts", async () => {
    expect(sessionHookReply({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "pnpm test" } }, remote, { id: session.id, held: false, engine: undefined })).toBeUndefined();
    endSessionAllowance(session);
    await new Promise((resolve) => setImmediate(resolve));
    leaveSessionScope("off-test-units", { PATH: "/usr/bin" });
    expect(ran).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(HUNDREDFOLD_HOME, "work-grants"))).toBe(false);
  });
});
