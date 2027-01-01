import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { OLD } from "../../shared/legacy/names.js";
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

const { getStatus, stop, stopAndWait } = await import("../lifecycle.js");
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

// `start --port N` leaves no PID file, and config.yaml does not know the port.
describe("a gateway on another port than the configured one", { timeout: 30_000 }, () => {
  it.each([["a current", recordCurrent], ["a released", recordReleased]] as const)("is found and stopped through %s build's record", async (_name, record) => {
    const gateway = await startListeningGateway("foreground");
    record(gateway.pid, gateway.port);

    expect(getStatus()).toEqual({ running: true, pid: gateway.pid });
    expect(stop()).toBe(true);
    await expect.poll(() => alive(gateway.pid)).toBe(false);
  });

  itReadsProcesses("is stopped without the program that holds the port asked about, which --take-port stops too", async () => {
    const [gateway, program] = [await startListeningGateway("foreground"), await startListener({ HUNDREDFOLD_HOME: home })];
    recordCurrent(gateway.pid, gateway.port);

    expect(stop(program.port)).toBe(true);
    await expect.poll(() => alive(gateway.pid)).toBe(false);
    expect(alive(program.pid)).toBe(true);

    const next = await startListeningGateway("foreground");
    recordCurrent(next.pid, next.port);
    expect(stop(program.port, { takePort: true })).toBe(true);
    await expect.poll(() => alive(next.pid) || alive(program.pid)).toBe(false);
  });

  // The restart helper takes the port next, so stopping the gateway first would leave none running.
  itReadsProcesses("is left running by a restart onto a port it may not take", async () => {
    const [gateway, program] = [await startListeningGateway("foreground"), await startListener()];
    recordCurrent(gateway.pid, gateway.port);

    await expect(stopAndWait(program.port)).rejects.toThrow(/in use by another program/);
    expect(alive(gateway.pid)).toBe(true);
  });

  itReadsProcesses("is forced out though it withdrew its record when told to stop", async () => {
    const script = path.join(fs.mkdtempSync(path.join(root, "stuck-")), "hundredfold.js");
    fs.writeFileSync(script, `process.on("SIGTERM", () => require("node:fs").rmSync(${JSON.stringify(recordFile)})); setInterval(() => {}, 1000); console.log("up");`);
    const child = spawn(process.execPath, [script, "start"], { env: { PATH: process.env.PATH ?? "" }, stdio: ["ignore", "pipe", "ignore"] });
    try {
      await once(child.stdout, "data");
      recordCurrent(child.pid!, 1);
      const exited = once(child, "exit");

      await expect(stopAndWait(undefined, 200)).resolves.toBe(true);
      await exited;
      expect(child.signalCode).toBe("SIGKILL");
    } finally {
      child.kill("SIGKILL");
    }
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

  // Which home a daemon serves is what its launcher set, not whatever else it carries.
  const foreign = [
    ["an older build's, started from this home's session", () => olderDaemonEnv(otherHome, home)],
    ["one that names this home under a variable no daemon sets", () => ({ ...olderDaemonEnv(otherHome, otherHome), [`${OLD.envPrefixes[1]}_HOME`]: home })],
  ] as const;

  itReadsProcesses.each(foreign)("refuses another home's daemon: %s", async (_name, env) => {
    const gateway = await startListeningGateway("daemon", env());
    fs.writeFileSync(pidFile, String(gateway.pid));

    expect(() => stop(gateway.port)).toThrow(/owned by another hundredfold instance .*other-home/);
    fs.rmSync(pidFile);
    expect(getStatus(gateway.port)).toEqual({ running: false, pid: null });
    expect(() => stop(gateway.port)).toThrow(/owned by another hundredfold instance/);
    expect(alive(gateway.pid)).toBe(true);
  });

  itReadsProcesses("does not signal another home's daemon that a stale PID file names", async () => {
    const gateway = await startListeningGateway("daemon", olderDaemonEnv(otherHome, home));
    fs.writeFileSync(pidFile, String(gateway.pid));

    // A port it does not hold, so only whose it is can spare it.
    expect(stop(1)).toBe(false);
    expect(alive(gateway.pid)).toBe(true);
    expect(fs.existsSync(pidFile)).toBe(false);
  });

  itReadsProcesses("still refuses another home's older daemon", async () => {
    const gateway = await startListeningGateway("daemon", olderDaemonEnv(otherHome, otherHome));
    fs.writeFileSync(pidFile, String(gateway.pid));

    expect(() => stop(gateway.port)).toThrow(/owned by another hundredfold instance/);
    expect(alive(gateway.pid)).toBe(true);
  });
});
