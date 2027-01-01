import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "../../../accounts/__tests__/board-harness.js";

/**
 * specs/025-notes-canvas, T012: who is behind each chat over the ordinary life of a Todo, and behind the chats the routes start.
 * The operator writes a Todo; an agent is dispatched, comments, asks a question and is answered, goes quiet and is nudged, is cut
 * off by a restart and resumed, delegates to a child, is woken as the child settles, hands it to review and has it sent back.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-chat-lifecycle-"));

// The Dispatcher's engine check asks for a gateway that has proved itself; here its engine never runs a turn.
vi.mock("../../../gateway/system-employee-spawn.js", async (original) => ({
  ...(await original<object>()),
  preflightSystemEmployee: () => ({ ok: true, engine: { name: "claude", run: async () => ({ result: "ok" }), isAlive: () => false, kill: () => {}, killAll: () => {} } }),
}));

let h: BoardHarness;
let member: Member;
let registry: typeof import("../../../sessions/registry.js");
let identity: typeof import("../../../mcp/identity.js");
let people: typeof import("../chat-people.js");
let authors: typeof import("../authors.js");
let sessionPeople: typeof import("../../../calendar/privacy/session-people.js");
let stopRouting: () => void;

beforeAll(async () => {
  const { startBoardHarness } = await import("../../../accounts/__tests__/board-harness.js");
  h = await startBoardHarness({ sessions: true, calendar: { enabled: true } });
  member = await h.join("member@example.test", "collaborator");
  registry = await import("../../../sessions/registry.js");
  identity = await import("../../../mcp/identity.js");
  people = await import("../chat-people.js");
  authors = await import("../authors.js");
  sessionPeople = await import("../../../calendar/privacy/session-people.js");
  stopRouting = (await import("../../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 60_000);
afterAll(async () => { stopRouting?.(); await h?.close(); });

const memberSlot = () => `user:${member.userId}`;
const behind = (sessionId: string): string[] => [...people.peopleBehindChat(h.db, sessionId)].sort();
const chats = (): string[] => h.db.prepare("SELECT id FROM sessions").pluck().all() as string[];

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id)!,
});

async function ok<T extends { status: number; text: string; body: any }>(reply: Promise<T>): Promise<any> {
  const settled = await reply;
  expect(settled.status, settled.text).toBeLessThan(300);
  return settled.body;
}
const operator = (method: string, url: string, body?: unknown) => ok(h.operator(method, url, body));
const agent = (sessionId: string, method: string, url: string, body?: unknown) =>
  ok(h.request(method, url, { bearer: true, headers: asSession(sessionId), ...(body === undefined ? {} : { body }) }));

/** The whole life of one Todo, and the chats it made. With `interfere`, the member comments once, early on. */
async function life(interfere: boolean): Promise<{ made: string[]; todo: string; child: string }> {
  const before = new Set(chats());
  const { sweepQuietTodos } = await import("../../../work-items/quiet-watch.js");
  const { flushChildSettles } = await import("../../../work-items/child-settle-wake.js");
  const { redispatchTodo } = await import("../../../gateway/todo-redispatch.js");
  const { notifyGatewayRestartResume } = await import("../../../sessions/restart-resume.js");
  const { noteRestartBlock } = await import("../../../work-items/restart-block-note.js");
  const watch = {
    isEmployee: (name: string) => name === "alice",
    redispatch: (id: string, reason: string, noteBehind: import("../../../calendar/privacy/session-people.js").NoteBehind) =>
      redispatchTodo(id, h.context, reason, noteBehind),
  };

  const todo = (await operator("POST", "/api/work-items", { title: `Order paper ${Math.random()}`, department: "ops" })).workItem.id as string;
  const first = (await operator("POST", "/api/delegations", { employee: "alice", task: "Order it", workItemId: todo })).sessionId as string;
  if (interfere) await ok(h.as(member, "POST", `/api/member/todos/${todo}/comments`, { body: "Order the blue one" }));
  await agent(first, "POST", `/api/work-items/${todo}/comments`, { body: "Looking at it" });
  // The operator answers with the gateway's own token, tagging the agent, which wakes its chat.
  await operator("POST", `/api/work-items/${todo}/comments`, { body: "@alice please order two" });

  const asked = await agent(first, "POST", "/api/decisions", { workItemId: todo, question: "Which paper?", options: [{ label: "A4" }, { label: "A5" }] });
  await operator("POST", `/api/decisions/${asked.decision.id}/answer`, { option: 1, surface: "todo" });

  // Quiet for an hour: nudged.
  // The harness runs no turn, so the chat is settled by hand.
  registry.updateSession(first, { status: "idle" });
  expect(sweepQuietTodos({ ...watch, now: () => Date.now() + 3_600_000 })).toBeGreaterThan(0);

  // A restart cuts it off, it is resumed, and the Todo is told why.
  registry.updateSession(first, { status: "interrupted", attemptOutcome: "interrupted", lastError: "Interrupted: gateway shutting down gracefully" });
  expect(notifyGatewayRestartResume(registry.getSession(first)!, "1.0.0").claimed).toBe(true);
  noteRestartBlock(todo);
  registry.updateSession(first, { status: "idle", lastError: null });

  const child = (await agent(first, "POST", "/api/work-items", { title: "Find the supplier", parentId: todo })).workItem.id as string;
  const second = (await agent(first, "POST", "/api/delegations", { employee: "alice", task: "Find one", workItemId: child })).sessionId as string;
  await agent(second, "POST", `/api/work-items/${child}/status`, { status: "in_review", note: "Found one" });
  flushChildSettles(todo, watch);
  await operator("POST", `/api/work-items/${child}/status`, { status: "done", note: "Good" });
  flushChildSettles(todo, watch);

  await agent(first, "POST", `/api/work-items/${todo}/status`, { status: "in_review", note: "Ordered" });
  await operator("POST", `/api/work-items/${todo}/status`, { status: "executing", note: "Order two" });

  return { made: chats().filter((id) => !before.has(id)), todo, child };
}

