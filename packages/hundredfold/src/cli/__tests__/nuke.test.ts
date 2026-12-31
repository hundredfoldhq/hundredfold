import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { olderDaemonEnv } from "../../gateway/__tests__/helpers/stand-in-gateway.js";
import { readProcessIdentity } from "../../gateway/recorded-process.js";
import { resolveHomeIdentity } from "../../shared/paths.js";
import { loadInstances, saveInstances } from "../instances.js";
import { runNuke } from "../nuke.js";

const NAME = "nuke-target";
const IDLE = "setInterval(() => {}, 1000);";
const LISTEN = "const s = require('net').createServer().listen(0, '127.0.0.1', () => console.log(s.address().port));";

let root: string;
let home: string;
let output: string[];
let children: ChildProcess[];

/** A child that carries no instance home unless one is given. */
function start(args: string[], env: Record<string, string> = {}): ChildProcess {
  const child = spawn(process.execPath, args, {
    env: { PATH: process.env.PATH ?? "", ...env },
    stdio: ["ignore", "pipe", "ignore"],
  });
  children.push(child);
  return child;
}

/** A process whose command line is that of a detached gateway, started under `homeEnv`. */
function startDaemonLike(homeEnv: string): ChildProcess {
  const entry = path.join(root, "daemon-entry.js");
  fs.writeFileSync(entry, IDLE);
  return start([entry], { HUNDREDFOLD_HOME: homeEnv });
}

const writePidFile = (child: ChildProcess): void => fs.writeFileSync(path.join(home, "gateway.pid"), String(child.pid));

/** As a released build writes it, or with `identities`, as this one does. */
const writeRecord = (child: ChildProcess, port: number, identities?: Record<string, string>): void => fs.writeFileSync(
  path.join(home, "gateway.json"),
  JSON.stringify({ pid: child.pid, port, host: "127.0.0.1", secret: "test", home: resolveHomeIdentity(home), identities }),
);

/** A process whose command line is that of a foreground `start`, with a shell's environment. */
function startForegroundLike(env: Record<string, string> = {}): ChildProcess {
  const entry = path.join(root, "hundredfold.js");
  fs.writeFileSync(entry, IDLE);
  return start([entry, "start"], env);
}

/** Waits for the process to be the program it was spawned as. */
const spawned = async (child: ChildProcess): Promise<ChildProcess> => {
  await once(child, "spawn");
  return child;
};

/** Answers a refusal: `nuke` exits, and says why. */
async function refusedNuke(): Promise<string> {
  const errors: string[] = [];
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
  vi.spyOn(console, "error").mockImplementation((line: unknown) => { errors.push(String(line)); });
  await expect(nuke(NAME)).rejects.toThrow("exit 1");
  return errors.join("\n");
}

/**
 * Records every signal and delivers it only to a child of this test: a PID file read wrongly
 * can name a process group, or every process the user owns.
 */
function guardSignals(): void {
  const deliver = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((pid, signal) =>
    signal === 0 || children.some((child) => child.pid === pid) ? deliver(pid, signal) : true);
}

/** Runs `nuke` and answers its question, noting what had been signalled by the time it was asked. */
async function nuke(answer: string, whileAsked = (): void => {}): Promise<{ signalledBeforeAnswer: number[] }> {
  let signalledBeforeAnswer: number[] = [];
  vi.spyOn(readline, "createInterface").mockReturnValue({
    question: (_question: string, reply: (value: string) => void) => {
      signalledBeforeAnswer = signalled();
      whileAsked();
      reply(answer);
    },
    close: () => {},
  } as unknown as readline.Interface);
  await runNuke(NAME);
  return { signalledBeforeAnswer };
}

/** Pids that were sent anything but the signal 0 existence check. */
const signalled = (): number[] => vi.mocked(process.kill).mock.calls.filter(([, signal]) => signal !== 0).map(([pid]) => pid);

const registered = (): boolean => loadInstances().some((instance) => instance.name === NAME);

