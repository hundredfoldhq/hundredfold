import type { Employee, Session } from "../../shared/types.js";
import { getHold, type HeldRecord } from "./held-sessions.js";
import { HELD_CLAUDE_FLAGS, HELD_OPENCODE_FLAGS, isHeldEngine } from "./flags.js";

/**
 * Who a held session's turn runs as: its employee's name, display name, persona, and the session's engine and model,
 * and nothing else of the employee's file (no remote host, no servers, no flags, no environment). The toolset is the
 * one the session was held to.
 */
export function heldEmployee(session: Pick<Session, "engine" | "model">, employee: Employee | undefined, hold: Pick<HeldRecord, "toolset">): Employee {
  const base = employee ?? { name: "assistant", displayName: "Assistant", department: "personal", rank: "employee" as const, engine: session.engine, persona: "" };
  return {
    name: base.name,
    displayName: base.displayName,
    department: base.department,
    rank: base.rank,
    persona: base.persona,
    engine: session.engine,
    model: session.model ?? undefined,
    mcp: false,
    hundredfoldMcp: false,
    toolset: hold.toolset,
    cliFlags: isHeldEngine(session.engine) && session.engine === "opencode" ? [...HELD_OPENCODE_FLAGS] : [...HELD_CLAUDE_FLAGS],
  };
}

/** The held employee for this session's turn, or undefined when it is not held. */
export function heldEmployeeFor(session: Pick<Session, "engine" | "model"> & { id?: string }, employee: Employee | undefined): Employee | undefined {
  const hold = session.id ? getHold(session.id) : undefined;
  return hold ? heldEmployee(session, employee, hold) : undefined;
}
