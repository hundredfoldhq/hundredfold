import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startListener, startStandInForeground, startStandInForwarder, startStandInGateway, startStandInOlderDaemon, startStranger, startZombie, stopStandIns } from "./helpers/stand-in-gateway.js";

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "home-gateway-")));
const home = path.join(root, "home");
fs.mkdirSync(home);
const previous = { home: process.env.HUNDREDFOLD_HOME, registry: process.env.HUNDREDFOLD_INSTANCES_REGISTRY };
process.env.HUNDREDFOLD_HOME = home;
process.env.HUNDREDFOLD_INSTANCES_REGISTRY = path.join(root, "instances.json");

const { isGatewayPidOfHome, isHomeGatewayRunning } = await import("../home-gateway.js");
const { writeGatewayInfo } = await import("../gateway-info-writer.js");
const { getStatus } = await import("../lifecycle.js");
const { runList } = await import("../../cli/list.js");
const { runRemove } = await import("../../cli/remove.js");
const { loadInstances, saveInstances } = await import("../../cli/instances.js");

/** Above the largest pid Linux or macOS hands out. */
const NO_SUCH_PID = 2 ** 30;
/** A port nothing listens on, so status has only the PID file to go by. */
const PORT = 1;
const NAME = "other-instance";
const itReadsCommands = it.skipIf(process.platform === "win32");
const itNeedsProc = it.skipIf(process.platform !== "linux");

const recordFile = path.join(home, "gateway.json");
const writePidFile = (pid: number): void => fs.writeFileSync(path.join(home, "gateway.pid"), String(pid));
const writeRecord = (record: object): void => fs.writeFileSync(recordFile, JSON.stringify({ port: PORT, secret: "s", ...record }));
/** Older than a gateway takes to start. */
const ageRecord = (): void => fs.utimesSync(recordFile, new Date(0), new Date(0));
/** What a crash leaves: a record that kept an identity for a process of an earlier boot. */
const writeCrashRecord = (pid: number): void => writeRecord({ pid, identities: { [pid]: "an earlier boot:1" } });

let printed: string[];

beforeEach(() => {
  fs.rmSync(recordFile, { force: true });
  fs.rmSync(path.join(home, "gateway.pid"), { force: true });
  printed = [];
  vi.spyOn(console, "log").mockImplementation((...args) => { printed.push(args.join(" ")); });
  vi.spyOn(console, "error").mockImplementation((...args) => { printed.push(args.join(" ")); });
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  saveInstances([{ name: NAME, port: PORT, home, createdAt: "2026-01-01T00:00:00.000Z" }]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await stopStandIns();
});
afterAll(() => {
  if (previous.home === undefined) delete process.env.HUNDREDFOLD_HOME;
  else process.env.HUNDREDFOLD_HOME = previous.home;
  if (previous.registry === undefined) delete process.env.HUNDREDFOLD_INSTANCES_REGISTRY;
  else process.env.HUNDREDFOLD_INSTANCES_REGISTRY = previous.registry;
  fs.rmSync(root, { recursive: true, force: true });
});

const listedStatus = async (): Promise<string | undefined> => {
  printed = [];
  await runList();
  return printed.find((line) => line.includes(NAME))?.match(/running|stopped/)?.[0];
};
const removed = async (): Promise<boolean> => {
  await runRemove(NAME, {}).catch((error: Error) => { if (error.message !== "exit 1") throw error; });
  return !loadInstances().some((instance) => instance.name === NAME);
};

describe.each([
  ["a crash record naming the same pid", (pid: number) => writeCrashRecord(pid)],
  ["a crash record naming another pid", () => writeCrashRecord(NO_SUCH_PID)],
  ["a record without identities naming another pid", () => writeRecord({ pid: NO_SUCH_PID })],
  ["no record", () => {}],
])("a stranger's pid in gateway.pid beside %s", (_name, seed) => {
  let pid: number;
  beforeEach(async () => {
    pid = await startStranger();
    seed(pid);
    writePidFile(pid);
  });

  // Elsewhere the command line is read from ps, or not at all.
  itNeedsProc("is not a running gateway to status, list or remove", async () => {
    expect(getStatus(PORT)).toEqual({ running: false, pid });
    expect(await listedStatus()).toBe("stopped");
    expect(await removed()).toBe(true);
  });
});

const runningBeside: Array<[string, (pid: number) => void]> = [
  ["its own record", (pid: number) => { writeGatewayInfo(recordFile, { port: PORT, pid }); }],
  ["no record yet", () => {}],
  ["a crash record naming another pid", () => writeCrashRecord(NO_SUCH_PID)],
  ["a record without identities", (pid: number) => writeRecord({ pid })],
  // A daemon given the dead one's number after a reboot, before it has written its own record. Windows records no identity to disown it by.
  ...(process.platform === "win32" ? [] : [["a crash record naming its own pid", (pid: number) => writeCrashRecord(pid)] satisfies [string, (pid: number) => void]]),
];
describe.each(runningBeside)("a running gateway with %s", (_name, seed) => {
  let pid: number;
  beforeEach(async () => {
    pid = await startStandInGateway(home);
    seed(pid);
    writePidFile(pid);
  });

  it("is running to status, list and remove", async () => {
    expect(getStatus(PORT)).toEqual({ running: true, pid });
    expect(await listedStatus()).toBe("running");
    expect(await removed()).toBe(false);
    // "may still be running" where it cannot be shown to be the gateway, as on Windows before its port is up.
    expect(printed.join("\n")).toMatch(/still (be )?running/);
  });
});

describe("a gateway with no PID file", () => {
  it("is found by its record, as a foreground one is", async () => {
    const pid = await startStandInGateway(home);
    writeGatewayInfo(recordFile, { port: PORT, pid });

    expect(await listedStatus()).toBe("running");
    expect(await removed()).toBe(false);
  });
});

/** What every release so far wrote: the record of a gateway already running as this build is installed names no identity. */
describe("a gateway whose record holds no identity", () => {
  const isRunning = async (pid: number, port = PORT): Promise<void> => {
    writeRecord({ pid, port });
    ageRecord();
    expect(await listedStatus()).toBe("running");
    expect(await removed()).toBe(false);
  };

  itReadsCommands("is seen when it was started by the older command name", async () => {
    await isRunning(await startStandInForwarder());
  });

  itNeedsProc("is seen when an older build's daemon inherited another home from the session that started it", async () => {
    await isRunning(await startStandInOlderDaemon(home, path.join(root, "session-home")));
  });

  it("is seen by the port it holds when its command is not one we know", async () => {
    const { pid, port } = await startListener();
    await isRunning(pid, port);
  });

  itReadsCommands("is seen by a caller that deletes the home when it is another user's", async () => {
    const gateway = await startStandInForwarder();
    const stranger = await startStranger();
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("not permitted"), { code: "EPERM" }); });

    expect(isGatewayPidOfHome(home, gateway, { ifUnreadable: true })).toBe(true);
    // Nothing holds the port. Elsewhere lsof does not say so of a process it may not look into.
    if (process.platform === "linux") {
      writeRecord({ pid: stranger });
      expect(isGatewayPidOfHome(home, stranger, { ifUnreadable: true })).toBe(false);
    }
  });

  itNeedsProc("is not a process that has ended and is not yet collected", async () => {
    const pid = await startZombie();
    writeRecord({ pid });
    writePidFile(pid);

    expect(isHomeGatewayRunning(home, { ifUnreadable: true })).toBe(false);
  });
});