const writersOn = (...ids: string[]): string[] => h.db.prepare(
  `SELECT DISTINCT person FROM text_authors WHERE (kind = 'todo' AND ref IN (SELECT value FROM json_each(?)))
     OR (kind = 'comment' AND ref IN (SELECT id FROM work_item_comments WHERE work_item_id IN (SELECT value FROM json_each(?)))) ORDER BY person`,
).pluck().all(JSON.stringify(ids), JSON.stringify(ids)) as string[];

/** What each chat can do with an open note of the operator's. */
async function withOpenNote(ids: string[]): Promise<Record<string, string>> {
  const { noteAccess } = await import("../access.js");
  const note = `lifecycle${String(Math.random()).slice(2, 9)}`;
  h.db.prepare(`INSERT INTO human_notes (id, owner, title, folder, open_to_company, locked, created_at, updated_at, updated_by)
    VALUES (?, '@operator', 't', '', 1, 0, 'x', 'x', 'test')`).run(note);
  return Object.fromEntries(ids.map((id) => [id, noteAccess(h.db, { kind: "session", sessionId: id, employee: null }, note)]));
}
const every = (ids: string[], access: string): Record<string, string> => Object.fromEntries(ids.map((id) => [id, access]));

const deliveryKinds = (ids: string[]): string[] => h.db.prepare(
  "SELECT DISTINCT delivery_kind FROM callback_deliveries WHERE target_session_id IN (SELECT value FROM json_each(?))",
).pluck().all(JSON.stringify(ids)) as string[];

