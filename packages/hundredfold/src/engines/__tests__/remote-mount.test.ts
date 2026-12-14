import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Employee } from "../../shared/types.js";
import type { RemoteExecutionConfig } from "../../shared/config-types.js";
import type { WaitStartInfo } from "../remote-stage.js";

/**
 * The mount check before a remote spawn. A freshly booted host answers ssh
 * before its sshfs has connected, and while sshfs is connecting the mountpoint
 * is already a live FUSE mount on which a read blocks. The check used to look
 * once, spend a whole control budget on that blocked read and fail the turn as
 * "unreadable"; now a turn waits a bounded time, a blocked read is cut short on
 * the host, and the reason says which of timed out / missing / mismatched it was.
 *
 * `ssh` is replaced by a local `sh` that runs the remote command, so the real
 * sentinel read and remount run against a temporary directory standing in for
 * the mount. A FIFO stands in for the hung mount: `cat` on it blocks the same way.
 */

const hoisted = vi.hoisted(() => ({
  facts: "",
  notify: vi.fn<(message: string, onResult?: (sent: boolean) => void) => void>(),
  warn: vi.fn<(message: string) => void>(),
}));

vi.mock("../../sessions/operator-notification.js", () => ({ notifyOperatorChannel: hoisted.notify }));
vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: hoisted.warn } }));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: ((command: string, args: readonly string[], options: object) => {
      if (command !== "ssh") return actual.spawn(command, args as string[], options);
      const remote = args.slice(args.indexOf("--") + 2).join(" ");
      // The facts script travels as `sh -s` with the script on stdin.
      if (remote === "sh -s") return actual.spawn("sh", ["-c", `cat >/dev/null; printf '%s' '${hoisted.facts}'`], options);
      return actual.spawn("sh", ["-c", remote], options);
    }) as typeof actual.spawn,
  };
});

const { ensureRemoteReady, clearRemoteFactsCache, clearRemoteStagingCache } = await import("../remote-stage.js");
const { clearRemoteExposureReports, localSentinelValue, setSentinelReadTimeoutForTests } = await import("../remote-mount.js");
const { employeeRemoteTarget } = await import("../../shared/remote-target.js");
const { getPackageVersion } = await import("../../shared/version.js");

let tmp: string;
let mount: string;
let sentinel: string;
let remounts: string;
let remote: RemoteExecutionConfig;
let clock: number;
let sleeps: number;
let onSleep: (n: number) => void;
let announcements: WaitStartInfo[];

function target() {
  return employeeRemoteTarget({
    name: "remote-dev", displayName: "Remote Dev", department: "engineering", rank: "employee", engine: "claude",
    model: "opus", persona: "p", remoteHost: "box", remoteCwd: path.join(tmp, "root", "work"),
  } as Employee, { remoteRoot: remote.root, departmentOf: () => null })!;
}

function ready(opts: { waitForMount?: boolean; shouldAbort?: () => boolean } = { waitForMount: true }) {
  return ensureRemoteReady(target(), remote, {
    engine: "claude",
    allowWake: true,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      sleeps += 1;
      onSleep(sleeps);
    },
    onWaitStart: (info) => { announcements.push(info); },
    ...opts,
  });
}

const mountIt = () => {
  fs.rmSync(sentinel, { force: true });
  fs.writeFileSync(sentinel, `${localSentinelValue()}\n`);
};
const hangIt = () => execFileSync("mkfifo", [sentinel], { stdio: "ignore" });
const remountCount = () => (fs.existsSync(remounts) ? fs.readFileSync(remounts, "utf-8").split("\n").filter(Boolean).length : 0);
const reasonOf = (r: Awaited<ReturnType<typeof ready>>) => (r.ready ? "" : r.reason);

