import fs from "node:fs";
import path from "node:path";
import type { Employee, McpGlobalConfig } from "../shared/types.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { allowlistOmission } from "./builtin-name.js";

/**
 * GRS-017e — the default-attachment machinery for the built-in `hundredfold` MCP
 * server (the company toolset).
 *
 * ONE decision point ({@link decideHundredfoldAttachment}) answers "should this
 * session get the hundredfold toolset?" by composing, most-specific-last:
 *
 *   1. engine capability      — an engine without a proven per-session MCP
 *                               lever can NEVER attach (hard gate, nothing
 *                               overrides it);
 *   2. the master switch      — `mcp.gateway.enabled`: `false` is the global
 *                               KILL SWITCH (beats everything below), `true`
 *                               is on, absent falls through to the shipped
 *                               default ({@link HUNDREDFOLD_ATTACH_DEFAULT});
 *   3. per-engine opt-out     — `mcp.gateway.engines.<engine>: false` detaches
 *                               one engine (a known-broken adapter shouldn't
 *                               attach) and beats per-employee force-on:
 *                               correctness over preference;
 *   4. per-employee override  — `employee.hundredfoldMcp: true|false` force-attaches/
 *                               force-detaches ONE employee. The hundredfold-specific
 *                               field beats the general `mcp:` field
 *                               (specific-over-general); force-on works even
 *                               with no `mcp:` section at all, enabling a
 *                               single-employee pilot before the global flip.
 *                               The existing `mcp: false` / allowlist semantics
 *                               are unchanged when `hundredfoldMcp` is unset;
 *   5. the default            — {@link HUNDREDFOLD_ATTACH_DEFAULT}, ON since v0.26.
 *
 * …and then the AUTHED-SMOKE GATE is a MANDATORY CONJUNCT of every positive
 * result (GRS-017e-fix, codex finding 1): whatever arm said "attach" — master
 * on, employee override, or the shipped default — the decision only stands if the gate
 * is armed AND passed ({@link runHundredfoldAuthedSmokeTest} verified the builtin
 * server can authenticate on THIS gateway). Failed gate → no attach (broken
 * tools are worse than no tools; the reason was logged at arm time). UNARMED
 * gate → no attach either: an attach path whose probe has not run yet is
 * uncertainty, and this module fails CLOSED under uncertainty. Negative
 * decisions never consult the gate.
 *
 * The resolver (mcp/resolver.ts) is the only production caller; hundredfold-server
 * membership in a resolved set is decided HERE and nowhere else.
 */

/**
 * Shipped default for `mcp.gateway.enabled: <absent>`. Since v0.26, employee
 * sessions on MCP-capable engines receive the built-in company toolset by
 * default. `mcp.gateway.enabled: false` remains the global kill switch.
 */
export const HUNDREDFOLD_ATTACH_DEFAULT = true;

/**
 * Engines whose adapters can consume a resolved MCP server set (grounded in
 * reports/research/GRS-012-mcp-engine-support-matrix.md + the GRS-012c probe):
 *   - claude: consumes it via `--mcp-config` (temp file).
 *   - codex:  per-session `-c mcp_servers.*` argv overrides, with scoped
 *             capability carried by a 0600 profile file.
 *   - hermes: native ACP `mcpServers` param.
 *   - grok:   session-scoped `<cwd>/.grok/config.toml` written before spawn and
 *             torn down on settle (GRS-012c; grok has no per-invocation config
 *             flag, so the project-scoped file is its only per-session lever).
 *   - pi:     per-session generated `--extension` file; id/capability ride the
 *             Pi child env.
 *   - antigravity: guarded Gemini MCP config entry plus per-session child env.
 * (Lives here, not in resolver.ts, so the attachment decision can consult it
 * without an import cycle; resolver.ts re-exports it.)
 */
export const MCP_CAPABLE_ENGINES: ReadonlySet<string> = new Set(["claude", "codex", "hermes", "grok", "pi", "antigravity", "opencode", "musecode"]);

/** Whether an engine's adapter can consume a resolved MCP server set. */
export function isMcpCapableEngine(engine: string | undefined): boolean {
  return engine !== undefined && MCP_CAPABLE_ENGINES.has(engine);
}

