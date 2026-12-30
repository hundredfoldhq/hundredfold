import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isOwnPidOrThread, readProcessIdentity } from "../recorded-process.js";
import { readGatewayInfo } from "../gateway-info.js";
import { updateGatewayPtyPids, writeGatewayInfo } from "../gateway-info-writer.js";

const itNeedsIdentity = it.skipIf(process.platform === "win32");
const itNeedsProc = it.skipIf(process.platform !== "linux");
/** Above the largest pid Linux or macOS hands out. */
const NO_SUCH_PID = 2 ** 30;

function tempRecord(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gw-identity-")), "gateway.json");
}

describe("readProcessIdentity", () => {
  itNeedsIdentity("reads the same text for a process each time, and nothing for a pid nobody has", () => {
    expect(readProcessIdentity(process.pid)).toBeTruthy();
    expect(readProcessIdentity(process.pid)).toBe(readProcessIdentity(process.pid));
    expect(readProcessIdentity(NO_SUCH_PID)).toBeUndefined();
  });

  // A start time alone repeats from one boot to the next: it counts from the boot.
  itNeedsProc("names the boot the start time counts from", () => {
    const boot = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();

    expect(readProcessIdentity(process.pid)).toMatch(new RegExp(`^${boot}:\\d+$`));
  });

  it.runIf(process.platform === "win32")("reads nothing on Windows", () => {
    expect(readProcessIdentity(process.pid)).toBeUndefined();
  });
});

describe("isOwnPidOrThread", () => {
  itNeedsProc("knows every thread id of this process", () => {
    const threads = fs.readdirSync("/proc/self/task").map(Number);

    expect(threads.length).toBeGreaterThan(1);
    expect(threads.filter((tid) => !isOwnPidOrThread(tid))).toEqual([]);
    expect(isOwnPidOrThread(process.ppid)).toBe(false);
  });
});

describe("gateway.json identities", () => {
  itNeedsIdentity("records who held each pid when it was written", () => {
    const file = tempRecord();
    writeGatewayInfo(file, { port: 7900, pid: process.pid });
    updateGatewayPtyPids(file, [process.ppid, NO_SUCH_PID]);

    expect(readGatewayInfo(file)?.identities).toEqual({
      [process.pid]: readProcessIdentity(process.pid),
      [process.ppid]: readProcessIdentity(process.ppid),
    });
  });

  itNeedsIdentity("keeps the identity a pid was first recorded with, and drops those of pids gone", () => {
    const file = tempRecord();
    writeGatewayInfo(file, { port: 7900, pid: process.pid });
    const info = readGatewayInfo(file)!;
    fs.writeFileSync(file, JSON.stringify({ ...info, ptyPids: [process.ppid], identities: { ...info.identities, [process.ppid]: "earlier" } }));

    updateGatewayPtyPids(file, [process.ppid]);
    expect(readGatewayInfo(file)?.identities?.[process.ppid]).toBe("earlier");

    updateGatewayPtyPids(file, []);
    expect(Object.keys(readGatewayInfo(file)!.identities!)).toEqual([String(process.pid)]);
  });
});
