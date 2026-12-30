import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startStandInForeground, startStandInGateway, startStranger, stopStandIns } from "./helpers/stand-in-gateway.js";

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
const itNeedsProc = it.skipIf(process.platform !== "linux");

const recordFile = path.join(home, "gateway.json");
const writePidFile = (pid: number): void => fs.writeFileSync(path.join(home, "gateway.pid"), String(pid));
const writeRecord = (record: object): void => fs.writeFileSync(recordFile, JSON.stringify({ port: PORT, secret: "s", ...record }));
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

describe.each([
  ["its own record", (pid: number) => { writeGatewayInfo(recordFile, { port: PORT, pid }); }],
  ["no record yet", () => {}],
  ["a crash record naming another pid", () => writeCrashRecord(NO_SUCH_PID)],
  ["a record without identities", (pid: number) => writeRecord({ pid })],
  // A daemon given the dead one's number after a reboot, before it has written its own record.
  ["a crash record naming its own pid", (pid: number) => writeCrashRecord(pid)],
])("a running gateway with %s", (_name, seed) => {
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
    expect(printed.join("\n")).toContain("still running");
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