describe("the ordinary life of a Todo", () => {
  it("ends with only the operator behind every chat in it", async () => {
    const { made, todo, child } = await life(false);
    // Each step did happen: a chat of each delegation, and each of the gateway's wakes.
    expect(made.length).toBeGreaterThanOrEqual(2);
    expect(deliveryKinds(made)).toEqual(expect.arrayContaining(["todo-mention", "decision-answer", "gateway-restart-resume", "todo-child-settled", "todo-quiet-nudge"]));
    expect(Object.fromEntries(made.map((id) => [id, behind(id)]))).toEqual(Object.fromEntries(made.map((id) => [id, ["@operator"]])));
    // And no sentence written on either Todo counts as anybody else's.
    expect(writersOn(todo, child).filter((writer) => writer !== "nobody")).toEqual(["@operator"]);
    expect(await withOpenNote(made)).toEqual(every(made, "edit"));
  });

  it("has a member behind each chat that could have read their one comment", async () => {
    const { made } = await life(true);
    expect(made.length).toBeGreaterThanOrEqual(2);
    expect(Object.fromEntries(made.map((id) => [id, behind(id)])))
      .toEqual(Object.fromEntries(made.map((id) => [id, ["@operator", memberSlot()].sort()])));
    expect(await withOpenNote(made)).toEqual(every(made, "none"));
  });
});

