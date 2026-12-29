import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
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
    const ended = spawnSync(process.execPath, ["-e", ""]).pid as number;
    expect(processStartTime(ended)).toBeNull();
    expect(processStartTime(0)).toBeNull();
    expect(processStartTime(-1)).toBeNull();
  });

  it.skipIf(!linux)("reads the start time the way the session prelude does in sh", () => {
    // `set --` after the last ")" leaves field 3 as $1, so field 22 is ${20}.
    const script = 'read -r line < "/proc/$1/stat"; set -- ${line##*) }; echo "${20}"';
    const found = execFileSync("sh", ["-c", script, "sh", String(process.pid)], { encoding: "utf-8" });
    expect(processStartTime(process.pid)).toBe(found.trim());
  });

  it("writes and reads <pid>:<start time>, spaces in the time included", () => {
    const ref = { pid: 12, start: "Tue Jan  1 10:00:00 2030" };
    expect(parseProcessRef(formatProcessRef(ref))).toEqual(ref);
    for (const text of [undefined, "", "12", "12:", "x:1", "0:1"]) expect(parseProcessRef(text)).toBeNull();
  });
});
