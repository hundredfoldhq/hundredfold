import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CREATE_META_TABLE } from "../../sessions/migrate.js";
import type { Employee, Session } from "../../shared/types.js";
import type { WorkGrantsConfig } from "../config.js";
import type { HostCall } from "../host-call.js";
import { IDLE_AFTER_MS, SYNC_EVERY_MS, WorkGrantsService } from "../service.js";
import { migrateWorkGrantsSchema } from "../gateway-store.js";
import type { GrantRow, SyncRequest, SyncResponse } from "../types.js";

/** The host loop with an injected clock and a stand-in host that answers `sync` in the contract's shape. */

const START = Date.parse("2030-01-01T12:00:00.000Z");
const REMOTE = "agent@box";
const employees = [{ name: "far", remoteHost: "box", remoteUser: "agent" }, { name: "near" }] as Employee[];

function row(id: string, over: Partial<GrantRow> = {}): GrantRow {
  return {
    id: id.padStart(16, "0"), seq: Number.parseInt(id, 16), gateway: "ffffffff", session: "s-1", employee: "near", todo: null, cwd: "/work",
    command: "pnpm test", requestKey: "k", cpusAsked: 8, cpus: 8, backend: "enforced", state: "running", askedAt: START, seenAt: START,
    startedAt: START, endedAt: null, exitCode: null, cpuMs: null, reason: null, callerPid: 1, callerStart: "1", unit: null, bootId: null,
    revision: 1, ...over,
  };
}

function reply(request: SyncRequest, at: number, over: Partial<SyncResponse> = {}): SyncResponse {
  const effective = {
    version: 1 as const, backend: "enforced" as const, grantCpus: 32, grantSize: 8, sessionCpus: 4, sessionsCpus: 12,
    containerCpus: 12, atOnce: null, waitMinutes: 25, runMinutes: 60, command: null,
  };
  return {
    version: 1, state: "ready", reason: null, cpus: 64, effective: request.policy ? effective : null, gateways: request.policy ? 1 : 0,
    containersLimited: null, cli: ["node", "hundredfold.js"], cursor: request.cursor || "aaaa:0", full: request.cursor === "", grants: [],
    load: { at, cpus: 64, usedMs: { grants: 240_000, sessions: 60_000, containers: null, other: 30_000 }, intervalMs: 30_000, waiting: 7 },
    uncovered: 0, ...over,
  };
}

function harness(initial: WorkGrantsConfig | undefined, db = new Database(":memory:")) {
  db.exec(CREATE_META_TABLE);
  migrateWorkGrantsSchema(db);
  const state = { now: START, config: initial, busy: [] as Session[], todos: {} as Record<string, string>, answers: {} as Record<string, Partial<SyncResponse> | Error> };
  const calls: Array<{ host: string; request: SyncRequest }> = [];
  const warnings: string[] = [];
  const sync = vi.fn(async (host: string, request: SyncRequest): Promise<SyncResponse> => {
    calls.push({ host, request });
    const answer = state.answers[host];
    if (answer instanceof Error) throw answer;
    return reply(request, state.now, answer);
  });
  const call: HostCall = { sync, check: vi.fn(), cancel: vi.fn(async () => {}) };
  const service = new WorkGrantsService({
    db, config: () => ({ workGrants: state.config }), employees: () => employees, busy: () => state.busy,
    title: (id) => `title of ${id}`, todoOf: (id) => state.todos[id] ?? null, call, changed: () => {}, warn: (message) => warnings.push(message), now: () => state.now,
  });
  const later = (ms: number) => { state.now += ms; return service.tick(); };
  return { db, state, calls, warnings, service, call, sync, later, hostsCalled: () => calls.map((each) => each.host) };
}

const ON: WorkGrantsConfig = { enabled: true, hosts: { local: { backend: "enforced" } } };
const BOTH: WorkGrantsConfig = { enabled: true, hosts: { local: { backend: "enforced" }, [REMOTE]: { backend: "enforced" } } };
const session = (id: string, employee?: string) => ({ id, employee }) as Session;

afterEach(() => vi.useRealTimers());

