import { CLAUDE_WALK_FLAGS, OPENCODE_WALK_FLAGS } from "../../board-walk/confinement-flags.js";
import { isBoardWalkTurn } from "../../board-walk/started-sessions.js";
import { heldEmployeeFor } from "../../sessions/held/employee.js";
import type { Employee, Session } from "../../shared/types.js";

/**
 * A scheduler run's session has the calendar-run toolset and nothing else (research R5). What makes a session one is
 * the key the gateway minted for it, so every turn of it is clamped, whoever sends the message and whatever employee
 * it runs as, the way the board walk's turn is (board-walk/route-turn.ts).
 */

export const RUN_SESSION_KEY_PREFIX = "calendar-run:";

type Keyed = Pick<Session, "sessionKey" | "sourceRef">;

export function isCalendarRunSession(session: Keyed): boolean {
  return (session.sessionKey ?? session.sourceRef ?? "").startsWith(RUN_SESSION_KEY_PREFIX);
}

/** A turn the gateway drives for itself, with its own tools: never moved to a stand-in engine, never resumed. */
export function isConfinedTurn(session: Keyed): boolean {
  return isBoardWalkTurn(session) || isCalendarRunSession(session);
}

/** Who a run with no employee runs as, for the length of the turn. */
const SCHEDULER: Omit<Employee, "engine"> = {
  name: "calendar-scheduler",
  displayName: "Calendar scheduler",
  department: "calendar",
  rank: "employee",
  persona: "You plan one person's calendar, with the calendar tools only.",
};

/**
 * The employee a turn of `session` runs as: a held session's (sessions/held), whatever started it, else clamped for a
 * run's session, else the one given.
 */
export function confineRunEmployee(session: Keyed & Pick<Session, "engine" | "model"> & { id?: string }, employee: Employee | undefined): Employee | undefined {
  const held = heldEmployeeFor(session, employee ?? (isCalendarRunSession(session) ? { ...SCHEDULER, engine: session.engine } : undefined));
  if (held) return held;
  if (!isCalendarRunSession(session)) return employee;
  const { remoteHost: _host, remoteUser: _user, remoteCwd: _cwd, ...local } = employee ?? { ...SCHEDULER, engine: session.engine };
  return {
    ...local,
    engine: session.engine,
    model: session.model ?? undefined,
    mcp: false,
    hundredfoldMcp: false,
    toolset: "calendar-run",
    cliFlags: session.engine === "claude" ? [...CLAUDE_WALK_FLAGS] : [...OPENCODE_WALK_FLAGS],
  };
}