/** Result of the authed smoke probe — the gate's state when armed. */
export type HundredfoldSmokeResult = { ok: true } | { ok: false; reason: string };

/** The attach decision plus a human-readable reason (logged/reported, never parsed). */
export interface HundredfoldAttachDecision {
  attach: boolean;
  reason: string;
}

/**
 * Appended to every gate-denied reason: the verdict is the cached result of the
 * last boot/reload probe, not a live check, so the operator is told it is
 * temporary and how to ask for a fresh one.
 */
export const GATE_RECHECK_HINT =
  "This verdict is cached from the last authed smoke probe, not re-checked per request; a failed probe is retried automatically with backoff " +
  "(see the gateway log), and touching config.yaml or restarting the gateway re-checks it immediately";
/** The same for a gate that is not armed: no probe is pending, so nothing is being retried. */
export const GATE_UNARMED_HINT =
  "This verdict is cached, not re-checked per request; touching config.yaml or restarting the gateway runs the authed smoke probe";

// Module gate state. `null` = unarmed (no probe ran — e.g. attachment is
// globally off, or a unit-test context); armed ok/failed otherwise. Kept
// module-level so the sync resolver can consult the async boot probe's result.
let attachGate: HundredfoldSmokeResult | null = null;

/** Current gate state (null = unarmed). */
export function getHundredfoldAttachGate(): HundredfoldSmokeResult | null {
  return attachGate;
}

/** Set (or reset with null) the gate state. Production callers use
 *  {@link armHundredfoldAttachGate}; direct set is for tests. */
export function setHundredfoldAttachGate(result: HundredfoldSmokeResult | null): void {
  // A directly-set verdict owns the gate: drop any pending background retry and
  // make an in-flight probe stale, so neither can overwrite it.
  armEpoch++;
  cancelRetry();
  resetOutage();
  bootArmAwaited = false;
  attachGate = result;
  announceVerdict();
}

/**
 * Should hundredfold attachment be ON gateway-wide (before engine/employee scoping)?
 * This is also the "must the smoke gate be armed?" predicate: the probe only
 * runs only when broad attachment would actually happen.
 */
export function hundredfoldAttachGloballyOn(globalMcp: McpGlobalConfig | undefined): boolean {
  const enabled = globalMcp?.gateway?.enabled;
  if (enabled === false) return false;
  if (enabled === true) return true;
  return HUNDREDFOLD_ATTACH_DEFAULT;
}

/**
 * The single "should this session get the hundredfold toolset?" decision.
 * Pure given its inputs; when `gate` is omitted it reads the module gate state
 * (the resolver's path — the one impurity, isolated to this default).
 *
 * Structure (GRS-017e-fix, codex finding 1): the precedence rules produce a
 * WOULD-ATTACH verdict; the authed-smoke gate is then applied as a MANDATORY
 * CONJUNCT of every positive verdict — no attach arm can route around it, and
 * an unarmed gate fails CLOSED. Negative verdicts return without consulting
 * the gate (default-off stays byte-identical, zero probes).
 */
export function decideHundredfoldAttachment(opts: {
  globalMcp: McpGlobalConfig | undefined;
  employee?: Employee;
  engine?: string;
  /** Explicit gate for pure/unit use; omitted = module state. */
  gate?: HundredfoldSmokeResult | null;
}): HundredfoldAttachDecision {
  const verdict = decideWouldAttach(opts);
  if (!verdict.attach) return verdict;

  // THE MANDATORY CONJUNCT. Every positive path — master on, employee pilot,
  // the shipped default — must pass the authed smoke gate. Unarmed = the
  // probe for this attach path has not run = uncertainty = fail closed
  // ({@link armHundredfoldAttachGate} arms whenever any path could attach, so a
  // production `null` here means an arming gap or a pre-arm instant, and
  // handing out possibly-401ing tools is the worse failure).
  const gate = opts.gate === undefined ? attachGate : opts.gate;
  if (gate === null) {
    return {
      attach: false,
      reason: `${verdict.reason}, but the authed smoke gate is not armed — failing closed until a probe verifies this gateway. ${GATE_UNARMED_HINT}`,
    };
  }
  if (!gate.ok) {
    return { attach: false, reason: `${verdict.reason}, but the authed smoke test failed — ${gate.reason}. ${GATE_RECHECK_HINT}` };
  }
  return verdict;
}

