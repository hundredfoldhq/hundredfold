import { noteLimitReading, readEngineHealth } from "../shared/engine-health.js";
import {
  claudeAccountsFor,
  decorateAccount,
  readClaudeAccount,
  rosterEmployees,
  type ClaudeAccountInfo,
  type EngineLimitAccountSnapshot,
} from "../shared/engine-limits-accounts.js";
import { configuredEngineNames, scopeEngineLimitsToShown } from "../shared/engine-limits-configured.js";
import { collectOpencodeAccounts } from "../shared/engine-limits-opencode-accounts.js";
import { collectEngineSnapshot, collectProviderUsage } from "../shared/engine-limits.js";
import { baseSnapshot, nowIso } from "../shared/engine-limits-util.js";
import { collectEngineLogins, installedEngineNames, type EngineLogin } from "../shared/engine-logins.js";
import { DEFAULT_CLAUDE_ACCOUNT } from "../shared/engine-account.js";
import { getModelRegistry, syncInstalledEngines } from "../shared/models.js";
import type { Employee, EngineLimitEngineSnapshot, EngineLimitsResponse, HundredfoldConfig, ModelRegistry } from "../shared/types.js";
import {
  keepHostLogins,
  keepSnapshot,
  keepUsage,
  READ_FAILED,
  SLOW_ENGINE,
  SLOW_HOST,
  USAGE_UNANSWERED,
  type HeldUsage,
} from "./engine-limits-held.js";
import { loginScopes, orderLogins, scopeOfLogin, type LoginScope } from "./engine-limits-logins.js";
import { LIMITS_REVALIDATE_MS, LIMITS_SLOW_MS, Slot, type SlotRead, type SlotTiming } from "./engine-limits-slot.js";

/**
 * What `GET /api/engine-limits` answers from. Reading the limits means starting
 * CLIs and going over SSH, so no request does it: each engine, each extra Claude
 * account and each machine's logins is collected on its own, in the background,
 * and a request is answered from whatever has been read so far. A reading that
 * is slow or failing holds up nothing but itself, and says so.
 *
 * The dashboard's answer is cut to the engines the instance has and uses when it
 * is composed, from what is already known; `?engine=` is answered whole.
 */

export interface LimitsSources {
  usage: typeof collectProviderUsage;
  engine: typeof collectEngineSnapshot;
  account: typeof readClaudeAccount;
  logins: typeof collectEngineLogins;
  installed: typeof installedEngineNames;
}

const DEFAULT_SOURCES: LimitsSources = {
  usage: collectProviderUsage,
  engine: collectEngineSnapshot,
  account: readClaudeAccount,
  logins: collectEngineLogins,
  installed: installedEngineNames,
};

export interface FeedOptions {
  engine?: string;
  employees?: Iterable<Employee>;
}

interface EngineValue extends HeldUsage {
  snapshot: EngineLimitEngineSnapshot;
}

interface AccountValue {
  snapshot: EngineLimitEngineSnapshot;
  reachable: boolean;
}

/** What one request or refresh covers. */
interface Plan {
  config: HundredfoldConfig;
  /** The engines answered for. */
  names: string[];
  /** The Claude accounts beside the default; empty with a single account. */
  accounts: ClaudeAccountInfo[];
  claudeAccounts: ClaudeAccountInfo[];
  loginEngines: string[];
  scopes: LoginScope[];
  employees: Employee[];
  /** The one engine asked for by name, answered whatever its state. */
  asked?: string;
  /** That engine again when it is not installed here: its login is listed all the same. */
  unlisted?: string;
}

type Visit = <T>(slot: Slot<T>, read: SlotRead<T>) => void;

export class EngineLimitsFeed {
  private readonly engines = new Map<string, Slot<EngineValue>>();
  private readonly accounts = new Map<string, Slot<AccountValue>>();
  private readonly hosts = new Map<string, Slot<EngineLogin[]>>();
  /** Whether each engine's CLI was here when its held reading was asked for. */
  private readonly available = new Map<string, boolean>();
  private readonly sources: LimitsSources;
  private readonly timing: SlotTiming;

