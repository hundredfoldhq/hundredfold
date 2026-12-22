import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { logger } from "../shared/logger.js";
import { BackgroundTasks, type WantedTask } from "./background.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { dropBuild, getBuild } from "./build.js";
import { AppCallFailure } from "./call-failure.js";
import { appSettings, isAppEnabled } from "./config.js";
import { resolveContainedPath } from "./contain.js";
import { deleteAppData } from "./data.js";
import { APP_ID_PATTERN, loadApp, rescanApps, scanApps, watchApps, type AppsWatcher, type DiscoveredApp } from "./discovery.js";
import { setHostGateway, type HostGateway } from "./host/gateway-link.js";
import { APP_DATA_DIR, APP_MODULES_DIR, APPS_DIR } from "./paths.js";
import type { Caller } from "./protocol.js";
import { builtOf, detailOf, errorOf, MAX_ICON_BYTES, MAX_ICON_REFERENCES, MAX_ICON_USES, rowOf, settingsSchema, type AppDetail, type AppRow, type AppState } from "./rows.js";
import { requestHandler } from "./services.js";
import { resolveSettings } from "./settings.js";
import { SharedStore } from "./shared-store.js";
import { setSideSessionHandler } from "./side-session-hook.js";
import { SideSessions } from "./side-sessions.js";
import { timerRequests } from "./timer-requests.js";
import { listTimers, pendingResults, timerWarnings, type TimerInfo } from "./timer-store.js";
import { AppTimers, type Clock, type AppRunner } from "./timers.js";
import type { SharedFeed } from "./worker-instance.js";
import { AppWebhooks } from "./webhooks.js";
import type { WebhookInput } from "./webhook-wire.js";
import { WorkerHost, type WorkerApp, type WorkerFailure } from "./worker-host.js";

/**
 * Every app, as one thing the gateway starts and stops: what is installed and what it is (without running it), which are
 * on, and the calls into their workers.
 */

export interface AppRuntimeOptions {
  getConfig: () => Pick<HundredfoldConfig, "apps">;
  emit: GatewayEmit;
  /** The verbs' gateway, for `ctx.host`; absent, the verbs that need one refuse. */
  hostGateway?: HostGateway;
  /** The built worker entry; the package build's by default. */
  workerEntry?: string | URL;
  appsDir?: string;
  dataDir?: string;
  moduleDir?: string;
  callTimeoutMs?: number;
  stopTimeoutMs?: number;
  /** The first delay before a crashed background task is started again. */
  backgroundRestartBaseMs?: number;
  /** Off for a caller that drives rescans itself. */
  watch?: boolean;
  /** The timers' clock. */
  clock?: Clock;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * Nested references multiply what a browser draws, and a small file of them freezes the tab that draws the icon. This
 * count of the text is a guard against such a file made by accident, not a security boundary (research R14).
 */
function tooComplex(svg: string): boolean {
  const count = (pattern: RegExp) => svg.match(pattern)?.length ?? 0;
  return /<!(?:DOCTYPE|ENTITY)/i.test(svg) || count(/<(?:[\w.-]+:)?use[\s/>]/g) > MAX_ICON_USES || count(/url\s*\(/gi) > MAX_ICON_REFERENCES;
}

async function iconOf(dir: string): Promise<AppState["icon"]> {
  const file = await resolveContainedPath(dir, path.join(dir, "icon.svg"));
  if (!file) return "none";
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) return "none";
  if (stat.size > MAX_ICON_BYTES) return "oversize";
  const svg = await fs.readFile(file, "utf8").catch(() => null);
  if (svg === null) return "none";
  return tooComplex(svg) ? "too-complex" : "ok";
}

export class AppRuntime {
  readonly appsDir: string;
  /** Every app's shared data. Routes and sockets reach it through `sharedFor`. */
  readonly shared = new SharedStore();
  readonly webhooks = new AppWebhooks();
  private readonly background: BackgroundTasks;
  private readonly dataDir: string;
  private readonly moduleDir: string;
  private readonly host: WorkerHost;
  private readonly timers: AppTimers;
  private readonly sideSessions: SideSessions;
  private readonly states = new Map<string, AppState>();
  /** Whether each app was on when that was last acted on. A read records the config as it is, so it cannot tell. */
  private readonly acted = new Map<string, boolean>();
  /** Reads of one app are numbered, so a slow older one cannot record over a newer one. */
  private reads = 0;
  private readonly recorded = new Map<string, number>();
  private watcher: AppsWatcher | null = null;
  /** Apps whose data is being deleted: a call made meanwhile waits, so no worker starts on a folder about to go. */
  private readonly holds = new Map<string, Promise<void>>();
  private stopped = false;

