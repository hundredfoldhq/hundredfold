/** `grant run` on a host with no systemd limits: the stand-in script is the external command. Needs `dist/`. */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readHostHealth } from "../host-state.js";
import { commandPolicy, mark, marks, TestHost, until } from "./grant-helpers.js";
import { engine } from "./systemd-helpers.js";

const posix = process.platform !== "win32";
const node = process.execPath;
const script = (code: string) => [node, "-e", code];

let host: TestHost;
beforeEach(() => {
  host = new TestHost();
});
afterEach(() => host.dispose());

describe.skipIf(!posix)("grant run with the command backend", { timeout: 30_000 }, () => {
  it("hands the work to the external command and returns its output and status", async () => {
    host.setPolicy(commandPolicy());
    const log = path.join(host.root, "log");
    const found = await host.run({}, script("process.stdout.write(`out ${process.env.HUNDREDFOLD_GRANT_ID.length}`); process.exit(3)"), { env: { STAND_IN_LOG: log } }).done;
    expect(found).toMatchObject({ status: 3, stdout: "out 16" });
    expect(fs.readFileSync(log, "utf-8")).toContain("process.exit(3)");
    expect(await host.rows()).toMatchObject([{ state: "failed", exitCode: 3, backend: "command", cpus: null, gateway: host.gateway }]);
  });

  it("passes standard input through, and one shell line as sh -c", async () => {
    host.setPolicy(commandPolicy());
    const found = await host.run({ shell: "cat && echo ' done'" }, [], { input: "in" }).done;
    expect(found).toMatchObject({ status: 0, stdout: "in done\n" });
    expect(await host.rows()).toMatchObject([{ state: "finished", command: "cat && echo ' done'" }]);
  });

  it("runs a shell line as an agent's own shell would, so a backslash prints the same", async () => {
    host.setPolicy(commandPolicy());
    const line = 'echo "a\\tb"';
    const typed = execFileSync("bash", ["-c", line], { encoding: "utf-8", stdio: ["ignore", "pipe", "inherit"] });
    expect((await host.run({ shell: line }, []).done).stdout).toBe(typed);
  });

  it("stores the command with its secrets removed, and the caller's session", async () => {
    host.setPolicy(commandPolicy());
    await host.run({}, ["true", "--password=hunter2hunter2"], { env: { HUNDREDFOLD_SESSION_ID: "session-1", HUNDREDFOLD_EMPLOYEE: "tester" } }).done;
    const [row] = await host.rows();
    expect(row.command).not.toContain("hunter2");
    expect(row).toMatchObject({ session: "session-1", employee: "tester" });
  });

  it("is cancelled with 130, and by a person's grant cancel", async () => {
    host.setPolicy(commandPolicy());
    const running = host.run({ shell: "exec sleep 30" }, []);
    const row = await until(async () => (await host.rows().catch(() => [])).find((found) => found.state === "running"));
    expect((await host.start(["cancel", row.id]).done).status).toBe(0);
    expect((await running.done).status).toBe(130);
    expect(await host.rows()).toMatchObject([{ state: "cancelled", exitCode: 130, reason: "cancelled by the operator" }]);
  });

  it("says the remote state is unknown when INT was not enough", async () => {
    host.setPolicy(commandPolicy());
    const running = host.run({ shell: "exec sleep 30" }, [], { env: { STAND_IN_IGNORES_INT: "1" } });
    const row = await until(async () => (await host.rows().catch(() => [])).find((found) => found.state === "running"));
    await host.start(["cancel", row.id]).done;
    expect((await running.done).status).toBe(130);
    expect(await host.rows()).toMatchObject([{ state: "cancelled", reason: "ended here, remote state unknown" }]);
  });

  it("stops at the run limit with 124", async () => {
    host.setPolicy(commandPolicy());
    const found = await host.run({ time: "1s", shell: "exec sleep 30" }, []).done;
    expect(found.status).toBe(124);
    expect(await host.rows()).toMatchObject([{ state: "timed-out" }]);
  });

  it("ends a running grant and a waiting one when their engine goes while the callers live", async () => {
    host.setPolicy(commandPolicy({ atOnce: 1 }));
    const file = path.join(host.root, "marks");
    const stand = engine();
    const first = host.run({ shell: "exec sleep 30" }, [], { env: stand.env });
    await until(async () => (await host.rows().catch(() => [])).some((row) => row.state === "running"));
    const second = host.run({ auto: true, shell: mark(file) }, [], { env: stand.env });
    await until(async () => (await host.rows()).some((row) => row.state === "queued"));
    // The pipes go with the engine that read them.
    second.child.stderr?.destroy();
    second.child.stdout?.destroy();
    stand.kill();
    expect((await first.done).status).toBe(130);
    expect((await second.done).status).toBe(130);
    expect(marks(file)).toBe(0);
    for (const row of await host.rows()) expect(row).toMatchObject({ state: "cancelled", reason: "its session's engine ended" });
  });

  it("fails with 69 when the external command cannot be started, and runs nothing", async () => {
    host.setPolicy(commandPolicy({ command: ["/nowhere/runner"] }));
    const file = path.join(host.root, "marks");
    const found = await host.run({ shell: mark(file) }, []).done;
    expect(found.status).toBe(69);
    expect(found.stderr).toContain("could not be started");
    expect(marks(file)).toBe(0);
    expect((await host.rows())[0]).toMatchObject({ state: "failed" });
  });

  it("fails with 69, and queues nothing, when the policy names no external command", async () => {
    host.setPolicy(commandPolicy({ command: null }));
    const file = path.join(host.root, "marks");
    const found = await host.run({ shell: mark(file) }, []).done;
    expect(found.status).toBe(69);
    expect(found.stderr).toContain("no external command is set");
    expect(marks(file)).toBe(0);
    expect((await host.run({ auto: true, shell: mark(file) }, []).done).status).toBe(0);
    expect(marks(file)).toBe(1);
  });

  it("--auto runs it as typed then, once, says so and marks the host not working", async () => {
    host.setPolicy(commandPolicy({ command: ["/nowhere/runner"] }));
    const file = path.join(host.root, "marks");
    const found = await host.run({ auto: true, shell: `${mark(file)}; exit 4` }, []).done;
    expect(found.status).toBe(4);
    expect(found.stderr).toContain("without a grant");
    expect(marks(file)).toBe(1);
    expect(readHostHealth(host.stateDir)).toMatchObject({ state: "not-working" });
  });

  it("--auto runs work that itself exits 69 only once", async () => {
    host.setPolicy(commandPolicy());
    const file = path.join(host.root, "marks");
    expect((await host.run({ auto: true, shell: `${mark(file)}; exit 69` }, []).done).status).toBe(69);
    expect(marks(file)).toBe(1);
  });

  it("makes the second wait for its turn, gives up with 75 and keeps its place", async () => {
    host.setPolicy(commandPolicy({ atOnce: 1 }));
    const holder = host.run({ shell: "exec sleep 30" }, []);
    await until(async () => (await host.rows().catch(() => [])).some((row) => row.state === "running"));
    const file = path.join(host.root, "marks");
    const second = await host.run({ wait: "1s", shell: mark(file) }, []).done;
    expect(second.status).toBe(75);
    expect(second.stderr).toContain("1st in line");
    expect(second.stderr).toContain("No work ran");
    const again = host.run({ shell: mark(file) }, []);
    const rows = await until(async () => {
      const found = await host.rows();
      return found[1].callerPid === again.child.pid && found;
    });
    expect(rows).toHaveLength(2);
    holder.child.kill("SIGTERM");
    expect((await holder.done).status).toBe(130);
    expect((await again.done).status).toBe(0);
    expect(marks(file)).toBe(1);
  });

  it("waits no longer than the gateway lets this session, whatever --wait says", async () => {
    host.setPolicy(commandPolicy({ atOnce: 1 }));
    host.run({ shell: "exec sleep 30" }, []);
    await until(async () => (await host.rows().catch(() => [])).some((row) => row.state === "running"));
    const asked = Date.now();
    const found = await host.run({ wait: "1m", shell: "true" }, [], { env: { HUNDREDFOLD_GRANT_MAX_WAIT_MINUTES: "0.02" } }).done;
    expect(found.status).toBe(75);
    expect(found.stderr).toContain("still waiting after 1s");
    expect(Date.now() - asked).toBeLessThan(20_000);
  });

  it("never runs a grant cancelled while it waits, even with --auto", async () => {
    host.setPolicy(commandPolicy({ atOnce: 1 }));
    host.run({ shell: "exec sleep 30" }, []);
    await until(async () => (await host.rows().catch(() => [])).some((row) => row.state === "running"));
    const file = path.join(host.root, "marks");
    const second = host.run({ auto: true, shell: mark(file) }, []);
    const waiting = await until(async () => (await host.rows()).find((row) => row.state === "queued"));
    await host.start(["cancel", waiting.id]).done;
    expect((await second.done).status).toBe(130);
    expect(marks(file)).toBe(0);
    await host.start(["cancel", (await host.rows())[0].id]).done;
  });

  it("runs a nested grant inside the outer one at once", async () => {
    host.setPolicy(commandPolicy({ atOnce: 1 }));
    const inner = host.words(["run", JSON.stringify({ cpus: "3", shell: "echo inner" }), ]);
    const found = await host.run({}, inner).done;
    expect(found).toMatchObject({ status: 0, stdout: "inner\n" });
    expect(found.stderr).toContain("already inside a grant");
    expect(await host.rows()).toHaveLength(1);
  });

  it("starts the waiting work without a grant when the gateway is turned off", async () => {
    host.setPolicy(commandPolicy({ atOnce: 1 }));
    host.setPolicy(commandPolicy({ atOnce: 1 }), "0b0b0b0b");
    host.run({ shell: "exec sleep 30" }, []);
    await until(async () => (await host.rows().catch(() => [])).some((row) => row.state === "running"));
    const second = host.run({ shell: "echo ran" }, []);
    await until(async () => (await host.rows()).length === 2);
    fs.rmSync(path.join(host.stateDir, "policies", `${host.gateway}.json`));
    const found = await second.done;
    expect(found).toMatchObject({ status: 0, stdout: "ran\n" });
    expect(found.stderr).toContain("work grants are off here");
    await host.start(["cancel", (await host.rows())[0].id]).done;
  });
});

