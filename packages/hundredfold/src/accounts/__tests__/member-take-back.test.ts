import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-take-back-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

/**
 * What a board member does by hand with a Todo their own employee holds, on their own personal board: a start the assistants
 * cannot run is refused at once, a Todo comes back to backlog or on to done from in progress, in review or blocked while nothing
 * runs on it, and who holds it does not change while it is in progress.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let dee: Member;
let cleoBoard: string;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
const SCRIBE = "cleos-scribe";
const DEES = "dees-scribe";
const COMPANY = "alice";

const allow = (m: Member, body: Record<string, unknown>) => world.asOwner(h, s.op, "PUT", `/api/people/${m.userId}/employee-allowance`, body);

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-back@example.test", "collaborator", "ops", "Cleo");
  dee = await h.join("dee-back@example.test", "collaborator", "ops", "Dee");
  cleoBoard = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  const deeBoard = (await h.as(dee, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, SCRIBE);
  await w.makePersonalEmployee(h, deeBoard, `user:${dee.userId}`, DEES);
  await w.reloadOrg(h);
  expect((await allow(cleo, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
}, 120_000);
afterAll(async () => { await h?.close(); });

const todoOf = async (m: Member, board: string, title: string): Promise<string> => {
  const made = await h.as(m, "POST", `/api/member/boards/${board}/todos`, { title });
  expect(made.status, made.text).toBe(201);
  return made.body.workItem.id as string;
};
const held = async (status: string, title = "Held"): Promise<string> => {
  const id = await todoOf(cleo, cleoBoard, title);
  h.db.prepare("UPDATE work_items SET assignee = ?, status = ? WHERE id = ?").run(SCRIBE, status, id);
  return id;
};
const move = (id: string, status: string) => h.as(cleo, "POST", `/api/member/todos/${id}/status`, { status });
const runningOn = (id: string): string => {
  const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `back:${Math.random()}`, employee: SCRIBE } as never).id;
  store.linkSession(id, session, SCRIBE, "execute", { via: "dispatch" } as never);
  h.db.prepare("UPDATE sessions SET status = 'running' WHERE id = ?").run(session);
  return session;
};

describe("a start that the assistants cannot run", () => {
  const startOf = async (m: Member, board: string, employee: string) => {
    const id = await todoOf(m, board, "Start me");
    expect((await h.as(m, "POST", `/api/member/todos/${id}/assign`, { assignee: employee })).status).toBe(200);
    const reply = await h.as(m, "POST", `/api/member/todos/${id}/start`, {});
    return { id, reply };
  };

  it("is refused at once, with the reason, when the member's assistants are not turned on", async () => {
    const deeBoard = (await h.as(dee, "GET", "/api/member/boards/personal")).body.department as string;
    const { id, reply } = await startOf(dee, deeBoard, DEES);
    expect([reply.status, reply.body.code]).toEqual([409, "not-allowed"]);
    expect(reply.body.error).toContain("Your assistants are not turned on");
    expect(registry.listSessionsByWorkItem(id)).toEqual([]);
    expect(store.getWorkItem(id)!.status).toBe("backlog");
  });

  it("is refused when the limit is nothing, or the model is no longer ticked, and starts again once it is", async () => {
    try {
      for (const [allowance, code] of [
        [{ limitUsd: 0, engines: ["claude"], models: ["sonnet"] }, "limit"],
        [{ limitUsd: 100, engines: ["claude"], models: ["haiku"] }, "model"],
      ] as const) {
        const set = await allow(cleo, allowance); expect(set.status, set.text).toBe(200);
        const { id, reply } = await startOf(cleo, cleoBoard, SCRIBE);
        expect([code, reply.status, reply.body.code]).toEqual([code, 409, code]);
        expect(registry.listSessionsByWorkItem(id)).toEqual([]);
        expect(store.getWorkItem(id)!.status).toBe("backlog");
      }
    } finally {
      expect((await allow(cleo, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
    }
  });
});

describe("taking a Todo back on their own personal board", () => {
  it("moves it from in progress or blocked to backlog or done, and from in review to done, while nothing runs on it", async () => {
    for (const from of ["executing", "in_review", "blocked"]) {
      const toDone = await held(from, `Done from ${from}`);
      expect([from, (await move(toDone, "done")).status]).toEqual([from, 200]);
      expect(store.getWorkItem(toDone)!.status).toBe("done");
      const toBacklog = await held(from, `Back from ${from}`);
      const back = await move(toBacklog, "backlog");
      if (from === "in_review") {
        // Sending it back from review is starting its employee again: the declared edges have no such move, and are not changed.
        expect([back.status, back.body.error]).toEqual([409, expect.stringContaining("start the employee again")]);
        expect(store.getWorkItem(toBacklog)!.status).toBe("in_review");
        continue;
      }
      expect([from, back.status]).toEqual([from, 200]);
      const item = store.getWorkItem(toBacklog)!;
      expect(item.status).toBe("backlog");
      expect(item.assignee).toBe(SCRIBE);
    }
  });

  it("puts the Todo in progress when a start sends the work, from review, from blocked after a failed run and from a declared block, and it stays there", async () => {
    const { reconcileWorkItem } = await import("../../work-items/reconcile.js");
    const { transition } = await import("../../work-items/transitions.js");
    const cases: Array<[string, (id: string) => void]> = [
      ["review", (id) => { h.db.prepare("UPDATE work_items SET status = 'in_review' WHERE id = ?").run(id); }],
      ["blocked after a failed run", (id) => {
        const old = registry.createSession({ engine: "claude", source: "web", sourceRef: `old:${Math.random()}`, employee: SCRIBE } as never).id;
        store.linkSession(id, old, SCRIBE, "execute", { via: "dispatch" } as never);
        h.db.prepare("UPDATE sessions SET status = 'error', attempt_outcome = 'failed', last_error = 'x', last_activity = ? WHERE id = ?").run(new Date(Date.now() - 60_000).toISOString(), old);
        h.db.prepare("UPDATE work_items SET status = 'blocked' WHERE id = ?").run(id);
      }],
      ["a declared block", (id) => { h.db.prepare("UPDATE work_items SET status = 'executing' WHERE id = ?").run(id); transition(id, "blocked", SCRIBE, { detail: { declared: true } }); }],
    ];
    for (const [label, setUp] of cases) {
      const id = await held("backlog", `Again from ${label}`);
      setUp(id);
      const rounds = store.getWorkItem(id)!.rounds;
      const first = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
      expect([label, first.status], first.text).toEqual([label, 201]);
      const session = registry.listSessionsByWorkItem(id).find((one) => one.status === "running" || one.status === "waiting" || one.status === "idle")!.id;
      // During the run, and after a reconcile during it: in progress, with giving and taking off refused.
      expect([label, store.getWorkItem(id)!.status]).toEqual([label, "executing"]);
      // The employee's brief names the status the start made, not the one before it.
      const brief = registry.getMessages(session).map((message) => message.content).join("\n");
      expect([label, /Status: executing/.test(brief), /Status: (in_review|blocked)/.test(brief)]).toEqual([label, true, false]);
      h.db.prepare("UPDATE sessions SET status = 'running' WHERE id = ?").run(session);
      reconcileWorkItem(id);
      expect([label, store.getWorkItem(id)!.status]).toEqual([label, "executing"]);
      for (const assignee of [null, SCRIBE]) expect([label, (await h.as(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee })).status]).toEqual([label, 409]);
      // And when it ends cleanly, nothing the earlier run left pulls it back.
      h.db.prepare("UPDATE sessions SET status = 'idle', attempt_outcome = 'succeeded', last_activity = ? WHERE id = ?").run(new Date(Date.now() + 1000).toISOString(), session);
      reconcileWorkItem(id);
      expect([label, store.getWorkItem(id)!.status]).toEqual([label, "executing"]);
      expect(store.getWorkItem(id)!.rounds).toBe(rounds);
      // A run that fails after the start still counts: the member's mark hides only what ran before it. From blocked it turns the Todo Blocked again;
      // from review the reconciler's bounce guard (any move out of In review) keeps it in progress, as for an operator's, and the member puts it back.
      // (what the start queued is done with, so that the gateway owes the failed run nothing)
      h.db.prepare("DELETE FROM queue_items WHERE session_id = ?").run(session);
      h.db.prepare("DELETE FROM callback_deliveries WHERE target_session_id = ?").run(session);
      h.db.prepare("UPDATE sessions SET status = 'error', attempt_outcome = 'failed', last_error = 'x', last_activity = ? WHERE id = ?").run(new Date(Date.now() + 2000).toISOString(), session);
      reconcileWorkItem(id);
      expect([label, store.getWorkItem(id)!.status]).toEqual([label, label === "review" ? "executing" : "blocked"]);
    }
  });

  it("starts again with the old chat, from review, and keeps the Todo in progress", async () => {
    const { reconcileWorkItem } = await import("../../work-items/reconcile.js");
    const id = await held("in_review", "Old chat again");
    expect((await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {})).status).toBe(201);
    const session = registry.listSessionsByWorkItem(id)[0]!.id;
    h.db.prepare("UPDATE sessions SET status = 'idle', attempt_outcome = 'succeeded' WHERE id = ?").run(session);
    h.db.prepare("UPDATE work_items SET status = 'in_review' WHERE id = ?").run(id);
    const again = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
    expect(again.status, again.text).toBe(201);
    expect(store.getWorkItem(id)!.status).toBe("executing");
    expect(registry.getMessages(session).map((message) => message.content).join("\n")).toMatch(/Status: executing/);
    expect(registry.getMessages(session).at(-1)!.content).toMatch(/Status: executing/);
    reconcileWorkItem(id);
    expect(store.getWorkItem(id)!.status).toBe("executing");
  });

  it("starts nothing and moves nothing when a session linked to the tree is not held (from when they were an owner)", async () => {
    const id = await held("in_review", "Owner-era session");
    const old = registry.createSession({ engine: "claude", source: "web", sourceRef: `owner-era:${Math.random()}`, employee: SCRIBE } as never).id;
    h.db.prepare("DELETE FROM held_sessions WHERE session_id = ?").run(old);
    store.linkSession(id, old, SCRIBE, "execute", { via: "dispatch" } as never);
    const refused = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
    expect([refused.status, refused.body.code]).toEqual([403, "todo_not_member_editable"]);
    expect(store.getWorkItem(id)!.status).toBe("in_review");
  });

  it("moves nothing when a start is refused, and says plainly that a run is live, without the file's name", async () => {
    const id = await held("in_review", "Refused start");
    runningOn(id);
    const refused = await h.as(cleo, "POST", `/api/member/todos/${id}/start`, {});
    expect([refused.status, refused.body.code]).toEqual([409, "TODO_ALREADY_EXECUTING"]);
    expect(refused.body.error).toContain("already working");
    expect(JSON.stringify(refused.body)).not.toContain(SCRIBE);
    expect(JSON.stringify(refused.body)).not.toContain("session");
    expect(store.getWorkItem(id)!.status).toBe("in_review");
  });

  it("is not undone after a reopen either: a failed run before Reopen leaves it in backlog past a reconcile", async () => {
    const { reconcileWorkItem } = await import("../../work-items/reconcile.js");
    const id = await held("done", "Reopen after a failed run");
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `reopen:${Math.random()}`, employee: SCRIBE } as never).id;
    store.linkSession(id, session, SCRIBE, "execute", { via: "dispatch" } as never);
    h.db.prepare("UPDATE sessions SET status = 'error', attempt_outcome = 'failed', last_error = 'x', last_activity = ? WHERE id = ?").run(new Date(Date.now() - 60_000).toISOString(), session);
    expect((await move(id, "backlog")).status).toBe(200);
    reconcileWorkItem(id);
    expect(store.getWorkItem(id)!.status).toBe("backlog");
  });

  it("is refused while anything runs on it, in words they can act on, and moves nothing", async () => {
    const id = await held("executing", "Being worked");
    runningOn(id);
    for (const to of ["backlog", "done"]) {
      const refused = await move(id, to);
      expect([to, refused.status]).toEqual([to, 409]);
      expect(refused.body.error).toMatch(/being worked on.*chat/);
    }
    expect(store.getWorkItem(id)!.status).toBe("executing");
  });

  it("counts a message still queued, and a turn the gateway owes, as running, after a clean run", async () => {
    const id = await held("executing", "Queued");
    const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `queued:${Math.random()}`, employee: SCRIBE } as never).id;
    store.linkSession(id, session, SCRIBE, "execute", { via: "dispatch" } as never);
    h.db.prepare("UPDATE sessions SET status = 'idle', attempt_outcome = 'succeeded' WHERE id = ?").run(session);
    expect((await move(id, "backlog")).status).toBe(200);
    h.db.prepare("UPDATE work_items SET status = 'executing' WHERE id = ?").run(id);
    h.db.prepare("INSERT INTO queue_items (id, session_id, session_key, prompt, status, created_at) VALUES (?, ?, ?, 'again', 'pending', ?)")
      .run(`q-${Math.random()}`, session, `queued:${session}`, new Date().toISOString());
    h.db.prepare("UPDATE sessions SET session_key = ? WHERE id = ?").run(`queued:${session}`, session);
    const refused = await move(id, "backlog");
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining("being worked on")]);
  });

  it("is not undone by the next reconcile after a failed run or an interrupted one, while a newer run still counts", async () => {
    const { reconcileWorkItem } = await import("../../work-items/reconcile.js");
    for (const outcome of ["failed", "interrupted"] as const) {
      const id = await held("executing", `After a ${outcome} run`);
      const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `r:${Math.random()}`, employee: SCRIBE } as never).id;
      store.linkSession(id, session, SCRIBE, "execute", { via: "dispatch" } as never);
      h.db.prepare("UPDATE sessions SET status = 'error', attempt_outcome = ?, last_error = 'stopped', last_activity = ? WHERE id = ?")
        .run(outcome, new Date(Date.now() - 60_000).toISOString(), session);
      expect((await move(id, "backlog")).status).toBe(200);
      reconcileWorkItem(id);
      expect([outcome, store.getWorkItem(id)!.status]).toEqual([outcome, "backlog"]);
      // A run after the move speaks for itself.
      h.db.prepare("UPDATE sessions SET last_activity = ? WHERE id = ?").run(new Date(Date.now() + 60_000).toISOString(), session);
      reconcileWorkItem(id);
      expect([outcome, store.getWorkItem(id)!.status]).toEqual([outcome, "blocked"]);
    }
  });

  it("is refused to done while a sub-Todo is open, and does not cancel", async () => {
    const id = await held("in_review", "Has a child");
    const child = (await h.as(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title: "Still open", parentId: id })).body.workItem.id as string;
    const refused = await move(id, "done");
    expect([refused.status, refused.body.error]).toEqual([409, expect.stringContaining("open children")]);
    expect((await move(child, "done")).status).toBe(200);
    expect((await move(id, "done")).status).toBe(200);
    const none = await held("executing", "Not cancelled");
    expect((await move(none, "cancelled")).status).toBe(400);
  });

  it("leaves a shared board, and a tree with a company employee in it, as they were", async () => {
    const shared = (await h.as(cleo, "POST", "/api/member/boards/ops/todos", { title: "Shared" })).body.workItem.id as string;
    h.db.prepare("UPDATE work_items SET status = 'in_review' WHERE id = ?").run(shared);
    expect((await move(shared, "done")).status).toBe(409);
    const lent = await held("in_review", "Lent");
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(COMPANY, lent);
    const refused = await move(lent, "done");
    expect([refused.status, refused.body.code]).toEqual([403, "todo_not_member_editable"]);
    expect(store.getWorkItem(lent)!.status).toBe("in_review");
  });
});

describe("who holds a Todo that is in progress", () => {
  it("is not changed by the member: giving it to another or taking it off is a 409 that says to put it back first", async () => {
    const id = await held("executing", "In progress");
    for (const assignee of [SCRIBE, null]) {
      const refused = await h.as(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee });
      expect([String(assignee), refused.status]).toEqual([String(assignee), 409]);
      expect(refused.body.error).toContain("Put it back to To do");
    }
    expect(store.getWorkItem(id)!.assignee).toBe(SCRIBE);
    expect((await move(id, "backlog")).status).toBe(200);
    expect((await h.as(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee: null })).status).toBe(200);
  });
});
