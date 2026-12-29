import { spawn } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { descendantsOfOwnChild, forceKillTree } from "../pty-force-kill.js";

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

describe("force-killing a PTY process", () => {
  // A background command runs in a session of its own, so no signal to the parent's group reaches it.
  it.skipIf(process.platform === "win32")("takes the commands it started in sessions of their own with it", async () => {
    const script = `process.on("SIGTERM", () => {});
      const c = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
      console.log(c.pid); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"] });
    const command = Number(await new Promise<string>((resolve) => child.stdout.once("data", (d) => resolve(String(d)))));
    try {
      expect(alive(command)).toBe(true);
      await forceKillTree({
        pid: child.pid!,
        get killed() { return child.exitCode !== null || child.signalCode !== null; },
        kill: (signal) => { child.kill(signal as NodeJS.Signals); },
      });
      await vi.waitFor(() => expect([child.signalCode, alive(command)]).toEqual(["SIGKILL", false]), { timeout: 10_000 });
    } finally {
      child.kill("SIGKILL");
      if (alive(command)) process.kill(command, "SIGKILL");
    }
  });

  it("finds every level below its own child, and nothing below a pid that is not", () => {
    const table = [{ pid: 10, ppid: 1 }, { pid: 20, ppid: 10 }, { pid: 30, ppid: 20 }, { pid: 31, ppid: 30 }, { pid: 40, ppid: 1 }, { pid: 41, ppid: 40 }];
    expect(descendantsOfOwnChild(20, table, 10)).toEqual([30, 31]);
    expect(descendantsOfOwnChild(40, table, 10)).toEqual([]);
    expect(descendantsOfOwnChild(99, table, 10)).toEqual([]);
  });
});
