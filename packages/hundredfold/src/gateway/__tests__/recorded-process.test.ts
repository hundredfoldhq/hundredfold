import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isOwnPidOrThread, isRecordedGatewayRunning, readProcessIdentity } from "../recorded-process.js";
import { readGatewayInfo } from "../gateway-info.js";
import { updateGatewayPtyPids, writeGatewayInfo } from "../gateway-info-writer.js";

const itNeedsIdentity = it.skipIf(process.platform === "win32");
const itNeedsProc = it.skipIf(process.platform !== "linux");
/** Above the largest pid Linux or macOS hands out. */
const NO_SUCH_PID = 2 ** 30;

afterEach(() => { vi.restoreAllMocks(); });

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

describe("isRecordedGatewayRunning", () => {
  const record = (pid: number, identities?: Record<string, string>) => ({ pid, identities });
  const mine = () => readProcessIdentity(process.pid)!;

  itNeedsIdentity("knows the process the record kept an identity for", () => {
    expect(isRecordedGatewayRunning(record(process.pid, { [process.pid]: mine() }), process.pid)).toBe(true);
  });

  itNeedsIdentity("does not take another process that holds the number for it", () => {
    expect(isRecordedGatewayRunning(record(process.pid, { [process.pid]: "an earlier boot" }), process.pid)).toBe(false);
  });

  it("does not take a number the record kept identities beside, but none for", () => {
    expect(isRecordedGatewayRunning(record(process.pid, { [NO_SUCH_PID]: "gone" }), process.pid)).toBe(false);
  });

  it.each([
    ["a record with no identities", record(process.pid)],
    ["a record from Windows, whose identities are empty", record(process.pid, {})],
    ["a PID file whose pid the record does not name", record(NO_SUCH_PID, { [NO_SUCH_PID]: "gone" })],
    ["no record", null],
  ])("goes by liveness for %s", (_case, info) => {
    expect(isRecordedGatewayRunning(info, process.pid)).toBe(true);
    expect(isRecordedGatewayRunning(info, NO_SUCH_PID)).toBe(false);
  });

  itNeedsProc("answers as asked for a live process that cannot be read, and no for one that has ended", () => {
    const info = record(process.pid, { [process.pid]: mine() });
    const ended = record(NO_SUCH_PID, { [NO_SUCH_PID]: mine() });
    vi.spyOn(fs, "readFileSync").mockImplementation(() => {
      throw Object.assign(new Error("too many open files"), { code: "EMFILE" });
    });

    expect(isRecordedGatewayRunning(info, process.pid)).toBe(false);
    expect(isRecordedGatewayRunning(info, process.pid, { ifUnreadable: true })).toBe(true);
    expect(isRecordedGatewayRunning(ended, NO_SUCH_PID, { ifUnreadable: true })).toBe(false);
  });

  it("takes no other user's process", () => {
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("not permitted"), { code: "EPERM" }); });

    expect(isRecordedGatewayRunning(null, process.pid)).toBe(false);
  });

  it.each([undefined, "12", 0, -1, 1.5])("never signals %s", (pid) => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);

    expect(isRecordedGatewayRunning(null, pid)).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });
});