  constructor(sources: Partial<LimitsSources> = {}, timing: Partial<SlotTiming> = {}) {
    this.sources = { ...DEFAULT_SOURCES, ...sources };
    this.timing = { revalidateMs: LIMITS_REVALIDATE_MS, slowMs: LIMITS_SLOW_MS, ...timing };
  }

  /** What is held now, with a read started behind it for anything old or never read. */
  read(config: HundredfoldConfig, options: FeedOptions = {}): EngineLimitsResponse {
    const plan = this.plan(config, options);
    this.visit(plan, plan.names, (slot, read) => slot.revalidate(read));
    return this.compose(plan);
  }

  /** A deliberate refresh: everything is read again, caches aside. Answers at once with what is held. */
  refresh(config: HundredfoldConfig, options: FeedOptions = {}): EngineLimitsResponse {
    const plan = this.plan(config, options);
    this.visit(plan, plan.names, (slot, read) => void slot.refresh(read, true));
    return this.compose(plan);
  }

  /**
   * One login read again from its own machine, caches aside, with its usage read behind it. Resolves with the
   * reading taken now; undefined when the machine did not answer or lists no such login.
   */
  async recheckLogin(config: HundredfoldConfig, login: { key: string; engine: string }, options: Pick<FeedOptions, "employees"> = {}): Promise<EngineLogin | undefined> {
    const plan = this.plan(config, { ...options, engine: login.engine });
    const account = plan.claudeAccounts.find((info) => info.key === login.key && info.key !== DEFAULT_CLAUDE_ACCOUNT);
    if (account) void this.accountSlot(account.key).refresh((fresh) => this.readAccount(config, account, fresh), true);
    else if (getModelRegistry(config)[login.engine]) void this.engineSlot(login.engine).refresh((fresh) => this.readEngine(config, login.engine, fresh), true);
    const scope = scopeOfLogin(plan.scopes, login.key);
    if (!scope) return undefined;
    const slot = this.hostSlot(scope);
    await slot.refresh((fresh) => this.readLogins(plan, scope, fresh), true);
    const row = slot.failed ? undefined : slot.value?.find((entry) => entry.key === login.key);
    // A silent host's rows are its last ones: no answer now.
    return row?.outOfDate ? undefined : row;
  }

  /** The periodic refresh: every engine the registry knows, resolving when all are read. */
  async warm(config: HundredfoldConfig): Promise<void> {
    const plan = this.plan(config, {});
    const runs: Promise<void>[] = [];
    this.visit(plan, Object.keys(getModelRegistry(config)), (slot, read) => { runs.push(slot.refresh(read, false)); });
    await Promise.all(runs);
  }

  /** A reading taken before a CLI appeared or went says nothing about the engine now. */
  private forgetMoved(registry: ModelRegistry): void {
    for (const [name, entry] of Object.entries(registry)) {
      if (this.available.get(name) === !entry.available) {
        this.engines.delete(name);
        if (name === "claude") this.accounts.clear();
      }
      this.available.set(name, entry.available);
    }
  }

  private plan(config: HundredfoldConfig, options: FeedOptions): Plan {
    syncInstalledEngines(config);
    const registry = getModelRegistry(config);
    this.forgetMoved(registry);
    const employees = [...(options.employees ?? rosterEmployees())];
    const configured = configuredEngineNames(config, employees);
    const names = options.engine ? [options.engine] : Object.keys(registry).filter((name) => configured.has(name));
    const loginEngines = Object.keys(registry).filter((name) => configured.has(name) || name === options.engine);
    const claudeAccounts = loginEngines.includes("claude") ? claudeAccountsFor(employees, config) : [];
    const accounts = names.includes("claude") && claudeAccounts.length > 1 ? claudeAccounts : [];
    const asked = options.engine;
    const unlisted = asked && registry[asked] && !registry[asked].available ? asked : undefined;
    const scopes = loginScopes({ config, engines: loginEngines, employees, claudeAccounts, unlisted });
    return { config, names, accounts, claudeAccounts, loginEngines, scopes, employees, asked, unlisted };
  }

