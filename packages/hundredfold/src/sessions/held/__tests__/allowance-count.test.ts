import { afterEach, describe, expect, it } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { chatTurnsWithoutCost, spendOfPerson } from "../../../calendar/runs/spend.js";
import { setOwnerTimeZone } from "../../../calendar/store.js";
import { initDb, __closeDbForTest } from "../../../shared/db.js";
import type { HundredfoldConfig } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { createWorkItem } from "../../../work-items/store.js";
import { archiveSession, createSession, deleteSession } from "../../registry.js";
import { monthOfPerson } from "../allowance-month.js";

/**
 * T116, the count (call C96): what a board member's employees cost in a month, as the one function per person says it. A member's
 * chats, Todo work and scheduler runs together, each turn in the month it ran, by what it cost.
 */

const config = {} as HundredfoldConfig;
const NOW = Date.UTC(2026, 11, 17, 12);
const day = (month: number, d: number, hour = 12): number => Date.UTC(2026, month, d, hour);
const MONTH = monthOfPerson(initDb(), config, "user:nobody", NOW);

let n = 0;
const made: string[] = [];
const member = (): string => memberIdentity(createUser(initDb(), { email: `count-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);

/** A chat of one of the person's own employees, as the write that makes a session records it. */
function chat(person: string, employee = "their-employee"): string {
  const { id } = createSession({ engine: "claude", source: "web", sourceRef: `count-${Math.random()}`, employee } as never);
  made.push(id);
  initDb().prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, ?, 'their-board', ?, ?)")
    .run(id, employee, person, new Date(NOW).toISOString());
  return id;
}

/** What the turn ledger records for a turn: one row for each model that answered, `cost` null for a turn nobody could price. */
function turn(sessionId: string, cost: number | null, at: number, extra: Array<number | null> = []): void {
  const turnId = `t${n += 1}`;
  [cost, ...extra].forEach((rowCost, index) => {
    initDb().prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'claude', 'sonnet', NULL, 'web', ?, ?, ?, 10, 1)")
      .run(turnId, sessionId, at, index === 0 ? 1 : 0, rowCost);
  });
}

function run(owner: string, cost: number, at: number, sessionId: string | null = null): void {
  initDb().prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, cost_usd, session_id) VALUES (?, ?, 'manual', 'applied', 'f', ?, ?, ?)")
    .run(`run_count_${n += 1}`, owner, new Date(at).toISOString(), cost, sessionId);
}

const spend = (person: string) => spendOfPerson(initDb(), person, MONTH.since);

afterEach(() => { for (const id of made.splice(0)) deleteSession(id); });

describe("what a board member's employees cost this month", () => {
  it("is their chats, their Todo work and their scheduler runs together", () => {
    const person = member();
    // A chat, and a chat that is the work on a Todo: both are sessions of the person's own employee.
    turn(chat(person), 0.5, day(11, 3));
    const todoWork = chat(person, "their-other-employee");
    initDb().prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(createWorkItem({ title: "A Todo their employee works on" }).id, todoWork);
    turn(todoWork, 0.25, day(11, 4));
    run(person, 0.125, day(11, 5));
    expect(spend(person)).toMatchObject({ costUsd: 0.875, chatsCostUsd: 0.75, runsCostUsd: 0.125, chats: 2, runs: 1 });
  });

  it("counts a run once: a run's own session is in the runs' figure and not the chats'", () => {
    const person = member();
    const session = chat(person);
    run(person, 0.4, day(11, 2), session);
    turn(session, 0.4, day(11, 2));
    expect(spend(person)).toMatchObject({ costUsd: 0.4, runsCostUsd: 0.4, chatsCostUsd: 0 });
  });

  it("counts a turn in the month it ran: a chat begun last month has this month's turns in this month and no others", () => {
    const person = member();
    const old = chat(person);
    initDb().prepare("UPDATE sessions SET created_at = ? WHERE id = ?").run(new Date(day(10, 20)).toISOString(), old);
    turn(old, 5, day(10, 20));
    turn(old, 7, day(10, 30, 23));
    turn(old, 0.3, day(11, 3));
    turn(old, 0.2, day(11, 16));
    expect(spend(person)).toMatchObject({ costUsd: 0.5, chatsCostUsd: 0.5, chats: 1 });
    // Last month's own figure is what it was then.
    const november = monthOfPerson(initDb(), config, person, day(10, 25));
    expect(spendOfPerson(initDb(), person, november.since).chatsCostUsd).toBeCloseTo(12.5, 9);
  });

  it("is somebody else's alone: another person's chats and an ordinary employee's chat are not theirs", () => {
    const [mine, theirs] = [member(), member()];
    turn(chat(theirs), 9, day(11, 3));
    turn(createSession({ engine: "claude", source: "web", sourceRef: `count-${Math.random()}`, employee: "alice" } as never).id, 8, day(11, 3));
    turn(chat(mine), 0.1, day(11, 3));
    expect(spend(mine)).toMatchObject({ costUsd: 0.1, chats: 1 });
  });

  it("stays spent when the chat is deleted, or archived, or its employee was removed", () => {
    const person = member();
    const deleted = chat(person);
    const archived = chat(person);
    const removed = chat(person, "removed-employee");
    turn(deleted, 1, day(11, 3));
    turn(archived, 2, day(11, 3));
    turn(removed, 4, day(11, 3));
    expect(spend(person).costUsd).toBe(7);
    expect(deleteSession(deleted)).toBe(true);
    expect(archiveSession(archived)?.archivedAt).not.toBeNull();
    // `their-employee` and `removed-employee` have no row in the roster or in `personal_employees`: they are gone as far as anything knows.
    expect(initDb().prepare("SELECT COUNT(*) FROM personal_employees WHERE employee IN ('removed-employee', 'their-employee')").pluck().get()).toBe(0);
    expect(spend(person)).toMatchObject({ costUsd: 7, chats: 3 });
  });

  it("survives a restart: it is read from what is stored, and nothing is kept in memory", () => {
    const person = member();
    turn(chat(person), 3, day(11, 3));
    run(person, 1, day(11, 4));
    __closeDbForTest();
    expect(spend(person)).toMatchObject({ costUsd: 4, chatsCostUsd: 3, runsCostUsd: 1 });
  });
});

describe("a turn whose cost is not known", () => {
  it("is not free: it is counted apart, and leaves the figure as it was", () => {
    const person = member();
    const session = chat(person);
    turn(session, 0.5, day(11, 3));
    turn(session, null, day(11, 4));
    expect(spend(person).costUsd).toBe(0.5);
    expect(chatTurnsWithoutCost(initDb(), person, MONTH.since)).toBe(1);
  });

  it("is a turn none of whose rows has a cost: a turn that more than one model answered, with a cost on one, is known", () => {
    const person = member();
    turn(chat(person), 0.4, day(11, 3), [null]);
    expect(chatTurnsWithoutCost(initDb(), person, MONTH.since)).toBe(0);
    turn(chat(person), null, day(11, 3), [null]);
    expect(chatTurnsWithoutCost(initDb(), person, MONTH.since)).toBe(1);
  });

  it("is of this month alone, and of this person alone", () => {
    const [mine, theirs] = [member(), member()];
    turn(chat(mine), null, day(10, 28));
    turn(chat(theirs), null, day(11, 4));
    expect(chatTurnsWithoutCost(initDb(), mine, MONTH.since)).toBe(0);
    expect(chatTurnsWithoutCost(initDb(), theirs, MONTH.since)).toBe(1);
  });

  it("is a turn that happened: a record with no turn in it and no cost is nothing", () => {
    const person = member();
    initDb().prepare("INSERT INTO turn_usage (turn_id, session_id, engine, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES ('between', ?, 'claude', 'web', ?, 0, NULL, 10, 1)").run(chat(person), day(11, 3));
    expect(chatTurnsWithoutCost(initDb(), person, MONTH.since)).toBe(0);
  });
});

describe("the month", () => {
  it("is the calendar's person's own: in their time zone, from the 1st to the 1st", () => {
    const person = member();
    const at = Date.UTC(2026, 0, 31, 23);
    const utc = monthOfPerson(initDb(), { calendar: { timeZone: "UTC" } } as HundredfoldConfig, person, at);
    expect([utc.since, utc.startsAgain, utc.zone]).toEqual(["2026-01-01T00:00:00.000Z", "2026-02-01", "UTC"]);
    // Where it is already February (13:00 on the 1st), the month has moved on, and a turn of 23:00 UTC on the 31st is in it.
    setOwnerTimeZone(initDb(), person, "Pacific/Auckland");
    const auckland = monthOfPerson(initDb(), config, person, at);
    expect([auckland.since, auckland.startsAgain, auckland.zone]).toEqual(["2026-01-31T11:00:00.000Z", "2026-03-01", "Pacific/Auckland"]);
    turn(chat(person), 2, Date.UTC(2026, 0, 31, 11, 30));
    turn(chat(person), 1, Date.UTC(2026, 0, 31, 10, 30));
    expect(spendOfPerson(initDb(), person, auckland.since).chatsCostUsd).toBe(2);
  });

  it("ends on the 1st of the next, whatever the month's length, and the year's", () => {
    const person = member();
    const starts = [[Date.UTC(2026, 1, 10), "2026-03-01"], [Date.UTC(2028, 1, 10), "2028-03-01"], [Date.UTC(2026, 3, 10), "2026-05-01"], [Date.UTC(2026, 11, 31, 20), "2027-01-01"]] as const;
    for (const [at, next] of starts) expect(monthOfPerson(initDb(), { calendar: { timeZone: "UTC" } } as HundredfoldConfig, person, at).startsAgain).toBe(next);
  });
});
