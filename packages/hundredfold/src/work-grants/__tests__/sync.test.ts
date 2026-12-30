/** `grant sync`, the gateway's call. The limits are tried on real user units where there are any. Needs `dist/`. */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { policyFingerprint } from "../check.js";
import { sessionEnvPath, writeHostHealth } from "../host-state.js";
import { bootId } from "../host.js";
import { FAILED_CHECK_KEPT_MS, isStale } from "../sync.js";
import type { CheckReport, HostPolicy, SyncResponse } from "../types.js";
import { commandPolicy, policy, TestHost, until } from "./grant-helpers.js";
import { inSession, removeUnits, sliceDir, whyNoSystemd } from "./systemd-helpers.js";

const posix = process.platform !== "win32";
const skipped = whyNoSystemd();
const real = skipped === null;

let host: TestHost;
beforeEach(() => {
  host = new TestHost();
});
afterEach(() => {
  host.dispose();
  if (real) removeUnits(host.unitPrefix);
});

type Changes = { cursor?: string; live?: string[]; gateway?: string; env?: NodeJS.ProcessEnv };

async function sync(value: HostPolicy | null, { env, ...changes }: Changes = {}): Promise<SyncResponse> {
  const request = { gateway: host.gateway, policy: value, cursor: "", live: [], ...changes };
  const found = await host.start(["sync"], { env, input: JSON.stringify(request) }).done;
  expect(found.status, found.stderr).toBe(0);
  return JSON.parse(found.stdout) as SyncResponse;
}

describe("a recorded check", () => {
  const checkedAt = 1_000_000;
  const stale = (state: "ready" | "not-working", after: number, policy = "p", boot = "b") =>
    isStale({ state, reason: null, checkedAt, bootId: "b", policy: "p" }, policy, boot, checkedAt + after);

  it("stands until the policies or the boot change, a failed one for five minutes at most", () => {
    expect(FAILED_CHECK_KEPT_MS).toBe(300_000);
    expect([stale("not-working", 299_999), stale("not-working", 300_000)]).toEqual([false, true]);
    expect(stale("ready", 30 * 24 * 3_600_000)).toBe(false);
    expect([stale("ready", 0, "other"), stale("ready", 0, "p", "other")]).toEqual([true, true]);
  });
});