describe("what remove says to do about a running gateway", () => {
  const said = (): string => printed.join("\n");

  itReadsCommands("lets it finish once followed, when the record names a gateway that cannot be shown to be the instance's", async () => {
    // Another instance's foreground gateway, holding the number a stale record of a released build names.
    const pid = await startStandInForeground(path.join(root, "shell-home"));
    writeRecord({ pid });

    expect(await removed()).toBe(false);
    expect(said()).toContain(`Process ${pid}, named by ${recordFile}, cannot be shown to be its gateway`);
    expect(said()).toContain(`If it is not, delete ${recordFile}`);
    expect(said()).not.toContain(`hundredfold -i ${NAME} stop`);

    fs.rmSync(recordFile);
    expect(await removed()).toBe(true);
    expect(() => process.kill(pid, 0)).not.toThrow();
  });

  it("is to run stop, for one shown to be its gateway", async () => {
    writeGatewayInfo(recordFile, { port: PORT, pid: await startStandInGateway(home) });

    expect(await removed()).toBe(false);
    expect(said()).toContain(`Stop it first with: hundredfold -i ${NAME} stop`);
  });

  it("is to stop it as its owner, for another user's", async () => {
    const pid = await startStandInGateway(home);
    writeGatewayInfo(recordFile, { port: PORT, pid });
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("not permitted"), { code: "EPERM" }); });

    expect(await removed()).toBe(false);
    if (process.platform !== "win32") expect(said()).toContain(`process ${pid} belongs to another user`);
  });
});

describe("whose gateway a pid is", () => {
  itNeedsProc("is not this home's when it is another home's daemon", async () => {
    const pid = await startStandInGateway(path.join(root, "elsewhere"));

    expect(isGatewayPidOfHome(home, pid)).toBe(false);
  });

  it("is this home's for a foreground start whose environment names the launching shell's home", async () => {
    const pid = await startStandInForeground(path.join(root, "shell-home"));
    writeRecord({ pid });

    expect(isHomeGatewayRunning(home)).toBe(true);
    expect(await removed()).toBe(false);
  });

  it("is not another home's when a copied record names it", async () => {
    const pid = await startStandInGateway(home);
    writeRecord({ pid, home: path.join(root, "elsewhere") });
    writePidFile(pid);

    expect(isHomeGatewayRunning(home)).toBe(false);
  });

  it("is never this process, nor anything that is not a pid", () => {
    for (const pid of [process.pid, 0, -1, 1.5, Number.NaN, undefined, "7"]) expect(isGatewayPidOfHome(home, pid)).toBe(false);
  });
});
