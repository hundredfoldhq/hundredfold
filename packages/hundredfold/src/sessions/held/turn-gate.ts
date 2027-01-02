import { removedEmployeeRefusal } from "../../calendar/privacy/personal-employees.js";
import { getSession } from "../registry.js";
import { initDb } from "../../shared/db.js";
import { readEngineVersion } from "../../engines/engine-version.js";
import { MIN_OPENCODE_V2_SERVER_VERSION, opencodeApiOf } from "../../engines/opencode-version.js";
import { opencodeMode } from "../../engines/opencode-server.js";
import { builtinMcpServerName } from "../../mcp/builtin-name.js";
import { isRemoteTarget } from "../../shared/remote-target.js";
import { compareSemver } from "../../shared/version.js";
import type { Employee, HundredfoldConfig, Session } from "../../shared/types.js";
import { getHold, HOLD_CHECK_PERSON } from "./held-sessions.js";
import { isHeldEngine } from "./flags.js";
import { holdStillApplies } from "./standing.js";
import { heldToolNames } from "./tools.js";
import type { HeldTurn } from "./turn.js";
import { gateVerdict, NOT_AVAILABLE, readGate, waitLeftMs, type GateVerdict } from "./version-gate.js";

/**
 * Whether a turn of a held session may start, and what the engine is told if it may. Asked before the engine is
 * reached, and again as its options are made, so a turn runs only on a version that has passed.
 *
 * Refused outright (the chat is not made to wait): a closed chat, a person who is no longer a member, a remote host,
 * an engine that cannot be held, a version that failed. Made to wait: a version nobody has tried yet.
 */
export type HeldTurnGate =
  | { held: false }
  | { held: true; ok: true; turn: HeldTurn }
  | { held: true; ok: false; error: string; waits: boolean };

export type StartCheck = (engine: string, version: string) => void;

let startCheck: StartCheck | undefined;

/** Where a version nobody has tried is sent to be tried: set once by the gateway as it starts. */
export function setHoldCheckStarter(next: StartCheck | undefined): void {
  startCheck = next;
}

/**
 * Whether a held turn may run on this engine now, for a run that asks before it makes a session: a version nobody has
 * tried is started on, and the run waits for it, as it waits for an engine out of allowance.
 */
export function heldEngineMayRun(engine: string, config: HundredfoldConfig): boolean {
  return heldRunVerdict(engine, config).ok;
}

/**
 * The same question with its answer: whether a run on a member's calendar may start on this engine now, and if not whether it waits
 * (a version being checked, or one whose check ended unfinished, or one that cannot be read yet) or never will on this version (it failed,
 * or the engine cannot be held), with the words the member is told. A version nobody has tried is started on. A run that waits and has no
 * check to say when it ends is told how long to wait (`waitMs`), from the same reading of the version, so that the two cannot differ.
 */
export type HeldRunVerdict = { ok: true } | { ok: false; waits: boolean; message: string; waitMs?: number };

export function heldRunVerdict(engine: string, config: HundredfoldConfig): HeldRunVerdict {
  // What can never hold a chat on this machine is refused as a Start is, and no check is started for it; a version that cannot be read yet is waited for.
  const facts = engineFacts(engine, undefined, config);
  if (!facts.ok) return { ok: false, waits: facts.waits, message: facts.message, ...(facts.waits ? { waitMs: VERSION_UNREADABLE_RETRY_MS } : {}) };
  const verdict = gateVerdict(engine, facts.version, startCheck, { run: true });
  if (verdict.ok || !verdict.waits) return verdict;
  // Undefined while a check is running (it says when it ends).
  const waitMs = waitLeftMs(readGate(engine, facts.version));
  return waitMs === undefined ? verdict : { ...verdict, waitMs };
}

/**
 * What must be true of an engine before any held turn may be asked of it, in the order it is asked, and the same words wherever it is asked (a Start, a
 * chat's message, a run on the calendar): the engine can hold a chat on this machine, its version can be read, and that version is one the hold is
 * built for. The version's own check is asked after this, by the one who asks.
 */