describe("runNuke and the process in gateway.pid", { timeout: 30_000 }, () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "nuke-"));
    home = path.join(root, "home");
    fs.mkdirSync(home);
    vi.stubEnv("HUNDREDFOLD_INSTANCES_REGISTRY", path.join(root, "instances.json"));
    saveInstances([{ name: NAME, port: 7999, home, createdAt: new Date().toISOString() }]);
    children = [];
    output = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => { output.push(String(line)); });
    guardSignals();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const child of children) child.kill("SIGKILL");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("leaves an unrelated process alone when the answer is no", async () => {
    writePidFile(start(["-e", IDLE]));

    await nuke("no");

    expect(signalled()).toEqual([]);
    expect(fs.existsSync(home)).toBe(true);
    expect(registered()).toBe(true);
    expect(output.join("\n")).toContain("will not be stopped");
  });

  it("deletes the instance without signalling an unrelated process", async () => {
    writePidFile(start(["-e", IDLE]));

    await nuke(NAME);

    expect(signalled()).toEqual([]);
    expect(fs.existsSync(home)).toBe(false);
    expect(registered()).toBe(false);
  });

  // After a reboot both files still name the number, and something else has it.
  it("does not take the gateway's own stale record as proof", async () => {
    const stranger = start(["-e", IDLE]);
    writePidFile(stranger);
    writeRecord(stranger, 7999);

    await nuke(NAME);

    expect(signalled()).toEqual([]);
  });

  // Windows offers neither a process's environment nor its command line.
  it("stops the process that the record names and that holds the recorded port", async () => {
    const gateway = start(["-e", LISTEN]);
    const [chunk] = await once(gateway.stdout!, "data");
    writePidFile(gateway);
    writeRecord(gateway, Number(String(chunk).trim()));

    const { signalledBeforeAnswer } = await nuke(NAME);

    expect(signalledBeforeAnswer).toEqual([]);
    expect(signalled()).toEqual([gateway.pid]);
    expect(fs.existsSync(home)).toBe(false);
  });

  it("deletes nothing when the gateway it said it would stop can no longer be told apart", async () => {
    const gateway = start(["-e", LISTEN]);
    const [chunk] = await once(gateway.stdout!, "data");
    writePidFile(gateway);
    writeRecord(gateway, Number(String(chunk).trim()));
    vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
    vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(nuke(NAME, () => fs.rmSync(path.join(home, "gateway.json")))).rejects.toThrow("exit 1");

    expect(signalled()).toEqual([]);
    expect(fs.existsSync(home)).toBe(true);
    expect(registered()).toBe(true);
  });

  describe.skipIf(process.platform === "win32")("a process whose environment can be read", () => {
    it("stops the instance's gateway, and only once the answer is given", async () => {
      const gateway = startDaemonLike(home);
      writePidFile(gateway);

      const { signalledBeforeAnswer } = await nuke(NAME);

      expect(signalledBeforeAnswer).toEqual([]);
      expect(signalled()).toEqual([gateway.pid]);
      expect(fs.existsSync(home)).toBe(false);
      expect(output.join("\n")).toContain("will be stopped first");
    });

    it("leaves the instance's gateway running when the answer is no", async () => {
      writePidFile(startDaemonLike(home));

      await nuke("no");

      expect(signalled()).toEqual([]);
    });

    // Whatever the instance's agents start inherits its home.
    it("does not signal a process that only inherited the instance's home", async () => {
      writePidFile(start(["-e", IDLE], { HUNDREDFOLD_HOME: home }));

      await nuke(NAME);

      expect(signalled()).toEqual([]);
    });

    it.skipIf(process.platform !== "linux")("does not signal another instance's gateway", async () => {
      writePidFile(startDaemonLike(path.join(root, "other-home")));

      await nuke(NAME);

      expect(signalled()).toEqual([]);
    });

    it("stops an older build's daemon that inherited another home", async () => {
      const entry = path.join(root, "daemon-entry.js");
      fs.writeFileSync(entry, IDLE);
      const gateway = await spawned(start([entry], olderDaemonEnv(home, path.join(root, "other-home")) as Record<string, string>));
      writePidFile(gateway);

      await nuke(NAME);

      expect(signalled()).toEqual([gateway.pid]);
      expect(fs.existsSync(home)).toBe(false);
    });

    // A foreground gateway writes no PID file, and keeps its shell's environment whatever `-i` chose.
    it.each([["a plain shell", false], ["another instance's shell", true]] as const)("stops a foreground gateway started from %s", async (_name, inherited) => {
      const env: Record<string, string> = inherited ? { HUNDREDFOLD_HOME: path.join(root, "other-home") } : {};
      const gateway = await spawned(startForegroundLike(env));
      writeRecord(gateway, 7999, { [gateway.pid!]: readProcessIdentity(gateway.pid!)! });

      await nuke(NAME);

      expect(output.join("\n")).toContain("will be stopped first");
      expect(signalled()).toEqual([gateway.pid]);
      expect(fs.existsSync(home)).toBe(false);
    });

    // A released build's record holds no identity, and until it listens there is no port to show it.
    it("deletes nothing beside a gateway that may be running and cannot be shown to be", async () => {
      writeRecord(await spawned(startForegroundLike()), 7999);

      expect(await refusedNuke()).toContain(`hundredfold -i ${NAME} stop`);
      expect(signalled()).toEqual([]);
      expect(fs.existsSync(home)).toBe(true);
      expect(registered()).toBe(true);
    });

    it("does not signal another instance's foreground gateway that the PID file names", async () => {
      writePidFile(await spawned(startForegroundLike({ HUNDREDFOLD_HOME: path.join(root, "other-home") })));

      await refusedNuke();

      expect(signalled()).toEqual([]);
      expect(fs.existsSync(home)).toBe(true);
    });
  });

  it.each(["0", "-1", "not a pid"])("signals nothing for a PID file that reads %s", async (content) => {
    fs.writeFileSync(path.join(home, "gateway.pid"), content);

    await nuke(NAME);

    expect(signalled()).toEqual([]);
    expect(fs.existsSync(home)).toBe(false);
  });
});
