import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  currentCursor, GRANT_COLUMNS, GRANT_SELECT, grantsStateDir, hostCpus, isGatewayId, newGatewayId, nextNumber, openGrantsDb,
  readHostHealth, readPolicies, refreshSessionEnv, removePolicy, revisionOf, sessionEnvPath, withPoliciesLocked, writeHostHealth,
  writePolicy,
} from "../host-state.js";
import type { GrantRow, HostPolicy } from "../types.js";

const A = "aaaaaaaa";
const B = "bbbbbbbb";
/** What `PRAGMA synchronous` reads as while every commit is flushed: a power cut then loses none. */
const FULL = 2;
const posix = process.platform !== "win32";

const enforced: HostPolicy = {
  version: 1, backend: "enforced", grantCpus: null, grantSize: null, sessionCpus: 3, sessionsCpus: null,
  containerCpus: null, atOnce: null, waitMinutes: null, runMinutes: null, command: null, wrap: true, heavy: [],
};

let root: string;
let dir: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "grants-state-"));
  dir = path.join(root, "grants");
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("grantsStateDir", () => {
  it("ignores HOME and XDG_STATE_HOME", () => {
    const before = { HOME: process.env.HOME, XDG_STATE_HOME: process.env.XDG_STATE_HOME };
    const real = grantsStateDir();
    try {
      process.env.HOME = root;
      process.env.XDG_STATE_HOME = root;
      expect(grantsStateDir()).toBe(real);
      expect(real.startsWith(os.userInfo().homedir)).toBe(true);
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

describe("hostCpus", () => {
  it("counts the machine's CPUs", () => {
    expect(hostCpus()).toBe(os.cpus().length);
  });
});

describe("policies", () => {
  it("keeps one file per gateway, owner-only, and leaves no temp file", () => {
    writePolicy(dir, B, { ...enforced, sessionCpus: 9 });
    writePolicy(dir, A, enforced);
    writePolicy(dir, A, { ...enforced, sessionCpus: 5 });
    expect([...readPolicies(dir).keys()]).toEqual([A, B]);
    expect(readPolicies(dir).get(A)?.sessionCpus).toBe(5);
    expect(fs.readdirSync(path.join(dir, "policies")).sort()).toEqual([`${A}.json`, `${B}.json`]);
    if (posix) {
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(path.join(dir, "policies", `${A}.json`)).mode & 0o777).toBe(0o600);
    }
    removePolicy(dir, A);
    removePolicy(dir, A);
    expect([...readPolicies(dir).keys()]).toEqual([B]);
  });

  it("has none before anything is written", () => {
    expect(readPolicies(dir).size).toBe(0);
  });

  it("refuses a gateway id that could leave the folder", () => {
    expect(() => writePolicy(dir, "../../etc", enforced)).toThrow(/gateway/);
    expect(isGatewayId(newGatewayId())).toBe(true);
    expect(isGatewayId("ABCDEF01")).toBe(false);
  });

  it("passes over other files and names a policy it cannot read", () => {
    writePolicy(dir, A, enforced);
    fs.writeFileSync(path.join(dir, "policies", "notes.json"), "not a policy");
    fs.writeFileSync(path.join(dir, "policies", `${A}.json.123.tmp`), "{");
    expect([...readPolicies(dir).keys()]).toEqual([A]);
    fs.writeFileSync(path.join(dir, "policies", `${B}.json`), "{");
    expect(() => readPolicies(dir)).toThrow(`policies/${B}.json`);
  });
});

/** What the session prelude gets when it sources the file. */
function sourced(): string[] {
  const script = '. "$1"; printf "%s\\n%s\\n" "$session_cpus" "$bin_dir"';
  return execFileSync("sh", ["-c", script, "sh", sessionEnvPath(dir)], { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"] }).split("\n").slice(0, 2);
}

describe("session.env", () => {
  it.skipIf(!posix)("is two assignments sh can source, whatever the folder is called", () => {
    writePolicy(dir, A, enforced);
    writePolicy(dir, B, { ...enforced, sessionCpus: 7 });
    const binDir = "/opt/some one's $HOME `tools`/bin";
    refreshSessionEnv(dir, 64, binDir);
    expect(sourced()).toEqual(["3", binDir]);
    refreshSessionEnv(dir, 64, null);
    expect(sourced()).toEqual(["3", ""]);
  });

  it("says no limit for a command host and a 0 allowance", () => {
    const first = () => fs.readFileSync(sessionEnvPath(dir), "utf-8").split("\n")[0];
    writePolicy(dir, A, { ...enforced, backend: "command" });
    refreshSessionEnv(dir, 64, null);
    expect(first()).toBe("session_cpus=0");
    writePolicy(dir, A, { ...enforced, sessionCpus: 0 });
    refreshSessionEnv(dir, 64, null);
    expect(first()).toBe("session_cpus=0");
  });

  it("keeps the enforced gateway's allowance when another sets a different backend", () => {
    writePolicy(dir, A, enforced);
    writePolicy(dir, B, { ...enforced, backend: "command", sessionCpus: 1 });
    refreshSessionEnv(dir, 64, null);
    expect(fs.readFileSync(sessionEnvPath(dir), "utf-8")).toContain("session_cpus=3\n");
  });

  it("gives no allowance, and keeps none from before, while a policy cannot be read", () => {
    writePolicy(dir, A, enforced);
    writePolicy(dir, B, enforced);
    refreshSessionEnv(dir, 64, null);
    fs.writeFileSync(path.join(dir, "policies", `${B}.json`), "{");
    removePolicy(dir, A);
    refreshSessionEnv(dir, 64, "/opt/bin");
    expect(fs.readFileSync(sessionEnvPath(dir), "utf-8")).toBe("session_cpus=0\nbin_dir='/opt/bin'\n");
  });

  it("is removed with the last policy", () => {
    writePolicy(dir, A, enforced);
    writePolicy(dir, B, enforced);
    refreshSessionEnv(dir, 64, null);
    removePolicy(dir, A);
    refreshSessionEnv(dir, 64, null);
    expect(fs.existsSync(sessionEnvPath(dir))).toBe(true);
    removePolicy(dir, B);
    refreshSessionEnv(dir, 64, null);
    expect(fs.existsSync(sessionEnvPath(dir))).toBe(false);
  });
});

describe("the policies lock", () => {
  /** Another process that takes the lock, writes what it was told, and holds it until it is ended. */
  async function holder() {
    const script = `
      import Database from "better-sqlite3";
      const lock = new Database(process.argv[1]);
      lock.exec("BEGIN EXCLUSIVE");
      process.stdout.write("held");
      setTimeout(() => lock.close(), 60_000); // named here, or it is collected and the lock goes`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script, path.join(dir, "policies.lock")], {
      stdio: ["ignore", "pipe", "inherit"], cwd: import.meta.dirname,
    });
    await new Promise((resolve) => child.stdout.once("data", resolve));
    return child;
  }

  it("keeps a second process out until the first is done, however it ends", async () => {
    writePolicy(dir, A, enforced);
    const child = await holder();
    const ended = new Promise((resolve) => child.once("exit", resolve));
    const releasedAt = Date.now() + 400;
    // Ended by a process of its own: waiting for the lock blocks this one.
    spawn(process.execPath, ["-e", `setTimeout(() => process.kill(${child.pid}, "SIGKILL"), 400)`], { stdio: "ignore" });
    const ranAt = withPoliciesLocked(dir, () => Date.now());
    expect(ranAt).toBeGreaterThanOrEqual(releasedAt - 5);
    await ended;
  });

  it("gives back the result, and the lock when the work throws", () => {
    expect(() => withPoliciesLocked(dir, () => { throw new Error("no"); })).toThrow("no");
    expect(withPoliciesLocked(dir, () => 7)).toBe(7);
  });
});

describe("host health", () => {
  it("is unchecked until a check is written, and again when the file is no use", () => {
    expect(readHostHealth(dir)).toBeNull();
    const health = { state: "not-working" as const, reason: "no user manager", checkedAt: 5, bootId: null, policy: "p" };
    writeHostHealth(dir, health);
    expect(readHostHealth(dir)).toEqual(health);
    fs.writeFileSync(path.join(dir, "health.json"), "{");
    expect(readHostHealth(dir)).toBeNull();
  });
});

describe("grants.db", () => {
  it.skipIf(process.platform !== "linux")("is never opened on a network filesystem", () => {
    const statfs = vi.spyOn(fs, "statfsSync").mockReturnValue({ type: 0x6969 } as ReturnType<typeof fs.statfsSync>);
    try {
      expect(() => openGrantsDb(dir)).toThrow(/on a nfs .* filesystem/);
      expect(fs.existsSync(path.join(dir, "grants.db"))).toBe(false);
    } finally {
      statfs.mockRestore();
    }
  });

  it("is a WAL database whose rows read back as GrantRow", () => {
    const database = openGrantsDb(dir);
    try {
      expect(database.pragma("journal_mode", { simple: true })).toBe("wal");
      expect(database.pragma("synchronous", { simple: true })).toBe(FULL);
      const row: GrantRow = {
        id: "0123456789abcdef", seq: 1, gateway: null, session: null, employee: null, todo: null, cwd: "/work",
        command: "make test", requestKey: "k", cpusAsked: 8, cpus: null, backend: "enforced", state: "queued",
        askedAt: 10, seenAt: 11, startedAt: null, endedAt: null, exitCode: null, cpuMs: null, reason: null,
        callerPid: 42, callerStart: "99", unit: null, bootId: null, revision: 1,
      };
      const fields = Object.keys(GRANT_COLUMNS) as (keyof GrantRow)[];
      database
        .prepare(`INSERT INTO grants (${fields.map((f) => GRANT_COLUMNS[f]).join(", ")}) VALUES (${fields.map((f) => `@${f}`).join(", ")})`)
        .run(row);
      expect(database.prepare(`SELECT ${GRANT_SELECT} FROM grants`).get()).toEqual(row);
    } finally {
      database.close();
    }
  });

  it("counts seq and revision apart from the rows, across openings", () => {
    const first = openGrantsDb(dir);
    expect([nextNumber(first, "seq"), nextNumber(first, "seq"), nextNumber(first, "revision")]).toEqual([1, 2, 1]);
    first.close();
    const second = openGrantsDb(dir);
    expect(nextNumber(second, "seq")).toBe(3);
    second.close();
  });

  it("keeps its id, and reads a cursor of another database as the beginning", () => {
    const first = openGrantsDb(dir);
    nextNumber(first, "revision");
    nextNumber(first, "revision");
    const cursor = currentCursor(first);
    expect(cursor).toMatch(/^[0-9a-f]{16}:2$/);
    expect(revisionOf(first, cursor)).toBe(2);
    for (const other of ["", "2", "0:2", `${cursor}0`, cursor.replace(/2$/, "x")]) expect(revisionOf(first, other)).toBe(0);
    first.close();
    const again = openGrantsDb(dir);
    expect(currentCursor(again)).toBe(cursor);
    again.close();
    for (const name of fs.readdirSync(dir).filter((file) => file.startsWith("grants.db"))) fs.rmSync(path.join(dir, name));
    const made = openGrantsDb(dir);
    nextNumber(made, "revision");
    nextNumber(made, "revision");
    expect(revisionOf(made, cursor)).toBe(0);
    made.close();
  });
});
