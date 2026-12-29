/**
 * The few lines of `sh` in front of an engine's `exec` that put a session inside its CPU allowance
 * (contracts/host.md, "Units", "Prelude").
 *
 * The shell asks the user's systemd to move its own pid into a new scope, waits up to a second to
 * see itself there, then `exec`s the engine, so the pid, arguments and terminal the gateway sees do
 * not change. Every step that can fail is skipped over: a session always starts. A host with the
 * `command` backend gives no allowance, so its sessions are only told who they are.
 */
import crypto from "node:crypto";
import { CODENAME } from "../shared/codename.js";
import { shellQuoteWord } from "./shell-line.js";
import { GRANT_ENV, grantUnitNames, type GrantBackend } from "./types.js";

export interface SessionPrelude {
  /** Eight hexadecimal characters that name this gateway to the hosts it shares. */
  gateway: string;
  /**
   * What this gateway has on the host. On `command` no scope is asked for, whatever `session.env`
   * says: a number there is another gateway's.
   */
  backend: GrantBackend;
  sessionId: string;
  /** What makes this start's unit name its own. The gateway gives it, to stop that unit later; otherwise made here. */
  random?: string;
  /** The words that start `hundredfold` on the host, where they are known. */
  cli?: readonly string[];
  /** What the engine's command line says about permission rules, where it is known. */
  commandLine?: { settings: readonly string[]; denies: boolean };
  /** The first part of every unit name. A test passes its own, so it never touches the real ones. */
  unitPrefix?: string;
  /** The folder that holds `session.env`. A test passes its own; otherwise it is found through the password database. */
  stateDir?: string;
}

const { enginePid: ENGINE_PID, gateway: GATEWAY, sessionCpus: SESSION_CPUS, sessionUnit: SESSION_UNIT, stateDir: STATE_DIR, cli: CLI, commandLine: COMMAND_LINE } = GRANT_ENV;

/** `$HOME` is not used: some sessions are given their own, and one that looked there would find nothing. */
const FIND_STATE_DIR = `_hf_user=$(id -un 2>/dev/null)
case $_hf_user in ''|*[!A-Za-z0-9._@-]*) _hf_state= ;; *) eval "_hf_state=~$_hf_user/.local/state/${CODENAME}/grants" ;; esac`;

/** Who this process is, which `exec` keeps: its pid and start time, in the form `process-identity.ts` reads. */
const EXPORT_IDENTITY = `if [ -r /proc/$$/stat ]; then
  IFS= read -r _hf_stat </proc/$$/stat
  _hf_start=$(printf %s "\${_hf_stat##*) }" | cut -d' ' -f20)
else
  _hf_start=$(TZ=UTC0 LC_ALL=C ps -o lstart= -p $$ 2>/dev/null | sed 's/^ *//;s/ *$//')
fi
export ${ENGINE_PID}="$$:$_hf_start"`;

/**
 * A broken `session.env` would end the shell, so it is tried in a subshell first. Its two values are read in
 * subshells too: a session's own variables of those names are not this file's to change.
 */
const READ_SESSION_ENV = `_hf_cpus= _hf_bin=
if [ -r "$_hf_state/session.env" ] && (. "$_hf_state/session.env") >/dev/null 2>&1; then
  _hf_cpus=$(session_cpus=; . "$_hf_state/session.env" >/dev/null 2>&1; printf %s "$session_cpus")
  _hf_bin=$(bin_dir=; . "$_hf_state/session.env" >/dev/null 2>&1; printf %s "$bin_dir")
fi
if [ -n "$_hf_bin" ]; then PATH="$PATH:$_hf_bin"; export PATH; fi`;

/** Ask for the scope, then wait up to a second to be in it. */
function enterScope(unit: string, slice: string): string {
  return `case $_hf_cpus in
''|0|0*|*[!0-9]*) ;;
*)
  if XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" busctl --user --quiet --timeout=2 call org.freedesktop.systemd1 /org/freedesktop/systemd1 org.freedesktop.systemd1.Manager StartTransientUnit 'ssa(sv)a(sa(sv))' ${unit} fail 5 PIDs au 1 "$$" CPUQuotaPerSecUSec t $((_hf_cpus * 1000000)) Slice s ${slice} TimeoutStopUSec t 4000000 CollectMode s inactive-or-failed 0 >/dev/null 2>&1; then
    _hf_tries=0
    while [ $_hf_tries -lt 20 ]; do
      case $(cat /proc/$$/cgroup 2>/dev/null) in
      */${unit}) export ${SESSION_CPUS}="$_hf_cpus" ${SESSION_UNIT}=${unit}; break ;;
      esac
      sleep 0.05
      _hf_tries=$((_hf_tries + 1))
    done
  fi ;;
esac`;
}

/** The unit one start of a session asks for. The name is new every time: a child left behind keeps the old one taken. */
export function sessionUnit({ gateway, sessionId, random, unitPrefix }: SessionPrelude & { random: string }): string {
  return grantUnitNames(unitPrefix).sessionScope(gateway, sessionId, random);
}

/** The names of every start of one session, as a `systemctl` pattern: `sync` counts the sessions that have a scope by it. */
export function sessionScopePattern(gateway: string, sessionId: string, unitPrefix: string = CODENAME): string {
  return grantUnitNames(unitPrefix).sessionScope(gateway, sessionId, "*");
}

function allowanceStep(opts: SessionPrelude): string[] {
  if (opts.backend === "command") return [];
  const unit = sessionUnit({ ...opts, random: opts.random ?? newRandom() });
  return [enterScope(unit, grantUnitNames(opts.unitPrefix).sessionsSlice)];
}

export const newRandom = (): string => crypto.randomBytes(4).toString("hex");

/** The prelude as `sh` statements, ending true, to put in front of an `exec`. */
export function sessionPrelude(opts: SessionPrelude): string {
  return [
    `unset ${SESSION_CPUS} ${SESSION_UNIT} ${STATE_DIR} ${CLI} ${COMMAND_LINE}`,
    `export ${GATEWAY}=${shellQuoteWord(opts.gateway)}`,
    opts.stateDir === undefined ? FIND_STATE_DIR : `_hf_state=${shellQuoteWord(opts.stateDir)}`,
    `if [ -n "$_hf_state" ]; then export ${STATE_DIR}="$_hf_state"; fi`,
    ...(opts.cli ? [`export ${CLI}=${shellQuoteWord(JSON.stringify(opts.cli))}`] : []),
    ...(opts.commandLine ? [`export ${COMMAND_LINE}=${shellQuoteWord(JSON.stringify(opts.commandLine))}`] : []),
    EXPORT_IDENTITY,
    READ_SESSION_ENV,
    ...allowanceStep(opts),
    "unset _hf_user _hf_state _hf_stat _hf_start _hf_tries _hf_cpus _hf_bin",
  ].join("\n");
}