/** The gate-free precedence walk: would this session attach, flags-wise? */
function decideWouldAttach(opts: {
  globalMcp: McpGlobalConfig | undefined;
  employee?: Employee;
  engine?: string;
}): HundredfoldAttachDecision {
  const { globalMcp, employee, engine } = opts;
  const enabled = globalMcp?.gateway?.enabled;

  // 1. Hard capability gate — an engine the adapters can't wire never attaches.
  //    (engine undefined = the caller vouches; both production call sites gate
  //    on isMcpCapableEngine before resolving.)
  if (engine !== undefined && !isMcpCapableEngine(engine)) {
    return { attach: false, reason: `engine "${engine}" is not MCP-capable` };
  }

  // 2. Global kill switch — beats per-employee force-on: the operator reaching
  //    for `enabled: false` wants NO attachment anywhere, period.
  if (enabled === false) {
    return { attach: false, reason: "mcp.gateway.enabled: false (global kill switch)" };
  }

  // 3. Per-engine opt-out — a known-broken engine shouldn't attach, whatever
  //    an employee YAML says (correctness over preference).
  if (engine !== undefined && globalMcp?.gateway?.engines?.[engine] === false) {
    return { attach: false, reason: `mcp.gateway.engines.${engine}: false (per-engine opt-out)` };
  }

  // 4. Per-employee override. The hundredfold-specific field decides first
  //    (specific-over-general); the general `mcp:` field keeps its exact
  //    existing semantics when hundredfoldMcp is unset.
  if (employee?.hundredfoldMcp === false) {
    return { attach: false, reason: `employee ${employee.name} sets hundredfoldMcp: false` };
  }
  if (employee?.hundredfoldMcp === true) {
    return { attach: true, reason: `employee ${employee.name} sets hundredfoldMcp: true (force-on)` };
  }
  if (employee?.mcp === false) {
    return { attach: false, reason: `employee ${employee.name} opts out of all MCP servers (mcp: false)` };
  }
  const omitted = allowlistOmission(employee);
  if (omitted) return { attach: false, reason: omitted };

  // 5. Master on / shipped default.
  if (enabled === true) {
    return { attach: true, reason: "mcp.gateway.enabled: true" };
  }
  return HUNDREDFOLD_ATTACH_DEFAULT
    ? { attach: true, reason: "default attachment is on in this build" }
    : { attach: false, reason: "mcp.gateway.enabled is not set and default attachment is off in this build" };
}

/**
 * Read the gateway bearer from the 0600 `<home>/gateway.json` — the SAME file,
 * shape check included, that the builtin server's `resolveServerToken`
 * (mcp/server.ts) falls back to when an engine (codex, probe-verified) gives
 * MCP subprocesses a clean env. Single-sourced here so the smoke probe and the
 * server can never drift apart on what "the child's token" means.
 *
 * Default home = the INSTANCE-AWARE `HUNDREDFOLD_HOME` from shared/paths (GRS-017e-fix
 * finding 3): the same resolution the rest of the gateway uses (env HUNDREDFOLD_HOME →
 * `~/.${HUNDREDFOLD_INSTANCE}` → `~/.hundredfold`), and the same value `buildHundredfoldServerSpec`
 * hands the child. A hardcoded `~/.hundredfold` fallback would probe the WRONG
 * instance's credential file on a multi-instance host.
 */
export function readGatewayJsonToken(home?: string): string | undefined {
  try {
    const dir = home || HUNDREDFOLD_HOME;
    const raw = JSON.parse(fs.readFileSync(path.join(dir, "gateway.json"), "utf-8")) as { token?: unknown };
    // Same shape check as auth.ts ensureGatewayAuthToken (>= 32 chars).
    if (typeof raw.token === "string" && raw.token.length >= 32) return raw.token;
  } catch {
    /* no file / unreadable / malformed */
  }
  return undefined;
}