describe("when a host is called", () => {
  it("never, while the feature is off and nothing was ever sent", async () => {
    const h = harness({ enabled: false, hosts: { local: { backend: "enforced" } } });
    h.state.busy = [session("s-1", "near")];
    await h.service.configChanged();
    h.service.sessionStarted("local");
    await h.later(SYNC_EVERY_MS);
    expect(h.calls).toEqual([]);
  });

  it("once for a new policy, then every tick while it has a session, until 15 minutes after the last", async () => {
    const h = harness(ON);
    await h.service.configChanged();
    expect(h.hostsCalled()).toEqual(["local"]);
    await h.later(SYNC_EVERY_MS); // nothing on it
    expect(h.calls).toHaveLength(1);
    h.state.busy = [session("s-1", "near")];
    await h.later(SYNC_EVERY_MS);
    expect(h.calls.at(-1)!.request.live).toEqual(["s-1"]);
    h.state.busy = [];
    await h.later(IDLE_AFTER_MS);
    expect(h.calls).toHaveLength(3);
    await h.later(SYNC_EVERY_MS);
    expect(h.calls).toHaveLength(3);
  });

  it("only for the host its sessions run on", async () => {
    const h = harness(BOTH);
    h.state.busy = [session("s-far", "far")];
    await h.later(0);
    expect(h.calls.map((each) => [each.host, each.request.live])).toEqual([[REMOTE, ["s-far"]]]);
  });

  it("keeps being called for a grant nobody here started, while it answers", async () => {
    const h = harness(ON);
    h.state.answers.local = { grants: [row("1", { session: null, gateway: null })], cursor: "aaaa:1" };
    await h.service.configChanged();
    await h.later(IDLE_AFTER_MS);
    await h.later(IDLE_AFTER_MS);
    expect(h.calls).toHaveLength(3);
  });

  it("stops calling an unreachable host 15 minutes after it was last in use", async () => {
    const h = harness(BOTH);
    h.state.busy = [session("s-2", "far")];
    await h.later(SYNC_EVERY_MS);
    h.state.busy = [];
    h.state.answers[REMOTE] = new Error("no route to host");
    await h.later(IDLE_AFTER_MS);
    const before = h.calls.length;
    await h.later(SYNC_EVERY_MS);
    expect(h.calls).toHaveLength(before);
  });

  it("keeps calling a host that has an open grant, however long it has been unreachable", async () => {
    const h = harness(BOTH);
    h.state.answers[REMOTE] = { grants: [row("1")], cursor: "aaaa:1" };
    await h.service.configChanged();
    h.state.answers[REMOTE] = new Error("no route to host");
    await h.later(IDLE_AFTER_MS);
    await h.later(IDLE_AFTER_MS);
    const before = h.calls.length;
    h.state.answers[REMOTE] = { grants: [row("1", { state: "finished", endedAt: START })], cursor: "aaaa:2" };
    await h.later(SYNC_EVERY_MS);
    expect(h.calls).toHaveLength(before + 1);
    expect(h.service.report(REMOTE)!.running).toEqual([]);
  });

  it("asks again after a cancel although a call was already out", async () => {
    const h = harness(ON);
    h.state.answers.local = { grants: [row("1")], cursor: "aaaa:1" };
    await h.service.configChanged();
    let answer = () => {};
    const held = new Promise<void>((resolve) => { answer = resolve; });
    const usual = h.sync.getMockImplementation()!;
    h.sync.mockImplementationOnce(async (host, request) => {
      await held;
      return usual(host, request);
    });
    const out = h.service.sync("local");
    const cancelled = h.service.cancel("local", row("1").id);
    await Promise.resolve();
    answer();
    await Promise.all([out, cancelled]);
    expect(h.sync).toHaveBeenCalledTimes(3);
  });

  it("runs once at a time for a host, and a session start does not wait for it", async () => {
    const h = harness(ON);
    let answer!: () => void;
    h.sync.mockImplementationOnce((_host, request) => new Promise((resolve) => { answer = () => resolve(reply(request, START)); }));
    expect(h.service.sessionStarted("local")).toBeUndefined();
    h.state.busy = [session("s-1", "near")];
    const ticked = h.later(SYNC_EVERY_MS);
    h.service.sessionStarted("local");
    expect(h.sync).toHaveBeenCalledTimes(1);
    answer();
    await ticked;
    expect(h.sync).toHaveBeenCalledTimes(1);
  });

  it("calls again after the one that is out when the policy changed meanwhile", async () => {
    const h = harness(ON);
    let answer!: () => void;
    h.sync.mockImplementationOnce((_host, request) => new Promise((resolve) => { answer = () => resolve(reply(request, START)); }));
    const first = h.service.configChanged();
    h.state.config = { enabled: true, hosts: { local: { backend: "enforced", grantCpus: 8 } } };
    const second = h.service.configChanged();
    answer();
    await Promise.all([first, second]);
    expect(h.sync).toHaveBeenCalledTimes(2);
    expect(h.sync.mock.calls[1]![1].policy!.grantCpus).toBe(8);
  });

  it("never throws into a turn or a timer when something under it breaks", async () => {
    const h = harness(ON);
    h.db.close();
    expect(() => h.service.sessionStarted("local")).not.toThrow();
    await h.service.tick();
    await h.service.configChanged();
    h.service.start();
    h.service.stop();
    expect(h.warnings.length).toBeGreaterThan(0);
  });

  it("is started by a timer every 30 seconds", async () => {
    vi.useFakeTimers();
    const h = harness(ON);
    h.state.busy = [session("s-1", "near")];
    h.service.start();
    await vi.advanceTimersByTimeAsync(0);
    h.state.now += SYNC_EVERY_MS;
    await vi.advanceTimersByTimeAsync(SYNC_EVERY_MS);
    expect(h.calls).toHaveLength(2);
    h.service.stop();
    await vi.advanceTimersByTimeAsync(SYNC_EVERY_MS * 3);
    expect(h.calls).toHaveLength(2);
  });
});