describe.skipIf(!posix)("grant sync", { timeout: 30_000 }, () => {
  it("stores the policy and answers with the numbers in force, the command line and a first load sample", async () => {
    const answer = await sync(commandPolicy({ atOnce: 3 }));
    expect(answer).toMatchObject({
      version: 1, state: "ready", reason: null, gateways: 1, cursor: expect.stringMatching(/^[0-9a-f]{16}:0$/), full: true, grants: [], uncovered: 0,
      effective: { backend: "command", atOnce: 3 }, load: { intervalMs: 0, waiting: null },
    });
    expect(answer.effective).not.toHaveProperty("wrap");
    expect(answer.effective).not.toHaveProperty("heavy");
    expect(answer.cli[1].endsWith(path.join("dist", "bin", "hundredfold.js"))).toBe(true);
    expect(fs.existsSync(answer.cli[1])).toBe(true);
    expect(fs.readFileSync(sessionEnvPath(host.stateDir), "utf-8")).toContain("session_cpus=0");
    const next = await sync(commandPolicy({ atOnce: 3 }));
    expect(next.load.intervalMs).toBeGreaterThan(0);
  });

  it("gives the rows changed since the cursor, and all of them for a cursor of a database since made again", async () => {
    await sync(commandPolicy());
    await host.run({}, ["true"]).done;
    const first = await sync(commandPolicy());
    expect(first.grants).toMatchObject([{ state: "finished", command: "true", gateway: host.gateway }]);
    expect(first.cursor.split(":")[1]).toBe(String(first.grants[0].revision));
    expect(first.full).toBe(true);
    expect(await sync(commandPolicy(), { cursor: first.cursor })).toMatchObject({ full: false, grants: [] });
    for (const file of fs.readdirSync(host.stateDir).filter((name) => name.startsWith("grants.db"))) fs.rmSync(path.join(host.stateDir, file));
    // As many changes as the old database had: only its id tells the two apart.
    await host.run({}, ["true"]).done;
    const again = await sync(commandPolicy(), { cursor: first.cursor });
    expect(again.full).toBe(true);
    expect(again.grants).toHaveLength(1);
    expect(again.cursor.split(":")[1]).toBe(first.cursor.split(":")[1]);
  });

  it("says why a command host is not working, again after the policy changes", async () => {
    const broken = await sync(commandPolicy({ command: ["/nowhere/runner"] }));
    expect(broken).toMatchObject({ state: "not-working" });
    expect(broken.reason).toContain("/nowhere/runner");
    expect((await sync(commandPolicy())).state).toBe("ready");
  });

  it("removes this gateway's policy and keeps another's", async () => {
    host.setPolicy(commandPolicy({ atOnce: 7 }), "0b0b0b0b");
    await sync(commandPolicy({ atOnce: 2 }));
    const off = await sync(null);
    expect(off).toMatchObject({ gateways: 1, effective: { atOnce: 7 } });
    expect(fs.existsSync(sessionEnvPath(host.stateDir))).toBe(true);
    const none = await sync(null, { gateway: "0b0b0b0b" });
    expect(none).toMatchObject({ gateways: 0, effective: null, state: "ready" });
    expect(fs.existsSync(sessionEnvPath(host.stateDir))).toBe(false);
  });

  it.each(["sync", "check"])("lets no %s set anything from the policies while another process changes them", async (command) => {
    host.setPolicy(commandPolicy());
    const lock = new Database(path.join(host.stateDir, "policies.lock"));
    lock.exec("BEGIN EXCLUSIVE");
    const input = JSON.stringify({ gateway: host.gateway, policy: null, cursor: "", live: [] });
    const started = host.start([command], { input });
    let ended = false;
    void started.done.then(() => (ended = true));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(ended).toBe(false);
    expect(fs.readdirSync(path.join(host.stateDir, "policies"))).toHaveLength(1);
    expect(fs.existsSync(path.join(host.stateDir, "health.json"))).toBe(false);
    lock.close();
    expect((await started.done).status).toBe(0);
  });

  it("leaves no allowance behind when two gateways turn off at once", async () => {
    for (let round = 0; round < 3; round++) {
      await Promise.all([sync(policy()), sync(policy(), { gateway: "0b0b0b0b" })]);
      expect(fs.existsSync(sessionEnvPath(host.stateDir))).toBe(true);
      await Promise.all([sync(null), sync(null, { gateway: "0b0b0b0b" })]);
      expect(fs.existsSync(sessionEnvPath(host.stateDir))).toBe(false);
    }
  });

  it("reports two different backends as not working", async () => {
    host.setPolicy(policy(), "0b0b0b0b");
    const answer = await sync(commandPolicy());
    expect(answer).toMatchObject({ state: "not-working", effective: null });
    expect(answer.reason).toContain("different backends");
    const check = await host.start(["check"]).done;
    expect(check.status).toBe(1);
    const report = JSON.parse(check.stdout) as CheckReport;
    expect(report.ok).toBe(false);
    expect(report.items.find((item) => item.id === "limits-hold")).toMatchObject({ ok: false, detail: expect.stringContaining("different backends") });
  });

  it("makes a failed check again once it is five minutes old", async () => {
    await sync(commandPolicy());
    const failedAgo = (ms: number) => writeHostHealth(host.stateDir, {
      state: "not-working", reason: "one slow moment", checkedAt: Date.now() - ms, bootId: bootId(), policy: policyFingerprint(host.stateDir),
    });
    failedAgo(4 * 60_000);
    expect(await sync(commandPolicy())).toMatchObject({ state: "not-working", reason: "one slow moment" });
    failedAgo(5 * 60_000);
    expect(await sync(commandPolicy())).toMatchObject({ state: "ready", reason: null });
  });

  it("refuses a request it cannot read", async () => {
    for (const input of ["{", JSON.stringify({ gateway: "../x", policy: null, cursor: "", live: [] }),
      JSON.stringify({ gateway: host.gateway, cursor: "", live: [] }), JSON.stringify({ gateway: host.gateway, policy: null, cursor: 0, live: [] })]) {
      expect((await host.start(["sync"], { input }).done).status).toBe(2);
    }
  });
});

/** A cgroup with no limit anywhere at its level has no `cpu.max` at all. */
const limit = (dir: string) => (fs.existsSync(path.join(dir, "cpu.max")) ? fs.readFileSync(path.join(dir, "cpu.max"), "utf-8").trim() : "max");

/** A scope of a gateway's with something in it, and the folder of its cgroup. This host's gateway unless one is named. */
async function startSession(gateway?: string): Promise<{ unit: string; dir: string; stop(): void }> {
  const session = inSession(host, gateway);
  const [bin, ...args] = session.before;
  const child = spawn(bin, [...args, "sleep", "30"], { stdio: "ignore" });
  const dir = path.join(sliceDir(host.unitPrefix, "sessionsSlice"), session.unit);
  await until(() => fs.existsSync(path.join(dir, "cpu.max")));
  return { unit: session.unit, dir, stop: () => void child.kill("SIGKILL") };
}

