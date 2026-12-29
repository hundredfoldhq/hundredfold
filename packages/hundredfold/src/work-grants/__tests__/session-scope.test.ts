import { execFileSync, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { sessionPrelude } from "../session-prelude.js";
import { scopeToLeave, stopSessionScopes } from "../session-scope.js";

const GATEWAY = "0a1b2c3d";
/** Units of this run alone, never the real ones. */
const PREFIX = `hfscope${crypto.randomBytes(3).toString("hex")}`;
const userSystemd = process.platform === "linux" && spawnSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "true"], { stdio: "ignore" }).status === 0;

describe("the scope a gateway started here must leave", () => {
  it("is read from its cgroup, and only when it is a session's or a grant's", () => {
    const at = (unit: string): string | null => scopeToLeave(`0::/user.slice/x.slice/${unit}\n`, "x");
    expect(at("x-session-0a1b2c3d-1f2e3d4c-9a8b7c6d.scope")).toBe("x-session-0a1b2c3d-1f2e3d4c-9a8b7c6d.scope");
    expect(at("x-grant-0123456789abcdef.scope")).toBe("x-grant-0123456789abcdef.scope");
    expect(at("x-daemon-9a8b7c6d.scope")).toBeNull();
    expect(at("session-12.scope")).toBeNull();
    expect(scopeToLeave("", "x")).toBeNull();
  });
});

describe.skipIf(!userSystemd)("stopping a session's scope", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-scope-"));
  fs.writeFileSync(path.join(dir, "session.env"), "session_cpus=1\n");
  afterAll(() => {
    spawnSync("systemctl", ["--user", "stop", `${PREFIX}.slice`], { stdio: "ignore" });
  });

  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** An "engine" of one session that leaves a detached server behind, and the server's pid. */
  function startSession(sessionId: string, server: string): number {
    const script = `${sessionPrelude({ gateway: GATEWAY, backend: "enforced", sessionId, unitPrefix: PREFIX, stateDir: dir })}\nexec "$@"`;
    const out = execFileSync("/bin/sh", ["-c", script, "sh", "/bin/sh", "-c", `setsid ${server} >/dev/null 2>&1 & echo $!`], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    return Number(out.trim());
  }

  const until = async (check: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
  };

  it("ends what the session left running, and no other session's", async () => {
    const mine = startSession("aaaaaaaa-0000", "sleep 30");
    const theirs = startSession("bbbbbbbb-0000", "sleep 30");
    expect([alive(mine), alive(theirs)]).toEqual([true, true]);

    await stopSessionScopes(GATEWAY, "aaaaaaaa-0000", PREFIX);
    await until(() => !alive(mine));
    expect([alive(mine), alive(theirs)]).toEqual([false, true]);
    await stopSessionScopes(GATEWAY, "bbbbbbbb-0000", PREFIX);
  });

  // Runs the built module in a process of its own, as the daemon's entry does; `pnpm test` builds first.
  const built = new URL("../../../dist/src/work-grants/session-scope.js", import.meta.url).pathname;

  it.skipIf(!fs.existsSync(built))("leaves alone a process that moved out of the session first", async () => {
    const daemon = path.join(dir, "daemon.mjs");
    // The same calls the daemon makes, run as a child of the session's engine.
    fs.writeFileSync(daemon, `
      const { leaveSessionScope } = await import(${JSON.stringify(built)});
      const problem = leaveSessionScope(${JSON.stringify(PREFIX)});
      process.stdout.write(JSON.stringify({ pid: process.pid, problem, cgroup: (await import("node:fs")).readFileSync("/proc/self/cgroup", "utf8") }) + "\\n");
      setTimeout(() => {}, 30_000);
    `);
    const script = `${sessionPrelude({ gateway: GATEWAY, backend: "enforced", sessionId: "cccccccc-0000", unitPrefix: PREFIX, stateDir: dir })}\nexec "$@"`;
    const engine = spawn("/bin/sh", ["-c", script, "sh", process.execPath, daemon], {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const line = await new Promise<string>((resolve) => engine.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString())));
    const seen = JSON.parse(line) as { pid: number; problem: string | null; cgroup: string };
    expect(seen.problem).toBeNull();
    expect(seen.cgroup).toContain(`${PREFIX}-daemon-`);

    await stopSessionScopes(GATEWAY, "cccccccc-0000", PREFIX);
    await new Promise((r) => setTimeout(r, 500));
    expect(alive(seen.pid)).toBe(true);
    process.kill(seen.pid, "SIGKILL");
  });
});