  private slot<T>(slots: Map<string, Slot<T>>, key: string, merge: (prev: T | undefined, next: T) => T): Slot<T> {
    const found = slots.get(key) ?? new Slot<T>(key, this.timing, merge);
    slots.set(key, found);
    return found;
  }

  private engineSlot(name: string): Slot<EngineValue> {
    return this.slot(this.engines, name, (prev, next) => ({
      ...keepUsage(prev, next.usage),
      snapshot: keepSnapshot(prev?.snapshot, next.snapshot),
    }));
  }

  private accountSlot(key: string): Slot<AccountValue> {
    return this.slot(this.accounts, key, (prev, next) => ({
      reachable: next.reachable,
      snapshot: keepSnapshot(prev?.snapshot, next.snapshot),
    }));
  }

  private hostSlot(scope: LoginScope): Slot<EngineLogin[]> {
    return this.slot(this.hosts, scope.id, scope.remote ? keepHostLogins : (_prev, next) => next);
  }

  /** Every slot `engines` and the plan's accounts and logins come from, with how each is read. */
  private visit(plan: Plan, engines: readonly string[], visit: Visit): void {
    const { config } = plan;
    for (const name of engines) {
      if (getModelRegistry(config)[name]) visit(this.engineSlot(name), (fresh) => this.readEngine(config, name, fresh));
    }
    for (const info of plan.accounts) {
      if (info.key === DEFAULT_CLAUDE_ACCOUNT) continue;
      visit(this.accountSlot(info.key), (fresh) => this.readAccount(config, info, fresh));
    }
    for (const scope of plan.scopes) {
      visit(this.hostSlot(scope), (fresh) => this.readLogins(plan, scope, fresh));
    }
  }

  private async readEngine(config: HundredfoldConfig, name: string, fresh: boolean): Promise<EngineValue> {
    const usage = this.sources.usage(config, [name], { fresh });
    const snapshot = await this.sources.engine(config, name, usage, { fresh });
    return { snapshot, usage: await usage, held: new Set() };
  }

  private async readAccount(config: HundredfoldConfig, info: ClaudeAccountInfo, fresh: boolean): Promise<AccountValue> {
    const reading = await this.sources.account(config, info, { wait: true, fresh });
    if (reading.reachable) noteLimitReading(info.key, reading.snapshot);
    return reading;
  }

  private async readLogins(plan: Plan, scope: LoginScope, fresh: boolean): Promise<EngineLogin[]> {
    const here = (engine: string) => engine === plan.unlisted || getModelRegistry(plan.config)[engine]?.available === true;
    const rows = await this.sources.logins(plan.config, plan.loginEngines, {
      employees: scope.employees, claudeAccounts: scope.claudeAccounts, remoteRead: { wait: true, fresh },
      ...(plan.unlisted ? { onGateway: here } : {}),
    });
    // A host's read also lists the gateway's own logins of each engine; those are the local scope's to say.
    return scope.remote ? rows.filter((row) => row.location === "remote") : rows;
  }

  private compose(plan: Plan): EngineLimitsResponse {
    const { config, names } = plan;
    const engines = Object.fromEntries(names.map((name) => [name, this.engineCard(config, name)]));
    const accounts = this.composeAccounts(plan, engines);
    const rows = plan.scopes.flatMap((scope) => this.hostRows(scope));
    const pending = plan.scopes.filter((scope) => this.hosts.get(scope.id)?.value === undefined).map((scope) => scope.host);
    const response: EngineLimitsResponse = {
      generatedAt: nowIso(),
      default: config.engines.default,
      engines,
      ...(Object.keys(accounts).length > 0 ? { accounts } : {}),
      logins: orderLogins(rows, names, plan.claudeAccounts),
      ...(pending.length > 0 ? { loginsPending: pending } : {}),
      ...(this.isReading(plan) ? { refreshing: true as const } : {}),
    };
    if (plan.asked) return response;
    const installed = this.sources.installed(config, plan.loginEngines, plan.employees, plan.claudeAccounts);
    return scopeEngineLimitsToShown(response, config, plan.employees, installed);
  }