describe("turning off", () => {
  it("tells every host that was sent a policy, once", async () => {
    const h = harness(BOTH);
    await h.service.configChanged();
    h.state.config = { ...BOTH, enabled: false };
    await h.service.configChanged();
    expect(h.calls.slice(2).map((each) => [each.host, each.request.policy])).toEqual([["local", null], [REMOTE, null]]);
    await h.service.configChanged();
    h.state.busy = [session("s-1", "near")];
    await h.later(SYNC_EVERY_MS);
    expect(h.calls).toHaveLength(4);
  });

  it("tells a host that could not be told when it is next in use, a restart later too", async () => {
    const h = harness(BOTH);
    await h.service.configChanged();
    h.state.config = { ...BOTH, enabled: false };
    h.state.answers[REMOTE] = new Error("asleep");
    await h.service.configChanged();

    const again = harness({ ...BOTH, enabled: false }, h.db);
    await again.later(SYNC_EVERY_MS);
    expect(again.calls).toEqual([]);
    again.state.busy = [session("s-far", "far")];
    await again.later(SYNC_EVERY_MS);
    expect(again.calls.map((each) => [each.host, each.request.policy])).toEqual([[REMOTE, null]]);
    await again.later(SYNC_EVERY_MS);
    expect(again.calls).toHaveLength(1);
  });
});

