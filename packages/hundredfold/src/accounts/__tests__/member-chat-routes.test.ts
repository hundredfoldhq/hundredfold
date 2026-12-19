import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardHarness, BoardReply, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-chat-routes-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
// This file is about chats: with the list of attempts unfinished a member cannot make an employee, and the list says so (the open state is in member-employees-make.test.ts).
// A start also asks whether the employee's engine can run, so the tests that start a chat finish the list (the refusals are in member-chat-start-allowance.test.ts).
const attempts = vi.hoisted(() => ({ complete: false }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => {
  const real = await original<object>();
  return Object.defineProperty({ ...real }, "ATTEMPTS_COMPLETE", { get: () => attempts.complete, enumerable: true });
});
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * T117, the routes (call C95): a board member lists, opens, starts, writes in, stops and archives the chats of their own employees that
 * were held from the start, and every other session is, to them, one that does not exist: the same status and the same body as an id
 * nobody made, with no "forbidden" anywhere. Each case is run with a turn running, as well as idle.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let w: typeof import("./personal-world.js");
let s: PersonalWorld;
let cleo: Member;
let bo: Member;
let registry: typeof import("../../sessions/registry.js");
let access: typeof import("../member-chat-access.js");
const kills: string[] = [];

const PLANNER = "cleos-planner";
const SCRIBE = "cleos-scribe";
const BOS = "bos-planner";
const COMPANY = "alice";
const MADE_UP = "11111111-2222-4333-8444-555555555555";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-chat@example.test", "viewer", "ops", "Cleo");
  bo = await h.join("bo-chat@example.test", "collaborator", "ops", "Bo");
  for (const [m, name] of [[cleo, PLANNER], [cleo, SCRIBE], [bo, BOS]] as const) {
    const board = (await h.as(m, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, `user:${m.userId}`, name);
  }
  await w.reloadOrg(h);
  registry = await import("../../sessions/registry.js");
  access = await import("../member-chat-access.js");
  // Owners allow their employees: the limit and the models are a later test's concern, so they are generous.
  for (const m of [cleo, bo]) {
    const put = await world.asOwner(h, s.op, "PUT", `/api/people/${m.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] });
    expect(put.status, put.text).toBe(200);
  }
  // The gateway's engine, which records the turns it is told to end.
  for (const engine of h.context.sessionManager.getEngines().values()) (engine as { kill: (id: string) => void }).kill = (id: string) => { kills.push(id); };
}, 120_000);
afterAll(async () => { await h?.close(); });

const count = (sql: string, ...args: unknown[]): number => h.db.prepare(sql).pluck().get(...args) as number;
const mine = (method: string, url: string, body?: unknown) => h.as(cleo, method, url, body);

/** A held chat of a member's employee, made as the gateway makes one. */
function heldChat(m: Member, employee: string): string {
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `chat-routes:${Math.random()}`, sessionKey: `chat-routes:${Math.random()}`, employee, model: "sonnet", people: [`user:${m.userId}`],
  } as never).id;
}
const plainChat = (employee: string, people: string[] = ["@operator"]): string =>
  registry.createSession({ engine: "claude", source: "web", sourceRef: `plain-chat:${Math.random()}`, sessionKey: `plain-chat:${Math.random()}`, employee, people } as never).id;
const running = (id: string): void => { registry.updateSession(id, { status: "running" }); };
const idle = (id: string): void => { registry.updateSession(id, { status: "idle" }); };

/** The member's own run: held to the calendar toolset, and the calendar's. */
function ownRun(m: Member): string {
  const person = `user:${m.userId}`;
  const id = registry.createSession({
    engine: "claude", source: "calendar", sourceRef: `run:${Math.random()}`, sessionKey: `run:${Math.random()}`, employee: PLANNER,
    held: { person, toolset: "calendar-run", tools: ["calendar_run_context", "calendar_run_submit"] }, people: [person],
  } as never).id;
  h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES (?, ?, 'manual', 'running', 'f', ?, ?)")
    .run(`run_${Math.random()}`, person, new Date().toISOString(), id);
  return id;
}

/** A chat of Ex's own employee that was made while Ex was an owner: no hold, and it never runs again once Ex is a member. */
let exUnheld: string;
beforeAll(async () => {
  const owner = await world.makeOwner(h, "ex-owner@example.test");
  const board = (await world.asOwner(h, owner, "GET", "/api/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, board, owner.slot, "exs-owned-planner");
  await w.reloadOrg(h);
  exUnheld = plainChat("exs-owned-planner", [owner.slot]);
  const demoted = await h.operator("PATCH", `/api/people/${owner.id}`, { instanceRole: "member" });
  expect(demoted.status, demoted.text).toBe(200);
}, 60_000);

/** Every kind of session a member may not reach, each with a chat. Made once: a calendar has one run at a time. */
let made: Array<{ label: string; id: string }> | undefined;
function others(): Array<{ label: string; id: string }> {
  made ??= build();
  for (const other of made) idle(other.id);
  return made;
}
function build(): Array<{ label: string; id: string }> {
  return [
    { label: "another member's chat", id: heldChat(bo, BOS) },
    { label: "a company employee's chat", id: plainChat(COMPANY) },
    { label: "the operator's planner's chat", id: plainChat(s.planner) },
    { label: "an owner's own employee's chat", id: plainChat(s.sams, [s.other.slot]) },
    { label: "the operator's scheduler run", id: s.opRun },
    { label: "the member's own scheduler run", id: ownRun(cleo) },
    { label: "a chat of an employee they had as an owner, made unheld", id: exUnheld },
    { label: "a scheduler run's session before its row is written: held to the calendar's two tools, and no row names it yet", id: (() => {
      const person = `user:${cleo.userId}`;
      return registry.createSession({
        engine: "claude", source: "calendar", sourceRef: `early-run:${Math.random()}`, sessionKey: `early-run:${Math.random()}`, employee: PLANNER,
        held: { person, toolset: "calendar-run", tools: ["calendar_run_context", "calendar_run_submit"] }, people: [person],
      } as never).id;
    })() },
    { label: "a chat of theirs that a scheduler run's row names", id: (() => {
      const id = heldChat(cleo, PLANNER);
      h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES (?, ?, 'manual', 'applied', 'f', ?, ?)")
        .run(`run_named_${Math.random()}`, `user:${bo.userId}`, new Date().toISOString(), id);
      return id;
    })() },
    { label: "a chat held for them with no employee", id: (() => {
      const id = heldChat(cleo, PLANNER);
      h.db.prepare("UPDATE sessions SET employee = NULL WHERE id = ?").run(id);
      return id;
    })() },
    { label: "their own employee's chat that was never held", id: (() => {
      // An unheld chat of cleo's own employee: the hold row is taken away, as one made before holds existed has none.
      const id = heldChat(cleo, SCRIBE);
      h.db.prepare("DELETE FROM held_sessions WHERE session_id = ?").run(id);
      return id;
    })() },
  ];
}

/** What a request is answered with, less what is different on every request. */
const answer = (reply: BoardReply): { status: number; body: string; type: string | null } => ({ status: reply.status, body: reply.text, type: reply.header("content-type") });

const CHAT_ROUTES: Array<{ name: string; method: string; url: (id: string) => string; body?: unknown }> = [
  { name: "open", method: "GET", url: (id) => `/api/member/chats/${id}` },
  { name: "open, older words", method: "GET", url: (id) => `/api/member/chats/${id}?before=${MADE_UP}&limit=5` },
  { name: "write in", method: "POST", url: (id) => `/api/member/chats/${id}/message`, body: { message: "Hello there" } },
  { name: "write in, no words", method: "POST", url: (id) => `/api/member/chats/${id}/message`, body: {} },
  { name: "stop", method: "POST", url: (id) => `/api/member/chats/${id}/stop`, body: {} },
  { name: "archive", method: "POST", url: (id) => `/api/member/chats/${id}/archive`, body: {} },
];

describe("a member's own chats", () => {
  beforeEach(() => { attempts.complete = /^(are started with|cost what they cost)/.test(expect.getState().currentTestName?.split(" > ").pop() ?? ""); });
  afterEach(() => { attempts.complete = false; });

  it("are listed, with the employees they can start one with, and nothing of anybody else's", async () => {
    const mel = heldChat(cleo, PLANNER);
    others();
    const read = await mine("GET", "/api/member/chats");
    expect(read.status, read.text).toBe(200);
    expect(read.body.chats.map((chat: { id: string }) => chat.id)).toContain(mel);
    expect(read.body.employees.map((employee: { name: string }) => employee.name).sort()).toEqual([PLANNER, SCRIBE]);
    // With the list of attempts unfinished (set above) they cannot make an employee, and the list is where the screen is told so.
    expect(read.body.mayMakeEmployees).toBe(false);
    for (const chat of read.body.chats) expect([PLANNER, SCRIBE]).toContain(chat.employee);
    const ids = new Set(read.body.chats.map((chat: { id: string }) => chat.id));
    for (const other of others()) expect(ids.has(other.id), other.label).toBe(false);
    // What a member is told of a chat is about the chat, and not about how it runs.
    const shown = Object.keys(read.body.chats[0]).sort();
    expect(shown).toEqual(["archived", "closed", "createdAt", "employee", "employeeName", "engine", "id", "kind", "lastActivity", "model", "status", "stopped", "title"]);
    expect(read.body.chats[0].kind).toBe("chat");
  });

  it("say which is a chat and which is the work on a Todo, and give the Todo's title only where the member may read the Todo", async () => {
    const { createWorkItem } = await import("../../work-items/store.js");
    const board = (await mine("GET", "/api/member/boards/personal")).body.department as string;
    const readable = (await mine("POST", `/api/member/boards/${board}/todos`, { title: "Their own Todo title" })).body.workItem.id as string;
    const unreadable = createWorkItem({ title: "A company Todo title" }).id;
    const [chat, ownWork, otherWork] = [heldChat(cleo, PLANNER), heldChat(cleo, PLANNER), heldChat(cleo, PLANNER)];
    h.db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(readable, ownWork);
    h.db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(unreadable, otherWork);
    const read = await mine("GET", "/api/member/chats?limit=200");
    const byId = (id: string) => read.body.chats.find((entry: { id: string }) => entry.id === id);
    expect(byId(chat).kind).toBe("chat");
    expect(byId(chat).todo).toBeUndefined();
    expect(byId(ownWork)).toMatchObject({ kind: "todo-work", todo: { id: readable, title: "Their own Todo title" } });
    expect(byId(otherWork)).toMatchObject({ kind: "todo-work", todo: { id: unreadable, title: null } });
    expect(read.text).not.toContain("A company Todo title");
    // Opened, it says the same.
    expect((await mine("GET", `/api/member/chats/${ownWork}`)).body.chat).toMatchObject({ kind: "todo-work", todo: { id: readable } });
  });

  it("are paged by when they were last used and by their id, so that chats used in the same instant are none of them skipped", async () => {
    const employee = "cleos-pager";
    const board = (await mine("GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, `user:${cleo.userId}`, employee);
    await w.reloadOrg(h);
    const ids = [1, 2, 3, 4, 5].map(() => heldChat(cleo, employee));
    const sameInstant = "2030-01-01T00:00:00.000Z";
    const sooner = ids.slice(3);
    for (const id of ids.slice(0, 3)) h.db.prepare("UPDATE sessions SET last_activity = ? WHERE id = ?").run(sameInstant, id);
    for (const id of sooner) h.db.prepare("UPDATE sessions SET last_activity = '2029-01-01T00:00:00.000Z' WHERE id = ?").run(id);
    const seen: string[] = [];
    let cursor = "";
    for (let page = 0; page < 6; page += 1) {
      const read = await mine("GET", `/api/member/chats?employee=${employee}&limit=2${cursor}`);
      expect(read.status, read.text).toBe(200);
      seen.push(...read.body.chats.map((chat: { id: string }) => chat.id));
      if (!read.body.hasMore) { expect(read.body.next).toBeNull(); break; }
      cursor = `&before=${encodeURIComponent(read.body.next.before)}&beforeId=${read.body.next.beforeId}`;
    }
    expect([...seen].sort()).toEqual([...ids].sort());
    expect(new Set(seen).size).toBe(ids.length);
    // The same three in the same instant are listed biggest id first, and the later ones after them.
    expect(seen.slice(0, 3)).toEqual([...ids.slice(0, 3)].sort().reverse());
  });

  it("are opened with their words, newest last, and nothing of how a turn ran", async () => {
    const id = heldChat(cleo, PLANNER);
    registry.insertMessage(id, "user", "What is on today?");
    registry.insertMessage(id, "assistant", "A quiet day.");
    registry.insertMessage(id, "thinking", "private reasoning");
    const opened = await mine("GET", `/api/member/chats/${id}`);
    expect(opened.status, opened.text).toBe(200);
    expect(opened.body.messages.map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([["user", "What is on today?"], ["assistant", "A quiet day."]]);
    expect(opened.text).not.toContain("private reasoning");
    expect(opened.body.chat).toMatchObject({ id, employee: PLANNER, archived: false, stopped: null });
  });

  it("read as an ordinary answer, not as an error, while the check has not let the employee answer yet, and still after it has", async () => {
    const { BEING_CHECKED } = await import("../../sessions/held/version-gate.js");
    // As the gateway leaves a turn the check refused: the stored refusal with its "⛔ ", and the session in `error` with the same words.
    const refuse = (id: string, words: string): void => {
      registry.insertMessage(id, "user", "What is on today?");
      registry.insertMessage(id, "assistant", `⛔ ${words}`);
      registry.updateSession(id, { status: "error", lastError: words });
    };
    const waiting = heldChat(cleo, PLANNER);
    refuse(waiting, BEING_CHECKED);
    const failing = heldChat(cleo, PLANNER);
    refuse(failing, "The engine stopped: out of credit");
    for (const [label, read] of [["opened", async (id: string) => (await mine("GET", `/api/member/chats/${id}`)).body.chat],
      ["listed", async (id: string) => (await mine("GET", "/api/member/chats?limit=200")).body.chats.find((chat: { id: string }) => chat.id === id)]] as const) {
      const chat = await read(waiting);
      expect([label, chat.status, chat.error]).toEqual([label, "idle", undefined]);
      expect(chat.closed).toBe(false);
      const other = await read(failing);
      expect([label, other.status, other.error]).toEqual([label, "error", "The engine stopped: out of credit"]);
    }
    const words = (id: string) => mine("GET", `/api/member/chats/${id}`).then((opened) => opened.body.messages.map((m: { role: string; content: string }) => [m.role, m.content]));
    expect(await words(waiting)).toEqual([["user", "What is on today?"], ["assistant", BEING_CHECKED]]);
    // Any other refusal keeps its "⛔ ".
    expect(await words(failing)).toEqual([["user", "What is on today?"], ["assistant", "⛔ The engine stopped: out of credit"]]);
    // The session's own row is as it was: an owner reads the error.
    expect(registry.getSession(waiting)).toMatchObject({ status: "error", lastError: BEING_CHECKED });
    expect(h.db.prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'assistant'").pluck().get(waiting)).toBe(`⛔ ${BEING_CHECKED}`);
    // After the check passes the next turn ends well: the chat says idle, and the earlier answer stays an answer.
    registry.updateSession(waiting, { status: "idle", lastError: null });
    expect((await mine("GET", `/api/member/chats/${waiting}`)).body.chat).toMatchObject({ status: "idle" });
    expect(await words(waiting)).toEqual([["user", "What is on today?"], ["assistant", BEING_CHECKED]]);
  });

  it("are started with one of their own employees, which holds the chat from the start and has the member alone behind it", async () => {
    const started = await mine("POST", "/api/member/chats", { employee: PLANNER, prompt: "Plan my week" });
    expect(started.status, started.text).toBe(201);
    const id = started.body.chat.id as string;
    const person = `user:${cleo.userId}`;
    expect(h.db.prepare("SELECT person, toolset FROM held_sessions WHERE session_id = ?").get(id)).toEqual({ person, toolset: "held-chat" });
    expect(h.db.prepare("SELECT person FROM session_people WHERE session_id = ?").pluck().all(id)).toEqual([person]);
    expect(registry.getMessages(id).map((m) => [m.role, m.content])).toEqual([["user", "Plan my week"]]);
    expect(count("SELECT COUNT(*) FROM queue_items WHERE session_id = ?", id)).toBe(1);
  });

  it("take their words behind a running turn, and never cut it off", async () => {
    const id = heldChat(cleo, PLANNER);
    running(id);
    kills.length = 0;
    const sent = await mine("POST", `/api/member/chats/${id}/message`, { message: "And on Friday?" });
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.status).toBe("queued");
    expect(kills).toEqual([]);
    expect(registry.getMessages(id).map((m) => [m.role, m.content])).toEqual([["user", "And on Friday?"]]);
    expect(count("SELECT COUNT(*) FROM queue_items WHERE session_id = ? AND status = 'pending'", id)).toBe(1);
    expect(registry.getSession(id)?.status).toBe("running");
    idle(id);
  });

  it("are stopped by the member, which ends the running turn, and are theirs to write in again", async () => {
    const id = heldChat(cleo, PLANNER);
    running(id);
    kills.length = 0;
    const stopped = await mine("POST", `/api/member/chats/${id}/stop`, {});
    expect(stopped.status, stopped.text).toBe(200);
    expect(stopped.body).toMatchObject({ status: "stopped", wasRunning: true });
    expect(kills).toContain(id);
    const opened = await mine("GET", `/api/member/chats/${id}`);
    expect(opened.body.chat.stopped).toMatchObject({ by: "you", reason: "stopped" });
    const again = await mine("POST", `/api/member/chats/${id}/message`, { message: "Carry on" });
    expect(again.status, again.text).toBe(200);
    expect((await mine("GET", `/api/member/chats/${id}`)).body.chat.stopped).toBeNull();
  });

  it("are archived once they are not running, and then leave the list for the archived one", async () => {
    const id = heldChat(cleo, PLANNER);
    running(id);
    expect((await mine("POST", `/api/member/chats/${id}/archive`, {})).status).toBe(409);
    idle(id);
    const archived = await mine("POST", `/api/member/chats/${id}/archive`, {});
    expect(archived.status, archived.text).toBe(200);
    expect(archived.body.chat.archived).toBe(true);
    expect((await mine("GET", "/api/member/chats")).body.chats.map((c: { id: string }) => c.id)).not.toContain(id);
    expect((await mine("GET", "/api/member/chats?archived=1")).body.chats.map((c: { id: string }) => c.id)).toContain(id);
    // A write into an archived chat starts nothing: the member starts a new one.
    const written = await mine("POST", `/api/member/chats/${id}/message`, { message: "Still there?" });
    expect(written.status).toBe(409);
    expect(registry.getMessages(id)).toEqual([]);
  });

  it("cost what they cost even when archived while a turn runs: the member has no way to delete a chat, and the turn's cost is theirs", async () => {
    const { spendOfPerson } = await import("../../calendar/runs/spend.js");
    const { recordTurnUsage } = await import("../../sessions/usage-ledger.js");
    const person = `user:${cleo.userId}`;
    const since = new Date(Date.now() - 60_000).toISOString();
    const started = await mine("POST", "/api/member/chats", { employee: PLANNER, prompt: "Plan my month" });
    expect(started.status, started.text).toBe(201);
    const id = started.body.chat.id as string;
    const before = spendOfPerson(h.db, person, since).costUsd;
    running(id);
    // The route puts nothing away that is running, and there is no route that deletes a chat.
    expect((await mine("POST", `/api/member/chats/${id}/archive`, {})).status).toBe(409);
    expect(registry.getSession(id)?.archivedAt).toBeNull();
    const refused = await mine("DELETE", `/api/member/chats/${id}`);
    expect(answer(refused)).toEqual(answer(await mine("DELETE", `/api/member/chats/${MADE_UP}`)));
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect((await mine("DELETE", `/api/sessions/${id}`)).status).toBe(403);
    expect(registry.getSession(id)).toBeDefined();
    // Even if it were put away under the turn, the turn that ends is recorded against the member.
    registry.archiveSession(id);
    recordTurnUsage(h.db, id, Date.now(), { engine: "claude", model: "sonnet" }, { turns: 1, cost: 0.75 });
    expect(spendOfPerson(h.db, person, since).costUsd).toBeCloseTo(before + 0.75, 9);
    expect(spendOfPerson(h.db, person, since).chats).toBeGreaterThanOrEqual(1);
  });

  it("take only the fields they are asked for, and words that are words", async () => {
    const id = heldChat(cleo, PLANNER);
    expect((await mine("POST", `/api/member/chats/${id}/message`, { message: "Hi", engine: "opencode" })).status).toBe(400);
    expect((await mine("POST", `/api/member/chats/${id}/message`, { message: "   " })).status).toBe(400);
    expect((await mine("POST", `/api/member/chats/${id}/message`, { message: "x".repeat(70_000) })).status).toBe(413);
    expect((await mine("POST", "/api/member/chats", { employee: PLANNER, prompt: "Hi", model: "opus" })).status).toBe(400);
    expect((await mine("POST", "/api/member/chats", { employee: PLANNER })).status).toBe(400);
    expect((await mine("POST", `/api/member/chats/${id}/stop`, { reason: "x" })).status).toBe(400);
    expect(registry.getMessages(id)).toEqual([]);
  });
});

describe("any other session, to a member", () => {
  it.each(CHAT_ROUTES)("is answered exactly as an id nobody made: $name", async (route) => {
    for (const status of ["idle", "running"] as const) {
      const unknown = answer(await mine(route.method, route.url(MADE_UP), route.body));
      expect(unknown.status).toBe(404);
      for (const other of others()) {
        if (status === "running") running(other.id);
        const before = { messages: count("SELECT COUNT(*) FROM messages WHERE session_id = ?", other.id), queue: count("SELECT COUNT(*) FROM queue_items WHERE session_id = ?", other.id),
          state: h.db.prepare("SELECT status, archived_at FROM sessions WHERE id = ?").get(other.id) };
        kills.length = 0;
        const got = answer(await mine(route.method, route.url(other.id), route.body));
        expect(got, `${other.label} (${status})`).toEqual(unknown);
        expect(got.body).not.toMatch(/forbidden|not allowed|permission/i);
        // And it touched nothing, nor ended a turn that was running.
        expect(kills, other.label).toEqual([]);
        expect({ messages: count("SELECT COUNT(*) FROM messages WHERE session_id = ?", other.id), queue: count("SELECT COUNT(*) FROM queue_items WHERE session_id = ?", other.id),
          state: h.db.prepare("SELECT status, archived_at FROM sessions WHERE id = ?").get(other.id) }, other.label).toEqual(before);
      }
    }
  });

  it("is not a chat to start with: an employee that is not theirs is one that does not exist", async () => {
    const unknown = answer(await mine("POST", "/api/member/chats", { employee: "no-such-employee", prompt: "Hello" }));
    expect(unknown.status).toBe(404);
    for (const employee of [COMPANY, s.planner, s.sams, BOS, s.members, "exs-owned-planner", s.stray]) {
      const before = count("SELECT COUNT(*) FROM sessions");
      expect(answer(await mine("POST", "/api/member/chats", { employee, prompt: "Hello" })), employee).toEqual(unknown);
      expect(count("SELECT COUNT(*) FROM sessions"), employee).toBe(before);
    }
  });

  it("is not in a member's list, and the filter by employee finds none of them either", async () => {
    const ids = others().map((other) => other.id);
    for (const query of ["", `?employee=${BOS}`, `?employee=${COMPANY}`, `?employee=${s.planner}`, "?archived=1"]) {
      const listed = (await mine("GET", `/api/member/chats${query}`)).body.chats.map((chat: { id: string }) => chat.id);
      for (const id of ids) expect(listed, query).not.toContain(id);
    }
  });
});

describe("a chat that was closed", () => {
  it("is still theirs to read, and takes no more words", async () => {
    const id = heldChat(cleo, PLANNER);
    registry.insertMessage(id, "assistant", "Before it closed");
    h.db.prepare("UPDATE held_sessions SET closed_at = ?, closed_reason = 'failed' WHERE session_id = ?").run(new Date().toISOString(), id);
    const opened = await mine("GET", `/api/member/chats/${id}`);
    expect(opened.status).toBe(200);
    expect(opened.body.chat.closed).toBe(true);
    expect(opened.text).not.toContain("failed");
    const written = await mine("POST", `/api/member/chats/${id}/message`, { message: "More" });
    expect(written.status).toBe(409);
    expect(registry.getMessages(id).map((m) => m.content)).toEqual(["Before it closed"]);
  });
});

describe("a chat of an employee that is no longer theirs", () => {
  it("is still theirs to read and takes no more words", async () => {
    const id = heldChat(cleo, SCRIBE);
    registry.insertMessage(id, "assistant", "Said before it went");
    h.db.prepare("DELETE FROM personal_employees WHERE employee = ?").run(SCRIBE);
    try {
      expect((await mine("GET", `/api/member/chats/${id}`)).status).toBe(200);
      const written = await mine("POST", `/api/member/chats/${id}/message`, { message: "Still there?" });
      expect(written.status, written.text).toBe(409);
      expect(registry.getMessages(id).map((m) => m.content)).toEqual(["Said before it went"]);
    } finally {
      const board = (await mine("GET", "/api/member/boards/personal")).body.department as string;
      await w.makePersonalEmployee(h, board, `user:${cleo.userId}`, SCRIBE);
      await w.reloadOrg(h);
    }
  });
});

describe("the question 'may this member message this session'", () => {
  const principalOf = (m: Member) => ({ kind: "member", userId: m.userId, sessionId: m.sessionId } as never);
  it("is yes for the member's own chats held from the start, and no for every other session", () => {
    const own = heldChat(cleo, PLANNER);
    expect(access.memberMaySendMessages(principalOf(cleo), own)).toBe(true);
    expect(access.memberMaySendMessages(principalOf(bo), own)).toBe(false);
    for (const other of others()) expect(access.memberMaySendMessages(principalOf(cleo), other.id), other.label).toBe(false);
    expect(access.memberMaySendMessages(principalOf(cleo), MADE_UP)).toBe(false);
  });

  it("is no for a chat whose hold was closed", () => {
    const own = heldChat(cleo, PLANNER);
    h.db.prepare("UPDATE held_sessions SET closed_at = ? WHERE session_id = ?").run(new Date().toISOString(), own);
    expect(access.memberMaySendMessages(principalOf(cleo), own)).toBe(false);
  });

  it("has a question for voice, and one for a `~` tag, that answer no, whoever the chat is", () => {
    const own = heldChat(cleo, PLANNER);
    expect(access.memberMayUseVoice(principalOf(cleo), own)).toBe(false);
    expect(access.memberMayTagSession(principalOf(cleo), own)).toBe(false);
  });

  it("is not how a `~` tag of a chat is let through in a comment: no member's chat is a session a tag finds, and a company chat is still refused", async () => {
    const own = heldChat(cleo, PLANNER);
    const company = plainChat(COMPANY);
    const board = (await mine("GET", "/api/member/boards/personal")).body.department as string;
    const todo = (await mine("POST", `/api/member/boards/${board}/todos`, { title: "A note" })).body.workItem.id as string;
    const refused = await mine("POST", `/api/member/todos/${todo}/comments`, { body: `look ~${company.slice(0, 8)}` });
    expect(refused.status, refused.text).toBe(403);
    expect(refused.body.code).toBe("session_tag_refused");
    // A member's own chat is told of nothing by a comment: its tag is words, as the tag of an id nobody made is, and delivers nothing.
    for (const target of [own, heldChat(bo, BOS)]) {
      const tagged = await mine("POST", `/api/member/todos/${todo}/comments`, { body: `look ~${target.slice(0, 8)}` });
      expect(tagged.status, tagged.text).toBe(201);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(registry.getMessages(target)).toEqual([]);
      expect(count("SELECT COUNT(*) FROM queue_items WHERE session_id = ?", target)).toBe(0);
      expect(count("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?", target)).toBe(0);
    }
  });
});

describe("every other chat route stays closed to a member", () => {
  it("answers 403 to the general routes, a member's own chat included", async () => {
    const own = heldChat(cleo, PLANNER);
    const closed: Array<[string, string]> = [
      ["GET", "/api/sessions"], ["GET", `/api/sessions/${own}`], ["GET", `/api/sessions/${own}/messages`], ["POST", "/api/sessions"],
      ["POST", `/api/sessions/${own}/message`], ["POST", `/api/sessions/${own}/stop`], ["POST", `/api/sessions/${own}/archive`],
      ["POST", `/api/sessions/${own}/duplicate`], ["PATCH", `/api/sessions/${own}`], ["DELETE", `/api/sessions/${own}`],
      ["POST", `/api/sessions/${own}/queue/pause`], ["DELETE", `/api/sessions/${own}/queue`], ["GET", `/api/sessions/${own}/queue`],
      ["POST", `/api/sessions/${own}/attachments`], ["GET", `/api/sessions/${own}/files/read?path=x`], ["GET", `/api/sessions/${own}/waits`],
      ["GET", "/api/search/sessions?q=a"], ["GET", "/api/search?q=a"], ["GET", `/api/sessions/${own}/children`],
      ["GET", "/api/org"], ["GET", "/api/departments"],
    ];
    for (const [method, url] of closed) {
      const reply = await mine(method, url, method === "GET" || method === "DELETE" ? undefined : {});
      expect([403, 404], `${method} ${url}`).toContain(reply.status);
      expect(reply.text, `${method} ${url}`).not.toContain(own);
    }
    // The member's own routes outside the six are not there either.
    for (const [method, url] of [["POST", `/api/member/chats/${own}/unarchive`], ["DELETE", `/api/member/chats/${own}`], ["PATCH", `/api/member/chats/${own}`],
      ["GET", `/api/member/chats/${own}/queue`], ["POST", `/api/member/chats/${own}/duplicate`], ["GET", `/api/member/chats/${own}/files/read?path=x`]] as const) {
      expect((await mine(method, url, method === "GET" ? undefined : {})).status, `${method} ${url}`).toBe(404);
    }
  });
});