  private isReading(plan: Plan): boolean {
    return plan.names.some((name) => this.engines.get(name)?.busy)
      || plan.accounts.some((info) => this.accounts.get(info.key)?.busy)
      || plan.scopes.some((scope) => this.hosts.get(scope.id)?.busy);
  }

  private engineCard(config: HundredfoldConfig, name: string): EngineLimitEngineSnapshot {
    if (!getModelRegistry(config)[name]) {
      return { name, available: false, status: "unsupported", source: "model-registry", refreshedAt: nowIso(), models: [], unsupportedReason: "Unknown engine." };
    }
    const slot = this.engines.get(name);
    return annotate(slot, slot?.value?.snapshot ?? { ...baseSnapshot(config, name), pending: true }, SLOW_ENGINE);
  }

  private composeAccounts(plan: Plan, engines: Record<string, EngineLimitEngineSnapshot>): NonNullable<EngineLimitsResponse["accounts"]> {
    const claude = plan.accounts.length > 0 ? this.claudeCards(plan, engines.claude!) : undefined;
    // Read from the ledger and health alone, so the accounts are listed even before the provider has answered.
    const opencode = engines.opencode ? this.opencodeCards(plan.config, engines.opencode) : undefined;
    return { ...(claude ? { claude } : {}), ...(opencode ? { opencode } : {}) };
  }

  private claudeCards(plan: Plan, defaultSnapshot: EngineLimitEngineSnapshot): EngineLimitAccountSnapshot[] {
    const health = readEngineHealth();
    return plan.accounts.map((info) => {
      if (info.key === DEFAULT_CLAUDE_ACCOUNT) return decorateAccount(info, defaultSnapshot, health, true);
      const slot = this.accounts.get(info.key);
      const held = slot?.value?.snapshot ?? { name: "claude", available: true, status: "static" as const, source: "account", refreshedAt: nowIso(), models: [], pending: true as const };
      const snapshot = annotate(slot, held, info.remote ? SLOW_HOST : SLOW_ENGINE);
      return decorateAccount(info, snapshot, health, slot?.value?.reachable ?? true);
    });
  }

  private opencodeCards(config: HundredfoldConfig, engine: EngineLimitEngineSnapshot): ReturnType<typeof collectOpencodeAccounts> {
    const value = this.engines.get("opencode")?.value;
    const cards = collectOpencodeAccounts(config, engine, { providerUsage: value?.usage ?? new Map() });
    return cards?.map((card) => {
      if (!value) return { ...card, pending: true as const };
      return card.provider !== undefined && value.held.has(card.provider) ? { ...card, outOfDate: USAGE_UNANSWERED } : card;
    });
  }

  private hostRows(scope: LoginScope): EngineLogin[] {
    const slot = this.hosts.get(scope.id);
    const reason = staleReason(slot, scope.remote ? SLOW_HOST : SLOW_ENGINE);
    const rows = slot?.value ?? [];
    return reason ? rows.map((row) => ({ ...row, outOfDate: reason })) : rows;
  }
}

/** Why a slot's value is not current, if anything says so. */
function staleReason<T>(slot: Slot<T> | undefined, slowReason: string): string | undefined {
  if (slot?.slow) return slowReason;
  return slot?.failed ? READ_FAILED : undefined;
}

function annotate<T>(slot: Slot<T> | undefined, snapshot: EngineLimitEngineSnapshot, slowReason: string): EngineLimitEngineSnapshot {
  const reason = staleReason(slot, slowReason);
  return reason ? { ...snapshot, outOfDate: reason } : { ...snapshot };
}

export const engineLimitsFeed = new EngineLimitsFeed();
