import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { createSession, deleteSession } from "../../registry.js";
import { clearSessionStopped, markSessionStopped } from "../../stopped-marker.js";
import { timedEngine } from "../../run-timed.js";
import { removeHeldFolders } from "../folder.js";
import { allowMember } from "../member-allowance.js";
import { HOLD_CHECK_PERSON } from "../held-sessions.js";
import { takeTurnSlot, turnsOf, TURNS_AT_ONCE } from "../turn-slots.js";
import { writeGate } from "../version-gate.js";

const config = vi.hoisted(() => ({ value: { calendar: { timeZone: "UTC" }, engines: { claude: {}, opencode: { mode: "server" } } } as unknown as HundredfoldConfig }));
vi.mock("../../../shared/config.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../shared/config.js")>()), loadConfig: () => config.value }));
vi.mock("../../../engines/engine-version.js", () => ({ readEngineVersion: () => "2.1.348" }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../operator-notification.js", () => ({ notifyOperatorChannel: (_message: string, onResult?: (sent: boolean) => void) => { onResult?.(true); } }));

/**
 * T116, two turns at once (call C96): a member has at most two turns running, a chat, Todo work and a scheduler run together; the
 * next waits and then runs, in the order it came, and asks the limit again when it does.
 */

const made: string[] = [];
const MODEL = "claude-sonnet-4-5";
let n = 0;

const member = (): string => memberIdentity(createUser(initDb(), { email: `slots-${Math.random()}@example.test`, displayName: "Mel", passwordHash: null, createdBy: "test" }).id);
const allowed = (limitUsd = 100): string => { const person = member(); allowMember(initDb(), person, { limitUsd, engines: ["claude"], models: [MODEL], account: null }, "@operator"); return person; };
const chat = (person: string, toolset: "held-chat" | "calendar-run" = "held-chat"): string => {
  const created = createSession({ engine: "claude", source: "web", sourceRef: `slots-${Math.random()}`, held: { person, toolset, tools: ["held_check"] } } as never);
  made.push(created.id);
  return created.id;
};
const opts = (sessionId: string): EngineRunOpts => ({ prompt: "hello", cwd: "/somewhere/else", sessionId, model: MODEL });

/** An engine whose turns end when the test says so, and which says how many were running at once. */
function slowEngine() {
  const ends: Array<(result: EngineResult) => void> = [];
  const started: string[] = [];
  let running = 0;
  let most = 0;
  const run = vi.fn().mockImplementation((given: EngineRunOpts) => new Promise<EngineResult>((resolve) => {
    started.push(given.sessionId!);
    running += 1;
    most = Math.max(most, running);
    ends.push((result) => { running -= 1; resolve(result); });
  }));
  return { engine: { name: "claude", run }, run, started, end: (index = 0) => ends[index]!({ sessionId: "e", result: `answer ${index}` }), ends, most: () => most };
}

/** What a turn cost, as the turn ledger records it, for a session of the person's. */
function spend(person: string, cost: number): void {
  const db = initDb();
  const id = `slots-spend-${n += 1}`;
  db.prepare("INSERT INTO sessions (id, engine, source, source_ref, session_key, created_at, last_activity, status) VALUES (?, 'claude', 'web', ?, ?, ?, ?, 'idle')")
    .run(id, `web:${id}`, `web:${id}`, new Date().toISOString(), new Date().toISOString());
  db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, 'e', 'd', ?, ?)").run(id, person, new Date().toISOString());
  db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, source, at_ms, turns, cost, input_tokens, output_tokens) VALUES (?, ?, 'claude', 'sonnet', 'web', ?, 1, ?, 10, 1)").run(id, id, Date.now(), cost);
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

beforeEach(() => { initDb().exec("DELETE FROM held_engine_checks"); writeGate("claude", "2.1.348", "passed"); });
afterEach(() => { for (const id of made.splice(0)) { deleteSession(id); removeHeldFolders(id); } });

describe("two turns at once for a member", () => {
  it("lets two run and makes the third wait, then runs it when one ends", async () => {
    const person = allowed();
    const slow = slowEngine();
    const turns = [0, 1, 2].map(() => timedEngine(slow.engine).run(opts(chat(person))));
    await tick();
    expect(slow.run).toHaveBeenCalledTimes(TURNS_AT_ONCE);
    expect(turnsOf(person)).toEqual({ running: 2, waiting: 1 });
    slow.end(0);
    expect(await turns[0]).toMatchObject({ result: "answer 0" });
    await tick();
    expect(slow.run).toHaveBeenCalledTimes(3);
    expect(turnsOf(person)).toEqual({ running: 2, waiting: 0 });
    slow.end(1);
    slow.end(2);
    expect((await Promise.all(turns)).map((result) => result.result)).toEqual(["answer 0", "answer 1", "answer 2"]);
    expect(slow.most()).toBe(2);
    expect(turnsOf(person)).toEqual({ running: 0, waiting: 0 });
  });

  it("counts a chat, Todo work and a scheduler run together, and runs the waiting in the order they came", async () => {
    const person = allowed();
    const slow = slowEngine();
    const sessions = [chat(person), chat(person), chat(person, "calendar-run"), chat(person)];
    const turns = sessions.map((id) => timedEngine(slow.engine).run(opts(id)));
    await tick();
    expect(slow.started).toEqual(sessions.slice(0, 2));
    slow.end(1);
    await tick();
    expect(slow.started).toEqual(sessions.slice(0, 3));
    slow.end(0);
    await tick();
    expect(slow.started).toEqual(sessions);
    slow.end(2);
    slow.end(3);
    await Promise.all(turns);
    expect(slow.most()).toBe(2);
  });

  it("is a member's own two: another member's turns do not wait for them", async () => {
    const [mine, theirs] = [allowed(), allowed()];
    const slow = slowEngine();
    const turns = [mine, mine, mine, theirs, theirs].map((person) => timedEngine(slow.engine).run(opts(chat(person))));
    await tick();
    expect(slow.run).toHaveBeenCalledTimes(4);
    expect([turnsOf(mine), turnsOf(theirs)]).toEqual([{ running: 2, waiting: 1 }, { running: 2, waiting: 0 }]);
    for (let i = 0; i < 5; i += 1) { slow.end(i); await tick(); }
    await Promise.all(turns);
  });

  it("asks the limit again for a turn that waited: reached while one runs and one waits, the waiting one does not start", async () => {
    const person = allowed(1);
    const slow = slowEngine();
    const [first, second, third] = [0, 1, 2].map(() => timedEngine(slow.engine).run(opts(chat(person))));
    await tick();
    // Two turns are running within the limit, and the third waits. While they run, what they cost reaches it.
    expect(turnsOf(person)).toEqual({ running: 2, waiting: 1 });
    spend(person, 1.5);
    slow.end(0);
    // The turn that was running finishes with its answer, whatever the limit did.
    expect(await first).toMatchObject({ result: "answer 0" });
    // The one that waited is refused and never reaches the engine.
    expect(await third).toMatchObject({ result: "", error: expect.stringMatching(/used this month's allowance/) });
    expect(slow.run).toHaveBeenCalledTimes(2);
    slow.end(1);
    expect(await second).toMatchObject({ result: "answer 1" });
    expect(turnsOf(person)).toEqual({ running: 0, waiting: 0 });
  });

  it("does not run a turn whose chat was deleted while it waited, and the slot goes on to the next", async () => {
    const person = allowed();
    const slow = slowEngine();
    const doomed = chat(person);
    const turns = [timedEngine(slow.engine).run(opts(chat(person))), timedEngine(slow.engine).run(opts(chat(person))), timedEngine(slow.engine).run(opts(doomed)), timedEngine(slow.engine).run(opts(chat(person)))];
    await tick();
    expect(deleteSession(doomed)).toBe(true);
    slow.end(0);
    expect(await turns[2]).toMatchObject({ result: "", error: expect.stringMatching(/cannot be found/) });
    await tick();
    expect(slow.run).toHaveBeenCalledTimes(3);
    slow.end(1);
    slow.end(2);
    await Promise.all(turns);
  });

  it("does not run a turn that was stopped while it waited, and the slot goes on to the next", async () => {
    const person = allowed();
    const slow = slowEngine();
    const stopped = chat(person);
    const turns = [timedEngine(slow.engine).run(opts(chat(person))), timedEngine(slow.engine).run(opts(chat(person))), timedEngine(slow.engine).run(opts(stopped)), timedEngine(slow.engine).run(opts(chat(person)))];
    await tick();
    markSessionStopped(stopped);
    slow.end(0);
    expect(await turns[2]).toMatchObject({ result: "", error: expect.stringMatching(/this chat was stopped/) });
    await tick();
    expect(slow.run).toHaveBeenCalledTimes(3);
    expect(slow.started).not.toContain(stopped);
    slow.end(1);
    slow.end(2);
    await Promise.all(turns);
  });

  it("ends a turn stopped while it waited even when the person sends something else straight after, which does run", async () => {
    const person = allowed();
    const slow = slowEngine();
    const stopped = chat(person);
    const turns = [timedEngine(slow.engine).run(opts(chat(person))), timedEngine(slow.engine).run(opts(chat(person))), timedEngine(slow.engine).run(opts(stopped))];
    await tick();
    expect(turnsOf(person)).toEqual({ running: 2, waiting: 1 });
    markSessionStopped(stopped);
    // The message route clears the stop the moment it accepts the next message, and that message's turn takes its place in line.
    clearSessionStopped(stopped);
    const next = timedEngine(slow.engine).run(opts(stopped));
    await tick();
    slow.end(0);
    expect(await turns[2]).toMatchObject({ result: "", error: expect.stringMatching(/this chat was stopped/) });
    await tick();
    expect(slow.started.filter((id) => id === stopped)).toEqual([stopped]);
    slow.end(1);
    slow.end(2);
    expect(await next).toMatchObject({ result: "answer 2" });
    await Promise.all(turns);
  });

  it("does not queue the engine check's own chats, which belong to nobody: three run at once", async () => {
    // The check's chats run exactly while their version is being checked.
    writeGate("claude", "2.1.348", "checking");
    const slow = slowEngine();
    const turns = [0, 1, 2].map(() => timedEngine(slow.engine).run(opts(chat(HOLD_CHECK_PERSON))));
    await tick();
    expect(slow.run).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 3; i += 1) slow.end(i);
    await Promise.all(turns);
    expect(turnsOf(HOLD_CHECK_PERSON)).toEqual({ running: 0, waiting: 0 });
  });

  it("gives the slot back when a turn throws", async () => {
    const person = allowed();
    const broken = { name: "claude", run: vi.fn().mockRejectedValue(new Error("the engine fell over")) };
    await expect(timedEngine(broken).run(opts(chat(person)))).rejects.toThrow("fell over");
    expect(turnsOf(person)).toEqual({ running: 0, waiting: 0 });
  });

  it("gives a refused turn no slot to hold: a turn at the limit does not take one", async () => {
    const person = allowed(0);
    const slow = slowEngine();
    expect(await timedEngine(slow.engine).run(opts(chat(person)))).toMatchObject({ result: "" });
    expect(turnsOf(person)).toEqual({ running: 0, waiting: 0 });
  });
});

describe("a slot", () => {
  it("is freed once, however many times it is given back", async () => {
    const person = "user:slot-twice";
    const [a, b] = [await takeTurnSlot(person), await takeTurnSlot(person)];
    const waiting = takeTurnSlot(person);
    await tick();
    expect(turnsOf(person)).toEqual({ running: 2, waiting: 1 });
    a.release();
    a.release();
    const c = await waiting;
    expect(c.waited).toBe(true);
    expect(turnsOf(person)).toEqual({ running: 2, waiting: 0 });
    b.release();
    c.release();
    expect(turnsOf(person)).toEqual({ running: 0, waiting: 0 });
  });
});