describe("grant run on a host that is off", { timeout: 30_000 }, () => {
  it("runs the command, says it had no grant and makes no row", async () => {
    host.setPolicy(commandPolicy(), "0b0b0b0b");
    const found = await host.run({}, script("process.exit(5)")).done;
    expect(found.status).toBe(5);
    expect(found.stderr).toContain("hundredfold grant: work grants are off here: running without a grant");
    expect(fs.existsSync(path.join(host.stateDir, "grants.db"))).toBe(false);
  });

  it("is off for a person only when no gateway has a policy", async () => {
    const found = await host.run({}, script(""), { env: { HUNDREDFOLD_GRANTS_GATEWAY: "" } }).done;
    expect(found.stderr).toContain("running without a grant");
  });

  it("refuses two backends by name, and --auto runs the work", async () => {
    host.setPolicy(commandPolicy());
    host.setPolicy(commandPolicy({ backend: "enforced" }), "0b0b0b0b");
    const refused = await host.run({}, script("")).done;
    expect(refused.status).toBe(69);
    expect(refused.stderr).toContain("different backends");
    expect((await host.run({ auto: true }, script("process.exit(6)")).done).status).toBe(6);
  });

  it("says how it was misused", async () => {
    const found = await host.run({ time: "soon" }, ["true"]).done;
    expect(found.status).toBe(2);
    expect(found.stderr).toContain("--time takes a duration");
    expect((await host.run({}, []).done).status).toBe(2);
  });
});