  constructor(private readonly options: AppRuntimeOptions) {
    this.appsDir = options.appsDir ?? APPS_DIR;
    this.dataDir = options.dataDir ?? APP_DATA_DIR;
    this.moduleDir = options.moduleDir ?? APP_MODULES_DIR;
    this.background = new BackgroundTasks({ onChange: (id) => this.backgroundChanged(id), restartBaseMs: options.backgroundRestartBaseMs });
    this.timers = new AppTimers({
      ready: (id) => this.runner(id),
      onFailed: (id) => this.rowChanged(id),
      isOff: (id) => !isAppEnabled(id, options.getConfig()),
      onCallbackDone: (sessionId) => this.sideSessions.delivered(sessionId),
      clock: options.clock,
    });
    this.sideSessions = new SideSessions({ emit: options.emit, timers: this.timers, functions: (id) => this.functionsOf(id), nameOf: (id) => this.nameOf(id), onWarning: (id) => this.rowChanged(id) });
    const requests = requestHandler({ timers: timerRequests(this.timers, (id) => this.functionsOf(id)), sessions: this.sideSessions });
    this.host = new WorkerHost({
      entry: options.workerEntry ?? new URL("./worker/entry.js", import.meta.url),
      handle: (appId, op, args) => (op === "shared.write" ? this.shared.apply(appId, String(args[0]), args[1]) : requests(appId, op, args)),
      onUnstable: (id) => this.markUnstable(id),
      onFailure: (failure) => {
        this.timers.interrupted(failure);
        this.logFailure(failure);
      },
      callTimeoutMs: options.callTimeoutMs,
      stopTimeoutMs: options.stopTimeoutMs,
    });
  }

  async start(): Promise<void> {
    if (this.options.hostGateway) setHostGateway(this.options.hostGateway);
    setSideSessionHandler(this.sideSessions);
    // Before anything is awaited: a call arriving while the gateway starts writes its worker's modules here.
    rmSync(this.moduleDir, { recursive: true, force: true });
    this.webhooks.start();
    if (this.options.watch !== false) {
      const watcher = await watchApps((ids) => void this.refresh(ids).catch((err) => logger.error(`Apps rescan failed: ${err instanceof Error ? err.message : err}`)), { root: this.appsDir });
      if (this.stopped) return watcher.close();
      this.watcher = watcher;
    }
    const rows = await this.list();
    logger.info(`Apps scanned (${rows.length} installed)`);
    this.options.emit("apps:changed", {});
    if (!this.stopped) this.timers.start();
  }

  /** For the boot, once it has replayed and re-delivered what was waiting: see `SideSessions.failAbandoned`. */
  failAbandonedSideSessions(): void {
    this.sideSessions.failAbandoned();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.timers.stop();
    // The side session handler stays: a result that arrives while stopping is kept for the next start.
    await this.watcher?.close();
    this.watcher = null;
    this.webhooks.stop();
    this.background.stopAll();
    await this.host.stopAll();
    await this.timers.drain();
    if (this.options.hostGateway) setHostGateway(null);
  }

  async list(): Promise<AppRow[]> {
    const apps = await scanApps(this.appsDir);
    const states = await Promise.all(apps.map((app) => this.read(app)));
    const installed = new Set(apps.map((app) => app.id));
    for (const id of [...this.states.keys()]) if (!installed.has(id)) await this.forget(id);
    return states.map(rowOf);
  }

  /** One app, read now; null when nothing is installed under the id. */
  async state(id: string): Promise<AppState | null> {
    const app = await loadApp(id, this.appsDir);
    if (app) return this.read(app);
    if (this.states.has(id)) await this.forget(id);
    return null;
  }

  async describe(id: string): Promise<AppDetail | null> {
    const state = await this.state(id);
    return state && detailOf(state);
  }

