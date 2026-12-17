import { describe, expect, it, vi } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import type { HundredfoldConfig } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { checkMemberTurn, tellOwnersOnce, type MemberTurn, type TurnRefusal } from "../allowance-check.js";
import { monthOfPerson } from "../allowance-month.js";
import { HOLD_CHECK_PERSON } from "../held-sessions.js";
import { allowMember, readAllowance, turnOffMember } from "../member-allowance.js";
import { setOwnerTimeZone } from "../../../calendar/store.js";

/**
 * T116, the check before a turn (call C96): off until an owner allows it, a limit that stops chats, Todo work and scheduler runs
 * together, a turn of unknown cost that is not free, and a member who was never allowed having the scheduler as it is.
 */

const config = { calendar: { timeZone: "UTC" } } as HundredfoldConfig;
const NOW = Date.UTC(2026, 11, 17, 12);
const FIRST_OF_JANUARY = "Fri 1 Jan";
const GOOD = { limitUsd: 10, engines: ["claude" as const], models: ["claude-sonnet-4-5"], account: null };

let n = 0;
const member = (): string => memberIdentity(createUser(initDb(), { email: `check-${Math.random()}@example.test`, displayName: "Mel", passwordHash: null, createdBy: "test" }).id);
const allowed = (extra: Partial<typeof GOOD> = {}): string => { const person = member(); allowMember(initDb(), person, { ...GOOD, ...extra }, "@operator", new Date(NOW - 86_400_000).toISOString()); return person; };

function spendOn(person: string, cost: number | null, at = NOW, extra: Array<number | null> = []): void {
  const db = initDb();
  const id = `check-chat-${n += 1}`;
  db.prepare("INSERT INTO sessions (id, engine, source, source_ref, session_key, created_at, last_activity, status) VALUES (?, 'claude', 'web', ?, ?, ?, ?, 'idle')")
    .run(id, `web:${id}`, `web:${id}`, new Date(at).toISOString(), new Date(at).toISOString());
  db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(id, person, new Date(at).toISOString());
  [cost, ...extra].forEach((rowCost, index) => {
    db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'claude', 'sonnet', 'web', ?, ?, ?, 10, 1)").run(id, id, at, index === 0 ? 1 : 0, rowCost);
  });
}

const chat = (person: string, extra: Partial<MemberTurn> = {}): MemberTurn => ({ person, toolset: "held-chat", engine: "claude", model: "claude-sonnet-4-5", ...extra });
const scheduler = (person: string): MemberTurn => ({ person, toolset: "calendar-run", engine: "claude", model: undefined });
const verdict = (turn: MemberTurn, now = NOW) => checkMemberTurn(initDb(), config, turn, now);
const refusal = (turn: MemberTurn, now = NOW): TurnRefusal => {
  const result = verdict(turn, now);
  if (result.ok) throw new Error("expected a refusal");
  return result;
};