describe.skipIf(!real)("grant sync on an enforced host", { timeout: 60_000 }, () => {
  const numbers = () => policy({ grantCpus: 3, sessionsCpus: 2 });

  it("limits the sessions' slice, not the grants', and counts the live sessions with no scope", async () => {
    const session = await startSession();
    try {
      const answer = await sync(numbers(), { live: ["sess0001-has-a-scope", "other000-has-none"] });
      expect(answer.uncovered).toBe(1);
      expect(limit(sliceDir(host.unitPrefix, "sessionsSlice"))).toBe("200000 100000");
      const held = host.run({ cpus: "1", shell: "exec sleep 20" }, []);
      await until(async () => (await host.rows().catch(() => [])).some((row) => row.state === "running"));
      expect(limit(sliceDir(host.unitPrefix, "grantsSlice"))).toMatch(/^max/);
      held.child.kill("SIGTERM");
      await held.done;
    } finally {
      session.stop();
    }
  });

  async function heldGrant() {
    const held = host.run({ cpus: "1", shell: "exec sleep 30" }, []);
    const row = await until(async () => (await host.rows().catch(() => [])).find((found) => found.state === "running"));
    const scope = path.join(sliceDir(host.unitPrefix, "grantsSlice"), row.unit as string);
    await until(() => limit(scope) === "100000 100000");
    return { held, scope, unit: row.unit as string };
  }

  it("keeps a running grant's cap while another gateway is left, and lifts every limit with the last", async () => {
    host.setPolicy(numbers(), "0b0b0b0b");
    const session = await startSession();
    try {
      await sync(numbers());
      const { held, scope } = await heldGrant();

      await sync(null);
      await until(() => limit(session.dir).startsWith("max"), 3_000);
      expect(limit(scope)).toBe("100000 100000");
      expect(limit(sliceDir(host.unitPrefix, "sessionsSlice"))).toBe("200000 100000");

      await sync(null, { gateway: "0b0b0b0b" });
      await until(() => limit(scope).startsWith("max"), 3_000);
      expect(limit(sliceDir(host.unitPrefix, "sessionsSlice"))).toMatch(/^max/);
      expect(fs.existsSync(sessionEnvPath(host.stateDir))).toBe(false);

      // On again with the grant still running: its cap comes back.
      await sync(numbers());
      await until(() => limit(scope) === "100000 100000", 3_000);
      held.child.kill("SIGTERM");
      await held.done;
    } finally {
      session.stop();
    }
  });

  it("puts a running grant's cap back before the first policy is there to let others start", async () => {
    await sync(numbers());
    const { held, scope } = await heldGrant();
    await sync(null);
    await until(() => limit(scope).startsWith("max"), 3_000);
    const seen: string[] = [];
    const watcher = fs.watch(path.join(host.stateDir, "policies"), (_event, name) => {
      if (name === `${host.gateway}.json`) seen.push(limit(scope));
    });
    try {
      await sync(numbers());
      await until(() => seen.length);
      expect(seen[0]).toBe("100000 100000");
    } finally {
      watcher.close();
    }
    held.child.kill("SIGTERM");
    await held.done;
  });

  it("lifts a running grant's cap with the last policy, also when that is another backend's", async () => {
    await sync(numbers());
    const { held, scope } = await heldGrant();
    host.setPolicy(commandPolicy(), "0b0b0b0b");
    await sync(null);
    expect(limit(scope)).toBe("100000 100000");
    await sync(null, { gateway: "0b0b0b0b" });
    await until(() => limit(scope).startsWith("max"), 3_000);
    held.child.kill("SIGTERM");
    await held.done;
  });

  it("puts back a cap that was removed or raised part-way", async () => {
    await sync(numbers());
    const { held, scope, unit } = await heldGrant();
    execFileSync("systemctl", ["--user", "set-property", "--runtime", unit, "CPUQuota=400%"], { stdio: "ignore" });
    await until(() => limit(scope) === "400000 100000", 3_000);
    await sync(numbers());
    await until(() => limit(scope) === "100000 100000", 3_000);
    held.child.kill("SIGTERM");
    await held.done;
  });

  it("lifts no limit when a second gateway sets another backend", async () => {
    const session = await startSession();
    try {
      await sync(numbers());
      host.setPolicy(commandPolicy(), "0b0b0b0b");
      const answer = await sync(numbers());
      expect(answer).toMatchObject({ state: "not-working" });
      expect(limit(sliceDir(host.unitPrefix, "sessionsSlice"))).toBe("200000 100000");
      expect(fs.readFileSync(sessionEnvPath(host.stateDir), "utf-8")).toContain("session_cpus=1\n");
    } finally {
      session.stop();
    }
  });

  it("puts its own sessions' limit back after off and on, and touches no other gateway's", async () => {
    const two = () => policy({ grantCpus: 3, sessionsCpus: 4, sessionCpus: 2 });
    const live = ["sess0001-has-a-scope"];
    const session = await startSession();
    const other = await startSession("0b0b0b0b");
    try {
      expect((await sync(two(), { live })).uncovered).toBe(0);
      await sync(null);
      await until(() => limit(session.dir).startsWith("max"), 3_000);
      expect(limit(other.dir)).toBe("100000 100000");
      execFileSync("systemctl", ["--user", "set-property", "--runtime", other.unit, "CPUQuota="], { stdio: "ignore" });
      await until(() => limit(other.dir).startsWith("max"), 3_000);

      expect((await sync(two(), { live })).uncovered).toBe(0);
      expect(limit(session.dir)).toBe("200000 100000");
      expect(limit(other.dir)).toMatch(/^max/);
    } finally {
      session.stop();
      other.stop();
    }
  });

  it("counts a session whose limit cannot be put back as not covered", async () => {
    const live = ["sess0001-has-a-scope"];
    const session = await startSession();
    // A `systemctl` that refuses to set anything on a session's scope.
    const shim = path.join(host.root, "shim");
    fs.mkdirSync(shim);
    const real = execFileSync("sh", ["-c", "command -v systemctl"], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    fs.writeFileSync(path.join(shim, "systemctl"), `#!/bin/sh\ncase "$*" in *set-property*-session-*) exit 1;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
    const env = { PATH: `${shim}${path.delimiter}${process.env.PATH}` };
    try {
      await sync(numbers());
      execFileSync("systemctl", ["--user", "set-property", "--runtime", session.unit, "CPUQuota="], { stdio: "ignore" });
      await until(() => limit(session.dir).startsWith("max"), 3_000);
      expect((await sync(numbers(), { live, env })).uncovered).toBe(1);
      expect(limit(session.dir)).toMatch(/^max/);
    } finally {
      session.stop();
    }
  });

  it("puts a limit back while two gateways set different backends", async () => {
    const live = ["sess0001-has-a-scope"];
    const session = await startSession();
    try {
      await sync(numbers(), { live });
      await sync(null);
      await until(() => limit(session.dir).startsWith("max"), 3_000);
      host.setPolicy(commandPolicy(), "0b0b0b0b");
      const answer = await sync(numbers(), { live });
      expect(answer).toMatchObject({ state: "not-working", uncovered: 0 });
      expect(limit(session.dir)).toBe("100000 100000");
    } finally {
      session.stop();
    }
  });

  it("answers whichever read of the user manager fails, and calls nothing covered that it left unlimited", async () => {
    const live = ["sess0001-has-a-scope"];
    const session = await startSession();
    // A `systemctl` that fails one read of a control group, the FAIL_AT-th.
    const shim = path.join(host.root, "shim");
    const count = path.join(shim, "count");
    fs.mkdirSync(shim);
    const real = execFileSync("sh", ["-c", "command -v systemctl"], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    fs.writeFileSync(path.join(shim, "systemctl"), `#!/bin/sh
case "$*" in *ControlGroup*)
  n=$(($(cat ${count} 2>/dev/null || echo 0) + 1)); echo $n >${count}
  [ $n -ne "$FAIL_AT" ] || exit 1;;
esac
exec ${real} "$@"
`, { mode: 0o755 });
    try {
      await sync(numbers());
      let reads = 0;
      for (let failAt = 1; failAt === 1 || failAt <= reads; failAt++) {
        execFileSync("systemctl", ["--user", "set-property", "--runtime", session.unit, "CPUQuota="], { stdio: "ignore" });
        await until(() => limit(session.dir).startsWith("max"), 3_000);
        fs.rmSync(count, { force: true });
        const env = { PATH: `${shim}${path.delimiter}${process.env.PATH}`, FAIL_AT: String(failAt) };
        const { uncovered } = await sync(numbers(), { live, env });
        if (limit(session.dir).startsWith("max")) expect(uncovered, `read ${failAt} failed`).toBe(1);
        reads = Number(fs.readFileSync(count, "utf-8"));
      }
      expect(reads).toBeGreaterThan(1);
    } finally {
      session.stop();
    }
  });

  it("splits the load between grants and the rest", async () => {
    await sync(numbers());
    await host.run({ cpus: "1", time: "2s", shell: "while :; do :; done" }, []).done;
    const { load, grants } = await sync(numbers());
    expect(load.usedMs.grants).toBeGreaterThan(1_000);
    expect(load.usedMs.grants).toBeLessThan(3_500);
    expect(load.usedMs.other).toBeGreaterThanOrEqual(0);
    expect(grants).toMatchObject([{ state: "timed-out" }]);
  });
});
