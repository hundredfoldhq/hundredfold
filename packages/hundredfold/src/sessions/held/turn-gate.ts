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
import type { HeldTurn } from "./turn.js";
import { gateVerdict, NOT_AVAILABLE, readGate } from "./version-gate.js";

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
  if (!isHeldEngine(engine)) return false;
  const bin = (config.engines as unknown as Record<string, { bin?: string } | undefined>)[engine]?.bin;
  const version = readEngineVersion(engine, bin);
  return gateVerdict(engine, version, startCheck).ok;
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
  if (!standing.ok) return refuse(standing.reason);
  if (!isHeldEngine(session.engine)) return refuse(`this assistant cannot run on ${session.engine}`);
  if (employee && isRemoteTarget(employee)) return refuse("this assistant runs on the gateway's own machine only");
  if (session.engine === "opencode" && opencodeMode(config.engines.opencode) !== "server") return refuse("this assistant needs opencode in server mode");
  const bin = (config.engines as unknown as Record<string, { bin?: string } | undefined>)[session.engine]?.bin;
  const version = readEngineVersion(session.engine, bin);
  if (!version) return refuse("the engine's version could not be read");
  if (session.engine === "opencode" && (opencodeApiOf(version) !== 2 || compareSemver(version, MIN_OPENCODE_V2_SERVER_VERSION) < 0)) {
    return refuse(`this assistant is not available on opencode ${version}`);
  }
  // The check's own chats run exactly while their version is being checked, and not otherwise.
  if (hold.person === HOLD_CHECK_PERSON && readGate(session.engine, version).status !== "checking") return refuse(NOT_AVAILABLE);
  const verdict = hold.person === HOLD_CHECK_PERSON ? ({ ok: true } as const) : gateVerdict(session.engine, version, startCheck);
  if (!verdict.ok) return refuse(verdict.message, verdict.waits);
  return {
    held: true,
    ok: true,
    turn: { sessionId: session.id, engine: session.engine, toolset: hold.toolset, tools: hold.tools, serverName: builtinMcpServerName(config), version },
  };
}
