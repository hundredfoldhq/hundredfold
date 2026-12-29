import { execFileSync, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { newRandom, sessionPrelude, sessionUnit } from "../session-prelude.js";
import { askLocalUnits, scopeToLeave, UNITS_SCRIPT, unitsSaid } from "../session-scope.js";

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

describe.skipIf(process.platform === "win32")("asking about units", () => {
  const units = ["x-session-0a1b2c3d-1f2e3d4c-00000001.scope"];
  /** Runs the script with a `systemctl` that is `body`, or with none. */
  const asked = (question: string, body?: string) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "hf-units-"));
    for (const tool of ["cut", "id"]) fs.symlinkSync(`/usr/bin/${tool}`, path.join(bin, tool));
    if (body) fs.writeFileSync(path.join(bin, "systemctl"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    const done = spawnSync("/bin/sh", ["-c", UNITS_SCRIPT, "sh", question, ...units], { encoding: "utf8", env: { PATH: bin }, stdio: ["ignore", "pipe", "pipe"] });
    fs.rmSync(bin, { recursive: true, force: true });
    return { status: done.status, said: unitsSaid(done.stdout) };
  };
  const has = `case "$*" in *list-units*) echo "${units[0]} loaded active running x" ;; esac`;

  it("fails where the user's systemd cannot be reached, and where a unit cannot be stopped", () => {
    expect(asked("stop", "echo 'Failed to connect to bus' >&2; exit 1").status).toBe(1);
    expect(asked("list", "exit 1").status).toBe(1);
    expect(asked("stop", `case "$*" in *" stop "*) exit 1 ;; esac; ${has}`).status).toBe(1);
  });

  it("says which are loaded, and that a host with no systemd has none", () => {
    expect(asked("stop", has)).toEqual({ status: 0, said: units });
    expect(asked("list", `case "$*" in *" stop "*) exit 1 ;; esac; ${has}`)).toEqual({ status: 0, said: units });
    expect(asked("stop", ":")).toEqual({ status: 0, said: [] });
    expect(asked("stop")).toEqual({ status: 0, said: [] });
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

  /** What one start of a session asks for: the shell lines in front of its engine, and the unit they name. */
  function aStart(sessionId: string): { script: string; unit: string } {
    const start = { gateway: GATEWAY, backend: "enforced" as const, sessionId, unitPrefix: PREFIX, stateDir: dir, random: newRandom() };
    return { script: `${sessionPrelude(start)}\nexec "$@"`, unit: sessionUnit(start) };
  }

  /** An "engine" of one start that leaves a detached server behind: the server's pid, and the start's unit. */
  function startSession(sessionId: string, server: string): { pid: number; unit: string } {
    const { script, unit } = aStart(sessionId);
    const out = execFileSync("/bin/sh", ["-c", script, "sh", "/bin/sh", "-c", `setsid ${server} >/dev/null 2>&1 & echo $!`], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    return { pid: Number(out.trim()), unit };
  }

  const until = async (check: () => boolean): Promise<void> => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 25));
  };

  it("ends what the named start left running, and nothing of another session", async () => {
    const mine = startSession("aaaaaaaa-0000", "sleep 30");
    const theirs = startSession("bbbbbbbb-0000", "sleep 30");
    expect([alive(mine.pid), alive(theirs.pid)]).toEqual([true, true]);

    await askLocalUnits("stop", [mine.unit]);
    await until(() => !alive(mine.pid));
    expect([alive(mine.pid), alive(theirs.pid)]).toEqual([false, true]);
    await askLocalUnits("stop", [theirs.unit]);
  });

  it("leaves a later start of the same session alone, however late the stop comes", async () => {
    const stopped = startSession("dddddddd-0000", "sleep 30");
    const next = startSession("dddddddd-0000", "sleep 30");

    await askLocalUnits("stop", [stopped.unit]);
    await until(() => !alive(stopped.pid));
    expect([alive(stopped.pid), alive(next.pid)]).toEqual([false, true]);
    await askLocalUnits("stop", [next.unit]);
  });

  it("ends the others when one of the named units has already gone, and says which it still had", async () => {
    const left = startSession("eeeeeeee-0000", "sleep 30");
    const named = [`${PREFIX}-session-${GATEWAY}-eeeeeeee-00000000.scope`, left.unit];

    expect(await askLocalUnits("list", named)).toEqual([left.unit]);
    expect(alive(left.pid)).toBe(true);
    expect(await askLocalUnits("stop", named)).toEqual([left.unit]);
    await until(() => !alive(left.pid));
    expect(alive(left.pid)).toBe(false);
    expect(await askLocalUnits("stop", named)).toEqual([]);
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
    const { script, unit } = aStart("cccccccc-0000");
    const engine = spawn("/bin/sh", ["-c", script, "sh", process.execPath, daemon], {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const line = await new Promise<string>((resolve) => engine.stdout.once("data", (chunk: Buffer) => resolve(chunk.toString())));
    const seen = JSON.parse(line) as { pid: number; problem: string | null; cgroup: string };
    expect(seen.problem).toBeNull();
    expect(seen.cgroup).toContain(`${PREFIX}-daemon-`);

    await askLocalUnits("stop", [unit]);
    await new Promise((r) => setTimeout(r, 500));
    expect(alive(seen.pid)).toBe(true);
    process.kill(seen.pid, "SIGKILL");
  });
});