  /** Call a described, non-internal function; its result as JSON text. */
  async call(id: string, fn: string, input: unknown, caller: Caller): Promise<string> {
    const { state, built } = await this.running(id);
    // Only what the description lists: a member added to `server` by other code is not callable.
    if (!built.description.functions.some((entry) => entry.name === fn && !entry.internal)) throw new AppCallFailure("not-found", `"${id}" has no function "${fn}"`);
    try {
      const result = await this.run(state, fn, input, caller);
      this.timers.release(id);
      return result;
    } catch (err) {
      if (err instanceof AppCallFailure) logger.warn(`App "${id}" function "${fn}" failed (${err.code}): ${err.message}${err.trace ? `\n${err.trace}` : ""}`);
      throw err;
    }
  }

  /** The apps a global search asks, from what was last read, so naming them reads no files. */
  searchable(): Array<{ id: string; name: string }> {
    const config = this.options.getConfig();
    return [...this.states.values()]
      .filter((state) => isAppEnabled(state.app.id, config) && builtOf(state)?.description.has.search && !state.unstable && !this.holds.has(state.app.id))
      .map((state) => ({ id: state.app.id, name: rowOf(state).name }));
  }

  /** One app's `search` as JSON text, or null; rejects for an app that is off or does not load. */
  async search(id: string, query: string, signal: AbortSignal): Promise<string | null> {
    const { state } = await this.running(id);
    return signal.aborted ? null : this.host.search(this.workerApp(state), query, signal);
  }

  /** Whether a webhook can be reached: its app is on and loads, and declares it. Starts no worker. */
  async hasWebhook(id: string, name: string): Promise<boolean> {
    const state = await this.state(id);
    if (!state?.enabled || errorOf(state) !== null) return false;
    return builtOf(state)?.description.webhooks.some((hook) => hook.name === name) ?? false;
  }

  /** Run a webhook's handler; its reply as JSON text. `allowed` is asked once any deletion of the data is over: the
   *  address the call came to may have gone with it. */
  async webhook(id: string, name: string, input: WebhookInput, allowed: () => boolean): Promise<string> {
    const { state } = await this.running(id);
    if (!allowed()) throw new AppCallFailure("not-found", `"${id}" has no such webhook address`);
    const reply = await this.run(state, name, input, { kind: "webhook", name });
    this.timers.release(id);
    return reply;
  }

  isOn(id: string): boolean {
    return isAppEnabled(id, this.options.getConfig());
  }

  /** The app's timers still to fire, whether or not it is on. */
  listTimers(id: string): TimerInfo[] {
    return listTimers(id, this.timers.calling);
  }

  /** The store, for a route or socket of an app that is on and loads: its keys are declared by the time this returns. */
  async sharedFor(id: string): Promise<SharedStore> {
    await this.running(id);
    return this.shared;
  }

  /** The config changed: stop what was turned off, start afresh what was turned on. */
  async reconcile(): Promise<void> {
    const config = this.options.getConfig();
    for (const state of [...this.states.values()]) {
      const enabled = isAppEnabled(state.app.id, config);
      if (enabled !== this.acted.get(state.app.id)) await this.decided(state.app.id, enabled);
    }
    for (const id of this.background.ids()) {
      const state = this.states.get(id);
      if (state) this.host.update(id, this.settingsOf(state));
    }
  }

  /** The operator or an agent turned an app on or off. */
  async decided(id: string, enabled: boolean): Promise<void> {
    this.acted.set(id, enabled);
    if (enabled) {
      this.host.reset(id);
      this.background.reset(id);
    } else {
      this.background.drop(id);
      await this.host.stop(id, "disable");
      // Unless it was turned on again while its calls finished.
      if (!isAppEnabled(id, this.options.getConfig())) this.shared.drop(id);
    }
    const state = this.states.get(id);
    if (state) this.states.set(id, { ...state, enabled, unstable: false });
    this.options.emit("apps:changed", { id });
    // Read afresh, which declares its shared data again, before its background task is started on it.
    if (enabled) await this.state(id);
    if (enabled) this.timers.release(id);
    else this.timers.pump();
  }

