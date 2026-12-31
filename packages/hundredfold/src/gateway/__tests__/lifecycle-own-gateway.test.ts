import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { olderDaemonEnv, startListener, startListeningGateway, startStandInOlderDaemon, stopStandIns } from "./helpers/stand-in-gateway.js";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "own-gateway-")));
const home = path.join(root, "home");
const otherHome = path.join(root, "other-home");
fs.mkdirSync(home);
fs.mkdirSync(otherHome);
const previous = { home: process.env.HUNDREDFOLD_HOME, registry: process.env.HUNDREDFOLD_INSTANCES_REGISTRY };
process.env.HUNDREDFOLD_HOME = home;
process.env.HUNDREDFOLD_INSTANCES_REGISTRY = path.join(root, "instances.json");
fs.writeFileSync(path.join(home, "config.yaml"), "gateway:\n  host: 127.0.0.1\n  port: 1\n");

const { getStatus, stop } = await import("../lifecycle.js");
const { writeGatewayInfo } = await import("../gateway-info-writer.js");

/** Above the largest pid Linux or macOS hands out. */
const NO_SUCH_PID = 2 ** 30;
const pidFile = path.join(home, "gateway.pid");
const recordFile = path.join(home, "gateway.json");
// Windows offers no process its environment or command line.
const itReadsProcesses = it.skipIf(process.platform === "win32");

/** As the gateway that holds `pid` writes it, identity and all. */
const recordCurrent = (pid: number, port: number): void => { writeGatewayInfo(recordFile, { pid, port, home }); };
/** As a released build writes it: no identities. */
const recordReleased = (pid: number, port: number): void =>
  fs.writeFileSync(recordFile, JSON.stringify({ pid, port, secret: "s", home }));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(async () => {
  await stopStandIns();
  fs.rmSync(pidFile, { force: true });
  fs.rmSync(recordFile, { force: true });
});

afterAll(() => {
  if (previous.home === undefined) delete process.env.HUNDREDFOLD_HOME;
  else process.env.HUNDREDFOLD_HOME = previous.home;
  if (previous.registry === undefined) delete process.env.HUNDREDFOLD_INSTANCES_REGISTRY;
  else process.env.HUNDREDFOLD_INSTANCES_REGISTRY = previous.registry;
  fs.rmSync(root, { recursive: true, force: true });
});

// Every port lookup walks the whole process table.
describe("whose gateway holds the port", { timeout: 30_000 }, () => {
  it.each([["a stale PID file", NO_SUCH_PID], ["no PID file", null]] as const)("is not another program's, with %s", async (_name, stale) => {
    const other = await startListener();
    if (stale !== null) fs.writeFileSync(pidFile, String(stale));

    expect(getStatus(other.port)).toEqual({ running: false, pid: stale });
  });

  // Whatever the instance's agents start inherits its home.
  itReadsProcesses("is not a program's that only inherited this home", async () => {
    const other = await startListener({ HUNDREDFOLD_HOME: home });

    expect(getStatus(other.port)).toEqual({ running: false, pid: null });
  });

  it.each([["a current", recordCurrent], ["a released", recordReleased]] as const)("is a foreground gateway's with %s build's record", async (_name, record) => {
    const gateway = await startListeningGateway("foreground");
    record(gateway.pid, gateway.port);

    expect(getStatus(gateway.port)).toEqual({ running: true, pid: gateway.pid });
  });

  itReadsProcesses("is a daemon's that has withdrawn its record and PID file", async () => {
    const gateway = await startListeningGateway("daemon", { HUNDREDFOLD_HOME: home });

    expect(getStatus(gateway.port)).toEqual({ running: true, pid: gateway.pid });
  });
});

describe("stop and a gateway whose environment names another home", { timeout: 30_000 }, () => {
  itReadsProcesses.each([["with", true], ["without", false]] as const)("stops an older build's daemon %s a PID file", async (_name, withPidFile) => {
    const gateway = await startListeningGateway("daemon", olderDaemonEnv(home, otherHome));
    if (withPidFile) fs.writeFileSync(pidFile, String(gateway.pid));

    expect(getStatus(gateway.port)).toEqual({ running: true, pid: gateway.pid });
    expect(stop(gateway.port)).toBe(true);
    await expect.poll(() => alive(gateway.pid)).toBe(false);
  });

  // Booting, it has a PID file and no port yet, so its environment is all there is to go by.
  itReadsProcesses("stops an older build's daemon that does not listen yet", async () => {
    const pid = await startStandInOlderDaemon(home, otherHome);
    fs.writeFileSync(pidFile, String(pid));

    expect(stop(1)).toBe(true);
    await expect.poll(() => alive(pid)).toBe(false);
  });

  itReadsProcesses.each([["a current", recordCurrent], ["a released", recordReleased]] as const)("stops a foreground gateway started from another home's shell, with %s build's record", async (_name, record) => {
    const gateway = await startListeningGateway("foreground", { HUNDREDFOLD_HOME: otherHome });
    record(gateway.pid, gateway.port);

    expect(stop(gateway.port)).toBe(true);
    await expect.poll(() => alive(gateway.pid)).toBe(false);
  });

  itReadsProcesses("still refuses another home's older daemon", async () => {
    const gateway = await startListeningGateway("daemon", olderDaemonEnv(otherHome, otherHome));
    fs.writeFileSync(pidFile, String(gateway.pid));

    expect(() => stop(gateway.port)).toThrow(/owned by another hundredfold instance/);
    expect(alive(gateway.pid)).toBe(true);
  });
});
