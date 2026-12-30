import { nameRemoteAttachments } from "../shared/remote-attachments.js";
import type { EngineRunOpts } from "../shared/types.js";
import { logger } from "../shared/logger.js";
import { resolveBin } from "../shared/resolve-bin.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { buildEngineChildEnv } from "../shared/child-env.js";
import { assertRemoteTarget } from "../shared/remote-target.js";
import type { HundredfoldConfig, RemoteExecutionConfig } from "../shared/config-types.js";
import { buildOpencodeArgs, buildOpencodePrompt, describeOpencodeLaunch, type OpencodeRunFlags } from "./opencode-protocol.js";
import { opencodeApiOf, type OpencodeApi } from "./opencode-version.js";
import { runLocalCostRead, runRemoteCostRead } from "./opencode-v2-run-cost.js";
import { COMMAND_TIMEOUT_ENV } from "./opencode-command-timeout.js";
import { localOpencodePlugins } from "./opencode-command-policy.js";
import type { OpencodeAccountStaging } from "./opencode-accounts.js";
import { SCRUB_LIST_ENV, scrubListValue } from "../mcp/scrub-list-env.js";
import { stagedOpencodeAccounts } from "../shared/opencode-accounts-config.js";
import {
  writeOpencodeSessionConfig,
  type OpencodeConfigHandle,
} from "./opencode-mcp.js";
import { localRunLauncher, runFolderEnv, throughRunLauncher } from "./opencode-run-launcher.js";
import {
  buildSshSpawnArgs,
  ensureRemoteReady,
  prepareRemoteSession,
  reapStaleRemoteEngine,
  remoteEnginePidFile,
  remoteNodeDir,
  remoteSessionBinDir,
  requireRemoteEngineBin,
  type RemoteEngineHandle,
  type RemoteFacts,
  type RemoteOpencodeStaging,
} from "./remote-stage.js";
import { employeeSessionEnv } from "../sessions/employee-env.js";
import { departmentSessionEnv } from "../gateway/department-scope/session-env.js";
import { SCOPED_DROPPED_CONFIG_ENV, scopedOpencodeEnv, type ScopedOpencodeDirs } from "./opencode-scoped.js";
import { envNamesFor } from "../shared/codename-env.js";

/**
 * Where one opencode turn runs, and what it is spawned with.
 *
 * The two transports are here side by side on purpose. They differ in exactly
 * three things — which binary is spawned, which argv reaches it, and which
 * machine's environment carries the session's identity — and having both plans
 * built in one file is what makes that comparable at a glance. Everything about
 * the turn ITSELF (the prompt, the opencode argv) comes from
 * `opencode-protocol.ts`, so neither transport can prompt differently from the
 * other.
 *
 * The engine takes a plan and runs it; it never asks which kind it got.
 */
export interface OpencodeLaunchPlan {
  bin: string;
  args: string[];
  /** The environment of the process the GATEWAY spawns. For a remote turn that
   *  is the local ssh client's, and everything the remote opencode needs is
   *  inlined into the remote command instead — `env` never crosses a connection. */
  env: Record<string, string>;
  cwd: string;
  prompt: string;
  /** What the turn's result tells the operator: held attachments the host was not given. */
  notices?: string[];
  /** The session to resume, until opencode's own stream names one. */
  sessionIdOut: string;
  /** The staged MCP config to delete when the turn settles, when there is one. */
  configHandle?: OpencodeConfigHandle;
  /** For a remote turn: how to reach the opencode on the other host again, so a
   *  kill can terminate IT rather than only the local ssh client. */
  remote?: RemoteEngineHandle;
  /** The API of the binary the turn runs on (opencode-version.ts); 1 when not stated. */
  api?: OpencodeApi;
  /** Runs this turn's opencode with these arguments once the turn has ended, on the machine
   *  it ran on, and returns its stdout. Set for a 2.x binary, whose `run` stream does not
   *  carry the turn's cost (opencode-v2-run-cost.ts). */
  runOpencode?: (args: string[]) => Promise<string | undefined>;
}

/**
 * Variables the REMOTE login environment must not carry into `opencode`.
 *
 * Exactly what `buildEngineChildEnv` strips locally, and nothing more. The
 * provider keys an operator has in their remote shell profile are left alone on
 * purpose: opencode drives whatever provider they authenticated on that machine,
 * and for a key-authenticated provider an inherited key is how it works at all.
 * That is the same judgement the Pi engine makes, and the opposite of the Claude
 * engine's — Claude Code runs on subscription auth, where an inherited
 * `ANTHROPIC_API_KEY` would silently move the session onto metered billing.
 * opencode has no subscription to fall off.
 */
