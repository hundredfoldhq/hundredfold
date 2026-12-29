/**
 * The gateway's side of each host (contracts/gateway.md, "Host loop"): every 30 seconds it sends a host its policy and
 * collects load and grants in one call, one at a time per host, and only while that host is in use.
 */
import type { Database } from "better-sqlite3";
import type { Employee, Session } from "../shared/types.js";
import type { WorkGrantsHistoryWindow, WorkGrantsHostReport, WorkGrantsSource } from "./api.js";
import { LOCAL_HOST, workGrantsBackend, workGrantsConfigWarnings, workGrantsHostKey, type WorkGrantsConfig } from "./config.js";
import { workGrantsGatewayId } from "./gateway-id.js";
import type { SessionGrants } from "./session-launch.js";
import type { HostCall } from "./host-call.js";
import { hostPolicy, hostSettings } from "./host-policy.js";
import { workGrantsHosts } from "./hosts.js";
import { hostSeries, loadOf, startOrder } from "./series.js";
import {
  closeUnlisted, findGrant, latestLoad, loadBetween, openGrants, overlappingGrants, pruneWorkGrants, saveGrants, saveLoad,
  type LoadSample, type StoredGrant,
} from "./gateway-store.js";
import type { GrantRow, HostPolicy, SyncResponse } from "./types.js";
import type { WorkGrant, WorkGrantsHostHistory } from "./wire.js";

export const SYNC_EVERY_MS = 30_000;
export const IDLE_AFTER_MS = 15 * 60_000;
/** The hosts that may hold a policy of ours, so one is told when it is switched off, a restart later too. */
const PUSHED_KEY = "work_grants_pushed_hosts";

export interface WorkGrantsServiceDeps {
  db: Database;
  config: () => { workGrants?: WorkGrantsConfig | null };
  employees: () => Iterable<Employee>;
  /** Sessions holding engine capacity now, on any host. */
  busy: () => readonly Session[];
  title: (sessionId: string) => string | null;
  /** The Todo a session is working on. */
  todoOf: (sessionId: string) => string | null;
  call: HostCall;
  changed: (host: string) => void;
  warn: (message: string) => void;
  now?: () => number;
}

interface HostRuntime {
  /** What the last answer gave, handed back as it was; empty before the first. */
  cursor: string;
  inFlight?: Promise<void>;
  /** Asked for again while a call was out. */
  again?: boolean;
  calledAt?: number;
  activeAt?: number;
  /** The policy last asked of it, as JSON. */
  asked?: string;
  reply?: Pick<SyncResponse, "state" | "reason" | "cpus" | "effective" | "gateways" | "containersLimited" | "uncovered" | "cli">;
  /** Why the last call failed; unset after one that answered. */
  failed?: string;
  warned?: boolean;
}

type Refusal = { ok: false; status: number; error: string };

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 300);

/** What the host said the last time it answered, or nothing known. */
function lastAnswer(reply: HostRuntime["reply"]): Pick<WorkGrantsHostReport, "cpus" | "effective" | "gateways" | "containersLimited" | "uncovered"> {
  if (!reply) return { cpus: null, effective: null, gateways: 0, containersLimited: null, uncovered: 0 };
  const { cpus, gateways, containersLimited, uncovered } = reply;
  const effective = reply.effective ? (({ version: _version, ...numbers }) => numbers)(reply.effective) : null;
  return { cpus, effective, gateways, containersLimited, uncovered };
}

