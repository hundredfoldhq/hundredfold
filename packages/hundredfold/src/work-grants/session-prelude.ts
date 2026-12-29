/**
 * The few lines of `sh` in front of an engine's `exec` that put a session inside its CPU allowance
 * (contracts/host.md, "Units", "Prelude").
 *
 * The shell asks the user's systemd to move its own pid into a new scope, waits up to a second to
 * see itself there, then `exec`s the engine, so the pid, arguments and terminal the gateway sees do
 * not change. Every step that can fail is skipped over: a session always starts.
 */
import crypto from "node:crypto";
import { envName } from "../shared/codename-env.js";
import { CODENAME } from "../shared/codename.js";
import { shellQuoteWord } from "./shell-line.js";

export interface SessionPrelude {
  /** Eight hexadecimal characters that name this gateway to the hosts it shares. */
  gateway: string;
  sessionId: string;
  /** The first part of every unit name. A test passes its own, so it never touches the real ones. */
  unitPrefix?: string;
  /** The folder that holds `session.env`. A test passes its own; otherwise it is found through the password database. */
  stateDir?: string;
}

const ENGINE_PID = envName("ENGINE_PID");
const GATEWAY = envName("GRANTS_GATEWAY");
const SESSION_CPUS = envName("SESSION_CPUS");
const SESSION_UNIT = envName("SESSION_UNIT");

/** `$HOME` is not used: some sessions are given their own, and one that looked there would find nothing. */
const FIND_STATE_DIR = `hf_user=$(id -un 2>/dev/null)
case $hf_user in ''|*[!A-Za-z0-9._@-]*) hf_state= ;; *) eval "hf_state=~$hf_user/.local/state/${CODENAME}/grants" ;; esac`;

/** Who this process is, which `exec` keeps: its pid and start time, in the form `process-identity.ts` reads. */
const EXPORT_IDENTITY = `if [ -r /proc/$$/stat ]; then
  IFS= read -r hf_stat </proc/$$/stat
  hf_start=$(printf %s "\${hf_stat##*) }" | cut -d' ' -f20)
else
  hf_start=$(TZ=UTC0 LC_ALL=C ps -o lstart= -p $$ 2>/dev/null | sed 's/^ *//;s/ *$//')
fi
export ${ENGINE_PID}="$$:$hf_start"`;

/** A broken `session.env` would end the shell, so it is tried in a subshell first. */
const READ_SESSION_ENV = `session_cpus= bin_dir=
if [ -r "$hf_state/session.env" ] && (. "$hf_state/session.env") >/dev/null 2>&1; then . "$hf_state/session.env"; fi
if [ -n "$bin_dir" ]; then PATH="$PATH:$bin_dir"; export PATH; fi`;

/** Ask for the scope, then wait up to a second to be in it. */
function enterScope(unit: string, slice: string): string {
  return `case $session_cpus in
''|0|0*|*[!0-9]*) ;;
*)
  if XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" busctl --user --quiet --timeout=2 call org.freedesktop.systemd1 /org/freedesktop/systemd1 org.freedesktop.systemd1.Manager StartTransientUnit 'ssa(sv)a(sa(sv))' ${unit} fail 5 PIDs au 1 "$$" CPUQuotaPerSecUSec t $((session_cpus * 1000000)) Slice s ${slice} TimeoutStopUSec t 4000000 CollectMode s inactive-or-failed 0 >/dev/null 2>&1; then
    hf_tries=0
    while [ $hf_tries -lt 20 ]; do
      case $(cat /proc/$$/cgroup 2>/dev/null) in
      */${unit}) export ${SESSION_CPUS}="$session_cpus" ${SESSION_UNIT}=${unit}; break ;;
      esac
      sleep 0.05
      hf_tries=$((hf_tries + 1))
    done
  fi ;;
esac`;
}

/** The first eight characters of a session id that may stand in a unit name. */
export function unitSessionPart(sessionId: string): string {
  return sessionId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8);
}

/** The unit names of every start of one session, as a `systemctl` pattern. */
export function sessionScopePattern(gateway: string, sessionId: string, unitPrefix: string = CODENAME): string {
  return `${unitPrefix}-session-${gateway}-${unitSessionPart(sessionId)}-*.scope`;
}

/** The prelude as `sh` statements, ending true, to put in front of an `exec`. */
export function sessionPrelude(opts: SessionPrelude): string {
  const prefix = opts.unitPrefix ?? CODENAME;
  // New for every start: a child left behind keeps the old name taken.
  const unit = sessionScopePattern(opts.gateway, opts.sessionId, prefix).replace("*", crypto.randomBytes(4).toString("hex"));
  return [
    `unset ${SESSION_CPUS} ${SESSION_UNIT}`,
    `export ${GATEWAY}=${shellQuoteWord(opts.gateway)}`,
    opts.stateDir === undefined ? FIND_STATE_DIR : `hf_state=${shellQuoteWord(opts.stateDir)}`,
    EXPORT_IDENTITY,
    READ_SESSION_ENV,
    enterScope(unit, `${prefix}-sessions.slice`),
    "unset hf_user hf_state hf_stat hf_start hf_tries session_cpus bin_dir",
  ].join("\n");
}
