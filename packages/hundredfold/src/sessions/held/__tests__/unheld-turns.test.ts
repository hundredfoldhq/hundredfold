import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser, updateUser } from "../../../accounts/users.js";
import { recordPersonalEmployee } from "../../../calendar/privacy/personal-employees.js";
import { initDb } from "../../../shared/db.js";
import type { EngineResult, EngineRunOpts, HundredfoldConfig } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../../work-items/operator-assignee.js";
import { createSession, deleteSession } from "../../registry.js";
import { timedEngine } from "../../run-timed.js";
import { runEngineAttempt } from "../../turn/engine-run.js";
import { removeHeldFolders } from "../folder.js";
import { allowMember } from "../member-allowance.js";
import { writeGate } from "../version-gate.js";

/**
 * A person's own employee runs for somebody who is not an owner only as a held session. An owner who was made a member keeps
 * chats with their own employee that were made unheld; none of them takes a turn, on any path that reaches an engine.
 */

const config = vi.hoisted(() => ({ value: { engines: { claude: { model: "sonnet" }, opencode: { mode: "server" } } } as unknown as HundredfoldConfig }));
vi.mock("../../../shared/config.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../shared/config.js")>()), loadConfig: () => config.value }));
vi.mock("../../../engines/engine-version.js", () => ({ readEngineVersion: () => "2.1.348" }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

const db = () => initDb();
const made: string[] = [];
const rows: string[] = [];
let n = 0;

const account = (role: "owner" | "member") => createUser(db(), { email: `unheld-${Math.random()}@example.test`, displayName: "p", passwordHash: null, instanceRole: role, createdBy: "test" });
/** An employee of this person, and a chat with it made as the person was then: `held` is how the gateway makes it for a member. */
function chatOf(person: string, opts: { held?: boolean } = {}) {
  const employee = `unheld-employee-${++n}-${Math.random().toString(36).slice(2, 7)}`;
  recordPersonalEmployee(db(), { employee, department: "a-personal-board", person, fingerprint: "f" });
  rows.push(employee);
  const created = createSession({ engine: "claude", source: "web", sourceRef: `unheld-${Math.random()}`, employee,
    ...(opts.held ? { held: { person, toolset: "held-chat" as const, tools: ["held_check"] } } : {}) });
  made.push(created.id);
  // A session of an owner's employee is made unheld by the gateway; a held one is written with its person as it is now.
  if (!opts.held) db().prepare("DELETE FROM held_sessions WHERE session_id = ?").run(created.id);
  return { id: created.id, employee };
}

beforeEach(() => { db().exec("DELETE FROM held_engine_checks"); writeGate("claude", "2.1.348", "passed"); });
afterEach(() => {
  for (const id of made.splice(0)) { deleteSession(id); removeHeldFolders(id); }
  for (const name of rows.splice(0)) db().prepare("DELETE FROM personal_employees WHERE employee = ?").run(name);
});

const answered: EngineResult = { sessionId: "e", result: "ok" };
const opts = (sessionId: string): EngineRunOpts => ({ prompt: "hello", cwd: "/somewhere", sessionId });

describe("a person's own employee's chat with no hold", () => {
  it("runs while its person is an owner", async () => {
    const owner = account("owner");
    const { id } = chatOf(memberIdentity(owner.id));
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    await timedEngine(engine).run(opts(id));
    expect(engine.run).toHaveBeenCalledOnce();
  });

  it("runs for the operator", async () => {
    const { id } = chatOf(OPERATOR_ASSIGNEE);
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    await timedEngine(engine).run(opts(id));
    expect(engine.run).toHaveBeenCalledOnce();
  });

  it("does not run once its person is a member: an owner who was made one", async () => {
    const person = account("owner");
    const { id } = chatOf(memberIdentity(person.id));
    updateUser(db(), person.id, { instanceRole: "member" });
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    expect(await timedEngine(engine).run(opts(id))).toMatchObject({ result: "", error: expect.stringMatching(/not made held/) });
    expect(engine.run).not.toHaveBeenCalled();
  });

  it("does not run once its person has no active account, or no account at all", async () => {
    const person = account("owner");
    const { id } = chatOf(memberIdentity(person.id));
    updateUser(db(), person.id, { status: "disabled" });
    const deleted = account("owner");
    const gone = chatOf(memberIdentity(deleted.id));
    db().prepare("DELETE FROM users WHERE id = ?").run(deleted.id);
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    for (const chat of [id, gone.id]) expect(await timedEngine(engine).run(opts(chat))).toMatchObject({ error: expect.stringMatching(/not made held/) });
    expect(engine.run).not.toHaveBeenCalled();
  });

  it("is refused the second time when its person was demoted while the turn waited for a usage limit to lift", async () => {
    const person = account("owner");
    const { id } = chatOf(memberIdentity(person.id));
    const engine = { name: "claude", run: vi.fn().mockResolvedValue({ sessionId: "e", result: "", rateLimit: { resetsAt: Date.now() + 60_000 } }) };
    await timedEngine(engine).run(opts(id));
    expect(engine.run).toHaveBeenCalledTimes(1);
    updateUser(db(), person.id, { instanceRole: "member" });
    expect(await timedEngine(engine).run(opts(id))).toMatchObject({ error: expect.stringMatching(/not made held/) });
    expect(engine.run).toHaveBeenCalledTimes(1);
  });

  it("is judged from the employee's row alone: a file that names nobody's department changes nothing", async () => {
    const person = account("member");
    const { id } = chatOf(memberIdentity(person.id));
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    expect(await timedEngine(engine).run(opts(id))).toMatchObject({ error: expect.stringMatching(/not made held/) });
  });
});

describe("a held chat of a member's own employee", () => {
  it("is let through to the hold's own checks, and an ordinary employee's chat is left alone", async () => {
    const person = memberIdentity(account("member").id);
    // A member's employees take turns only once their owners have allowed them.
    allowMember(db(), person, { limitUsd: 100, engines: ["claude"], models: ["sonnet"], account: null }, "@operator");
    const { id } = chatOf(person, { held: true });
    const engine = { name: "claude", run: vi.fn().mockResolvedValue(answered) };
    await timedEngine(engine).run(opts(id));
    expect(engine.run).toHaveBeenCalledOnce();
    const ordinary = createSession({ engine: "claude", source: "web", sourceRef: `unheld-ordinary-${Math.random()}`, employee: "an-ordinary-employee" });
    made.push(ordinary.id);
    await timedEngine(engine).run(opts(ordinary.id));
    expect(engine.run).toHaveBeenCalledTimes(2);
  });
});

/**
 * Everything that runs a turn (a message, a scheduled delivery, a resume, a retry after a usage limit, the queue, a restart's
 * resume, a stand-in engine) ends in `timedEngine(...).run`, which asks the hold: the turn runner, the retry and the stand-in's
 * run are the only three that call it, and the retry's wait is the case above where the person is demoted between two tries.
 */
describe("every path that runs a turn", () => {
  const refusedAt = /not made held/;
  const demoted = () => {
    const person = account("owner");
    const chat = chatOf(memberIdentity(person.id));
    updateUser(db(), person.id, { instanceRole: "member" });
    return chat;
  };

  it("a turn of the turn runner: a message, a scheduled delivery, a resume, a queued message and a restart's resume", async () => {
    const { id, employee } = demoted();
    const run = vi.fn().mockResolvedValue(answered);
    const session = { id, employee, engine: "claude" } as never;
    const attempt = await runEngineAttempt({
      input: { session, attachments: [], employee: undefined, attemptToken: "t", config: {} } as never,
      plan: { engine: { name: "claude", run }, engineConfig: {}, promptToRun: "hi", runtimeSource: "web", resumeSessionId: "an-engine-session",
        prepareContext: () => ({ systemPrompt: "sys", fingerprint: "f", refresh: undefined }) } as never,
      surface: { notice: async () => {} } as never, heartbeat: { beat() {} } as never, partialStream: { finish() {}, persist() {} } as never,
      turnStartedAt: Date.now(), model: undefined,
    });
    expect(attempt.result).toMatchObject({ result: "", error: expect.stringMatching(refusedAt) });
    expect(run).not.toHaveBeenCalled();
  });

  it("no other code reaches an engine: only the three calls above run one, each through the one place", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = path.resolve(here, "../../..");
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "__tests__" || entry.name === "node_modules") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".ts") && /\btimedEngine\(|\brunTimed\(/.test(fs.readFileSync(full, "utf-8"))) callers.push(path.relative(src, full));
      }
    };
    walk(src);
    expect(callers.sort()).toEqual(["sessions/fallback-link-run.ts", "sessions/rate-limit-handler.ts", "sessions/run-timed.ts", "sessions/turn/engine-run.ts"]);
  });
});