export class WorkGrantsService implements WorkGrantsSource {
  private readonly hosts = new Map<string, HostRuntime>();
  /** Settings already said to be ignored. */
  private readonly ignored = new Set<string>();
  private readonly gateway: string;
  private readonly now: () => number;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly deps: WorkGrantsServiceDeps) {
    this.gateway = workGrantsGatewayId(deps.db);
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    void this.configChanged();
    this.timer = setInterval(() => void this.tick(), SYNC_EVERY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Nothing here may take a turn or the gateway down with it: agents are never stopped by this feature. */
  private guarded<T>(work: () => T): T | undefined {
    try {
      return work();
    } catch (error) {
      this.deps.warn(`Work grants: ${message(error)}`);
      return undefined;
    }
  }

  /** Every host whose policy is not what it was last asked, and every host still to be told we are off. */
  configChanged(): Promise<unknown> {
    this.guarded(() => this.warnOfIgnored());
    return this.guarded(() => this.syncStale()) ?? Promise.resolve();
  }

  private warnOfIgnored(): void {
    for (const warning of workGrantsConfigWarnings(this.deps.config().workGrants)) {
      if (!this.ignored.has(warning)) this.deps.warn(`Work grants: ${warning}`);
      this.ignored.add(warning);
    }
  }

  private syncStale(): Promise<unknown> {
    const config = this.deps.config();
    const stale = [...this.wanted(), ...this.owed()].filter((host) => this.hosts.get(host)?.asked !== JSON.stringify(hostPolicy(config, host)));
    return Promise.all(stale.map((host) => this.sync(host)));
  }

  /** A session is starting on `host`. It returns at once: a session never waits for a host. */
  sessionStarted(host: string): void {
    this.guarded(() => this.syncFor(host));
  }

  private syncFor(host: string): void {
    const owed = this.owed().includes(host);
    if (!owed && workGrantsBackend(this.deps.config(), host) === "off") return;
    const runtime = this.runtime(host);
    runtime.activeAt = this.now();
    if (this.dueAgain(runtime)) void this.sync(host);
  }

  tick(): Promise<unknown> {
    return this.guarded(() => this.syncDue()) ?? Promise.resolve();
  }

  private syncDue(): Promise<unknown> {
    const wanted = this.wanted();
    const owed = this.owed();
    if (wanted.length + owed.length === 0) return Promise.resolve();
    const busy = this.busyByHost();
    const due = [
      ...wanted.filter((host) => this.inUse(host, busy.has(host))),
      // One that could not be told is tried again only while it is in use: it is never woken for it.
      ...owed.filter((host) => busy.has(host)),
    ];
    return Promise.all(due.map((host) => this.sync(host)));
  }

  /** An agent session or a grant we hold open there now, or either in the last 15 minutes. */
  private inUse(host: string, busy: boolean): boolean {
    const runtime = this.runtime(host);
    if (busy || openGrants(this.deps.db, host).length > 0) runtime.activeAt = this.now();
    return runtime.activeAt !== undefined && this.now() - runtime.activeAt <= IDLE_AFTER_MS;
  }

  private dueAgain(runtime: HostRuntime): boolean {
    return runtime.calledAt === undefined || this.now() - runtime.calledAt >= SYNC_EVERY_MS;
  }

  /** One call at a time: asked while one is out, the host is called once more after it. */
  sync(host: string): Promise<void> {
    const runtime = this.runtime(host);
    if (runtime.inFlight) {
      runtime.again = true;
      return runtime.inFlight;
    }
    runtime.inFlight = this.callUntilSettled(host, runtime).finally(() => { runtime.inFlight = undefined; });
    return runtime.inFlight;
  }

  private async callUntilSettled(host: string, runtime: HostRuntime): Promise<void> {
    do {
      runtime.again = false;
      await this.callOnce(host, runtime);
    } while (runtime.again && this.needsAnother(host, runtime));
  }

  /** A second call straight after the first is only worth making for a policy the first did not carry. */
  private needsAnother(host: string, runtime: HostRuntime): boolean {
    return runtime.asked !== JSON.stringify(hostPolicy(this.deps.config(), host));
  }

  private async callOnce(host: string, runtime: HostRuntime): Promise<void> {
    try {
      const policy = hostPolicy(this.deps.config(), host);
      runtime.calledAt = this.now();
      runtime.asked = JSON.stringify(policy);
      // Noted before the call: a reply that is lost must not leave a policy nobody will take back.
      if (policy) this.pushed((hosts) => hosts.add(host));
      const cursor = runtime.cursor;
      const reply = await this.deps.call.sync(host, { gateway: this.gateway, policy, cursor, live: this.busyByHost().get(host) ?? [] });
      this.apply(host, runtime, { reply, policy });
    } catch (error) {
      runtime.failed = message(error);
    }
    this.deps.changed(host);
  }

  private apply(host: string, runtime: HostRuntime, call: { reply: SyncResponse; policy: HostPolicy | null }): void {
    const { reply, policy } = call;
    const { db } = this.deps;
    db.transaction(() => {
      saveGrants(db, host, reply.grants.map((row) => this.withTodo(host, row)));
      // Every row the host has, because we asked from the start or its database was made again: the rest are gone.
      if (reply.full) closeUnlisted(db, host, new Set(reply.grants.map((grant) => grant.id)), this.now());
      if (policy) saveLoad(db, host, reply.load);
      pruneWorkGrants(db, this.now());
    })();
    const { state, reason, cpus, effective, gateways, containersLimited, uncovered, cli } = reply;
    // What a host answers when told we are off says nothing of it once we are on again: it is unchecked until it answers that.
    runtime.reply = policy ? { state, reason, cpus, effective, gateways, containersLimited, uncovered, cli } : undefined;
    runtime.cursor = reply.cursor;
    runtime.failed = undefined;
    if (!policy) this.pushed((hosts) => hosts.delete(host));
    else this.warnOfReserve(host, runtime);
  }

  /** A host does not know the Todo, so ours are given the one their session was on when first seen, for good. */
  private withTodo(host: string, row: GrantRow): GrantRow {
    const held = findGrant(this.deps.db, host, row.id);
    if (held) return { ...row, todo: held.todo ?? row.todo };
    if (row.gateway !== this.gateway || !row.session) return row;
    return { ...row, todo: this.deps.todoOf(row.session) };
  }

  /** What a session starting on `host` is told. From memory, since every start asks. */
  sessionGrants(host: string): SessionGrants | null {
    return this.guarded(() => {
      const policy = hostPolicy(this.deps.config(), host);
      if (!policy) return null;
      const runtime = this.hosts.get(host);
      // The last answer decides whether commands are rewritten. A later call that fails or is late changes nothing, since
      // a busy host is the one most likely to miss it. After a restart there is no answer yet, so nothing is rewritten.
      // An enforced host must have answered that it can run grants; a command host has nothing of its own to be ready.
      const reply = runtime?.reply;
      const runs = reply && (policy.backend !== "enforced" || reply.state === "ready");
      const wrap = policy.wrap && runs ? { rules: policy.heavy, cli: reply.cli } : null;
      const limited = reply?.effective ? Boolean(reply.effective.sessionCpus) : undefined;
      return { gateway: this.gateway, backend: policy.backend, wrap, cli: reply?.cli, limited };
    }) ?? null;
  }

  /** Numbers that leave no reserve are accepted, and said once until they are put right. */
  private warnOfReserve(host: string, runtime: HostRuntime): void {
    const { cpus, effective } = runtime.reply!;
    if (!effective || effective.backend !== "enforced") return;
    const configured = hostSettings(this.deps.config(), host);
    const number = (name: "grantCpus" | "sessionsCpus" | "containerCpus") => configured?.[name] ?? effective[name] ?? 0;
    const sum = number("grantCpus") + number("sessionsCpus") + number("containerCpus");
    const short = sum > cpus || number("sessionsCpus") === 0;
    const said = runtime.warned;
    runtime.warned = short;
    if (!short || said) return;
    this.deps.warn(`Work grants on ${host}: grants, sessions and containers are not held within its ${cpus} CPUs, so no reserve is guaranteed`);
  }

  private runtime(host: string): HostRuntime {
    let runtime = this.hosts.get(host);
    if (!runtime) this.hosts.set(host, runtime = { cursor: "" });
    return runtime;
  }

  private wanted(): string[] {
    const config = this.deps.config();
    return workGrantsHosts(config, this.deps.employees()).map(({ host }) => host).filter((host) => workGrantsBackend(config, host) !== "off");
  }

  private readPushed(): Set<string> {
    const row = this.deps.db.prepare("SELECT value FROM meta WHERE key = ?").get(PUSHED_KEY) as { value: string } | undefined;
    return new Set(row ? (JSON.parse(row.value) as string[]) : []);
  }

  private pushed(change: (hosts: Set<string>) => void): void {
    const hosts = this.readPushed();
    change(hosts);
    this.deps.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(PUSHED_KEY, JSON.stringify([...hosts]));
  }

  /** Hosts that may still hold a policy of ours though we are off there. */
  private owed(): string[] {
    const config = this.deps.config();
    return [...this.readPushed()].filter((host) => workGrantsBackend(config, host) === "off");
  }

  private busyByHost(): Map<string, string[]> {
    const employees = new Map([...this.deps.employees()].map((employee) => [employee.name, employee]));
    const hosts = new Map<string, string[]>();
    for (const session of this.deps.busy()) {
      const employee = session.employee ? employees.get(session.employee) : undefined;
      const host = employee ? workGrantsHostKey(employee) : LOCAL_HOST;
      hosts.set(host, [...(hosts.get(host) ?? []), session.id]);
    }
    return hosts;
  }

  private wire(row: StoredGrant, place: number | null): WorkGrant {
    const mine = row.gateway === this.gateway;
    const { seq: _seq, gateway: _gateway, ...grant } = row;
    return { ...grant, mine, place, sessionTitle: mine && row.session ? this.deps.title(row.session) : null };
  }

  report(host: string): WorkGrantsHostReport | undefined {
    if (workGrantsBackend(this.deps.config(), host) === "off") return undefined;
    const runtime = this.hosts.get(host);
    return {
      ...this.health(runtime),
      ...lastAnswer(runtime?.reply),
      ...this.newest(host, latestLoad(this.deps.db, host)),
      ...this.queue(host),
    };
  }

  private queue(host: string): Pick<WorkGrantsHostReport, "running" | "waiting"> {
    const open = openGrants(this.deps.db, host);
    const places = startOrder(open, this.now());
    return {
      running: open.filter((row) => row.state === "running").map((row) => this.wire(row, null)),
      waiting: open.filter((row) => row.state === "queued").map((row) => this.wire(row, places.get(row.id)!))
        .sort((a, b) => a.place! - b.place!),
    };
  }

  private health(runtime: HostRuntime | undefined): Pick<WorkGrantsHostReport, "state" | "reason"> {
    if (runtime?.failed !== undefined) return { state: "unreachable", reason: runtime.failed };
    return runtime?.reply ? { state: runtime.reply.state, reason: runtime.reply.reason } : { state: "unchecked", reason: null };
  }

  /** A command host's work runs elsewhere, so this machine's CPU says nothing of it. */
  private newest(host: string, sample: LoadSample | undefined): Pick<WorkGrantsHostReport, "sampledAt" | "now"> {
    if (!sample) return { sampledAt: null, now: null };
    const measured = workGrantsBackend(this.deps.config(), host) === "enforced";
    return { sampledAt: sample.atMs, now: measured ? { at: sample.atMs, ...loadOf([sample]), waiting: sample.waiting } : null };
  }

  history(window: WorkGrantsHistoryWindow, hosts: string[]): WorkGrantsHostHistory[] {
    const config = this.deps.config();
    return hosts.map((host) => {
      const seenUntil = latestLoad(this.deps.db, host)?.atMs ?? 0;
      const grants = overlappingGrants(this.deps.db, host, { ...window, seenUntil });
      const places = startOrder(openGrants(this.deps.db, host), this.now());
      const measured = hostSettings(config, host)?.backend !== "command";
      const samples = loadBetween(this.deps.db, host, window.from, window.to);
      return { host, ...hostSeries({ samples, grants, seenUntil, measured }, window), grants: grants.map((row) => this.wire(row, places.get(row.id) ?? null)) };
    });
  }

  async cancel(host: string, id: string): Promise<{ ok: true } | Refusal> {
    const row = /^[0-9a-f]{16}$/.test(id) ? findGrant(this.deps.db, host, id) : undefined;
    if (!row) return { ok: false, status: 404, error: "No such grant" };
    if (row.state !== "queued" && row.state !== "running") return { ok: false, status: 409, error: "That grant has already ended" };
    try {
      await this.deps.call.cancel(host, id);
    } catch (error) {
      return { ok: false, status: 502, error: message(error) };
    }
    // A call already out may have left before the cancel did, so its answer would still show the grant.
    await this.hosts.get(host)?.inFlight;
    await this.sync(host);
    return { ok: true };
  }

  async check(host: string): ReturnType<WorkGrantsSource["check"]> {
    try {
      return { ok: true, check: await this.deps.call.check(host) };
    } catch (error) {
      return { ok: false, status: 502, error: message(error) };
    }
  }
}