  async deleteData(id: string): Promise<void> {
    const before = this.holds.get(id);
    const deletion = (async () => {
      await before;
      this.background.drop(id);
      await this.host.stop(id, "data-delete");
      const unsent = pendingResults(id);
      this.sideSessions.forget(id);
      // Dropped even if the folder cannot be removed: the rows are gone, and sockets reopen on what is there now.
      await deleteAppData(id, this.dataDir).finally(() => this.shared.drop(id));
      // Their rows went with the data, so nothing more comes of them.
      for (const sessionId of unsent) this.sideSessions.delivered(sessionId);
    })();
    const hold = deletion
      .catch(() => {})
      .then(() => {
        if (this.holds.get(id) === hold) this.holds.delete(id);
      });
    this.holds.set(id, hold);
    try {
      await deletion;
    } finally {
      await hold;
      await this.restartBackground(id);
    }
  }

  /** A background task stopped for a deletion starts again, on what is left. */
  private async restartBackground(id: string): Promise<void> {
    const state = this.states.get(id);
    if (!this.stopped && state && builtOf(state)?.description.has.background) await this.state(id);
  }

  private run(state: AppState, fn: string, input: unknown, caller: Caller, onSent?: () => void): Promise<string> {
    return this.host.call(this.workerApp(state), { fn, input, caller, settings: this.settingsOf(state), onSent });
  }

  /** How the gateway's own callers (timers, side sessions) call an app, internal functions too; null while it cannot run. */
  private async runner(id: string): Promise<AppRunner | null> {
    const state = await this.stateToCall(id);
    if (this.stopped || !state || !this.runnableBuild(state)) return null;
    return { build: this.keyOf(state), call: (fn, input, caller, onSent) => this.run(state, fn, input, caller, onSent) };
  }

  private runnableBuild(state: AppState): string | null {
    return state.enabled && builtOf(state) && errorOf(state) === null ? this.keyOf(state) : null;
  }

  /** Every function the app's build declares, or null when it has none. */
  private functionsOf(id: string): ReadonlySet<string> | null {
    const state = this.states.get(id);
    const built = state ? builtOf(state) : null;
    return built ? new Set(built.description.functions.map((entry) => entry.name)) : null;
  }

  private nameOf(id: string): string {
    const state = this.states.get(id);
    return (state && builtOf(state)?.description.meta.name) || id;
  }

  /** What the gateway has to say on an app's row beyond what reading its folder says. */
  private notesOf(id: string): string[] {
    return [...timerWarnings(id), ...this.sideSessions.warnings(id)];
  }

  /** Something the gateway says on the row changed. */
  private rowChanged(id: string): void {
    const state = this.states.get(id);
    if (state) this.states.set(id, { ...state, notes: this.notesOf(id) });
    this.options.emit("apps:changed", { id });
  }

  private async running(id: string) {
    const state = await this.stateToCall(id);
    // Unknown and disabled answer alike.
    if (!state?.enabled) throw new AppCallFailure("not-found", `no app "${id}" is enabled`);
    const built = builtOf(state);
    if (!built) throw new AppCallFailure("load-error", errorOf(state) ?? "does not load");
    return { state, built };
  }

  /** The app as read once no deletion of its data is under way. The caller starts its worker before awaiting again. */
  private async stateToCall(id: string): Promise<AppState | null> {
    for (;;) {
      await this.holds.get(id);
      const state = await this.state(id);
      if (!this.holds.has(id)) return state;
    }
  }

  /** Files of these apps changed on disk. */
  async refresh(ids: string[]): Promise<void> {
    const apps = new Map((await rescanApps(this.appsDir)).map((app) => [app.id, app]));
    for (const id of ids) {
      if (!APP_ID_PATTERN.test(id) && !apps.has(id)) continue;
      const app = apps.get(id);
      if (app) await this.read(app);
      else await this.forget(id);
      // Always said: a changed asset or icon leaves the row as it was.
      this.options.emit("apps:changed", { id });
    }
  }

  private async forget(id: string): Promise<void> {
    this.background.drop(id);
    this.states.delete(id);
    this.acted.delete(id);
    this.timers.seen(id, null);
    dropBuild(id);
    await this.host.stop(id, "disable");
    if (!this.states.has(id)) this.shared.drop(id);
    this.options.emit("apps:changed", { id });
  }

