/**
 * The enforced backend on real user units: unit names, a state folder and small CPU numbers of the
 * tests' own. Skipped, with the reason, where there is no systemd user manager. Needs `dist/`.
 */
import { execFileSync, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openGrantsDb, readHostHealth } from "../host-state.js";
import { insertGrant } from "../store.js";
import type { GrantRow } from "../types.js";
import { commandPolicy, mark, marks, policy, TestHost, until } from "./grant-helpers.js";
import { commandLine, engine, inSession, pidsIn, removeUnits, scopeDir, sliceDir, stopNamed, whyNoSystemd } from "./systemd-helpers.js";

const skipped = whyNoSystemd();
if (skipped) console.warn(`work grants: enforced backend tests skipped: ${skipped}`);

let host: TestHost;
beforeEach(() => {
  host = new TestHost();
});
afterEach(() => {
  host.dispose();
  if (!skipped) removeUnits(host.unitPrefix);
});

const running = async (count = 1): Promise<GrantRow[]> =>
  until(async () => {
    const found = (await host.rows().catch(() => [])).filter((row) => row.state === "running");
    return found.length >= count ? found : null;
  });

/** Until the work itself, not only the supervisor, is in the grant's scope. */
const working = async (row: GrantRow, word: string): Promise<number[]> =>
  until(() => {
    const pids = pidsIn(scopeDir(host.unitPrefix, row.id));
    return pids.some((pid) => commandLine(pid).startsWith(word)) ? pids : null;
  });

const alive = (pid: number) => commandLine(pid) !== "";
const gone = (child: ChildProcess) => until(() => child.exitCode !== null || child.signalCode !== null);

/** Nothing is left in the grant's scope, and none of these processes anywhere, within five seconds. */
async function cleared(row: GrantRow, pids: number[]): Promise<void> {
  await until(() => pidsIn(scopeDir(host.unitPrefix, row.id)).length === 0 && !pids.some(alive), 5_000);
}

const cpuUsage = (dir: string): number => Number(/usage_usec (\d+)/.exec(fs.readFileSync(path.join(dir, "cpu.stat"), "utf-8"))?.[1]) / 1000;
const BUSY = "for i in 1 2 3; do (while :; do :; done) & done; wait";
const SLEEPER = "sleep 30 & sleep 31";

