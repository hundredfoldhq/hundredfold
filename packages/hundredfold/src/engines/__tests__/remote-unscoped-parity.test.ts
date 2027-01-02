import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { RemoteExecutionConfig } from "../../shared/config-types.js";

/**
 * SC-007: the unscoped remote staging is byte-identical to `main`. The scripts, the trust
 * seed command, the environment file, the ssh argv and the ordered remote commands an
 * unscoped spawn runs are pinned by sha256. Every hash was computed by running this same
 * code in a detached worktree of origin/main at commit 5587f6cb, the commit before scoped
 * remote staging was added; a change to any of them for an unscoped session fails here.
 */

const hoisted = vi.hoisted(() => ({ ssh: [] as string[] }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: ((command: string, args: readonly string[], options: object) => {
      if (command !== "ssh") return actual.spawn(command, args as string[], options);
      const remote = args.slice(args.indexOf("--") + 2).join(" ");
      hoisted.ssh.push(remote);
      return actual.spawn("sh", ["-c", remote], options);
    }) as typeof actual.spawn,
  };
});
vi.mock("../../gateway/gateway-info.js", () => ({
  readGatewayInfo: () => ({ port: 40123, secret: "hook-secret", token: "bearer-token" }),
}));

const {
  FARM_SCRIPT, FACTS_SCRIPT, REMOTE_KILL_SCRIPT, buildTrustSeedCommand, buildSessionEnvFile, buildSshSpawnArgs,
  prepareRemoteSession, clearRemoteStagingCache,
} = await import("../remote-stage.js");

const { RELAY_REVISION } = await import("../../shared/host-assets.js");

const sha256 = (text: string): string => crypto.createHash("sha256").update(text).digest("hex");

/** Hashes computed on origin/main 5587f6cb and re-pinned once for the codename rename, which changed every name
 *  these scripts and files spell (the kill script names none, so its hash is the original), except `factsScript`: the facts
 *  probe has since learned to read the host's `opencode --version` (OpenCode 2
 *  support), to look for an opencode internal fallback (a read-only probe) and to
 *  look for Muse Code's `muse` (Muse runs remotely too) and for `bash` (which reads the launch line where work grants are on), deliberate changes for
 *  every session, scoped or not. `prepareCommands` was
 *  re-pinned when staging learned to ask `claude --version`, for the hooks the host's build knows. `farmScript` was
 *  re-pinned when the farm stopped linking copies of the session database. `prepareCommands` is taken with the folder of
 *  the node binary replaced, so it is the same wherever node is installed. `factsScript` and `sshSpawnArgv` were re-pinned
 *  when the launch line began to be handed whole to a POSIX shell, for a host whose login shell is not one: the facts probe
 *  looks for `bash`, and the command is that line quoted as one word. `farmScript` is taken without the relay's
 *  revision, which changes with the relay and is held to it by host-assets.test.ts. */
const MAIN = {
  farmScript: "7c69b88a64efc3cacef282ed0ecebfa4d51ed8f31e16bc5ee385b18dac7ceb22",
  factsScript: "17ef52c0125368a87b1788754a304ebebba4fea4410e436b50506f9befb0b152",
  killScript: "d400383f3c8c055691322b6513249351035165e2aae839d87bb95c250e89eaf6",
  trustSeedCommand: "c84fddf24e3f5e6c2859e545b41984701928cf80567bdd7b78b7da7a0dc90f48",
  sessionEnvFile: "d866e3facb784d5441be3395dc892ca6874089d870f8659da7ec5932aa47eb92",
  sshSpawnArgv: "6c39c1033f687f29253783e9ef4697bb4bfdd7bc90e6a49a255abc7eb369b15e",
  prepareCommands: "86ff1862fe50baca4c98afe50b43c796fa4534b29fd633f803198d1daa704ad5",
};

const FIXED_FACTS = {
  home: "/home/u", stageDir: "/home/u/.hundredfold-remote-stage", nodeBin: "/usr/bin/node", claudeBin: "/usr/bin/claude",
  hundredfoldVersion: "0.0.0", entryDir: "/home/u/entry",
};