beforeEach(() => {
  clearRemoteFactsCache();
  clearRemoteStagingCache();
  clearRemoteExposureReports();
  hoisted.notify.mockReset();
  hoisted.warn.mockReset();
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "remote-mount-")));
  const host = path.join(tmp, "host");
  mount = path.join(tmp, "mount");
  sentinel = path.join(mount, ".hundredfold-mount-sentinel");
  remounts = path.join(tmp, "remounts");
  fs.mkdirSync(mount, { recursive: true });
  fs.mkdirSync(path.join(tmp, "root", "work"), { recursive: true });
  remote = { root: path.join(tmp, "root"), mount, mountWaitMs: 60_000, probeIntervalMs: 5_000 } as RemoteExecutionConfig;
  hoisted.facts = [
    `home=${host}`, `node=${process.execPath}`, `claude=${path.join(host, "claude")}`,
    `hundredfoldversion=${getPackageVersion()}`, `entrydir=${path.join(host, "entry")}`, "",
  ].join("\n");
  clock = 0;
  sleeps = 0;
  onSleep = () => {};
  announcements = [];
  setSentinelReadTimeoutForTests(1);
});

afterEach(() => {
  setSentinelReadTimeoutForTests(null);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("the remote mount check", { timeout: 30_000 }, () => {
  it("waits for a mount that comes up a few polls later, announcing the wait once", async () => {
    onSleep = (n) => { if (n === 3) mountIt(); };
    const readiness = await ready();
    expect(reasonOf(readiness)).toBe("");
    expect(readiness.ready).toBe(true);
    expect(sleeps).toBe(3);
    expect(clock).toBeLessThanOrEqual(60_000);
    // A reachable host whose mount is not up is announced, so the turn reads as
    // `waiting` (which the status reconciler leaves alone) rather than `running`.
    expect(announcements).toEqual([{ destination: "box", waking: false, waitingFor: "mount" }]);
  });

  const exposeRegistry = () => {
    fs.mkdirSync(path.join(mount, "sessions"), { recursive: true });
    // Unreadable on purpose: only its presence may be asked about.
    fs.writeFileSync(path.join(mount, "sessions", "registry.db"), "not opened", { mode: 0o000 });
  };
  const exposureWarnings = () => hoisted.warn.mock.calls.filter(([message]) => message.includes("databases are exported"));

  it("warns and alerts once per host when the registry shows through the mount, and still passes", async () => {
    mountIt();
    exposeRegistry();
    expect((await ready()).ready).toBe(true);
    expect((await ready()).ready).toBe(true);
    expect(exposureWarnings()).toHaveLength(1);
    expect(hoisted.notify).toHaveBeenCalledTimes(1);
    expect(hoisted.notify.mock.calls[0]![0]).toContain("exported to box");
    expect(hoisted.notify.mock.calls[0]![0]).toContain('docs/remote-execution.md, "Exporting a filtered home"');
  });

  it("tries the alert again, without a second warning, when it reached nobody", async () => {
    mountIt();
    exposeRegistry();
    hoisted.notify.mockImplementationOnce((_message, onResult) => onResult?.(false));
    await ready();
    await ready();
    await ready();
    expect(hoisted.notify).toHaveBeenCalledTimes(2);
    expect(exposureWarnings()).toHaveLength(1);
  });

  it("says nothing when the export leaves the databases out", async () => {
    mountIt();
    fs.mkdirSync(path.join(mount, "sessions"));
    expect((await ready()).ready).toBe(true);
    expect(exposureWarnings()).toEqual([]);
    expect(hoisted.notify).not.toHaveBeenCalled();
  });

  it("announces nothing when the mount is already up", async () => {
    mountIt();
    expect((await ready()).ready).toBe(true);
    expect(announcements).toEqual([]);
  });

  it("gives up once mountWaitMs is spent, saying the sentinel is missing", async () => {
    const readiness = await ready();
    expect(readiness.ready).toBe(false);
    expect(reasonOf(readiness)).toContain(`not mounted at ${mount} on box after waiting 60s (sentinel missing)`);
    expect(clock).toBe(60_000);
  });

  it("checks once when the caller does not wait for the mount", async () => {
    const readiness = await ready({});
    expect(reasonOf(readiness)).toContain("(sentinel missing)");
    expect(sleeps).toBe(0);
    expect(announcements).toEqual([]);
  });

  it("cuts a hung read short on the host and keeps polling", async () => {
    hangIt();
    onSleep = (n) => { if (n === 1) mountIt(); };
    const startedAt = Date.now();
    const readiness = await ready();
    expect(readiness.ready).toBe(true);
    expect(sleeps).toBe(1);
    // One 1s remote read timeout, far inside the 60s control budget.
    expect(Date.now() - startedAt).toBeLessThan(10_000);
  });

  it("reports a mount that stays hung as timed out, remounting only once the wait is spent", async () => {
    hangIt();
    remote = { ...remote, mountWaitMs: 10_000, remountCommand: `echo run >> '${remounts}'` };
    const readiness = await ready();
    expect(reasonOf(readiness)).toContain(
      "reading the sentinel timed out after 1s, so the mount is hung or still connecting; remountCommand did not clear it",
    );
    expect(reasonOf(readiness)).not.toContain("unreadable");
    // Not over a mount that might only be slow: once, after the reads at 0, 5s and 10s.
    expect(remountCount()).toBe(1);
    expect(sleeps).toBe(2);
  });

  it("lets a remountCommand clear a mount that hung for the whole wait", async () => {
    hangIt();
    const source = path.join(tmp, "sentinel-source");
    fs.writeFileSync(source, `${localSentinelValue()}\n`);
    remote = { ...remote, mountWaitMs: 5_000, remountCommand: `echo run >> '${remounts}'; rm -f '${sentinel}'; cp '${source}' '${sentinel}'` };
    const readiness = await ready();
    expect(reasonOf(readiness)).toBe("");
    expect(remountCount()).toBe(1);
  });

  it("refuses some other directory's sentinel after one remount, without waiting", async () => {
    fs.writeFileSync(sentinel, "not-this-gateway\n");
    remote = { ...remote, remountCommand: `echo run >> '${remounts}'` };
    const readiness = await ready();
    expect(reasonOf(readiness)).toContain("(sentinel mismatched)");
    expect(remountCount()).toBe(1);
    expect(sleeps).toBe(0);
  });

  it("remounts and passes when remountCommand brings the mount up", async () => {
    const source = path.join(tmp, "sentinel-source");
    fs.writeFileSync(source, `${localSentinelValue()}\n`);
    remote = { ...remote, remountCommand: `echo run >> '${remounts}'; cp '${source}' '${sentinel}'` };
    const readiness = await ready();
    expect(readiness.ready).toBe(true);
    expect(remountCount()).toBe(1);
  });

  it("runs remountCommand once for two turns starting together on one host", async () => {
    const source = path.join(tmp, "sentinel-source");
    fs.writeFileSync(source, `${localSentinelValue()}\n`);
    remote = { ...remote, remountCommand: `echo run >> '${remounts}'; sleep 1; cp '${source}' '${sentinel}'` };
    const [a, b] = await Promise.all([ready(), ready()]);
    expect([a.ready, b.ready]).toEqual([true, true]);
    expect(remountCount()).toBe(1);
  });

  it("ends an announced mount wait when the session is stopped", async () => {
    const readiness = await ready({ waitForMount: true, shouldAbort: () => true });
    expect(reasonOf(readiness)).toBe("cancelled while waiting for the remote host's mount");
    expect(announcements).toHaveLength(1);
    expect(sleeps).toBe(0);
  });

  it("gives turns arriving during a wait the same answer instead of a wait each", async () => {
    remote = { ...remote, remountCommand: `echo run >> '${remounts}'; exit 1` };
    const [a, b] = await Promise.all([ready(), ready()]);
    expect([a.ready, b.ready]).toEqual([false, false]);
    expect(reasonOf(b)).toBe(reasonOf(a));
    // One shared 60s wait, not one after the other; both turns were told.
    expect(clock).toBe(60_000);
    expect(announcements).toHaveLength(2);
  });
});