describe.skipIf(skipped !== null)("grant run with the enforced backend", { timeout: 60_000 }, () => {
  beforeEach(() => host.setPolicy(policy()));

  it("runs the work in its own scope with the cap, the variables and its own exit status", async () => {
    // The slice over the grants has no limit, so Node reports the grant's own CPUs.
    const line = 'cg=$(sed -n "s/^0:://p" /proc/self/cgroup); echo "$cg"; cat "/sys/fs/cgroup$cg/cpu.max"; cut -d" " -f1 "/sys/fs/cgroup$cg/../cpu.max" 2>/dev/null || echo max; node -p "require(\'os\').availableParallelism()"; echo "$HUNDREDFOLD_GRANT_CPUS $VITEST_MAX_WORKERS $OMP_NUM_THREADS $HUNDREDFOLD_GRANT_ID"; exit 7';
    const found = await host.run({ cpus: "2", shell: line }, [], { env: { OMP_NUM_THREADS: "9" } }).done;
    const [row] = await host.rows();
    const out = found.stdout.trim().split("\n");
    expect(found.status).toBe(7);
    expect(out[0].endsWith(`${host.unitPrefix}-grants.slice/${host.unitPrefix}-grant-${row.id}.scope`)).toBe(true);
    expect(out.slice(1)).toEqual(["200000 100000", "max", "2", `2 2 9 ${row.id}`]);
    expect(row).toMatchObject({ state: "failed", exitCode: 7, cpus: 2, backend: "enforced", unit: `${host.unitPrefix}-grant-${row.id}.scope` });
    expect(row.cpuMs).toBeGreaterThanOrEqual(0);
  });

  it("holds three busy loops to the one CPU granted", async () => {
    const found = await host.run({ cpus: "1", time: "3s", shell: BUSY }, []).done;
    const [row] = await host.rows();
    expect(found.status).toBe(124);
    expect(row.state).toBe("timed-out");
    // Three loops for three seconds would be nine CPU seconds with no cap.
    expect(row.cpuMs).toBeGreaterThan(1_500);
    expect(row.cpuMs).toBeLessThan(((row.endedAt as number) - (row.startedAt as number)) * 1.15);
  });

  it("keeps grants together to the budget, the second starting with half", async () => {
    host.setPolicy(policy({ grantCpus: 3 }));
    const first = host.run({ cpus: "2", shell: BUSY }, []);
    await running(1);
    const second = host.run({ cpus: "2", shell: BUSY }, []);
    const rows = await running(2);
    expect(rows.map((row) => row.cpus)).toEqual([2, 1]);
    for (const row of rows) await working(row, "bash");
    const slice = sliceDir(host.unitPrefix, "grantsSlice");
    const from = { at: Date.now(), used: cpuUsage(slice) };
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const used = cpuUsage(slice) - from.used;
    expect(used).toBeLessThan((Date.now() - from.at) * 3 * 1.1);
    expect(used).toBeGreaterThan(2_000);
    const third = await host.run({ cpus: "1", wait: "0s" }, ["true"]).done;
    expect(third.status).toBe(75);
    for (const row of rows) await host.start(["cancel", row.id]).done;
    expect((await first.done).status).toBe(130);
    expect((await second.done).status).toBe(130);
  });

  it("runs a shell line in the session's own shell", async () => {
    host.setPolicy(policy({ grantCpus: 2 }));
    const own = path.join(host.root, "zsh");
    fs.writeFileSync(own, "#!/bin/sh\necho own\n", { mode: 0o755 });
    expect((await host.run({ shell: "echo plain" }, [], { env: { SHELL: own } }).done).stdout).toBe("own\n");
  });

  it("sizes a request from the heavy rules, typed by hand, a shell line taking the largest", async () => {
    host.setPolicy(policy({
      grantCpus: 4, grantSize: 1,
      heavy: [{ match: "echo big", cpus: 3, runMinutes: 9 }, { match: "true", cpus: 2, runMinutes: null }],
    }));
    const shown = 'echo "$HUNDREDFOLD_GRANT_CPUS"';
    expect((await host.run({ shell: `true && echo big >/dev/null && ${shown}` }, []).done).stdout).toBe("3\n");
    expect((await host.run({ shell: `true && ${shown}` }, []).done).stdout).toBe("2\n");
    expect((await host.run({ shell: shown }, []).done).stdout).toBe("1\n");
    expect((await host.run({ cpus: "1", shell: `echo big >/dev/null; ${shown}` }, []).done).stdout).toBe("1\n");
    expect((await host.run({}, ["echo", "big"]).done).status).toBe(0);
    expect((await host.rows()).at(-1)).toMatchObject({ cpus: 3 });
  });

  it("gives a heavy rule of nothing one CPU, and does not stop its work at once", async () => {
    host.setPolicy(policy({ heavy: [{ match: "printenv", cpus: 0, runMinutes: 0 }] }));
    const found = await host.run({}, ["printenv", "HUNDREDFOLD_GRANT_CPUS"]).done;
    expect(found).toMatchObject({ status: 0, stdout: "1\n" });
  });

  it("counts a scope that is stopping but still busy as held", async () => {
    host.setPolicy(policy({ grantCpus: 1, grantSize: 1 }));
    const caller = host.run({ shell: "trap '' TERM; sleep 30" }, []);
    const [row] = await running();
    const pids = await working(row, "sleep");
    caller.child.kill("SIGSTOP");
    process.kill(pids.find((pid) => commandLine(pid).includes("supervise-main")) as number, "SIGKILL");
    caller.child.kill("SIGKILL");
    // Not `done`: the work still holds the caller's output open.
    await gone(caller.child);
    // This request stops the stray scope; systemd is still waiting for work that ignores TERM.
    const refused = await host.run({ wait: "0s" }, ["true"]).done;
    expect(refused.status).toBe(75);
    expect(pids.some(alive)).toBe(true);
    await cleared(row, pids);
    expect((await host.run({}, ["true"]).done).status).toBe(0);
  });

  it("ends the work when its caller is killed", async () => {
    const caller = host.run({ shell: SLEEPER }, []);
    const [row] = await running();
    const pids = await working(row, "sleep");
    caller.child.kill("SIGKILL");
    await cleared(row, pids);
    await until(async () => (await host.rows())[0].state === "cancelled");
    expect((await host.rows())[0].reason).toBe("its caller ended");
  });

  it.each([false, true])("ends the work when the engine is killed and the caller lives (session allowance: %s)", async (allowance) => {
    const stand = engine();
    const before = allowance ? inSession(host).before : [];
    const caller = host.run({ shell: SLEEPER }, [], { env: stand.env, before });
    const [row] = await running();
    const pids = await working(row, "sleep");
    stand.kill();
    await cleared(row, pids);
    expect((await caller.done).status).toBe(130);
    expect((await host.rows())[0]).toMatchObject({ state: "cancelled", reason: "its session's engine ended" });
  });

  it("ends the work when its session's scope is stopped", async () => {
    const session = inSession(host);
    const caller = host.run({ shell: SLEEPER }, [], { before: session.before });
    const [row] = await running();
    const pids = await working(row, "sleep");
    const bound = execFileSync("systemctl", ["--user", "show", "-p", "BindsTo", "--value", row.unit as string], { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"] });
    expect(bound).toContain(session.unit);
    stopNamed(session.unit);
    await cleared(row, pids);
    await caller.done;
    await until(async () => (await host.rows())[0].endedAt);
  });

  it("stops work at the run limit and records it", async () => {
    const found = await host.run({ time: "1s", shell: SLEEPER }, []).done;
    expect(found.status).toBe(124);
    expect(found.stderr).toContain("stopped at the run limit");
    const [row] = await host.rows();
    expect(row).toMatchObject({ state: "timed-out", exitCode: 124 });
    await cleared(row, []);
  });

  it("stops the children the command left behind and keeps its status", async () => {
    const file = path.join(host.root, "pid");
    const found = await host.run({ shell: `sleep 30 & echo $! > '${file}'; exit 5` }, []).done;
    expect(found.status).toBe(5);
    const [row] = await host.rows();
    await cleared(row, [Number(fs.readFileSync(file, "utf-8"))]);
  });

  it("gives a command ended by a signal the status a shell would", async () => {
    expect((await host.run({ shell: "kill -KILL $$" }, []).done).status).toBe(137);
  });

  it("stops what a dead supervisor left running", async () => {
    const caller = host.run({ shell: SLEEPER }, []);
    const [row] = await running();
    const pids = await working(row, "sleep");
    process.kill(pids.find((pid) => commandLine(pid).includes("supervise-main")) as number, "SIGKILL");
    await cleared(row, pids);
    expect((await caller.done).status).toBe(137);
    expect((await host.rows())[0]).toMatchObject({ state: "lost" });
  });

  it("leaves a dead caller and supervisor's scope held until the next look at the queue stops it", async () => {
    const caller = host.run({ shell: SLEEPER }, []);
    const [row] = await running();
    const pids = await working(row, "sleep");
    caller.child.kill("SIGSTOP");
    process.kill(pids.find((pid) => commandLine(pid).includes("supervise-main")) as number, "SIGKILL");
    caller.child.kill("SIGKILL");
    // Not `done`: the work still holds the caller's output open.
    await gone(caller.child);
    expect((await host.rows())[0].endedAt).toBeNull();
    await host.start(["list"]).done;
    await cleared(row, pids);
    await until(async () => {
      await host.start(["list"]).done;
      return (await host.rows())[0].state === "lost";
    });
  });

  it("is cancelled with 130, leaving nothing behind", async () => {
    const caller = host.run({ shell: SLEEPER }, []);
    const [row] = await running();
    const pids = await working(row, "sleep");
    await host.start(["cancel", row.id]).done;
    await cleared(row, pids);
    expect((await caller.done).status).toBe(130);
    expect((await host.rows())[0]).toMatchObject({ state: "cancelled", exitCode: 130, reason: "cancelled by the operator" });
  });

  it("ends the work when its caller is told to stop", async () => {
    const caller = host.run({ shell: SLEEPER }, []);
    const [row] = await running();
    const pids = await working(row, "sleep");
    caller.child.kill("SIGTERM");
    await cleared(row, pids);
    expect((await caller.done).status).toBe(130);
    expect((await host.rows())[0].state).toBe("cancelled");
  });

  it("gives the same results for pass, fail and cancel as the command backend", async () => {
    expect((await host.run({ shell: "echo ok" }, []).done)).toMatchObject({ status: 0, stdout: "ok\n" });
    expect((await host.run({ shell: "echo no; exit 1" }, []).done)).toMatchObject({ status: 1, stdout: "no\n" });
    expect((await host.rows()).map((row) => [row.state, row.exitCode])).toEqual([["finished", 0], ["failed", 1]]);
  });

  it("--auto runs work that itself exits 69 only once", async () => {
    const file = path.join(host.root, "marks");
    expect((await host.run({ auto: true, shell: `${mark(file)}; exit 69` }, []).done).status).toBe(69);
    expect(marks(file)).toBe(1);
  });

  it.each([
    ["cancelled before the supervisor claimed it", true],
    ["cancelled while its limits were being checked, and they do not hold", false],
  ])("starts nothing, and stays cancelled, when the grant was %s", async (_when, inItsScope) => {
    const file = path.join(host.root, "marks");
    const database = openGrantsDb(host.stateDir);
    const row = insertGrant(database, {
      gateway: host.gateway, session: null, employee: null, todo: null, cwd: host.root, command: "x", requestKey: "k",
      cpusAsked: 1, cpus: 1, backend: "enforced", state: "cancelled", askedAt: Date.now(), seenAt: Date.now(),
      startedAt: Date.now(), endedAt: null, exitCode: null, cpuMs: null, reason: null, callerPid: process.pid,
      callerStart: "0", unit: null, bootId: null,
    });
    database.close();
    const spec = path.join(host.root, "spec");
    fs.writeFileSync(spec, JSON.stringify({
      stateDir: host.stateDir, unitPrefix: host.unitPrefix, grantId: row.id, caller: { pid: process.pid, start: "0" },
      cpus: 1, runMs: 30_000, words: [], shell: mark(file),
    }));
    const supervisor = new URL("../../../dist/src/work-grants/supervise-main.js", import.meta.url).pathname;
    const unit = `${host.unitPrefix}-grant-${inItsScope ? row.id : "other"}.scope`;
    const found = spawnSync("sh", [
      "-c", 'exec 3<"$0"; exec "$@"', spec, "systemd-run",
      "--user", "--scope", "--quiet", "--collect", `--slice=${host.unitPrefix}-grants.slice`, `--unit=${unit}`,
      "-p", "CPUQuota=100%", "--", process.execPath, supervisor, row.id,
    ], { stdio: "pipe" });
    expect(found.status, String(found.stderr)).toBe(130);
    expect(marks(file)).toBe(0);
    expect((await host.rows())[0]).toMatchObject({ state: "cancelled", reason: null });
  });

  it.each(["SIGTERM", "SIGINT"] as const)("never runs work told to stop by %s as it starts, --auto included", async (signal) => {
    const stopped = async (delay: number) => {
      const caller = host.run({ auto: true, cpus: "1", shell: "exec sleep 20" }, []);
      await until(() => caller.stderr().includes("started with"));
      await new Promise((resolve) => setTimeout(resolve, delay));
      caller.child.kill(signal);
      return caller.done;
    };
    for (const delays of [[0, 20, 40, 60], [90, 120, 160, 250]]) {
      for (const found of await Promise.all(delays.map(stopped))) {
        expect(found.status, found.stderr).toBe(130);
        expect(found.stderr).toContain("cancelled: ");
        expect(found.stderr).not.toContain("without a grant");
      }
    }
    for (const row of await host.rows()) expect(row).toMatchObject({ state: "cancelled", exitCode: 130 });
  });

  it.each(["enforced", "command"] as const)("ends at one Ctrl-C from its launch until the work has begun, on the %s backend", async (backend) => {
    host.setPolicy(backend === "enforced" ? policy({ grantCpus: 8 }) : commandPolicy());
    const file = path.join(host.root, "marks");
    const line = JSON.stringify({ auto: true, cpus: "1", shell: `sleep 2; ${mark(file)}` });
    const interrupted = async (after: "launch" | "start", delay: number) => {
      const caller = await host.terminal(["run", line]);
      if (after === "start") await until(() => caller.output().includes("started with"));
      await new Promise((resolve) => setTimeout(resolve, delay));
      caller.interrupt();
      return { when: `${delay} ms after ${after}`, status: await caller.done, output: caller.output() };
    };
    const moments = [
      ...Array.from({ length: 16 }, (_, index) => ["launch", 40 * index] as const),
      ...Array.from({ length: 8 }, (_, index) => ["start", 30 * index] as const),
    ];
    for (let index = 0; index < moments.length; index += 6) {
      const batch = await Promise.all(moments.slice(index, index + 6).map(([after, delay]) => interrupted(after, delay)));
      for (const { when, status, output } of batch) {
        expect(status, `${when}: ${output}`).toBe(130);
        expect(output, when).not.toContain("without a grant");
      }
    }
    expect(marks(file)).toBe(0);
    for (const row of await host.rows()) expect(row, JSON.stringify(row)).toMatchObject({ state: "cancelled", endedAt: expect.any(Number) });
    expect(readHostHealth(host.stateDir)).toBeNull();
  });

  const ENDINGS = ["SIGINT", "SIGTERM", "SIGHUP", "cancel"] as const;
  it.each([
    ...ENDINGS.map((ending) => [ending, "the work, in the supervisor", "bash", 300] as const),
    ...ENDINGS.map((ending) => [ending, "the supervisor, in its caller", "systemd-run", 2_000] as const),
    ...ENDINGS.map((ending) => [ending, "the external command", process.execPath, 300] as const),
  ])("ends at %s from just before the start of %s, however late it is seen", async (ending, _what, before, busyMs) => {
    if (before === process.execPath) host.setPolicy(commandPolicy());
    const file = path.join(host.root, "marks");
    const shellPid = path.join(host.root, "pid");
    const line = JSON.stringify({ shell: `echo $$ > '${shellPid}'; sleep 4; ${mark(file)}` });
    const caller = await host.terminal(["run", line], host.early(ending, before, busyMs));
    expect(await caller.done, caller.output()).toBe(130);
    // A grant cancelled before its supervisor looks never runs. In the other cases the work was there first.
    const never = ending === "cancel" && before === "systemd-run";
    expect(fs.existsSync(shellPid), caller.output()).toBe(!never);
    const [row] = await host.rows();
    expect(row).toMatchObject({ state: "cancelled", exitCode: 130 });
    const pids = never ? [] : [Number(fs.readFileSync(shellPid, "utf-8"))];
    if (row.unit) await cleared(row, pids);
    else await until(() => !pids.some(alive), 1_000);
    expect(marks(file)).toBe(0);
  });

  it("runs a shell line too long for one argument of a second command", async () => {
    const found = await host.run({ shell: `echo ran # ${"x".repeat(100_000)}` }, []).done;
    expect(found).toMatchObject({ status: 0, stdout: "ran\n" });
  });

  it("leaves no scope behind when systemd-run ends between making it and starting the supervisor", async () => {
    const bin = path.join(host.root, "bin");
    const made = path.join(host.root, "made");
    fs.mkdirSync(bin);
    const real = execFileSync("sh", ["-c", "command -v systemd-run"], { encoding: "utf-8", stdio: "pipe" }).trim();
    fs.writeFileSync(path.join(bin, "systemd-run"), `#!/bin/sh
for word; do case $word in --unit=*) unit=$word;; --slice=*) slice=$word;; esac; done
'${real}' --user --scope --quiet --collect "$unit" "$slice" -- sleep 25 </dev/null >/dev/null 2>&1 3>&- &
until systemctl --user is-active --quiet "\${unit#--unit=}"; do sleep 0.05; done
echo "\${unit#--unit=}" > '${made}'
kill -INT $$
`, { mode: 0o755 });
    const found = await host.run({ shell: "exit 4" }, [], { env: { PATH: `${bin}:${process.env.PATH}` } }).done;
    expect(found.status, found.stderr).toBe(130);
    const unit = fs.readFileSync(made, "utf-8").trim();
    await until(() => spawnSync("systemctl", ["--user", "is-active", "--quiet", unit], { stdio: "ignore" }).status !== 0, 5_000);
    expect((await host.rows())[0]).toMatchObject({ state: "cancelled", exitCode: 130 });
  });

  it("falls back, and ends the row, when systemd-run cannot be started", async () => {
    const bin = path.join(host.root, "bin");
    fs.mkdirSync(bin);
    for (const name of ["systemctl", "sh"]) fs.symlinkSync(execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf-8", stdio: "pipe" }).trim(), path.join(bin, name));
    const typed = await host.run({ shell: "exit 4" }, [], { env: { PATH: bin } }).done;
    expect(typed.status).toBe(69);
    expect(typed.stderr).toContain("systemd-run could not be started");
    expect((await host.run({ auto: true, shell: "exit 4" }, [], { env: { PATH: bin } }).done).status).toBe(4);
    for (const row of await host.rows()) expect(row).toMatchObject({ state: "failed", endedAt: expect.any(Number) });
  });

  it.each(["command", "enforced"] as const)("runs on the backend that let it start, when that became %s while it waited", async (backend) => {
    const other = { command: policy({ grantCpus: 1, grantSize: 1 }), enforced: commandPolicy({ atOnce: 1 }) }[backend];
    host.setPolicy(other);
    const holder = host.run({ shell: "exec sleep 20" }, []);
    await running();
    const log = path.join(host.root, "stand-in");
    const second = host.run({ shell: 'echo "cpus=$HUNDREDFOLD_GRANT_CPUS"' }, [], { env: { STAND_IN_LOG: log } });
    await until(async () => (await host.rows()).some((row) => row.state === "queued"));
    host.setPolicy(backend === "command" ? commandPolicy({ atOnce: 2 }) : policy({ grantCpus: 4, grantSize: 1 }));
    const found = await second.done;
    expect(found, found.stderr).toMatchObject({ status: 0, stdout: backend === "command" ? "cpus=\n" : expect.stringMatching(/^cpus=\d\n$/) });
    expect(fs.existsSync(log)).toBe(backend === "command");
    expect((await host.rows())[1]).toMatchObject({ backend, state: "finished" });
    holder.child.kill("SIGTERM");
    await holder.done;
  });

  it("keeps vitest to 4 workers or fewer under a 4-CPU grant", async () => {
    const log = path.join(host.root, "workers");
    const test = `const fs = require("node:fs"); const note = (step) => fs.appendFileSync(${JSON.stringify(log)}, Date.now() + " " + step + "\\n");
      test("waits", async () => { note("1"); await new Promise((done) => setTimeout(done, 500)); note("-1"); });`;
    for (let index = 0; index < 12; index++) fs.writeFileSync(path.join(host.root, `worker${index}.test.js`), test);
    fs.writeFileSync(path.join(host.root, "vitest.config.mjs"), "export default { test: { globals: true } };\n");
    const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")), "vitest.mjs");
    const found = await host.run({ cpus: "4" }, [process.execPath, vitest, "run", "--root", host.root]).done;
    expect(found.status, found.stdout + found.stderr).toBe(0);
    const steps = fs.readFileSync(log, "utf-8").trim().split("\n").map((line) => line.split(" ").map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let now = 0;
    const peak = Math.max(...steps.map(([, step]) => (now += step)));
    expect(peak).toBeLessThanOrEqual(4);
    expect(peak).toBeGreaterThan(1);
  });

  it("runs a nested grant at once inside the outer scope", async () => {
    host.setPolicy(policy({ grantCpus: 1, grantSize: 1 }));
    const inner = host.words(["run", JSON.stringify({ cpus: "4", shell: 'sed -n "s/^0:://p" /proc/self/cgroup' })]);
    const found = await host.run({}, inner).done;
    const rows = await host.rows();
    expect(rows).toHaveLength(1);
    expect(found.status).toBe(0);
    expect(found.stdout).toContain(`${host.unitPrefix}-grant-${rows[0].id}.scope`);
    expect(found.stderr).toContain("already inside a grant");
  });
});

describe.skipIf(process.platform === "win32")("grant run on an enforced host that cannot enforce", { timeout: 30_000 }, () => {
  const noManager = () => ({ XDG_RUNTIME_DIR: path.join(host.root, "none"), DBUS_SESSION_BUS_ADDRESS: "unix:path=/nowhere" });

  it("fails with 69 by name and runs nothing", async () => {
    host.setPolicy(policy());
    const file = path.join(host.root, "marks");
    const found = await host.run({ shell: mark(file) }, [], { env: noManager() }).done;
    expect(found.status).toBe(69);
    expect(found.stderr).toContain("No work ran");
    expect(marks(file)).toBe(0);
  });

  it("--auto runs it once, without a grant, and says so", async () => {
    host.setPolicy(policy());
    const file = path.join(host.root, "marks");
    const found = await host.run({ auto: true, shell: `${mark(file)}; exit 8` }, [], { env: noManager() }).done;
    expect(found.status).toBe(8);
    expect(found.stderr).toContain("without a grant");
    expect(marks(file)).toBe(1);
  });
});
