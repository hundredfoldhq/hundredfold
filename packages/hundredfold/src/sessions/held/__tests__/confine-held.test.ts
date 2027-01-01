import { afterEach, describe, expect, it } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { CLAUDE_WALK_FLAGS, OPENCODE_WALK_FLAGS } from "../../../board-walk/confinement-flags.js";
import { confineRunEmployee, isConfinedTurn, RUN_SESSION_KEY_PREFIX } from "../../../calendar/runs/confine.js";
import { initDb } from "../../../shared/db.js";
import type { Employee } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../../work-items/operator-assignee.js";
import { spawnInput } from "../../../calendar/runs/session.js";
import { createSession, deleteSession } from "../../registry.js";
import { chooseSubstituteOrReason } from "../../rate-limit-substitute.js";
import { HELD_CLAUDE_FLAGS } from "../flags.js";
import { getHold } from "../held-sessions.js";

const made: string[] = [];
afterEach(() => { for (const id of made.splice(0)) deleteSession(id); });
const session = (extra: Parameters<typeof createSession>[0] extends infer T ? Partial<T> : never) => {
  const created = createSession({ engine: "claude", source: "web", sourceRef: `c-${Math.random()}`, ...extra } as Parameters<typeof createSession>[0]);
  made.push(created.id);
  return created;
};
const member = () => memberIdentity(createUser(initDb(), { email: `confine-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
const employee: Employee = { name: "helper", displayName: "Helper", department: "personal", rank: "employee", engine: "claude", persona: "You help.", remoteHost: "elsewhere", mcp: true };
const runner = { employee: undefined, engine: "claude", model: undefined, effort: undefined };

describe("what a turn runs as", () => {
  it("clamps a held session to the held toolset, whatever started it, and drops what the agent's file adds", () => {
    const held = session({ source: "cron", held: { person: member(), toolset: "held-chat", tools: ["held_check"] }, employee: "helper" });
    const turn = confineRunEmployee(held, employee)!;
    expect(turn).toMatchObject({ toolset: "held-chat", mcp: false, hundredfoldMcp: false, cliFlags: [...HELD_CLAUDE_FLAGS], persona: "You help." });
    expect(turn.remoteHost).toBeUndefined();
  });

  it("clamps a scheduler run on a member's calendar to the run's own two tools, held", () => {
    const person = member();
    const input = spawnInput({ runId: "r1", owner: person, trigger: "edit", rules: "" }, runner as never, () => {});
    expect(input.held).toMatchObject({ person, toolset: "calendar-run" });
    expect(input.held?.tools).toEqual(["calendar_run_context", "calendar_run_submit"]);
    const run = session({ held: input.held, sourceRef: `${RUN_SESSION_KEY_PREFIX}r1`, source: "calendar" });
    expect(confineRunEmployee(run, undefined)).toMatchObject({ toolset: "calendar-run", cliFlags: [...HELD_CLAUDE_FLAGS] });
    expect(getHold(run.id)?.person).toBe(person);
  });

  it("leaves a scheduler run on the operator's calendar as it was: confined, not held", () => {
    const input = spawnInput({ runId: "r2", owner: OPERATOR_ASSIGNEE, trigger: "edit", rules: "" }, runner as never, () => {});
    expect(input.held).toBeUndefined();
    const run = session({ sourceRef: `${RUN_SESSION_KEY_PREFIX}r2`, source: "calendar" });
    expect(isConfinedTurn(run)).toBe(true);
    expect(confineRunEmployee(run, undefined)).toMatchObject({ toolset: "calendar-run", cliFlags: [...CLAUDE_WALK_FLAGS] });
    expect(confineRunEmployee({ ...run, engine: "opencode" }, undefined)?.cliFlags).toEqual([...OPENCODE_WALK_FLAGS]);
  });

  it("leaves an ordinary session's agent as it was", () => {
    const ordinary = session({ employee: "helper" });
    expect(confineRunEmployee(ordinary, employee)).toBe(employee);
  });

  it("never moves a held session to another engine, as a confined turn is not", () => {
    const held = session({ held: { person: member(), toolset: "held-chat", tools: ["held_check"] } });
    const input = { session: held, config: {}, remoteTarget: undefined } as never;
    expect(chooseSubstituteOrReason(input)).toEqual({});
  });
});