describe("a chat a route starts", () => {
  const spawn = async (body: Record<string, unknown> = {}) => (await operator("POST", "/api/sessions", { prompt: "hello", employee: "alice", ...body })).id as string;

  it("through a connector, which stands for the operator, has the operator behind it", async () => {
    const { routeConnectorMessage } = await import("../../../gateway/connector-route.js");
    let named: readonly string[] | undefined;
    await routeConnectorMessage({ route: async (_msg, _connector, opts) => { named = opts?.noteBehind; return undefined; } }, {} as never, {} as never);
    expect(named).toEqual(["@operator"]);
  });

  it("spawned or delegated has what its parent has", async () => {
    const parent = await spawn();
    await agent(parent, "POST", `/api/sessions/${parent}/message`, { message: "and again" }).catch(() => {});
    const { recordWriters } = await import("../../../calendar/privacy/people-writes.js");
    recordWriters(h.db, parent, [memberSlot()], sessionPeople.asNoteBehind([memberSlot()]));
    const spawned = (await agent(parent, "POST", "/api/sessions", { prompt: "x", employee: "alice" })).id as string;
    const delegated = (await agent(parent, "POST", "/api/delegations", { employee: "alice", task: "x" })).sessionId as string;
    for (const id of [spawned, delegated]) expect(behind(id)).toEqual(["@operator", memberSlot()].sort());
  });

  it("in the app's terminal has whoever opened it, and the chat it was opened from", async () => {
    const { handleTerminalApi } = await import("../../../gateway/terminal-api.js");
    const { Readable } = await import("node:stream");
    const parent = await spawn();
    const { recordWriters } = await import("../../../calendar/privacy/people-writes.js");
    recordWriters(h.db, parent, [memberSlot()], sessionPeople.asNoteBehind([memberSlot()]));
    let made: string | undefined;
    const reply = { writeHead: () => reply, setHeader: () => reply, end: () => reply };
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ hostId: "local", parentSessionId: parent }))]), { method: "POST", headers: { "content-type": "application/json" } });
    await handleTerminalApi(req as never, reply as never, { method: "POST", pathname: "/api/terminals" } as never, {
      getConfig: () => ({ engines: { default: "claude" } }) as never, employees: () => [], isOperator: () => true, isClosed: () => false,
      serialize: (session) => session, behind: () => sessionPeople.OPERATOR_BEHIND, onCreated: (session) => { made = session.id; },
    });
    expect(behind(made!)).toEqual(["@operator", memberSlot()].sort());
  });

  it("by pressing Dispatch has whoever pressed it, and whoever wrote the Todo", async () => {
    const todo = (await ok(h.as(member, "POST", "/api/member/boards/ops/todos", { title: "Water the plants" })));
    const id = (todo.id ?? todo.todo?.id ?? todo.workItem?.id) as string;
    const started = await operator("POST", `/api/work-items/${id}/dispatch`);
    expect(behind(started.sessionId)).toEqual(["@operator", memberSlot()].sort());
  });

  it("by a message scheduled for later has its sender's people when it is sent", async () => {
    const { recordWriters } = await import("../../../calendar/privacy/people-writes.js");
    const sender = await spawn();
    recordWriters(h.db, sender, [memberSlot()], sessionPeople.asNoteBehind([memberSlot()]));
    const target = await spawn();
    const sendAt = new Date(Date.now() + 3_600_000).toISOString();
    const set = await agent(sender, "POST", `/api/sessions/${target}/scheduled-messages`, { message: "later", sendAt });
    expect(behind(target)).toEqual(["@operator"]);
    const { fireScheduledMessage } = await import("../../../sessions/scheduled-message-fire.js");
    const { GATEWAY_TOKEN } = await import("../../../accounts/__tests__/accounts-harness.js");
    const sent = await fireScheduledMessage(set.scheduledMessage.id, { connection: () => ({ baseUrl: h.baseUrl, token: GATEWAY_TOKEN }) });
    expect(sent?.sent, sent?.message.error ?? "not fired").toBe(true);
    expect(behind(target)).toEqual(["@operator", memberSlot()].sort());
  });

  it("under a parent that did not ask for it has the parent's people too", async () => {
    const parent = await spawn();
    const { recordWriters } = await import("../../../calendar/privacy/people-writes.js");
    recordWriters(h.db, parent, [memberSlot()], sessionPeople.asNoteBehind([memberSlot()]));
    const child = await spawn({ parentSessionId: parent });
    expect(behind(child)).toEqual(["@operator", memberSlot()].sort());
  });

  it("named as parent of a delegation has the caller's people and the Todo's writers, whose title its card shows", async () => {
    const caller = await spawn();
    const { recordWriters } = await import("../../../calendar/privacy/people-writes.js");
    recordWriters(h.db, caller, [memberSlot()], sessionPeople.asNoteBehind([memberSlot()]));
    const parent = await spawn();
    await agent(caller, "POST", "/api/delegations", { employee: "alice", task: "x", parentSessionId: parent });
    expect(behind(parent)).toEqual(["@operator", memberSlot()].sort());
  });

  it("that asked a question has whoever answered it, though the answer itself goes elsewhere", async () => {
    const todo = (await operator("POST", "/api/work-items", { title: "Pick a paint", department: "ops" })).workItem.id as string;
    const asker = (await operator("POST", "/api/delegations", { employee: "alice", task: "Paint it", workItemId: todo })).sessionId as string;
    const asked = await agent(asker, "POST", "/api/decisions", { workItemId: todo, question: "Which paint?", options: [{ label: "Blue" }, { label: "Red" }] });
    // The asker is put away, so the answer goes to the Todo's owner, and only the card is written into the asker's chat.
    h.db.prepare("UPDATE sessions SET archived_at = ? WHERE id = ?").run(new Date().toISOString(), asker);
    const boss = await h.join("painter@example.test", "owner");
    await ok(h.as(boss, "POST", `/api/member/decisions/${asked.decision.id}/answer`, { option: 1, surface: "todo" }));
    expect(behind(asker)).toContain(`user:${boss.userId}`);
  });

  it("that a message is stored in has its sender with it, or not the message", async () => {
    const { claimIncomingTurn } = await import("../../../sessions/incoming-turn.js");
    const target = await spawn();
    const stored = () => registry.getMessages(target).length;
    const before = stored();
    const turn = { sessionId: target, sessionKey: target, prompt: "p", isNotification: false, role: "user" as const, content: "p" };
    expect(() => claimIncomingTurn({ ...turn, written: () => { throw new Error("could not write who sent it"); } })).toThrow();
    expect(stored()).toBe(before);
  });

  describe("that only a member was behind", () => {
    const membersChat = () => {
      const key = `members-chat:${Math.random()}`;
      const id = registry.createSession({
        engine: "claude", source: "web", sourceRef: key, sessionKey: key, employee: "alice",
        people: [memberSlot()], noteBehind: sessionPeople.asNoteBehind([memberSlot()]),
      }).id;
      return { id, key };
    };

    it("has whoever edits a message waiting in its queue", async () => {
      const { enqueueQueueItem } = await import("../../../sessions/queue-item-registry.js");
      const { id, key } = membersChat();
      const item = enqueueQueueItem(id, key, "first words");
      expect(behind(id)).toEqual([memberSlot()]);
      await operator("PATCH", `/api/sessions/${id}/queue/${item}`, { prompt: "other words" });
      expect(behind(id)).toEqual(["@operator", memberSlot()].sort());
    });

    it("has whoever edits a message scheduled for it, before it is sent", async () => {
      const { id } = membersChat();
      const sendAt = new Date(Date.now() + 3_600_000).toISOString();
      const set = await operator("POST", `/api/sessions/${id}/scheduled-messages`, { message: "later", sendAt });
      expect(behind(id)).toEqual([memberSlot()]);
      await operator("PATCH", `/api/scheduled-messages/${set.scheduledMessage.id}`, { message: "other words" });
      expect(behind(id)).toEqual(["@operator", memberSlot()].sort());
    });

    it("is behind a comment it wrote, with whoever has come to be behind it since", async () => {
      const { noteBehindOfComment } = await import("../../../gateway/starter.js");
      const { recordWriters } = await import("../../../calendar/privacy/people-writes.js");
      const { id } = membersChat();
      const todo = (await operator("POST", "/api/work-items", { title: "Label the jars", department: "ops" })).workItem.id as string;
      const comment = (await agent(id, "POST", `/api/work-items/${todo}/comments`, { body: "Done" })).comment;
      recordWriters(h.db, id, ["user:usr_later"], sessionPeople.asNoteBehind(["user:usr_later"]));
      expect([...noteBehindOfComment(h.db, comment)]).toEqual(expect.arrayContaining([memberSlot(), "user:usr_later"]));
    });
  });

  it("that another chat writes into has that chat's people from then on", async () => {
    const writer = await spawn();
    const { recordWriters } = await import("../../../calendar/privacy/people-writes.js");
    recordWriters(h.db, writer, [memberSlot()], sessionPeople.asNoteBehind([memberSlot()]));
    const target = await spawn();
    await agent(writer, "POST", `/api/sessions/${target}/message`, { message: "hello from another chat" });
    expect(behind(target)).toEqual(["@operator", memberSlot()].sort());
  });
});