describe("a member's employees", () => {
  it("are off until an owner allows them: a chat and Todo work do not start, and the scheduler runs as it does", () => {
    const person = member();
    expect(refusal(chat(person))).toMatchObject({ reason: "not-allowed", message: expect.stringMatching(/not turned on/) });
    expect(verdict(scheduler(person))).toEqual({ ok: true });
  });

  it("run once allowed, within the limit and on an engine and a model that were ticked", () => {
    const person = allowed();
    spendOn(person, 9.99);
    expect(verdict(chat(person))).toEqual({ ok: true });
    expect(verdict(scheduler(person))).toEqual({ ok: true });
  });

  it("stop at the limit, with the day they start again, for a chat, Todo work and a scheduler run alike", () => {
    const person = allowed({ limitUsd: 5 });
    spendOn(person, 5);
    for (const turn of [chat(person), scheduler(person)]) {
      expect(refusal(turn)).toMatchObject({ reason: "limit", startsAgain: "2027-01-01", message: expect.stringContaining(`until ${FIRST_OF_JANUARY}`) });
    }
  });

  it("are stopped by a run's cost as much as a chat's: the figure is the two together", () => {
    const person = allowed({ limitUsd: 1 });
    spendOn(person, 0.6);
    expect(verdict(chat(person))).toEqual({ ok: true });
    initDb().prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, cost_usd) VALUES (?, ?, 'manual', 'applied', 'f', ?, 0.4)")
      .run(`run_check_${n += 1}`, person, new Date(NOW - 3600_000).toISOString());
    expect(refusal(chat(person)).reason).toBe("limit");
    expect(refusal(scheduler(person)).reason).toBe("limit");
  });

  it("start again with the month: last month's spend is not this month's", () => {
    const person = allowed({ limitUsd: 5 });
    spendOn(person, 50, Date.UTC(2026, 10, 20));
    expect(verdict(chat(person))).toEqual({ ok: true });
    spendOn(person, 5, Date.UTC(2026, 11, 1, 0, 30));
    expect(refusal(chat(person)).reason).toBe("limit");
    expect(verdict(chat(person), Date.UTC(2027, 0, 1, 0, 30))).toEqual({ ok: true });
  });

  it("are stopped outright by a limit of 0, with nothing spent", () => {
    const person = allowed({ limitUsd: 0 });
    expect(refusal(chat(person)).reason).toBe("limit");
    expect(refusal(scheduler(person)).reason).toBe("limit");
  });

  it("are asked in the month of the person's own time zone", () => {
    const [aucklander, londoner] = [allowed({ limitUsd: 5 }), allowed({ limitUsd: 5 })];
    setOwnerTimeZone(initDb(), aucklander, "Pacific/Auckland");
    // 23:30 on the 31st in Auckland is 10:30 UTC. At 23:00 UTC it is already the next month there, and not yet here.
    for (const person of [aucklander, londoner]) spendOn(person, 6, Date.UTC(2026, 11, 31, 10, 30));
    const now = Date.UTC(2026, 11, 31, 23);
    expect(verdict(chat(aucklander), now)).toEqual({ ok: true });
    expect(refusal(chat(londoner), now).reason).toBe("limit");
  });

  it("do not start on an engine or a model the owners did not tick, and a member's own pick cannot add one", () => {
    const person = allowed();
    expect(refusal(chat(person, { engine: "opencode" })).reason).toBe("engine");
    expect(refusal(chat(person, { model: "claude-opus-4-1" })).reason).toBe("model");
    // The scheduler's own run is on the operator's choice of engine and model, not the member's.
    expect(verdict({ ...scheduler(person), engine: "opencode", model: "deepseek-v4" })).toEqual({ ok: true });
  });

  it("take a spelling of a ticked model for it: a dated name and an alias are the same model", () => {
    const person = allowed({ models: ["claude-sonnet-4-5"] });
    expect(verdict(chat(person, { model: "claude-sonnet-4-5-20250929" }))).toEqual({ ok: true });
  });

  it("stop for a turn whose cost is not known, which is not free, until the month is over", () => {
    const person = allowed({ limitUsd: 100 });
    spendOn(person, 0.1);
    spendOn(person, null);
    for (const turn of [chat(person), scheduler(person)]) {
      expect(refusal(turn)).toMatchObject({ reason: "cost-unknown", startsAgain: "2027-01-01", message: expect.stringContaining("not known") });
    }
    expect(verdict(chat(person), Date.UTC(2027, 0, 1, 1))).toEqual({ ok: true });
  });

  it("are cleared of an unknown cost when an owner saves the allowance, as it is or with a higher limit, and only by that", () => {
    const person = allowed({ limitUsd: 100 });
    spendOn(person, null);
    expect(refusal(chat(person)).message).toMatch(/not known.*until an owner saves your allowance, or until Fri 1 Jan/);
    expect(refusal(scheduler(person)).reason).toBe("cost-unknown");
    // Saved unchanged: what ran before it counts at zero.
    allowMember(initDb(), person, { ...GOOD, limitUsd: 100 }, "@operator", new Date(NOW + 1000).toISOString());
    expect(verdict(chat(person), NOW + 2000)).toEqual({ ok: true });
    expect(verdict(scheduler(person), NOW + 2000)).toEqual({ ok: true });
    // A turn after the save is unknown again, and holds again.
    spendOn(person, null, NOW + 5000);
    expect(refusal(chat(person), NOW + 6000).reason).toBe("cost-unknown");
    // Saved with a higher limit.
    allowMember(initDb(), person, { ...GOOD, limitUsd: 200 }, "@operator", new Date(NOW + 7000).toISOString());
    expect(verdict(chat(person), NOW + 8000)).toEqual({ ok: true });
    // Turning off and allowing again is a save too, and the limit still stops what it counted: the known cost stays counted.
    spendOn(person, 200, NOW + 9000);
    expect(refusal(chat(person), NOW + 10_000).reason).toBe("limit");
  });

  it("are cleared by a save made in the same millisecond as the turn: nothing at or before a save holds", () => {
    const person = allowed();
    spendOn(person, null, NOW);
    allowMember(initDb(), person, GOOD, "@operator", new Date(NOW).toISOString());
    expect(verdict(chat(person))).toEqual({ ok: true });
  });

  it("are cleared of a scheduler run whose cost is not known when an owner saves the allowance, and held again by the next", () => {
    const person = allowed({ limitUsd: 100 });
    const run = (id: string, at: number) => initDb().prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, cost_usd, engine, model) VALUES (?, ?, 'manual', 'applied', 'f', ?, 0, 'claude', 'a-model-without-a-price')")
      .run(id, person, new Date(at).toISOString());
    run(`run_check_${n += 1}`, NOW - 3600_000);
    expect(refusal(scheduler(person)).reason).toBe("cost-unknown");
    allowMember(initDb(), person, { ...GOOD, limitUsd: 100 }, "@operator", new Date(NOW).toISOString());
    expect(verdict(scheduler(person), NOW + 1000)).toEqual({ ok: true });
    expect(verdict(chat(person), NOW + 1000)).toEqual({ ok: true });
    run(`run_check_${n += 1}`, NOW + 2000);
    expect(refusal(scheduler(person), NOW + 3000).reason).toBe("cost-unknown");
  });

  it("stop for a finished scheduler run whose cost is not known", () => {
    const person = allowed({ limitUsd: 100 });
    initDb().prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, cost_usd, engine, model) VALUES (?, ?, 'manual', 'applied', 'f', ?, 0, 'claude', 'a-model-without-a-price')")
      .run(`run_check_${n += 1}`, person, new Date(NOW - 3600_000).toISOString());
    expect(refusal(scheduler(person)).reason).toBe("cost-unknown");
  });

  it("are turned off by an owner: no chat or Todo work starts, the limit is kept, and the scheduler goes on within it", () => {
    const person = allowed({ limitUsd: 5 });
    turnOffMember(initDb(), person, "@operator");
    expect(readAllowance(initDb(), person)).toMatchObject({ limitUsd: 5, on: false });
    expect(refusal(chat(person)).reason).toBe("not-allowed");
    expect(verdict(scheduler(person))).toEqual({ ok: true });
    spendOn(person, 5);
    expect(refusal(scheduler(person)).reason).toBe("limit");
  });

  it("are turned off at 0: the scheduler does not run either", () => {
    const person = allowed({ limitUsd: 0 });
    turnOffMember(initDb(), person, "@operator");
    expect(refusal(scheduler(person)).reason).toBe("limit");
  });

  it("are not asked for the engine check's own chats, which belong to nobody", () => {
    expect(verdict({ person: HOLD_CHECK_PERSON, toolset: "held-chat", engine: "claude", model: undefined })).toEqual({ ok: true });
  });

  it("take a lower limit from the next turn on, and a higher one at once", () => {
    const person = allowed({ limitUsd: 10 });
    spendOn(person, 6);
    expect(verdict(chat(person))).toEqual({ ok: true });
    allowMember(initDb(), person, { ...GOOD, limitUsd: 6 }, "@operator");
    expect(refusal(chat(person)).reason).toBe("limit");
    allowMember(initDb(), person, { ...GOOD, limitUsd: 7 }, "@operator");
    expect(verdict(chat(person))).toEqual({ ok: true });
  });

  it("have the month's day in the person's zone for the day they start again", () => {
    expect(monthOfPerson(initDb(), config, member(), NOW).startsAgain).toBe("2027-01-01");
  });
});

