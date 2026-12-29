import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { formatProcessRef, isProcessAlive, parseProcessRef, processStartTime } from "../process-identity.js";

const linux = process.platform === "linux";

describe("process identity", () => {
  it("knows a live process by its pid and start time", () => {
    const start = processStartTime(process.pid);
    expect(start).not.toBeNull();
    expect(isProcessAlive({ pid: process.pid, start: start as string })).toBe(true);
    expect(isProcessAlive({ pid: process.pid, start: `${start}1` })).toBe(false);
  });

  it("has nothing for a process that has ended, or for no pid at all", () => {
    const ended = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" }).pid as number;
    expect(processStartTime(ended)).toBeNull();
    expect(processStartTime(0)).toBeNull();
    expect(processStartTime(-1)).toBeNull();
  });

  it.skipIf(!linux)("reads the start time the way the session prelude does in sh", () => {
    // `set --` after the last ")" leaves field 3 as $1, so field 22 is ${20}.
    const script = 'read -r line < "/proc/$1/stat"; set -- ${line##*) }; echo "${20}"';
    const found = execFileSync("sh", ["-c", script, "sh", String(process.pid)], { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"] });
    expect(processStartTime(process.pid)).toBe(found.trim());
  });

  it.skipIf(!linux)("does not call a process gone because it could not be read", () => {
    const start = processStartTime(process.pid) as string;
    const read = vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
    });
    try {
      expect(() => processStartTime(process.pid)).toThrow("too many open files");
      expect(isProcessAlive({ pid: process.pid, start })).toBe(true);
    } finally {
      read.mockRestore();
    }
  });

  it.skipIf(!linux)("counts a process that ended and was never collected as gone", async () => {
    // The shell becomes a `sleep`, which never collects the child it was left with.
    const parent = spawn("sh", ["-c", "sleep 0.1 & echo $!; exec sleep 20"], { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const pid = Number(await new Promise((resolve) => parent.stdout.once("data", resolve)));
      await vi.waitFor(() => expect(fs.readFileSync(`/proc/${pid}/stat`, "utf-8")).toMatch(/\) Z /), 5_000);
      expect(processStartTime(pid)).toBeNull();
    } finally {
      parent.kill("SIGKILL");
    }
  });

  it("writes and reads <pid>:<start time>, spaces in the time included", () => {
    const ref = { pid: 12, start: "Tue Jan  1 10:00:00 2030" };
    expect(parseProcessRef(formatProcessRef(ref))).toEqual(ref);
    for (const text of [undefined, "", "12", "12:", "x:1", "0:1"]) expect(parseProcessRef(text)).toBeNull();
  });
});