export const REMOTE_ENV_DENY = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", ...envNamesFor(["HOME_IDENTITY", "TAKE_PORT"])];

/**
 * What a remote opencode process is started with beyond the staged files: the variables Hundredfold sets
 * ({@link opencodeProcessEnv}) and, for a department-scoped session (`opts.scoped`: its folders on the host), the same
 * scoped environment a local one has (`scopedOpencodeEnv`: discovery off, the session's own config home and opencode
 * home). The base is empty: a remote process has no inherited value to keep or to drop, since its login environment is
 * cut to the scoped allow-list before the command runs (`buildSshSpawnArgs` with `scopedLoginEnv`).
 */
export function remoteOpencodeProcessEnv(opts: OpencodeProcessOptions): Record<string, string> {
  return opts.scoped ? { ...scopedOpencodeEnv({}, opts.scoped), ...opencodeProcessEnv(opts) } : opencodeProcessEnv(opts);
}

/** The ssh options a remote opencode process adds for a department-scoped session: the login environment cut down, and the configuration variables named once more. Nothing for any other. */
export function remoteScopedSshOptions(opts: OpencodeProcessOptions): { scopedLoginEnv?: true; unsetRemoteEnv: string[] } {
  return opts.scoped ? { scopedLoginEnv: true, unsetRemoteEnv: [...REMOTE_ENV_DENY, ...SCOPED_DROPPED_CONFIG_ENV] } : { unsetRemoteEnv: REMOTE_ENV_DENY };
}

/**
 * What Hundredfold itself sets on every opencode process, local or remote.
 *
 * `OPENCODE_DISABLE_FFF` turns off opencode's bundled file indexer and watcher,
 * which pegs a CPU on a work root with many nested repos or worktrees
 * (anomalyco/opencode#50719). With `disableFff: false` the variable is simply
 * not set: an inherited one is not stripped, because `buildEngineChildEnv`
 * scrubs only a few exact `OPENCODE_*` names and leaves `OPENCODE_DISABLE_*`
 * alone for the operator.
 */
export function opencodeProcessEnv(opts: OpencodeProcessOptions, inheritedConfigContent?: string): Record<string, string> {
  const scrubList = scrubListValue(opts.accounts?.scrub);
  return {
    // A self-upgrade between two turns of one session would swap the binary under
    // a conversation opencode is still holding in its own store.
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    ...(opts.disableFff ? { OPENCODE_DISABLE_FFF: "1" } : {}),
    ...(opts.disableSubagents ?? true ? { OPENCODE_CONFIG_CONTENT: withSubagentsDenied(inheritedConfigContent) } : {}),
    // Read by the command-timeout plugin staged with it (opencode-command-timeout.ts).
    ...(opts.commandTimeoutMs ? { [COMMAND_TIMEOUT_ENV]: String(opts.commandTimeoutMs) } : {}),
    // The account key variables, by name: the MCP launchers drop them from their servers' environment (mcp/scrub-list-env.ts).
    ...(scrubList ? { [SCRUB_LIST_ENV]: scrubList } : {}),
  };
}

/**
 * `OPENCODE_CONFIG_CONTENT` with opencode's subagent tool denied.
 *
 * The variable is opencode's inline config, the highest layer short of managed
 * policy: it beats the operator's global config and a project `opencode.json`
 * (verified on 2.0.32 with a project file that allows the tool), which the staged
 * `OPENCODE_CONFIG` file does not. The tool is `subagent` on OpenCode 2 and `task`
 * on 1.x; the `permission` map below names both, and each version reads the key it
 * knows (2.0.32 reads either). An operator's own value is kept and added to: its
 * `permission` entries stay (ours win for these two names), and an OpenCode 2
 * `permissions` list gets a closing deny, because that list is ordered with the
 * last rule winning and beats the `permission` map in the same layer. A value that
 * is not a JSON object cannot be read by opencode either, so it is replaced.
 *
 * A remote process has no inherited value to read (its login environment is the
 * remote user's), so there the value is Hundredfold's alone.
 */
export function withSubagentsDenied(inherited?: string): string {
  const config = parseConfigObject(inherited);
  const own = config.permission;
  const base: Record<string, unknown> = typeof own === "string" ? { "*": own } : isPlainObject(own) ? { ...own } : {};
  config.permission = { ...base, subagent: "deny", task: "deny" };
  if (Array.isArray(config.permissions)) config.permissions = [...config.permissions, { action: "subagent", resource: "*", effect: "deny" }];
  return JSON.stringify(config);
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The JSON object an inline config holds, copied; empty for anything opencode could not read as one. */
function parseConfigObject(text: string | undefined): Record<string, unknown> {
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainObject(parsed) ? { ...parsed } : {};
  } catch {
    return {};
  }
}