describe("a chat the gateway starts", () => {
  const hook = (prompt: string) => ({ name: "on-todo", event: "todo.created", action: { spawn: { employee: "alice", prompt } } });

  it("by a board hook has whoever wrote the hook, whoever wrote what it quotes, and whoever set it off, linked or not", async () => {
    const owner = await h.join("hook-owner@example.test", "owner");
    const todo = (await ok(h.as(member, "POST", "/api/member/boards/ops/todos", { title: "Fix the door" }))).id
      ?? (h.db.prepare("SELECT id FROM work_items WHERE title = 'Fix the door'").pluck().get() as string);
    authors.recordHooks(h.db, [], [hook("Look at it")], [`user:${owner.userId}`]);
    const { runSpawnAction } = await import("../../../board-hooks/actions.js");
    const { buildBasePayload } = await import("../../../board-hooks/payload.js");
    const event = h.db.prepare("SELECT id, work_item_id AS workItemId, kind, from_status AS fromStatus, to_status AS toStatus, actor, detail, created_at AS createdAt FROM work_item_events WHERE work_item_id = ? AND kind = 'created'").get(todo) as Record<string, unknown>;
    const base = buildBasePayload({ ...event, detail: JSON.parse((event.detail as string) ?? "null") } as never, "todo.created")!;
    const outcome = await runSpawnAction(h.context, hook("Look at it").action.spawn, { ...base, fireId: "f", hook: "on-todo", chain: ["on-todo"] });
    expect(outcome.sessionId, outcome.error).toBeTruthy();
    const session = outcome.sessionId!;
    const again = await runSpawnAction(h.context, hook("Look at it").action.spawn, {
      ...base, actor: { kind: "member", raw: "user:usr_setter", member: "usr_setter" }, fireId: "g", hook: "on-todo", chain: ["on-todo"],
    });
    // Somebody who wrote none of it and only set it off is behind it too.
    expect(behind(again.sessionId!)).toContain("user:usr_setter");
    expect(behind(session)).not.toContain("user:usr_setter");
    // The link taken away, as a refused one never is made: what was quoted is on the list itself.
    h.db.prepare("UPDATE sessions SET work_item_id = NULL WHERE id = ?").run(outcome.sessionId);
    expect(behind(outcome.sessionId!)).toEqual([`user:${owner.userId}`, memberSlot()].sort());
  });

  it("by a calendar hook has whoever wrote the hook and whoever set it off, and nobody to name for a busy time's title", async () => {
    const { noteBehindFiring } = await import("../../../calendar/hooks/payload.js");
    const calendar = { name: "on-calendar", action: { spawn: { employee: "alice", prompt: "Plan" } } };
    authors.recordHooks(h.db, [], [{ ...calendar, event: "calendar.busy_changed" }], [memberSlot()]);
    const raw = { runId: null, causes: [], actor: "@operator" } as never;
    const base = { actor: { kind: "operator", raw: "@operator" }, changes: [] } as never;
    const told = (over: object) => [...noteBehindFiring(h.db, calendar as never, { ...(base as object), ...over } as never, raw)].sort();
    // With one owner account at most, "the operator did it" names the operator.
    expect(told({})).toEqual(["@operator", memberSlot()].sort());
    expect(told({ actor: { kind: "member", raw: null, member: member.userId }, changes: [{ entity: "busy", title: "Dentist" }] })).toEqual(["unrecorded", memberSlot()].sort());
    expect(told({ actor: { kind: "member", raw: null, member: member.userId } })).toEqual([memberSlot()]);
    // A change from the operator's Google account, or a comment about one, was set off by the operator.
    for (const raw of ["google", "google-calendar"]) expect(told({ actor: { kind: "system", raw } })).toEqual(["@operator", memberSlot()].sort());
    // A repeating Todo stands for whoever set it; one whose setter was never kept cannot be named.
    const { noteSeriesCause } = await import("../../../calendar/causes.js");
    noteSeriesCause(h.db, "ser_set", "@operator", { raw: "user:usr_repeats", kind: "member", member: "usr_repeats" });
    expect(told({ actor: { kind: "system", raw: "series:ser_set" } })).toEqual([memberSlot(), "user:usr_repeats"].sort());
    expect(told({ actor: { kind: "system", raw: "series:ser_unknown" } })).toEqual([memberSlot(), "unrecorded"].sort());
  });

  it("by a cron job has the job's writers and whoever fired it", async () => {
    const { runCronJob } = await import("../../../cron/runner.js");
    const job = { id: "nightly", name: "nightly", schedule: "0 1 * * *", prompt: "Tidy", enabled: true, employee: "alice", todo: false };
    authors.recordCronJobs(h.db, [], [job], [memberSlot()]);
    const routed: Array<readonly string[] | undefined> = [];
    const manager = { route: async (_msg: unknown, _connector: unknown, opts: { noteBehind?: readonly string[] }) => { routed.push(opts.noteBehind); return undefined; } };
    const config = { engines: { default: "claude" }, cron: {} } as never;
    await runCronJob(job, manager as never, config, new Map(), { behind: sessionPeople.NOBODY_BEHIND, noteBehind: sessionPeople.NOTE_NOBODY });
    await runCronJob(job, manager as never, config, new Map(), { behind: sessionPeople.OPERATOR_BEHIND, noteBehind: sessionPeople.asNoteBehind(["@operator"]) });
    await runCronJob(job, manager as never, config, new Map());
    expect(routed.map((list) => [...list!].sort())).toEqual([[memberSlot()], ["@operator", memberSlot()].sort(), ["unrecorded", memberSlot()].sort()]);
  });

  it("that a person set off in the app has nobody to name once there are two owner accounts", async () => {
    const world = await import("../../../accounts/__tests__/operator-world.js");
    const first = await world.makeOwner(h, "first@example.test");
    expect((await world.confirm(h, first)).status).toBe(200);
    await world.makeOwner(h, "second@example.test");
    const id = (await ok(world.asOwner(h, first, "POST", "/api/sessions", { prompt: "hello", employee: "alice" }))).id as string;
    // A request with an account is that account, however many owners there are.
    expect(behind(id)).toEqual([first.slot]);
    expect([...people.noteBehindActor(h.db, { kind: "operator", raw: "operator" })]).toEqual(["unrecorded"]);
    const { actorOfChange } = await import("../../../calendar/hooks/actor.js");
    expect([...people.noteBehindActor(h.db, actorOfChange("google", { owner: "@operator" }))]).toEqual(["unrecorded"]);
  });

  it("set off by an actor nobody listed has somebody who cannot be named, and by the gateway's own nobody", async () => {
    const { RECONCILER_ACTOR, PARK_EXPIRY_ACTOR, DEPENDENCY_RELEASE_ACTOR, ACCOUNT_REMOVAL_ACTOR } = await import("../../../work-items/event-log.js");
    const { AVAILABILITY_RESUME_ACTOR } = await import("../../../work-items/availability-resume.js");
    const { TODO_RECOVERY_ACTOR } = await import("../../../work-items/recovery.js");
    const { QUIET_WATCH_ACTOR } = await import("../../../work-items/quiet-watch.js");
    const { BOARD_WALK_ACTOR } = await import("../../../board-walk/apply.js");
    const { DISPATCH_SCHEDULE_ACTOR } = await import("../../../gateway/dispatch-schedule-fire.js");
    const { RETIRED_APPROVAL_AUTHOR } = await import("../../../work-items/retired-approvals.js");
    const by = (raw: string | null, kind = "system") => [...people.noteBehindActor(h.db, { kind, raw })];
    const gateways = [
      RECONCILER_ACTOR, PARK_EXPIRY_ACTOR, DEPENDENCY_RELEASE_ACTOR, ACCOUNT_REMOVAL_ACTOR, AVAILABILITY_RESUME_ACTOR,
      TODO_RECOVERY_ACTOR, QUIET_WATCH_ACTOR, BOARD_WALK_ACTOR, DISPATCH_SCHEDULE_ACTOR, RETIRED_APPROVAL_AUTHOR,
      "placer", "personal-board", "child-settle-wake", "hundredfold", "policy:trust",
    ];
    expect(Object.fromEntries(gateways.map((actor) => [actor, by(actor)]))).toEqual(Object.fromEntries(gateways.map((actor) => [actor, ["nobody"]])));
    for (const raw of ["a-new-sweeper", "hook:on-todo", "calendar", "run:run_unknown", "system", null]) expect(by(raw), String(raw)).toEqual(["unrecorded"]);
    // A gateway name on an agent's own write is that agent's, which names no chat.
    expect(by("board-walk", "employee")).toEqual(["unrecorded"]);
  });

  it("set off by a run or a repeating Todo has whoever is behind that run's chat or set the series", async () => {
    const runs = await import("../../../calendar/runs/store.js");
    const { noteSeriesCause } = await import("../../../calendar/causes.js");
    const store = await import("../../../work-items/store.js");
    const asked = registry.createSession({
      engine: "claude", source: "web", sourceRef: "run-chat", people: ["user:usr_rory"], noteBehind: sessionPeople.asNoteBehind(["user:usr_rory"]),
    }).id;
    const run = runs.insertRun(h.db, { owner: "@operator", trigger: "manual", status: "applied", fingerprint: "f", startedAt: new Date().toISOString() } as never);
    runs.updateRun(h.db, run, { sessionId: asked });
    expect([...people.noteBehindActor(h.db, { kind: "system", raw: `run:${run}` })]).toEqual(["user:usr_rory"]);
    h.db.prepare(
      `INSERT INTO calendar_series (id, owner, board, template, rule, kind, starts_on, owed_from, created_by, created_at, updated_at)
       VALUES ('ser_weekly', '@operator', 'general', '{}', '{}', 'must_do', '2030-01-07', '2030-01-07', 'x', 'x', 'x')`,
    ).run();
    noteSeriesCause(h.db, "ser_weekly", "@operator", { raw: "user:usr_weekly", kind: "member", member: "usr_weekly" });
    const todoId = store.createWorkItem({ title: "Water the plants", department: "ops", source: "connector", sourceRef: "calendar-series:ser_weekly:2030-01-07" }).id;
    expect([...people.noteBehindActor(h.db, { kind: "system", raw: "calendar", todoId })]).toEqual(["user:usr_weekly"]);
  });

  it("set off by a Todo a connector or a job made has whoever wrote it, and nobody to name where that was not kept", async () => {
    const store = await import("../../../work-items/store.js");
    const { runSpawnAction } = await import("../../../board-hooks/actions.js");
    const { buildBasePayload } = await import("../../../board-hooks/payload.js");
    const { causeOfEvent } = await import("../../../calendar/hooks/actor.js");
    const sorting = { ...hook("Sort it"), name: "on-made" };
    authors.recordHooks(h.db, [], [sorting], ["@operator"]);
    const made = async (source: "connector" | "cron", writers?: string[]) => {
      const id = store.createWorkItem(
        { title: `From ${source} ${Math.random()}`, department: "ops", source, sourceRef: `${source}:${Math.random()}`, createdBy: `${source}:nightly` },
        writers ? { writers } : {},
      ).id;
      const event = store.listWorkItemEvents(id).find((one) => one.kind === "created")!;
      const base = buildBasePayload(event, "todo.created")!;
      expect(base.actor).toMatchObject({ kind: "system", raw: source });
      const outcome = await runSpawnAction(h.context, sorting.action.spawn, { ...base, fireId: id, hook: "on-made", chain: ["on-made"] });
      // The same creator as the calendar keeps it for later, where the Todo is not told beside it.
      return { chat: behind(outcome.sessionId!), cause: [...people.noteBehindActor(h.db, causeOfEvent(event))] };
    };
    expect(await made("cron", [memberSlot()])).toEqual({ chat: ["@operator", memberSlot()].sort(), cause: [memberSlot()] });
    expect(await made("connector")).toEqual({ chat: ["@operator", "unrecorded"], cause: ["unrecorded"] });
  });

  it("by the board walk has everybody behind the walk's chat, whose reason it is given", async () => {
    const { startTodo } = await import("../../../board-walk/apply.js");
    const store = await import("../../../work-items/store.js");
    const item = store.createWorkItem({ title: "Sweep the yard", department: "ops", assignee: "alice", status: "backlog" }, { writers: ["@operator"] });
    let given: readonly string[] | undefined;
    startTodo({
      settings: { actions: { dispatch: true, comment: false } } as never, state: { stuckFlags: {} } as never, now: Date.now,
      resolveLink: (async () => ({})) as never, people: () => sessionPeople.asNoteBehind([memberSlot()]),
      dispatch: (_item, _decision, noteBehind) => { given = noteBehind; return { ok: false, status: 409, body: { error: "not now" } }; },
    }, { id: item.id, reason: "spare capacity" } as never);
    expect(given).toEqual([memberSlot()]);
  });

  it("by the scheduler has the calendar's owner", async () => {
    const { spawnInput } = await import("../../../calendar/runs/session.js");
    const input = spawnInput({ runId: "r", owner: memberSlot(), trigger: "hourly", rules: "" } as never, { employee: null, engine: "claude" } as never, () => {});
    expect(input.noteBehind).toEqual([memberSlot()]);
  });
});
