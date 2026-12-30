/**
 * The work grant routes (specs/021-work-grants/contracts/gateway.md, "API"). Operator only: `control-plane-routes.ts`
 * refuses sessions and `department-scope/rules.ts` scoped ones before anything here runs.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { badRequest, json, matchRoute, notFound } from "../gateway/route-helpers.js";
import type { Employee, HundredfoldConfig } from "../shared/types.js";
import { workGrantsOn, workGrantsWrapOn, type WorkGrantsHostConfig } from "./config.js";
import { heavyRule } from "./heavy.js";
import { DEFAULT_HEAVY_RULES } from "./heavy-defaults.js";
import { hostNumbers, hostSettings } from "./host-policy.js";
import { workGrantsHosts, type WorkGrantsHost } from "./hosts.js";
import type {
  WorkGrantCheck, WorkGrantHost, WorkGrantNumbers, WorkGrantsHostHistory, WorkGrantsOverview, WorkGrantsRange,
} from "./wire.js";

/** What the gateway knows of one host from talking to it. */
export type WorkGrantsHostReport = Omit<WorkGrantHost, "host" | "label" | "backend" | "configured">;

export interface WorkGrantsHistoryWindow {
  from: number;
  to: number;
  stepMs: number;
}

/** Where the routes read from and act through. */
export interface WorkGrantsSource {
  report(host: string): WorkGrantsHostReport | undefined;
  history(window: WorkGrantsHistoryWindow, hosts: string[]): WorkGrantsHostHistory[];
  cancel(host: string, id: string): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  check(host: string): Promise<{ ok: true; check: WorkGrantCheck } | { ok: false; status: number; error: string }>;
}

export interface WorkGrantsApiDeps {
  config: () => HundredfoldConfig;
  employees: () => Iterable<Employee>;
  source: WorkGrantsSource;
  /** The running Claude engine, which read its settings when it started. */
  claude?: { readonly autoApproveSafetyPrompts: boolean };
  now?: () => number;
}

interface Route {
  method: string;
  pathname: string;
  url: URL;
}

/**
 * The engines whose heavy commands are wrapped with the settings as they are. Claude's are not while its safety prompts
 * are left to a person (claude-hook.ts).
 */
function wrapsOn(config: HundredfoldConfig, claude: WorkGrantsApiDeps["claude"]): string[] {
  if (!workGrantsOn(config) || !workGrantsWrapOn(config)) return [];
  return claude?.autoApproveSafetyPrompts === false ? ["opencode"] : ["claude", "opencode"];
}

/** A step holds two samples at least, so one that is a moment late leaves no step empty, which would be drawn as a gap. */
export const HISTORY_RANGES: Record<WorkGrantsRange, { spanMs: number; stepMs: number }> = {
  "1h": { spanMs: 3_600_000, stepMs: 60_000 },
  "24h": { spanMs: 86_400_000, stepMs: 300_000 },
  "7d": { spanMs: 604_800_000, stepMs: 1_800_000 },
};

const configured = (host: WorkGrantsHostConfig | undefined): WorkGrantNumbers =>
  ({ backend: host?.backend ?? null, ...hostNumbers(host), command: host?.command ?? null });

const NOTHING_KNOWN: Omit<WorkGrantsHostReport, "state"> = {
  reason: null, cpus: null, effective: null, gateways: 0, containersLimited: null, uncovered: 0, sampledAt: null, now: null,
  running: [], waiting: [],
};

function hostWire(config: HundredfoldConfig, { host, label }: WorkGrantsHost, source: WorkGrantsSource): WorkGrantHost {
  const settings = hostSettings(config, host);
  const backend = settings?.backend ?? "off";
  const report = source.report(host);
  const off = !workGrantsOn(config) || backend === "off";
  return {
    host, label, backend, configured: configured(settings),
    ...NOTHING_KNOWN, ...report,
    state: off ? "off" : report?.state ?? "unchecked",
  };
}

/** What `GET /api/work-grants` answers, and what the board walk is drawn from. */
export function overview(deps: Pick<WorkGrantsApiDeps, "config" | "employees" | "source" | "claude">): WorkGrantsOverview {
  const config = deps.config();
  const heavy = config.workGrants?.heavy;
  return {
    enabled: workGrantsOn(config),
    wrap: workGrantsWrapOn(config),
    heavy: { defaults: [...DEFAULT_HEAVY_RULES], add: (heavy?.add ?? []).map(heavyRule), remove: heavy?.remove ?? [] },
    wrapsOn: wrapsOn(config, deps.claude),
    hosts: workGrantsHosts(config, deps.employees()).map((host) => hostWire(config, host, deps.source)),
  };
}

const hostNames = (deps: WorkGrantsApiDeps): string[] => workGrantsHosts(deps.config(), deps.employees()).map(({ host }) => host);

function history(res: ServerResponse, url: URL, deps: WorkGrantsApiDeps): void {
  const range = url.searchParams.get("range") ?? "1h";
  if (!Object.hasOwn(HISTORY_RANGES, range)) return badRequest(res, "range must be 1h, 24h or 7d");
  const asked = url.searchParams.get("host");
  const known = hostNames(deps);
  if (asked !== null && !known.includes(asked)) return notFound(res);
  const { spanMs, stepMs } = HISTORY_RANGES[range as WorkGrantsRange];
  const to = (deps.now ?? Date.now)();
  const window = { from: to - spanMs, to, stepMs };
  json(res, { ...window, hosts: deps.source.history(window, asked === null ? known : [asked]) });
}

async function act(res: ServerResponse, route: Route, deps: WorkGrantsApiDeps): Promise<boolean> {
  const cancel = matchRoute("/api/work-grants/:host/:id/cancel", route.pathname);
  const check = matchRoute("/api/work-grants/hosts/:host/check", route.pathname);
  const params = cancel ?? check;
  if (route.method !== "POST" || !params) return false;
  if (!hostNames(deps).includes(params.host!)) {
    notFound(res);
    return true;
  }
  const done = cancel ? await deps.source.cancel(params.host!, params.id!) : await deps.source.check(params.host!);
  if (!done.ok) json(res, { error: done.error }, done.status);
  else json(res, "check" in done ? done.check : { ok: true });
  return true;
}

/** Before the loop is running, and in tests of other routes: nothing is known of any host and none can be reached. */
export const NO_HOSTS: WorkGrantsSource = {
  report: () => undefined,
  history: (_window, hosts) => hosts.map((host) => ({ host, load: [], counts: [], grants: [] })),
  cancel: async () => ({ ok: false, status: 503, error: "Work grants are not running" }),
  check: async () => ({ ok: false, status: 503, error: "Work grants are not running" }),
};

export async function handleWorkGrantsApi(_req: IncomingMessage, res: ServerResponse, route: Route, deps: WorkGrantsApiDeps): Promise<boolean> {
  if (route.method === "GET" && route.pathname === "/api/work-grants") {
    json(res, overview(deps));
    return true;
  }
  if (route.method === "GET" && route.pathname === "/api/work-grants/history") {
    history(res, route.url, deps);
    return true;
  }
  return act(res, route, deps);
}