describe("what is kept and reported", () => {
  it("reports a ready host with its load in CPUs and its queue in start order", async () => {
    const h = harness(ON);
    const waiting = { state: "queued" as const, startedAt: null, cpus: null };
    h.state.answers.local = { cursor: "aaaa:3", grants: [row("1"), row("2", { ...waiting, session: "s-1" }), row("3", { ...waiting, session: "s-2" })] };
    await h.service.configChanged();
    const report = h.service.report("local")!;
    expect(report).toMatchObject({
      state: "ready", cpus: 64, gateways: 1, sampledAt: START,
      now: { at: START, grants: 8, sessions: 2, containers: null, other: 1, waiting: 7 },
    });
    expect(report.effective).not.toHaveProperty("version");
    expect(report.running.map((grant) => [grant.mine, grant.sessionTitle, grant.place])).toEqual([[false, null, null]]);
    expect(report.waiting.map((grant) => [grant.id.slice(-1), grant.place])).toEqual([["3", 1], ["2", 2]]);
  });

  it("marks its own grants and titles their session", async () => {
    const h = harness(ON);
    await h.service.configChanged();
    const gateway = h.calls[0]!.request.gateway;
    h.state.answers.local = { cursor: "aaaa:1", grants: [row("1", { gateway })] };
    await h.service.sync("local");
    expect(h.service.report("local")!.running[0]).toMatchObject({ mine: true, sessionTitle: "title of s-1", session: "s-1" });
  });

  it("is unreachable after a failed call, with a gap and not a zero", async () => {
    const h = harness(ON);
    await h.service.configChanged();
    h.state.answers.local = new Error("no answer within 20 seconds");
    h.state.now += SYNC_EVERY_MS;
    await h.service.sync("local");
    expect(h.service.report("local")).toMatchObject({ state: "unreachable", reason: "no answer within 20 seconds", cpus: 64, sampledAt: START });
    h.state.answers.local = {};
    h.state.now += SYNC_EVERY_MS;
    await h.service.sync("local");
    const [series] = h.service.history({ from: START, to: START + 3 * SYNC_EVERY_MS, stepMs: SYNC_EVERY_MS }, ["local"]);
    expect(series!.load.map((point) => point.at)).toEqual([START, START + 2 * SYNC_EVERY_MS]);
    expect(series!.counts.map((point) => point.at)).toEqual([START, START + 2 * SYNC_EVERY_MS]);
  });

  it("serves a command host's counts without this machine's CPU", async () => {
    const h = harness({ enabled: true, hosts: { local: { backend: "command", command: ["run"] } } });
    h.state.answers.local = { cursor: "aaaa:1", grants: [row("1", { backend: "command", cpus: 1 })] };
    await h.service.configChanged();
    expect(h.service.report("local")).toMatchObject({ now: null, sampledAt: START });
    const [series] = h.service.history({ from: START, to: START + SYNC_EVERY_MS, stepMs: SYNC_EVERY_MS }, ["local"]);
    expect([series!.load, series!.counts]).toEqual([[], [{ at: START, running: 1, waiting: 0 }]]);
  });

  it("hands the cursor back as it was, and ends what a reply of every row does not list", async () => {
    const h = harness(ON);
    h.state.answers.local = { cursor: "aaaa:900", grants: [row("1")] };
    await h.service.configChanged();
    h.state.answers.local = { cursor: "aaaa:901", grants: [] };
    await h.service.sync("local");
    expect(h.calls.map((call) => call.request.cursor)).toEqual(["", "aaaa:900"]);
    expect(h.service.report("local")!.running).toHaveLength(1);
    // The database was made again, and the host says its reply is everything it has.
    h.state.answers.local = { cursor: "bbbb:2", grants: [], full: true };
    await h.service.sync("local");
    expect(h.service.report("local")!.running).toEqual([]);
    const [series] = h.service.history({ from: START - 1, to: START + 1, stepMs: 1 }, ["local"]);
    expect(series!.grants.map((grant) => grant.state)).toEqual(["lost"]);
    await h.service.sync("local");
    expect(h.calls[3]!.request.cursor).toBe("bbbb:2");
  });

  it("stops sampling a host once its database, made again, no longer has the grant that was open", async () => {
    const h = harness(ON);
    h.state.answers.local = { cursor: "aaaa:900", grants: [row("1")] };
    await h.service.configChanged();
    h.state.answers.local = { cursor: "bbbb:1", grants: [], full: true };
    await h.later(SYNC_EVERY_MS);
    await h.later(IDLE_AFTER_MS);
    const before = h.calls.length;
    await h.later(SYNC_EVERY_MS);
    expect(h.calls).toHaveLength(before);
  });

  it("gives its own grants the Todo their session was on when first seen, and keeps it", async () => {
    const h = harness(ON);
    const own = () => h.calls[0]!.request.gateway;
    h.state.todos = { "s-1": "ABC-1", "s-2": "ABC-2" };
    await h.service.configChanged();
    h.state.answers.local = { grants: [row("1", { gateway: own() }), row("2", { gateway: "00000000", session: "s-2" })] };
    await h.service.sync("local");
    h.state.todos = { "s-1": "ABC-9" };
    h.state.answers.local = { grants: [row("1", { gateway: own(), cpus: 4 })] };
    await h.service.sync("local");
    expect(h.service.report("local")!.running.map((grant) => [grant.cpus, grant.todo])).toEqual([[4, "ABC-1"], [8, null]]);
  });

  it("takes rows it first hears of long after, with the times they happened", async () => {
    const h = harness(ON);
    const day = 86_400_000;
    const times = { askedAt: START - 3 * day, startedAt: START - 3 * day + 1000, endedAt: START - 3 * day + 9000 };
    h.state.answers.local = { grants: [row("1", { ...times, state: "finished", gateway: null, session: null })] };
    h.state.busy = [session("s-1", "near")];
    await h.later(SYNC_EVERY_MS);
    const [series] = h.service.history({ from: START - 7 * day, to: START + day, stepMs: day }, ["local"]);
    expect(series!.grants).toEqual([expect.objectContaining(times)]);
  });

  it("tells a session start its gateway and backend, and how to wrap once the host is ready", async () => {
    const h = harness({ enabled: true, wrap: true, hosts: { local: { backend: "enforced" } } });
    expect(h.service.sessionGrants("local")).toEqual({ gateway: expect.any(String), backend: "enforced", wrap: null });
    await h.service.configChanged();
    const told = h.service.sessionGrants("local")!;
    expect(told.wrap!.cli).toEqual(["node", "hundredfold.js"]);
    expect(told.wrap!.rules).toContainEqual({ match: "pnpm test", cpus: null, runMinutes: null });
    expect(h.service.sessionGrants("elsewhere")).toBeNull();
    h.state.config = { enabled: true, wrap: false, hosts: { local: { backend: "enforced" } } };
    expect(h.service.sessionGrants("local")!.wrap).toBeNull();
    h.state.config = { enabled: false, hosts: { local: { backend: "enforced" } } };
    expect(h.service.sessionGrants("local")).toBeNull();
  });

  it("knows nothing of a host switched on again until it has answered the new policy", async () => {
    const h = harness(ON);
    await h.service.configChanged();
    h.state.config = { ...ON, enabled: false };
    await h.service.configChanged();
    h.state.config = ON;
    expect(h.service.report("local")!.state).toBe("unchecked");
    expect(h.service.sessionGrants("local")!.wrap).toBeNull();
  });

  it("says whether a host limits its sessions once it has said, and keeps to that when a call fails", async () => {
    const h = harness(ON);
    const limited = () => h.service.sessionGrants("local")!.limited;
    expect(limited()).toBeUndefined();
    await h.service.configChanged();
    expect(limited()).toBe(true);
    const { effective } = reply(h.calls[0]!.request, START);
    h.state.answers.local = { effective: { ...effective!, sessionCpus: 0 } };
    await h.service.sync("local");
    expect(limited()).toBe(false);
    h.state.answers.local = new Error("no route to host");
    await h.service.sync("local");
    expect(limited()).toBe(false);
    h.state.answers.local = { effective: null };
    await h.service.sync("local");
    expect(limited()).toBeUndefined();
  });

  it("says how a host's hundredfold is started once it has said, ready or not, wrapping or not", async () => {
    const cli = ["node", "hundredfold.js"];
    const h = harness(ON);
    expect(h.service.sessionGrants("local")!.cli).toBeUndefined();
    h.state.answers.local = { state: "not-working", reason: "no user manager" };
    await h.service.configChanged();
    expect(h.service.sessionGrants("local")).toMatchObject({ wrap: null, cli });
    h.state.answers.local = new Error("no route to host");
    await h.service.sync("local");
    expect(h.service.sessionGrants("local")).toMatchObject({ wrap: null, cli });
    h.state.config = { ...ON, wrap: false };
    expect(h.service.sessionGrants("local")).toMatchObject({ wrap: null, cli });
  });

  it("goes by the host's last answer: a call that fails changes nothing", async () => {
    const h = harness(ON);
    const wrap = () => h.service.sessionGrants("local")!.wrap;
    h.state.answers.local = new Error("no route to host");
    await h.service.configChanged();
    expect(wrap()).toBeNull();
    h.state.answers.local = { state: "not-working", reason: "no user manager" };
    await h.service.sync("local");
    expect(wrap()).toBeNull();
    h.state.answers.local = new Error("no route to host");
    await h.service.sync("local");
    expect(wrap()).toBeNull();
    h.state.answers.local = {};
    await h.service.sync("local");
    expect(wrap()).not.toBeNull();
    h.state.answers.local = new Error("no answer within 20 seconds");
    await h.service.sync("local");
    expect(h.service.report("local")!.state).toBe("unreachable");
    expect(wrap()).not.toBeNull();
  });

  it("asks no ready answer of a command host, and wraps nothing after a restart until there is an answer", async () => {
    const config: WorkGrantsConfig = { enabled: true, hosts: { local: { backend: "command", command: ["remote-run"] } } };
    const h = harness(config);
    h.state.answers.local = { state: "not-working", reason: "the command was not found" };
    await h.service.configChanged();
    expect(h.service.sessionGrants("local")!.wrap).not.toBeNull();
    const restarted = harness(config, h.db);
    expect(restarted.service.sessionGrants("local")!.wrap).toBeNull();
  });

  it("starts with a removal that is no default, and says so once", async () => {
    const h = harness({ ...ON, heavy: { remove: ["no such default"] } });
    h.service.start();
    await h.service.configChanged();
    h.service.stop();
    expect(h.warnings).toEqual([expect.stringContaining("workGrants.heavy.remove[0]")]);
  });

  it("warns once when the numbers leave no reserve, from what is set or what is in force", async () => {
    const h = harness({ enabled: true, hosts: { local: { backend: "enforced", grantCpus: 60 } } });
    await h.service.configChanged();
    await h.service.sync("local");
    expect(h.warnings).toEqual([expect.stringContaining("64 CPUs")]);
    const fine = harness(ON);
    await fine.service.configChanged();
    expect(fine.warnings).toEqual([]);
    const unlimited = harness({ enabled: true, hosts: { local: { backend: "enforced", sessionsCpus: 0 } } });
    await unlimited.service.configChanged();
    expect(unlimited.warnings).toHaveLength(1);
  });

  it("warns again when the numbers are put right and then broken again", async () => {
    const h = harness({ enabled: true, hosts: { local: { backend: "enforced", grantCpus: 60 } } });
    await h.service.configChanged();
    h.state.config = ON;
    await h.service.configChanged();
    h.state.config = { enabled: true, hosts: { local: { backend: "enforced", grantCpus: 62 } } };
    await h.service.configChanged();
    expect(h.warnings).toHaveLength(2);
  });

  it("cancels only an open grant it knows, then asks the host again", async () => {
    const h = harness(ON);
    h.state.answers.local = { cursor: "aaaa:2", grants: [row("1"), row("2", { state: "finished", endedAt: START })] };
    await h.service.configChanged();
    expect(await h.service.cancel("local", "not-an-id; reboot")).toMatchObject({ status: 404 });
    expect(await h.service.cancel("local", "00000000000000ff")).toMatchObject({ status: 404 });
    expect(await h.service.cancel("local", row("2").id)).toMatchObject({ status: 409 });
    expect(h.call.cancel).not.toHaveBeenCalled();
    expect(await h.service.cancel("local", row("1").id)).toEqual({ ok: true });
    expect(h.call.cancel).toHaveBeenCalledWith("local", row("1").id);
    expect(h.calls).toHaveLength(2);
  });

  it("passes a host's check on as it is", async () => {
    const h = harness(ON);
    const report = { ok: true, backend: "enforced" as const, cpus: 8, items: [{ id: "containers-limited" as const, ok: false, detail: "no", fix: { admin: true, commands: ["a step"], note: null } }] };
    vi.mocked(h.call.check).mockResolvedValue(report);
    expect(await h.service.check("local")).toEqual({ ok: true, check: report });
  });
});