/** What Hundredfold's own settings put on every opencode process. */
export interface OpencodeProcessOptions {
  disableFff: boolean;
  /** `engines.opencode.disableSubagents`: deny opencode's subagent tool (see {@link withSubagentsDenied}). Absent means on. */
  disableSubagents?: boolean;
  /** `engines.opencode.commandTimeoutMs`, resolved; 0 or absent: no ceiling. */
  commandTimeoutMs?: number;
  /** The declared accounts: every account's key variable is taken out of the environment the process inherits ({@link OpencodeAccountStaging.scrub}), so it holds only the keys its caller adds back. */
  accounts?: OpencodeAccountStaging;
  /** A department-scoped local session's folders: its process starts from the scoped allow-list environment, with discovery off and a config home and home of its own (opencode-scoped.ts). */
  scoped?: ScopedOpencodeDirs;
}

/** The gateway's environment with the other engines' variables scrubbed out, and `denyExact` (account key variables) with them. A scoped session keeps only the scoped allow-list of it. */
const gatewayChildEnv = (denyExact: readonly string[] = [], scopedSession = false): Record<string, string> =>
  buildEngineChildEnv(process.env, { scrubClaudeCode: true, scrubCodex: true, scrubOpencode: true, denyExact, ...(scopedSession ? { scopedSession } : {}) });

/** The environment every gateway-spawned opencode process starts from. Exported
 *  for the server mode, whose server, client and view must start from exactly
 *  the environment a `run` turn does. */
export function cleanEnv(sessionId: string, opts: OpencodeProcessOptions): Record<string, string> {
  const env = gatewayChildEnv(opts.accounts?.scrub, Boolean(opts.scoped));
  env.HUNDREDFOLD_SESSION_ID = sessionId;
  Object.assign(env, employeeSessionEnv(sessionId));
  if (opts.scoped) {
    // Every process of a department-scoped session carries its marker (FR-028). The inline config is Hundredfold's own, built from no inherited value.
    Object.assign(env, departmentSessionEnv(sessionId));
    return Object.assign(scopedOpencodeEnv(env, opts.scoped), opencodeProcessEnv(opts));
  }
  Object.assign(env, opencodeProcessEnv(opts, env.OPENCODE_CONFIG_CONTENT));
  return env;
}

/** The environment for opencode runs that belong to no session: model discovery.
 *  `models` starts a private opencode server (always on 2.x with `--standalone`),
 *  so it needs the same scrubbing and Hundredfold-set variables as a turn, minus the
 *  session identity. `disableFff` is read from the config as the engine does; it
 *  runs no agent, so no subagent tool is denied. */
export function opencodeDiscoveryEnv(config: HundredfoldConfig): Record<string, string> {
  // Discovery is no session's: it holds no account's key.
  const env = gatewayChildEnv(stagedOpencodeAccounts(config).map((account) => account.keyEnv!));
  // A gateway started inside a session carries that session's id; discovery is no session's.
  delete env.HUNDREDFOLD_SESSION_ID;
  return Object.assign(env, opencodeProcessEnv({ disableFff: config.engines.opencode?.disableFff !== false, disableSubagents: false }));
}

/** What a binary of this API needs on its `run` argv: OpenCode 2's CLI starts
 *  (and leaves) a background service unless told `--standalone`, which a 1.x
 *  CLI rejects, and takes a variant on the model (`-m provider/model#variant`)
 *  where a 1.x CLI has `--variant`. */
export function runFlagsFor(api: OpencodeApi): OpencodeRunFlags {
  return { standalone: api === 2, variantOnModel: api === 2 };
}

/** The plan's API, and for a binary whose `run` stream leaves the cost out (2.x) its way back into the turn's opencode. */
function apiPlan(api: OpencodeApi, read: (args: string[]) => Promise<string | undefined>): Pick<OpencodeLaunchPlan, "api" | "runOpencode"> {
  return api === 2 ? { api, runOpencode: read } : { api };
}