describe("the owners are told", () => {
  const limit = (person: string): TurnRefusal => refusal(chat(person));

  it("once in a month for the limit, however many turns it stops, and again in the next month", () => {
    const person = allowed({ limitUsd: 1 });
    spendOn(person, 1);
    const notify = vi.fn((_message: string, onResult: (sent: boolean) => void) => onResult(true));
    const since = monthOfPerson(initDb(), config, person, NOW).since;
    for (let i = 0; i < 3; i += 1) tellOwnersOnce(initDb(), person, limit(person), since, notify);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatch(/Mel's assistants and calendar runs have reached the limit of \$1 for this month.*until Fri 1 Jan/);
    tellOwnersOnce(initDb(), person, limit(person), monthOfPerson(initDb(), config, person, Date.UTC(2027, 0, 5)).since, notify);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("once for a cost that is not known, apart from the limit, and say what an owner can act on", () => {
    const person = allowed({ limitUsd: 100 });
    spendOn(person, null);
    const notify = vi.fn();
    const since = monthOfPerson(initDb(), config, person, NOW).since;
    const unknown = refusal(chat(person));
    tellOwnersOnce(initDb(), person, unknown, since, notify);
    tellOwnersOnce(initDb(), person, unknown, since, notify);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatch(/no known cost this month.*Nothing of theirs starts until Fri 1 Jan/);
  });

  it("again for an unknown cost after an owner cleared the last, and for the limit only when they raised it", () => {
    const person = allowed({ limitUsd: 1 });
    const since = monthOfPerson(initDb(), config, person, NOW).since;
    const notify = vi.fn((_message: string, onResult: (sent: boolean) => void) => onResult(true));
    const said = (reason: "limit" | "cost-unknown"): TurnRefusal => ({ ok: false, reason, message: "", startsAgain: "2027-01-01" });
    const tell = () => { for (const reason of ["limit", "cost-unknown"] as const) tellOwnersOnce(initDb(), person, said(reason), since, notify); };
    tell();
    tell();
    expect(notify).toHaveBeenCalledTimes(2);
    // Saved with the same limit: the unknown cost is cleared, so a new one is told again, and the limit is not.
    allowMember(initDb(), person, { ...GOOD, limitUsd: 1 }, "@operator", new Date(NOW + 1000).toISOString());
    tell();
    expect(notify.mock.calls.map(([message]) => /no known cost/.test(message))).toEqual([false, true, true]);
    // Raised: both are told again.
    allowMember(initDb(), person, { ...GOOD, limitUsd: 2 }, "@operator", new Date(NOW + 2000).toISOString());
    tell();
    expect(notify).toHaveBeenCalledTimes(5);
  });

  it("again if the message did not reach anybody", () => {
    const person = allowed({ limitUsd: 1 });
    spendOn(person, 1);
    const since = monthOfPerson(initDb(), config, person, NOW).since;
    const lost = vi.fn((_message: string, onResult: (sent: boolean) => void) => onResult(false));
    tellOwnersOnce(initDb(), person, limit(person), since, lost);
    const found = vi.fn((_message: string, onResult: (sent: boolean) => void) => onResult(true));
    tellOwnersOnce(initDb(), person, limit(person), since, found);
    expect([lost.mock.calls.length, found.mock.calls.length]).toEqual([1, 1]);
  });

  it("not at all for what the allowance already says: a member who is not allowed, or an engine that was not ticked", () => {
    const notify = vi.fn();
    const person = member();
    tellOwnersOnce(initDb(), person, refusal(chat(person)), "2026-12-01T00:00:00.000Z", notify);
    const ticked = allowed();
    tellOwnersOnce(initDb(), ticked, refusal(chat(ticked, { engine: "opencode" })), "2026-12-01T00:00:00.000Z", notify);
    expect(notify).not.toHaveBeenCalled();
  });
});