function spawnArgv(): string[] {
  return buildSshSpawnArgs({
    destination: "builder@build-box", tunnelPort: 44321, gatewayPort: 8722, remoteCwd: "/srv/root/work", sessionId: "sess-1",
    remoteEnv: { HUNDREDFOLD_HOME: "/mnt/hundredfold-home/.hundredfold-remote-stage", HUNDREDFOLD_SESSION_ID: "sess-1", CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: "1" },
    unsetRemoteEnv: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDECODE"],
    bin: "/usr/local/bin/claude",
    args: ["--chrome", "--settings", "/mnt/hundredfold-home/.hundredfold-remote-stage/tmp/settings/sess-1.json"],
  });
}

/** The ordered ssh remote commands an unscoped spawn runs, against a fake host in a temp dir, with that dir and the node binary replaced. */
async function prepareCommands(): Promise<string> {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "remote-parity-")));
  try {
    hoisted.ssh.length = 0;
    clearRemoteStagingCache();
    const mount = path.join(tmp, "mount");
    fs.mkdirSync(path.join(mount, "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(mount, "CLAUDE.md"), "company rules\n");
    fs.mkdirSync(path.join(tmp, "root", "work"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "host", "profile"), { recursive: true });
    const remote = { root: path.join(tmp, "root"), mount, claudeConfigDir: path.join(tmp, "host", "profile") } as RemoteExecutionConfig;
    const facts = {
      home: path.join(tmp, "host"), stageDir: path.join(tmp, "host", ".hundredfold-remote-stage"), nodeBin: process.execPath,
      claudeBin: "/bin/true", hundredfoldVersion: "0.0.0", entryDir: path.join(tmp, "host", "entry"),
    };
    await prepareRemoteSession({
      target: { remoteHost: "box", remoteCwd: path.join(tmp, "root", "work") }, remote, facts, engine: "claude", hundredfoldSessionId: "s1", gatewayPort: 40123,
    });
    const nodePath = `PATH='${path.dirname(process.execPath)}'`;
    return hoisted.ssh.map((command) => command.split(tmp).join("<TMP>").split(process.execPath).join("<NODE>").split(nodePath).join("PATH='<NODE_DIR>'")).join("\n--\n");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

let actual: Record<keyof typeof MAIN, string>;

beforeAll(async () => {
  actual = {
    farmScript: sha256(FARM_SCRIPT.replace(` relay: ${RELAY_REVISION}`, "")),
    factsScript: sha256(FACTS_SCRIPT),
    killScript: sha256(REMOTE_KILL_SCRIPT),
    trustSeedCommand: sha256(buildTrustSeedCommand(FIXED_FACTS, "/srv/root/work", "/p")),
    sessionEnvFile: sha256(buildSessionEnvFile(4242, "tok")),
    sshSpawnArgv: sha256(spawnArgv().join("\n")),
    prepareCommands: sha256(await prepareCommands()),
  };
}, 60_000);
afterAll(() => { hoisted.ssh.length = 0; });

describe.skipIf(process.platform === "win32")("unscoped remote staging against main", () => {
  it("has the farm, facts and kill scripts byte-identical", () => {
    expect([actual.farmScript, actual.factsScript, actual.killScript]).toEqual([MAIN.farmScript, MAIN.factsScript, MAIN.killScript]);
  });

  it("builds the same trust seed command", () => expect(actual.trustSeedCommand).toBe(MAIN.trustSeedCommand));
  it("writes the same environment file", () => expect(actual.sessionEnvFile).toBe(MAIN.sessionEnvFile));
  it("builds the same ssh argv for a session", () => expect(actual.sshSpawnArgv).toBe(MAIN.sshSpawnArgv));
  it("runs the same remote commands, in the same order, to stage an unscoped session", () => expect(actual.prepareCommands).toBe(MAIN.prepareCommands));
});