/** A turn on the gateway's own machine. `api` is the binary's, from its version. */
export function localOpencodeLaunch(
  opts: EngineRunOpts,
  trackingId: string,
  ctx: OpencodeProcessOptions & { api?: OpencodeApi; accounts?: OpencodeAccountStaging },
): OpencodeLaunchPlan {
  const bin = resolveBin("opencode", opts.bin);
  const api = ctx.api ?? 1;
  const configHandle = writeOpencodeSessionConfig(opts.resolvedMcp, trackingId, api, localOpencodePlugins(api, ctx.commandTimeoutMs ?? 0), ctx.accounts);

  logger.info(
    `opencode engine starting: ${bin} ${describeOpencodeLaunch(opts)} `
    + `(resume: ${opts.resumeSessionId || "none"}, hundredfold tools: ${configHandle.staged ? "on" : "off"})`,
  );

  const baseEnv = cleanEnv(trackingId, ctx);
  return {
    ...throughRunLauncher({ bin, args: buildOpencodeArgs(opts, runFlagsFor(api)) }, localRunLauncher(api, opts.resolvedMcp)),
    env: {
      ...baseEnv,
      ...runFolderEnv(api, opts.cwd),
      // Each account's key variable, set explicitly: the staged config names it as `{env:<keyEnv>}`. The cost read below
      // runs on `baseEnv` alone: it reads opencode's own store and needs no key.
      ...(ctx.accounts?.env ?? {}),
      ...(configHandle.staged ? { OPENCODE_CONFIG: configHandle.configPath } : {}),
    },
    cwd: opts.cwd,
    prompt: buildOpencodePrompt(opts),
    sessionIdOut: opts.resumeSessionId || "",
    configHandle,
    // The cost read runs without the staged config, which is deleted as the turn settles.
    ...apiPlan(api, (args) => runLocalCostRead(bin, args, { env: baseEnv, cwd: opts.cwd })),
  };
}

/** The argv for the `ssh` that carries this turn. Everything in it is
 *  load-bearing; see `buildSshSpawnArgs` for the flags themselves. */
function opencodeSshArgs(
  opts: EngineRunOpts,
  trackingId: string,
  gatewayPort: number,
  host: OpencodeProcessOptions & { facts: RemoteFacts; staging: RemoteOpencodeStaging; remote: RemoteEngineHandle; run: OpencodeRunFlags },
): string[] {
  const { facts, staging, remote } = host;
  const launcher = staging.opencodeRunLauncher ? { node: facts.nodeBin, ...staging.opencodeRunLauncher } : undefined;
  const command = throughRunLauncher({ bin: remote.bin, args: buildOpencodeArgs(opts, host.run) }, launcher);
  return buildSshSpawnArgs({
    destination: staging.destination,
    tunnelPort: staging.tunnelPort,
    gatewayPort: gatewayPort,
    remoteCwd: opts.remoteCwd!,
    remoteEnv: {
      // Points the staged MCP servers at THIS session's home — its own symlink
      // farm over the mount, and its own gateway.json, which is where the
      // built-in hundredfold server resolves its bearer from.
      HUNDREDFOLD_HOME: staging.sessionHome,
      HUNDREDFOLD_SESSION_ID: trackingId,
      ...opencodeProcessEnv(host),
      ...(staging.opencodeConfigPath ? { OPENCODE_CONFIG: staging.opencodeConfigPath } : {}),
    },
    // The bearer and the gateway URL, as a sourced 0600 file rather than argv:
    // a remote command line is readable by every process on that host.
    envFile: staging.envFilePath,
    ...(staging.accountKeysFilePath ? { extraEnvFile: staging.accountKeysFilePath } : {}),
    unsetRemoteEnv: REMOTE_ENV_DENY,
    // The remote host's node, so an MCP server launched as bare `node` can run
    // at all on a version-manager host; then the instance's own bin/, so the
    // tools the operating instructions name bare resolve here exactly as they
    // do for a Claude or Pi session.
    pathPrepend: [remoteNodeDir(facts), remoteSessionBinDir(staging.sessionHome)],
    bin: command.bin,
    args: command.args,
    // No remote tty: opencode's stdout is a JSON stream the engine parses line
    // by line, and a tty would interleave the remote stderr into it.
    allocateTty: false,
    // And no tty means a closed channel signals nothing over there, so the pid
    // is recorded for `killRemoteEngine` to act on instead.
    pidFile: remote.pidFile,
  });
}

/** How a kill finds this turn's opencode again on the other host. */
function remoteHandle(facts: RemoteFacts, staging: RemoteOpencodeStaging): RemoteEngineHandle {
  return {
    destination: staging.destination,
    pidFile: remoteEnginePidFile(staging.sessionHome),
    bin: requireRemoteEngineBin(staging.destination, facts, "opencode"),
  };
}

