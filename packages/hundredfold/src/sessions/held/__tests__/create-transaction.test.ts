import { afterEach, describe, expect, it, vi } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { createSession, deleteSession } from "../../registry.js";
import { peopleOf, NOBODY_BEHIND, NOTE_NOBODY } from "../../../calendar/privacy/session-people.js";
import { getHold } from "../held-sessions.js";

/**
 * Who is behind a session and whether it is held are written in the one write that makes the session: if either cannot be
 * written, there is no session, and nothing of the other is left behind.
 */

const fails = vi.hoisted(() => ({ people: false, hold: false }));
vi.mock("../../../calendar/privacy/session-people.js", async (original) => {
  const real = await original<typeof import("../../../calendar/privacy/session-people.js")>();
  return { ...real, startPeople: (...args: Parameters<typeof real.startPeople>) => { if (fails.people) throw new Error("who is behind it could not be written"); return real.startPeople(...args); } };
});
vi.mock("../held-sessions.js", async (original) => {
  const real = await original<typeof import("../held-sessions.js")>();
  return { ...real, recordHold: (...args: Parameters<typeof real.recordHold>) => { if (fails.hold) throw new Error("the hold could not be written"); return real.recordHold(...args); } };
});

const db = () => initDb();
const count = (sql: string): number => db().prepare(sql).pluck().get() as number;
const made: string[] = [];
const grant = () => ({ person: memberIdentity(createUser(db(), { email: `transaction-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id), toolset: "held-chat" as const, tools: ["held_check"] });
const make = (sourceRef: string) => {
  const created = createSession({ engine: "claude", source: "web", sourceRef, held: grant(), people: NOBODY_BEHIND, noteBehind: NOTE_NOBODY });
  made.push(created.id);
  return created;
};

afterEach(() => {
  fails.people = false;
  fails.hold = false;
  for (const id of made.splice(0)) deleteSession(id);
});

describe("the write that makes a session", () => {
  it("saves the session, who is behind it and its hold together", () => {
    const created = make(`transaction-${Math.random()}`);
    expect(peopleOf(db(), created.id)).toEqual(["nobody"]);
    expect(getHold(created.id)).toMatchObject({ toolset: "held-chat", closedAt: null });
  });

  it("leaves no session and no hold when who is behind it cannot be saved", () => {
    const ref = `transaction-people-${Math.random()}`;
    const [sessions, holds, people] = [count("SELECT COUNT(*) FROM sessions"), count("SELECT COUNT(*) FROM held_sessions"), count("SELECT COUNT(*) FROM session_people")];
    fails.people = true;
    expect(() => make(ref)).toThrow(/who is behind it/);
    expect([count("SELECT COUNT(*) FROM sessions"), count("SELECT COUNT(*) FROM held_sessions"), count("SELECT COUNT(*) FROM session_people")]).toEqual([sessions, holds, people]);
  });

  it("leaves no session and nobody behind it when its hold cannot be saved", () => {
    const ref = `transaction-hold-${Math.random()}`;
    const [sessions, holds, people] = [count("SELECT COUNT(*) FROM sessions"), count("SELECT COUNT(*) FROM held_sessions"), count("SELECT COUNT(*) FROM session_people")];
    fails.hold = true;
    expect(() => make(ref)).toThrow(/the hold could not be written/);
    expect([count("SELECT COUNT(*) FROM sessions"), count("SELECT COUNT(*) FROM held_sessions"), count("SELECT COUNT(*) FROM session_people")]).toEqual([sessions, holds, people]);
  });
});