  /** Build and describe an app, and say so when its row is not what it was. */
  private async read(app: DiscoveredApp): Promise<AppState> {
    const ticket = ++this.reads;
    const outcome = app.entry ? await getBuild({ id: app.id, dir: app.dir, entry: app.entry }) : null;
    const icon = await iconOf(app.dir);
    const newer = (this.recorded.get(app.id) ?? 0) > ticket ? this.states.get(app.id) : undefined;
    return newer ?? this.record(ticket, { app, outcome, icon, enabled: isAppEnabled(app.id, this.options.getConfig()), unstable: false, notes: this.notesOf(app.id) });
  }

  private record(ticket: number, state: AppState): AppState {
    const { id } = state.app;
    const previous = this.states.get(id);
    if (!this.acted.has(id)) this.acted.set(id, state.enabled);
    state.conflict = state.enabled && state.outcome?.ok ? this.shared.declare(id, state.outcome.app.description.shared) : null;
    // A rebuild retires the old worker now, and clears the record of the old code's failures.
    if (previous) this.host.adopt(id, this.keyOf(state));
    state.unstable = this.host.isUnstable(id);
    this.recorded.set(id, ticket);
    this.states.set(id, state);
    this.timers.seen(id, this.runnableBuild(state));
    this.webhooks.declare(id, builtOf(state)?.description.webhooks.map((hook) => hook.name) ?? []);
    this.syncBackground(id);
    if (previous && JSON.stringify(rowOf(previous)) !== JSON.stringify(rowOf(state))) this.options.emit("apps:changed", { id });
    return state;
  }

  private settingsOf(state: AppState): Record<string, unknown> {
    return resolveSettings(settingsSchema(state), appSettings(state.app.id, this.options.getConfig()));
  }

  /** The app's background task as it should be now: running for an app that is on, loads and has one. */
  private syncBackground(id: string): void {
    const state = this.states.get(id);
    const wanted = state && !this.stopped && !this.holds.has(id) ? this.taskOf(state) : null;
    this.background.sync(id, wanted);
    if (state && wanted) state.background = this.background.status(id);
  }

  private taskOf(state: AppState): WantedTask | null {
    if (!state.enabled || errorOf(state) !== null || !builtOf(state)?.description.has.background) return null;
    const run = async () => this.run(state, "start", null, { kind: "background" });
    return { build: this.keyOf(state), run };
  }

  private backgroundChanged(id: string): void {
    const state = this.states.get(id);
    if (state) state.background = this.background.status(id);
    this.options.emit("apps:changed", { id });
  }

  private keyOf(state: AppState): string {
    const built = builtOf(state);
    return built ? `${built.stamp}:${sha(built.gateway)}` : "";
  }

  private workerApp(state: AppState): WorkerApp {
    const built = builtOf(state)!;
    const id = state.app.id;
    return { id, key: this.keyOf(state), code: built.gateway, dataDir: path.join(this.dataDir, id), moduleDir: path.join(this.moduleDir, id), moduleName: sha(built.gateway), feed: this.feedOf(id) };
  }

  private feedOf(id: string): SharedFeed {
    return (send) => ({
      snapshot: this.shared.snapshot(id, { declaredOnly: true }),
      // A dropped app's workers have been stopped already.
      stop: this.shared.subscribe(id, { change: (change) => send(change), reset: () => {} }),
    });
  }

  private markUnstable(id: string): void {
    const state = this.states.get(id);
    if (state) this.states.set(id, { ...state, unstable: true });
    this.background.drop(id);
    this.timers.seen(id, null);
    logger.warn(`App "${id}" is unstable and will not be started until it is edited or enabled again`);
    this.options.emit("apps:changed", { id });
  }

  private logFailure({ appId, detail, reason, interrupted }: WorkerFailure): void {
    const others = interrupted.length > 0 ? `; also stopped: ${interrupted.map((call) => call.fn).join(", ")}` : "";
    logger.warn(`App "${appId}" worker ended (${reason}): ${detail}${others}`);
  }
}

let current: AppRuntime | null = null;

/** The running gateway's apps, or null where there is no gateway. */
export function appRuntime(): AppRuntime | null {
  return current;
}

export function startAppRuntime(options: AppRuntimeOptions): { runtime: AppRuntime; started: Promise<void> } {
  current = new AppRuntime(options);
  return { runtime: current, started: current.start() };
}

export async function stopAppRuntime(): Promise<void> {
  const runtime = current;
  current = null;
  await runtime?.stop();
}