/** What staging a remote turn's session needs. The accounts' keys travel in a 0600 file of their own (sourced by this turn's `run` command only), never on the ssh command line. */
function remoteStagingOpts(
  opts: EngineRunOpts,
  trackingId: string,
  ctx: OpencodeProcessOptions & { remote: RemoteExecutionConfig | undefined; gatewayPort: number; accounts?: OpencodeAccountStaging },
  facts: RemoteFacts,
) {
  return {
    target: opts,
    remote: ctx.remote!,
    facts,
    engine: "opencode" as const,
    hundredfoldSessionId: trackingId,
    gatewayPort: ctx.gatewayPort,
    ...(opts.resolvedMcp ? { resolvedMcp: opts.resolvedMcp } : {}),
    opencodeCommandTimeout: Boolean(ctx.commandTimeoutMs),
    // Every turn staged here is a `run` turn: the server pool stages its own.
    opencodeRunTurn: true,
    ...(ctx.accounts ? { opencodeAccounts: ctx.accounts } : {}),
  };
}

/**
 * A turn on another machine: the same `opencode run --format json` contract,
 * with an `ssh` client standing in for the local process.
 *
 * The substitution costs the parser nothing. opencode's protocol is a prompt on
 * stdin and newline-delimited JSON on stdout, and ssh carries both verbatim. The
 * one flag that matters is `allocateTty: false`: with a tty the remote stderr is
 * folded into that JSON stream.
 *
 * Nothing relocates opencode's own data directory. Its session store and its
 * `auth.json` live side by side under the REMOTE user's home, so a session dir
 * staged like pi's would take the login's directory with it and every turn would
 * start unauthenticated. opencode keys each session on an id it generates, so
 * concurrent sessions in that one store cannot collide anyway.
 */
export async function remoteOpencodeLaunch(
  opts: EngineRunOpts,
  trackingId: string,
  ctx: OpencodeProcessOptions & { remote: RemoteExecutionConfig | undefined; gatewayPort: number; accounts?: OpencodeAccountStaging },
): Promise<OpencodeLaunchPlan> {
  // A plain `run` cannot be read back, and this launch builds the unscoped environment: a target naming a department never gets here
  // (the engine refuses a scoped turn before it), and if one does it stops rather than run unconfined.
  if (opts.remoteDepartment) throw new Error("a department-scoped opencode session is never run as a plain remote run: only a server is read back before it is used");
  assertRemoteTarget(opts, ctx.remote);
  // Without a real gateway port the reverse forward would be built as
  // `-R <n>:127.0.0.1:0`, and the hundredfold toolset would answer every call into
  // nothing while the turn ran on regardless.
  if (!ctx.gatewayPort) {
    throw new Error("remote spawn needs the gateway's port for the reverse tunnel, and none was provided");
  }
  const readiness = await ensureRemoteReady(opts, ctx.remote, { engine: "opencode", allowWake: false });
  if (!readiness.ready) throw new Error(`remote host not ready: ${readiness.reason}`);
  const facts = readiness.facts;
  const staging = await prepareRemoteSession(remoteStagingOpts(opts, trackingId, ctx, facts));

  const remote = remoteHandle(facts, staging);
  await reapStaleRemoteEngine(remote, "opencode");
  const args = opencodeSshArgs(opts, trackingId, ctx.gatewayPort, { ...ctx, facts, staging, remote, run: runFlagsFor(opencodeApiOf(facts.opencodeVersion)) });

  // Attachments named as the remote session's staged home sees them.
  const turn = nameRemoteAttachments(opts, staging.sessionHome, trackingId);
  logger.info(
    `opencode engine starting REMOTE on ${staging.destination}:${opts.remoteCwd} — ${describeOpencodeLaunch(opts)} `
    + `(resume: ${opts.resumeSessionId || "none"}, tunnel: ${staging.tunnelPort}→${ctx.gatewayPort}, `
    + `hundredfold tools: ${staging.opencodeConfigPath ? "on" : "off"})`,
  );

  return {
    bin: resolveBin("ssh"),
    args,
    env: cleanEnv(trackingId, ctx),
    // The ssh client's own cwd, irrelevant to the session: the remote command
    // opens with a `cd` into remoteCwd.
    cwd: HUNDREDFOLD_HOME,
    prompt: buildOpencodePrompt(turn.opts),
    notices: turn.notices,
    sessionIdOut: opts.resumeSessionId || "",
    remote,
    ...apiPlan(opencodeApiOf(facts.opencodeVersion), (args) => runRemoteCostRead(staging.destination, remote.bin, args)),
  };
}
