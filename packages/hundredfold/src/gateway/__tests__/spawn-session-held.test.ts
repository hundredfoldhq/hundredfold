import { afterEach, describe, expect, it } from "vitest";
import { createUser } from "../../accounts/users.js";
import { initDb } from "../../shared/db.js";
import { memberIdentity } from "../../work-items/member-identity.js";
import { deleteSession } from "../../sessions/registry.js";
import { getHold } from "../../sessions/held/held-sessions.js";
import { spawnInput } from "../../calendar/runs/session.js";
import { spawnSession } from "../spawn-session.js";
import type { ApiContext } from "../types.js";

/**
 * A spawn is held when the person it is for is a board member: the session row and its hold are written together, from the
 * input the scheduler gives for a run on that calendar. Without the hold carried through, the run would start unheld.
 */

const context = {
  getConfig: () => ({
    gateway: {}, engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } }, sessions: {},
    mcp: { browser: { enabled: false }, gateway: { enabled: false } }, portal: { portalName: "COO" },
  }),
} as unknown as ApiContext;

const made: string[] = [];
afterEach(() => { for (const id of made.splice(0)) deleteSession(id); });

const person = (role: "owner" | "member") => {
  const user = createUser(initDb(), { email: `spawn-held-${Math.random()}@example.test`, displayName: "p", passwordHash: null, createdBy: "test", instanceRole: role });
  return memberIdentity(user.id);
};

async function runOn(owner: string) {
  const input = spawnInput(
    { runId: `run-${Math.random()}`, owner, trigger: "manual", rules: "" },
    { employee: undefined, engine: "claude", model: undefined, effort: undefined },
    () => {},
  );
  const outcome = await spawnSession(context, { ...input, awaitFirstMessage: true });
  if (outcome.ok) made.push(outcome.session.id);
  return outcome;
}

describe("a spawn for a run on a calendar", () => {
  it("is held, with its own two tools, when the calendar is a board member's", async () => {
    const owner = person("member");
    const outcome = await runOn(owner);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(getHold(outcome.session.id)).toMatchObject({ person: owner, toolset: "calendar-run", closedAt: null });
  });

  it("is not held when the calendar is an owner's", async () => {
    const outcome = await runOn(person("owner"));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(getHold(outcome.session.id)).toBeUndefined();
  });
});