/**
 * The authed smoke test (GRS-017 design §6 step 2 — "the authed-token path has
 * never been exercised under real auth" hole, closed as a GATE).
 *
 * Form (argued): an in-process probe that authenticates the way the CHILD's
 * worst-case channel does — the bearer read from `<home>/gateway.json` (the
 * codex clean-env fallback GRS-018 §3b built), NOT the in-process
 * HUNDREDFOLD_GATEWAY_TOKEN env, which the gateway boot itself exports and is
 * therefore tautologically valid — driven through one real HTTP GET against a
 * privileged read route (`/api/org`, the cheapest call the belt actually
 * makes). This verifies, in one loopback round-trip with no child-process
 * management: the URL the resolver hands out is reachable, the token file the
 * child will read resolves, and the gateway accepts it (or needs no auth —
 * an auth-disabled gateway probing 200 unauthenticated is a WORKING config).
 * A full spawn-the-server-over-stdio probe was rejected as the gate form:
 * spawn/argv/env mechanics are engine-side contracts already pinned per-engine
 * by engine-wiring.test.ts, and a boot-time child process + JSON-RPC handshake
 * buys no additional auth signal for its cost.
 */
export async function runHundredfoldAuthedSmokeTest(opts: {
  gatewayUrl: string;
  home?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}): Promise<HundredfoldSmokeResult> {
  const fetchFn = opts.fetchFn ?? fetch;
  const token = readGatewayJsonToken(opts.home);
  const url = `${opts.gatewayUrl.replace(/\/$/, "")}/api/org`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 5_000);
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    });
    if (res.status === 200) return { ok: true };
    const tokenNote = token ? "gateway.json token was sent" : "no usable token in gateway.json (probed unauthenticated)";
    return { ok: false, reason: `GET ${url} returned ${res.status} (${tokenNote})` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `GET ${url} failed: ${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

/** True when at least one employee force-attaches the belt (`hundredfoldMcp: true`) —
 *  the pilot path must be smoke-probed exactly like broad attachment. */
export function anyEmployeeForcesHundredfold(employees?: Iterable<Employee>): boolean {
  for (const e of employees ?? []) if (e.hundredfoldMcp === true) return true;
  return false;
}

// Monotonic arm epoch: overlapping arms (config reload racing an org reload)
// must not let a SLOW, STALE probe overwrite a newer verdict. Only the latest
// arm commits its result. A pending retry belongs to one epoch and is cancelled
// by the next arm.
let armEpoch = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function cancelRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

// Turns parked until the probe they are waiting on lands ({@link settleHundredfoldAttachGate}).
let verdictWaiters: Array<() => void> = [];

function announceVerdict(): void {
  for (const resolve of verdictWaiters.splice(0)) resolve();
}

// The current outage, as module state tied to the gate rather than to one arm:
// a config/org reload during an outage starts a new arm, and the failure count
// and "operator told" flag must carry across it, so the operator is neither
// alerted again for the same outage nor left without the recovery notice.
// Reset when a probe passes, on a disarm, and by setHundredfoldAttachGate.
let outageFailures = 0;
let outageTold = false;

function resetOutage(): void {
  outageFailures = 0;
  outageTold = false;
}

/** Failed probes in a row before the operator is told (a boot-time blip that clears on the first retry stays a log line). */
export const SMOKE_NOTIFY_AFTER_FAILURES = 3;
/** First retry delay and the ceiling the doubling backoff stops at. */
export const SMOKE_RETRY_BASE_MS = 5_000;
export const SMOKE_RETRY_MAX_MS = 5 * 60_000;

/**
 * What a turn awaits before it resolves its MCP servers: a turn resolved while the
 * gate is denying runs without the company toolset, and a warm engine process keeps
 * that set. So while a verdict is still coming (a probe in flight, or the retry of a
 * young outage) this waits for it. Undefined when there is nothing to wait for: no
 * gate, a passing one, or an outage that has already failed
 * {@link SMOKE_NOTIFY_AFTER_FAILURES} probes in a row, which no turn is held for.
 */
export function settleHundredfoldAttachGate(opts: { includeBoot?: boolean } = {}): Promise<void> | undefined {
  if (!(opts.includeBoot ? hundredfoldAttachVerdictPending() : attachVerdictComing())) return undefined;
  return new Promise<void>((resolve) => verdictWaiters.push(resolve)).then(() => settleHundredfoldAttachGate(opts));
}

/** The gate is denying only because its verdict has not landed: a probe in flight, or the retry of an outage that has not
 *  yet failed {@link SMOKE_NOTIFY_AFTER_FAILURES} probes in a row. */
function attachVerdictComing(): boolean {
  return !!attachGate && !attachGate.ok && outageFailures < SMOKE_NOTIFY_AFTER_FAILURES;
}

// Set by the gateway before its first arm: the boot arm has not been called yet, so an unarmed gate (`null`) means "not yet",
// not "deliberately off". The first arm, or a directly-set verdict, ends it.
let bootArmAwaited = false;

/**
 * Say that the gateway's boot arm is still to come. Until the first {@link armHundredfoldAttachGate} (or a directly-set
 * verdict), {@link hundredfoldAttachVerdictPending} is true, so a caller that cannot afford a one-shot refusal (a scheduled
 * dispatch, whose boot pass can run before the gateway is even listening) holds off instead of reading the unarmed gate as a
 * lasting "attachment is off". Turns do not wait on this: {@link settleHundredfoldAttachGate} ignores it unless asked.
 */
export function holdForBootAttachArm(): void {
  bootArmAwaited = true;
}

/**
 * Whether a refusal made now would only be about a check that has not answered yet: the boot arm still to come, a probe in
 * flight, or the retry of a young outage. A caller that would otherwise spend a one-shot start on it can wait on
 * `settleHundredfoldAttachGate({ includeBoot: true })` and try again.
 */
export function hundredfoldAttachVerdictPending(): boolean {
  return bootArmAwaited || attachVerdictComing();
}

/** Delay before retry number `attempt` (1-based): 5s, 10s, 20s … capped at 5 minutes. */
export function defaultSmokeRetryDelayMs(attempt: number): number {
  return Math.min(SMOKE_RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1), SMOKE_RETRY_MAX_MS);
}

/**
 * Arm (or disarm) the gate for the current config + org. Called at gateway
 * boot (right after listen — the probe is a loopback call to this very
 * server), on every config hot-reload, and on every ORG reload (an employee
 * YAML gaining `hundredfoldMcp: true` must trigger the probe too — codex finding 1).
 *
 * Fail-closed re-arm (codex finding 2): when any attach path is possible, the
 * gate is set to a DENYING "probe in flight" state SYNCHRONOUSLY (before the
 * first await), so a stale `{ok:true}` can never serve attach decisions while
 * the new config's probe is pending. Callers may fire-and-forget: the window
 * between call and probe-landing denies, never widens.
 *
 * Nothing-can-attach (globally off AND no force-on employee) → gate reset to
 * null with ZERO probes — the default path makes no extra calls, and the
 * decision conjunct fails closed on null anyway.
 *
 * A failed probe is not final: the gate stays DENYING and the probe is retried
 * in the background with doubling backoff until one passes, so a loopback
 * timeout while the gateway is still busy booting does not leave sessions
 * without the toolset until someone touches the config. Every failure logs a
 * warning; after {@link SMOKE_NOTIFY_AFTER_FAILURES} in a row `opts.notify`
 * tells the operator once, and tells them again when the probe finally passes.
 * The returned promise settles with the FIRST probe's result (boot does not
 * wait for retries). Any later arm, or a disarm, cancels the pending retry.
 */
export async function armHundredfoldAttachGate(
  globalMcp: McpGlobalConfig | undefined,
  opts: {
    gatewayUrl: string;
    home?: string;
    fetchFn?: typeof fetch;
    log?: { info(msg: string): void; warn(msg: string): void };
    /** Org registry values — scanned for `hundredfoldMcp: true` pilots. */
    employees?: Iterable<Employee>;
    /** Operator-facing alert (failing for a while / recovered). Fire-and-forget; `onResult` reports whether it reached the channel. */
    notify?: (message: string, onResult?: (sent: boolean) => void) => void;
    /** Retry delay for retry `attempt` (1-based). Default: {@link defaultSmokeRetryDelayMs}. */
    retryDelayMs?: (attempt: number) => number;
    /** Per-probe timeout, passed to the smoke test. */
    timeoutMs?: number;
  },
): Promise<HundredfoldSmokeResult | null> {
  const epoch = ++armEpoch;
  cancelRetry();
  bootArmAwaited = false;
  // Kill switch: NOTHING can attach (it beats force-on in the decision), so
  // there is no path to guard — disarm without probing.
  const killSwitch = globalMcp?.gateway?.enabled === false;
  if (killSwitch || (!hundredfoldAttachGloballyOn(globalMcp) && !anyEmployeeForcesHundredfold(opts.employees))) {
    attachGate = null;
    resetOutage();
    announceVerdict();
    return null;
  }
  // FAIL CLOSED while probing — replaces any stale verdict before the await.
  attachGate = { ok: false, reason: "authed smoke probe in flight — failing closed until it lands" };
  const first = await runHundredfoldAuthedSmokeTest(opts);
  if (epoch !== armEpoch) {
    // A newer arm superseded this probe; its verdict owns the gate.
    return first;
  }
  attachGate = first;
  // Logging and alerting are best-effort: a throw from either must never end the retry chain.
  const info = (msg: string): void => { try { opts.log?.info(msg); } catch { /* best effort */ } };
  const warn = (msg: string): void => { try { opts.log?.warn(msg); } catch { /* best effort */ } };
  const notify = (msg: string, onResult?: (sent: boolean) => void): void => { try { opts.notify?.(msg, onResult); } catch { onResult?.(false); } };
  const settle = (result: HundredfoldSmokeResult): void => {
    record(result);
    announceVerdict();
  };
  const record = (result: HundredfoldSmokeResult): void => {
    if (result.ok) {
      info(
        outageFailures > 0
          ? `hundredfold MCP attachment armed: authed smoke test passed after ${outageFailures} failed probe(s)`
          : "hundredfold MCP attachment armed: authed smoke test passed",
      );
      const told = outageTold;
      resetOutage();
      if (told) {
        notify("hundredfold toolset attachment recovered: the authed smoke test passes again, new sessions get the hundredfold toolset.");
      }
      return;
    }
    outageFailures++;
    const delay = (opts.retryDelayMs ?? defaultSmokeRetryDelayMs)(outageFailures);
    warn(
      `hundredfold MCP attachment DISABLED despite an active attach path (mcp.gateway on, or a hundredfoldMcp pilot) — ` +
        `authed smoke test failed (${outageFailures} in a row): ${result.reason}. Sessions will spawn WITHOUT the hundredfold toolset ` +
        `until a probe passes; retrying in ${Math.ceil(delay / 1000)}s (a config/org reload re-checks immediately).`,
    );
    if (!outageTold && outageFailures >= SMOKE_NOTIFY_AFTER_FAILURES) {
      // Latch only once the alert reached the channel, so one lost alert is
      // tried again on the next failure instead of silencing the outage.
      outageTold = true;
      notify(
        `hundredfold toolset attachment is DISABLED: the authed smoke test has failed ${outageFailures} times (${result.reason}). ` +
          `New sessions spawn without the hundredfold toolset. The gateway keeps retrying automatically; ` +
          `touch config.yaml or restart the gateway to re-check now.`,
        (sent) => {
          if (!sent && outageFailures > 0) outageTold = false;
        },
      );
    }
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void (async () => {
        let next: HundredfoldSmokeResult;
        try {
          next = await runHundredfoldAuthedSmokeTest(opts);
        } catch (err) {
          next = { ok: false, reason: `probe threw: ${err instanceof Error ? err.message : String(err)}` };
        }
        if (epoch !== armEpoch) return; // superseded while the probe was out
        attachGate = next;
        settle(next);
      })();
    }, delay);
    retryTimer.unref?.();
  };
  settle(first);
  return first;
}
