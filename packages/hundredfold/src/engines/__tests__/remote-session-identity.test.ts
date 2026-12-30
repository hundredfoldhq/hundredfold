import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RemoteExecutionConfig } from "../../shared/config-types.js";

/**
 * A remote session's id and capability are staged for real in its 0600 `session-env.sh`, on every engine that runs
 * remotely, and reach the launched process from there: never through a command line. `ssh` is replaced by a local
 * `sh` (as in remote-employee-env.test.ts), so a temporary directory stands in for the host.
 */

const hoisted = vi.hoisted(() => ({ commandLines: [] as string[] }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: ((command: string, args: readonly string[], options: object) => {
      if (command !== "ssh") return actual.spawn(command, args as string[], options);
      hoisted.commandLines.push(args.join(" "));
      return actual.spawn("sh", ["-c", args.slice(args.indexOf("--") + 2).join(" ")], options);
    }) as typeof actual.spawn,
  };
});
vi.mock("../../gateway/gateway-info.js", () => ({
  readGatewayInfo: () => ({ port: 40123, secret: "hook-secret", token: "bearer-token" }),
}));

const { prepareRemoteSession, clearRemoteStagingCache, buildSshSpawnArgs } = await import("../remote-stage.js");
const { createSession, deleteSession } = await import("../../sessions/registry.js");
const { ensureSessionCapability, verifySessionCapability } = await import("../../mcp/identity.js");

const { setSessionGrantsReader } = await import("../../work-grants/session-launch.js");

const ENGINES = ["claude", "pi", "opencode", "musecode"] as const;
type Engine = (typeof ENGINES)[number];

let tmp: string;
let remote: RemoteExecutionConfig;
let facts: import("../remote-stage.js").RemoteFacts;
const sessionIds: string[] = [];

function session(engine: string, held = false): string {
  const created = createSession({
    engine, source: "web", sourceRef: `web:${engine}:${sessionIds.length}`,
    ...(held ? { held: { person: "member-1", toolset: "held-chat" as const, tools: [] } } : {}),
  });
  sessionIds.push(created.id);
  return created.id;
}

const stage = (engine: Engine, hundredfoldSessionId: string) => prepareRemoteSession({
  target: { remoteHost: "box", remoteCwd: path.join(tmp, "root", "work") }, remote, facts, engine, hundredfoldSessionId, gatewayPort: 40123,
} as never);

/** What the launch of `staging`'s agent gives its process, run here in place of the host's shell. */
function launchedEnv(sessionId: string, envFile: string, scopedLoginEnv: boolean): Record<string, string> {
  const args = buildSshSpawnArgs({
    destination: "box", tunnelPort: 40123, gatewayPort: 40123, remoteCwd: path.join(tmp, "root", "work"),
    sessionId, remoteEnv: {}, envFile, bin: "env", args: [], scopedLoginEnv,
  });
  hoisted.commandLines.push(args.join(" "));
  const output = execFileSync("sh", ["-c", args.at(-1)!], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "" } });
  return Object.fromEntries(output.split("\n").filter(Boolean).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

beforeEach(() => {
  hoisted.commandLines.length = 0;
  clearRemoteStagingCache();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "remote-session-identity-")));
  const mount = path.join(tmp, "mount");
  fs.mkdirSync(path.join(mount, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(mount, "CLAUDE.md"), "company rules\n");
  fs.mkdirSync(path.join(tmp, "root", "work"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "host", "profile"), { recursive: true });
  remote = { root: path.join(tmp, "root"), mount, claudeConfigDir: path.join(tmp, "host", "profile") } as RemoteExecutionConfig;
  facts = {
    home: path.join(tmp, "host"), stageDir: path.join(tmp, "host", ".hundredfold-remote-stage"), nodeBin: process.execPath,
    claudeBin: "/bin/true", hundredfoldVersion: "0.0.0", entryDir: path.join(tmp, "host", "entry"),
  };
});

afterEach(() => {
  setSessionGrantsReader(null);
  for (const id of sessionIds.splice(0)) deleteSession(id);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("a remote session's identity", { timeout: 60_000 }, () => {
  for (const [engine, grants] of ENGINES.flatMap((name) => [[name, false], [name, true]] as const)) {
    it(`${engine}, work grants ${grants ? "on" : "off"}: the launched process gets its own id and capability, from a file only its user can read`, async () => {
      // `command`: the launch is run on this machine, which is asked for no unit.
      if (grants) setSessionGrantsReader(() => ({ gateway: "0a1b2c3d", backend: "command", wrap: null }));
      const [first, second] = [session(engine), session(engine)];
      const [a, b] = [await stage(engine, first), await stage(engine, second)];

      for (const [staging, sessionId, other] of [[a, first, second], [b, second, first]] as const) {
        for (const scoped of [false, true]) {
          const env = launchedEnv(sessionId, staging.envFilePath, scoped);
          expect(env.HUNDREDFOLD_SESSION_ID).toBe(sessionId);
          expect(env.HUNDREDFOLD_GRANTS_GATEWAY).toBe(grants ? "0a1b2c3d" : undefined);
          expect(verifySessionCapability(sessionId, env.HUNDREDFOLD_SESSION_CAPABILITY ?? "")).toBe(true);
        }
        expect(fs.readFileSync(staging.envFilePath, "utf-8")).not.toContain(ensureSessionCapability(other));
        expect(fs.statSync(staging.envFilePath).mode & 0o777).toBe(0o600);
        expect(hoisted.commandLines.join("\n")).not.toContain(ensureSessionCapability(sessionId));
      }
    });

    if (!grants) it(`${engine}: a held session is staged with its id and no capability`, async () => {
      const held = session(engine, true);
      const env = launchedEnv(held, (await stage(engine, held)).envFilePath, false);
      expect(env.HUNDREDFOLD_SESSION_ID).toBe(held);
      expect(env).not.toHaveProperty("HUNDREDFOLD_SESSION_CAPABILITY");
    });
  }
});