function engineFacts(engine: string, employee: Pick<Employee, "remoteHost"> | undefined, config: HundredfoldConfig): { ok: true; version: string } | { ok: false; message: string; waits: boolean } {
  const reason = engineRefusal({ engine }, employee, config);
  if (reason) return { ok: false, message: reason, waits: false };
  const bin = (config.engines as unknown as Record<string, { bin?: string } | undefined>)[engine]?.bin;
  const version = readEngineVersion(engine as "claude" | "opencode", bin);
  // Only a run on a calendar waits for this: a Start and a chat's message are refused, and a version that is old or not for this hold never will be.
  if (!version) return { ok: false, message: VERSION_UNREADABLE, waits: true };
  const old = versionRefusal(engine, version);
  return old ? { ok: false, message: old, waits: false } : { ok: true, version };
}

/** What a Start and a chat say when the engine's version cannot be read, and how a run on a calendar is told apart from them. */
export const VERSION_UNREADABLE = "the engine's version could not be read";
/** How long a run on a calendar waits before it asks again when the version could not be read: there is no check to count from. */
export const VERSION_UNREADABLE_RETRY_MS = 10 * 60_000;

/** Why this session may not run on this engine at all, whatever its version: undefined when it may. */
function engineRefusal(session: Pick<Session, "engine">, employee: Pick<Employee, "remoteHost"> | undefined, config: HundredfoldConfig): string | undefined {
  if (!isHeldEngine(session.engine)) return `this assistant cannot run on ${session.engine}`;
  if (employee && isRemoteTarget(employee)) return "this assistant runs on the gateway's own machine only";
  if (session.engine === "opencode" && opencodeMode(config.engines.opencode) !== "server") return "this assistant needs opencode in server mode";
  return undefined;
}

/** Why a version of opencode cannot hold a session: the read-back is of OpenCode 2's API. */
function versionRefusal(engine: string, version: string): string | undefined {
  if (engine !== "opencode") return undefined;
  const old = opencodeApiOf(version) !== 2 || compareSemver(version, MIN_OPENCODE_V2_SERVER_VERSION) < 0;
  return old ? `this assistant is not available on opencode ${version}` : undefined;
}

/** The check's own chats run exactly while their version is being checked, and every other chat once it has passed. */
function versionVerdict(hold: { person: string; toolset: string }, engine: string, version: string): GateVerdict {
  if (hold.person !== HOLD_CHECK_PERSON) return gateVerdict(engine, version, startCheck, { run: hold.toolset === "calendar-run" });
  return readGate(engine, version).status === "checking" ? { ok: true } : { ok: false, waits: false, message: NOT_AVAILABLE };
}

/**
 * Why a held turn of an employee would not run on its engine now, asked by a route that must say so before it starts one (a Todo's
 * Start), or undefined when it would. The words are the ones a chat says in the same case, and a version nobody has tried is started
 * on, as a turn would. The turn asks again as it begins, so this only decides what the person is told first.
 */
export function heldEngineRefusal(engine: string, employee: Pick<Employee, "remoteHost"> | undefined, config: HundredfoldConfig): string | undefined {
  const facts = engineFacts(engine, employee, config);
  if (!facts.ok) return facts.message;
  const verdict = gateVerdict(engine, facts.version, startCheck);
  return verdict.ok ? undefined : verdict.message;
}

export function heldTurnGate(
  session: Pick<Session, "id" | "engine">,
  employee: Pick<Employee, "remoteHost"> | undefined,
  config: HundredfoldConfig,
): HeldTurnGate {
  const hold = getHold(session.id);
  if (!hold) return { held: false };
  const refuse = (error: string, waits = false): HeldTurnGate => ({ held: true, ok: false, error, waits });
  const standing = holdStillApplies(initDb(), hold);
  // A removed member's employee takes no turn, held or not, whatever a file of its name is now.
  const removed = removedEmployeeRefusal(initDb(), getSession(session.id)?.employee);
  const reason = removed ?? (standing.ok ? undefined : standing.reason);
  if (reason) return refuse(reason);
  const facts = engineFacts(session.engine, employee, config);
  if (!facts.ok) return refuse(facts.message, false);
  const version = facts.version;
  const verdict = versionVerdict(hold, session.engine, version);
  if (!verdict.ok) return refuse(verdict.message, verdict.waits);
  // As its server serves them (mcp/toolsets.ts): a tool on the row that the gateway no longer has is not there.
  const served = new Set(heldToolNames(hold.toolset));
  const tools = hold.tools.filter((name) => served.has(name));
  return {
    held: true,
    ok: true,
    turn: { sessionId: session.id, engine: session.engine as HeldTurn["engine"], toolset: hold.toolset, tools, serverName: builtinMcpServerName(config), version },
  };
}
