import { detectOpencodeInternalFallbackFindings, INTERNAL_FALLBACK_WARNING, type FallbackFinding } from "../engines/opencode-internal-fallback.js";
import { classifyFallbackPath, internalFallbackFixLines, type HostFix } from "../engines/opencode-internal-fallback-fix.js";
import type { DoctorFinding } from "./doctor.js";

/**
 * `doctor`'s report on an opencode internal fallback: where it is on the
 * gateway's host, and on each remote host a running gateway has reached, with
 * the exact files to change. Read-only.
 */

export interface OpencodeFallbackReading {
  /** On the gateway's own host. */
  local: FallbackFinding[];
  /** On remote hosts, as the running gateway's `/api/engines` reports them. */
  remote: Array<{ host: string; sources: string[] }>;
  /** Why the remote hosts could not be read, when a gateway was expected to say. */
  remoteNote?: string;
}

export interface RemoteReportsDeps {
  fetchImpl?: typeof fetch;
  running?: () => { running: boolean };
  connection?: () => Promise<{ baseUrl: string; token?: string }>;
}

export interface LocalGatewayOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** Whether the listener on the port is this instance's own gateway. */
  owns?: (port: number) => boolean;
}

/**
 * Where this home's gateway listens, and the credential to ask it with. The
 * credential goes only to a listener verified as this instance's own: when the
 * gateway is down and something else holds the port, that process gets no token.
 */
export async function localGateway(opts: LocalGatewayOptions = {}): Promise<{ baseUrl: string; token?: string }> {
  const { resolveLocalGatewayConnection, portOwnedByThisInstance } = await import("../gateway/lifecycle.js");
  const { gatewayBaseUrl } = await import("../gateway/gateway-info.js");
  const { HUNDREDFOLD_HOME } = await import("../shared/paths.js");
  const { readEnv } = await import("../shared/codename-env.js");
  const env = opts.env ?? process.env;
  const connection = resolveLocalGatewayConnection(opts.home ?? HUNDREDFOLD_HOME, undefined, env);
  const baseUrl = gatewayBaseUrl(connection);
  if (!(opts.owns ?? portOwnedByThisInstance)(connection.port)) return { baseUrl };
  // The home's own gateway.json credential first, then the process environment's.
  const token = connection.token || readEnv(env, "GATEWAY_TOKEN") || undefined; // footgun: ok the CLI's own credential for this home's gateway
  return { baseUrl, token };
}

type RemoteReading = Pick<OpencodeFallbackReading, "remote" | "remoteNote">;

/** `/api/engines` as the operator: the route needs the credential on a gateway that requires auth. */
async function askEngines(deps: RemoteReportsDeps): Promise<RemoteReading> {
  const { baseUrl, token } = await (deps.connection ?? localGateway)();
  const res = await (deps.fetchImpl ?? fetch)(`${baseUrl}/api/engines`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) return { remote: [], remoteNote: `the running gateway did not answer /api/engines (HTTP ${res.status}), so remote hosts were not checked` };
  const body = await res.json() as { engines?: { opencode?: { internalFallback?: { remote?: Array<{ host: string; sources: string[] }> } } } };
  return { remote: body.engines?.opencode?.internalFallback?.remote ?? [] };
}

/** Remote hosts' reports, from the gateway running for this home (none when it is not running). */
export async function remoteReports(deps: RemoteReportsDeps = {}): Promise<RemoteReading> {
  try {
    const running = deps.running ?? (await import("../gateway/lifecycle.js")).getStatus;
    if (!running().running) return { remote: [], remoteNote: "the gateway is not running, so remote hosts were not checked (it learns of them when it reaches them)" };
    return await askEngines(deps);
  } catch (err) {
    return { remote: [], remoteNote: `the running gateway could not be asked about remote hosts (${err instanceof Error ? err.message : String(err)}), so only this host was checked` };
  }
}

/** Whether this instance uses opencode at all: its config has an `engines.opencode` block. An unreadable config says yes. */
async function opencodeConfigured(): Promise<boolean> {
  try {
    const { loadConfig } = await import("../shared/config.js");
    return Boolean(loadConfig().engines.opencode);
  } catch {
    return true;
  }
}

/** Read this host, and the remote hosts the running gateway knows about; nothing when the instance has no opencode engine. */
export async function collectOpencodeFallback(): Promise<OpencodeFallbackReading | undefined> {
  if (!(await opencodeConfigured())) return undefined;
  return { local: detectOpencodeInternalFallbackFindings({ projectDirs: [process.cwd()] }), ...(await remoteReports()) };
}

/** The doctor findings: ok, or a problem with the fix for each host. */
export function opencodeFallbackFindings(reading: OpencodeFallbackReading): DoctorFinding[] {
  const hosts: HostFix[] = [
    ...(reading.local.length ? [{ findings: reading.local }] : []),
    ...reading.remote.filter((r) => r.sources.length).map((r) => ({ host: r.host, findings: r.sources.map(classifyFallbackPath) })),
  ];
  const note: DoctorFinding[] = reading.remoteNote ? [{ level: "info", message: reading.remoteNote }] : [];
  if (hosts.length === 0) return [{ level: "ok", message: "opencode has no internal model fallback configured." }, ...note];
  return [
    { level: "problem", message: INTERNAL_FALLBACK_WARNING },
    ...internalFallbackFixLines(hosts).map((message) => ({ level: "info" as const, message: `  ${message}` })),
    ...note,
  ];
}
