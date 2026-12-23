import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";
import { mcpClient } from "./mcp-client.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, startCalendar, stopCalendar } from "./placement-harness.js";

/**
 * The person on a personal board is always the board's owner: set wherever a Todo is written, never changed, and the
 * operator as the person never puts a Todo in the operator's queue (it is stored as a row, and the queue reads the agent
 * slot).
 */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let store: typeof import("../../work-items/store.js");
let people: typeof import("../../work-items/board-person.js");
let reparent: typeof import("../../work-items/reparent.js");
let transitions: typeof import("../../work-items/transitions.js");
let privacy: typeof import("../privacy/boards.js");
let bob: string;
let carol: string;

const OP = "@operator";
const MINE = "mine";
const THEIRS = "theirs";
const SHARED = "platform";

beforeAll(async () => {
  ({ db, registry } = await startCalendar());
  store = await import("../../work-items/store.js");
  people = await import("../../work-items/board-person.js");
  reparent = await import("../../work-items/reparent.js");
  transitions = await import("../../work-items/transitions.js");
  privacy = await import("../privacy/boards.js");
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const user = (name: string) => createUser(db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: OP, instanceRole: "member" }).id;
  bob = user("bob");
  carol = user("carol");
  for (const department of [MINE, THEIRS]) store.ensureDepartmentRegistered(department);
  upsertGrant(db, { userId: bob, department: THEIRS, role: "owner", grantedBy: OP });
  upsertGrant(db, { userId: bob, department: SHARED, role: "collaborator", grantedBy: OP });
}, 60_000);
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  db.prepare("DELETE FROM todo_people").run();
  db.prepare("DELETE FROM meta WHERE key = 'personal_board_person_filled'").run();
  makePrivate(db, MINE, { personalOwner: OP });
  makePrivate(db, THEIRS, { personalOwner: `user:${bob}`, changedBy: `user:${bob}` });
});

const bobId = () => `user:${bob}`;
/** A tool client for a session acting for the operator: a session that acts for nobody reads no personal board. */
async function operatorTools() {
  const { id } = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  const { recordRequester } = await import("../privacy/requesters.js");
  recordRequester(db, id, { person: OP, source: "started", scopeBoard: null });
  return mcpClient(id);
}
const read = (id: string) => store.getWorkItem(id)!;
const row = (id: string) => db.prepare("SELECT person, set_by FROM todo_people WHERE todo_id = ?").get(id) as { person: string; set_by: string } | undefined;
const make = (department: string, extra: Record<string, unknown> = {}) => store.createWorkItem({ title: "A Todo", department, ...extra });
const patch = (id: string, body: Record<string, unknown>) => call("PATCH", `/api/work-items/${id}`, { expectedVersion: read(id).version, ...body });
const eventKinds = (id: string) => store.listWorkItemEvents(id).map((event) => event.kind);
const queue = () => store.queryWorkItems({ needsAttentionFor: OP, needsAttentionOperator: true, limit: 200 }).workItems.map((item) => item.id).sort();
/** A Todo as it is stored before this change: no person, written straight to the tables. */
const bare = (id: string) => db.prepare("DELETE FROM todo_people WHERE todo_id = ?").run(id);

describe("every way in sets the owner as the person", () => {
  it("a new Todo on the operator's personal board has the operator as its person, with no agent and no event beyond its creation", () => {
    const todo = make(MINE);
    expect(read(todo.id)).toMatchObject({ humanAssignee: OP, assignee: null });
    expect(row(todo.id)).toMatchObject({ person: OP });
    expect(eventKinds(todo.id)).toEqual(["created"]);
  });

  it("a new Todo on a member's personal board has that member", () => {
    expect(read(make(THEIRS).id).humanAssignee).toBe(bobId());
  });

  it("the same Todo on an ordinary board has no person", () => {
    expect(read(make(SHARED).id)).toMatchObject({ humanAssignee: null, assignee: null });
  });

  it("a sub-Todo, and a sub-Todo of that, have the owner too", () => {
    const root = make(MINE);
    const child = store.createWorkItem({ title: "Child", parentId: root.id });
    const grandchild = store.createWorkItem({ title: "Grandchild", parentId: child.id });
    expect([child, grandchild].map((item) => read(item.id).humanAssignee)).toEqual([OP, OP]);
  });

  it("created through the route, the agent's tool and a repeating series: the same", async () => {
    const viaRoute = await createTodo({ title: "Through the route", department: MINE });
    expect(read(viaRoute).humanAssignee).toBe(OP);
    const { tool } = await operatorTools();
    const said = await tool("create_work_item", { title: "Through the tool", department: MINE });
    expect(said).not.toMatch(/^Error/);
    const made = store.listWorkItems({ department: MINE, limit: 50 }).find((item) => item.title === "Through the tool")!;
    expect(read(made.id).humanAssignee).toBe(OP);
  });

  it("an occurrence of a repeating Todo is made with the owner as its person", async () => {
    const reply = await expectStatus(call("POST", "/api/calendar/series", {
      board: MINE, template: { title: "Weekly review", estimateMin: 60 }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: MONDAY,
    }), 201);
    const todoId = reply.series.occurrences[0].todoId as string;
    expect(read(todoId)).toMatchObject({ humanAssignee: OP, assignee: null });
  });

  it("a Todo moved onto the board takes the owner, whoever it had, and its whole tree with it", async () => {
    const root = make(SHARED);
    const child = store.createWorkItem({ title: "Child", parentId: root.id });
    const grandchild = store.createWorkItem({ title: "Grandchild", parentId: child.id });
    const closed = store.createWorkItem({ title: "Closed", parentId: root.id });
    db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = ?").run(new Date().toISOString(), closed.id);
    db.prepare("INSERT INTO todo_people (todo_id, person, set_by, set_at) VALUES (?, ?, 'operator', 't')").run(child.id, `user:${carol}`);
    const moved = await patch(root.id, { department: MINE, confirm: true });
    expect(moved.status).toBe(200);
    expect([root, child, grandchild].map((item) => read(item.id).humanAssignee)).toEqual([OP, OP, OP]);
    expect(read(closed.id).humanAssignee).toBeNull();
  });

  it("a Todo made a sub-Todo of one on the board takes the board's owner, with its own sub-Todos", () => {
    const home = make(MINE);
    const stray = make(SHARED);
    const strayChild = store.createWorkItem({ title: "Stray child", parentId: stray.id });
    reparent.reparentWorkItem(stray.id, home.id, { actor: "operator" });
    expect([stray, strayChild].map((item) => read(item.id).humanAssignee)).toEqual([OP, OP]);
  });

  it("a member's tree moved onto their board takes the member, not the operator", async () => {
    const root = make(SHARED);
    store.updateWorkItem(root.id, { department: THEIRS });
    expect(read(root.id).humanAssignee).toBe(bobId());
  });

  it("a closed Todo opened again takes the owner", async () => {
    const todo = make(MINE);
    db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = ?").run(new Date().toISOString(), todo.id);
    bare(todo.id);
    transitions.transition(todo.id, "backlog", "operator", { human: true, manual: true });
    expect(read(todo.id).humanAssignee).toBe(OP);
  });
});

describe("the person cannot be changed there, and a refused change says why", () => {
  it("is refused through the route for any other name and for none, and the owner sent again is not a change", async () => {
    const todo = make(MINE);
    const before = read(todo.id).version;
    for (const humanAssignee of [null, bobId(), `user:${carol}`]) {
      const reply = await patch(todo.id, { humanAssignee });
      expect([humanAssignee, reply.status, reply.body.code]).toEqual([humanAssignee, 422, "todo_person_fixed_on_personal_board"]);
      expect(reply.body.error).toMatch(/personal board/);
    }
    expect(read(todo.id)).toMatchObject({ humanAssignee: OP, version: before });
    const again = await patch(todo.id, { humanAssignee: OP });
    expect(again.status).toBe(200);
    expect(read(todo.id)).toMatchObject({ humanAssignee: OP, version: before });
    expect(eventKinds(todo.id)).toEqual(["created"]);
  });

  it("is refused on a member's board for the operator and for another member, and the member's own name again changes nothing", () => {
    const todo = make(THEIRS);
    const edit = (humanAssignee: string | null) => () => store.updateWorkItemConditional(todo.id, { humanAssignee }, { expectedVersion: read(todo.id).version });
    for (const person of [OP, `user:${carol}`, null]) expect(edit(person), String(person)).toThrow(/personal board/);
    const before = read(todo.id).version;
    expect(edit(bobId())).not.toThrow();
    expect(read(todo.id)).toMatchObject({ humanAssignee: bobId(), version: before });
  });

  it("is refused for a sub-Todo as for its root", async () => {
    const root = make(MINE);
    const child = store.createWorkItem({ title: "Child", parentId: root.id });
    const reply = await patch(child.id, { humanAssignee: null });
    expect(reply.status).toBe(422);
    expect(read(child.id).humanAssignee).toBe(OP);
  });

  it("is refused in the store for any other writer, not ignored", () => {
    const todo = make(MINE);
    expect(() => store.updateWorkItemConditional(todo.id, { humanAssignee: null }, { expectedVersion: read(todo.id).version })).toThrow(/personal board/);
    expect(read(todo.id).humanAssignee).toBe(OP);
  });

  it("is refused when one edit both moves the Todo onto the board and names someone else", async () => {
    const todo = make(SHARED);
    const reply = await patch(todo.id, { department: MINE, humanAssignee: `user:${bob}`, confirm: true });
    expect(reply.status).toBe(422);
    expect(read(todo.id)).toMatchObject({ department: SHARED, humanAssignee: null });
  });

});

describe("the agent slot moves alone, and the owner stays the person", () => {
  it("an agent can be set on a Todo there and cleared again, leaving the owner and never sending it to the operator's queue", async () => {
    const todo = make(MINE);
    const set = await patch(todo.id, { assignee: "route-worker" });
    expect(set.status).toBe(200);
    expect(read(todo.id)).toMatchObject({ assignee: "route-worker", humanAssignee: OP });
    expect(queue()).not.toContain(todo.id);
    const cleared = await patch(todo.id, { assignee: null });
    expect(cleared.status).toBe(200);
    expect(read(todo.id)).toMatchObject({ assignee: null, humanAssignee: OP });
    expect(row(todo.id)).toMatchObject({ person: OP });
  });

  it("through the tool: assign then unassign keeps the owner, and the Todo is never in the operator's queue for it", async () => {
    const todo = make(MINE);
    const { tool } = await operatorTools();
    await tool("assign_work_item", { id: todo.id, assignee: "route-worker" });
    expect(read(todo.id)).toMatchObject({ humanAssignee: OP });
    await tool("assign_work_item", { id: todo.id, assignee: "@unassigned" });
    expect(read(todo.id)).toMatchObject({ assignee: null, humanAssignee: OP });
    expect(queue()).not.toContain(todo.id);
  });

  it("a Todo that really waits on the operator is still the operator's, and moves back to an agent keeping the owner", async () => {
    const todo = make(MINE);
    await patch(todo.id, { assignee: OP });
    expect(read(todo.id)).toMatchObject({ assignee: OP, humanAssignee: OP });
    expect(row(todo.id)).toBeUndefined();
    await patch(todo.id, { assignee: "route-worker" });
    expect(read(todo.id)).toMatchObject({ assignee: "route-worker", humanAssignee: OP });
  });

  it("on a member's board an assignment to the operator leaves the member as the person", async () => {
    const todo = make(THEIRS);
    store.updateWorkItem(todo.id, { assignee: OP });
    expect(read(todo.id)).toMatchObject({ assignee: OP, humanAssignee: bobId() });
    store.updateWorkItem(todo.id, { assignee: null });
    expect(read(todo.id)).toMatchObject({ assignee: null, humanAssignee: bobId() });
  });
});

describe("moved off the board, the Todo keeps its person, who can then be changed", () => {
  it("through the route", async () => {
    const viaRoute = make(MINE);
    expect((await patch(viaRoute.id, { department: SHARED, confirm: true })).status).toBe(200);
    expect(read(viaRoute.id)).toMatchObject({ department: SHARED, humanAssignee: OP });
    const cleared = await patch(viaRoute.id, { humanAssignee: null });
    expect(cleared.status).toBe(200);
    expect(read(viaRoute.id).humanAssignee).toBeNull();
  });

  it("a member's Todo moved off their board keeps them as its person, who can then be changed", () => {
    const todo = make(THEIRS);
    store.updateWorkItem(todo.id, { department: SHARED });
    expect(read(todo.id)).toMatchObject({ department: SHARED, humanAssignee: bobId() });
    expect(() => store.updateWorkItemConditional(todo.id, { humanAssignee: null }, { expectedVersion: read(todo.id).version })).not.toThrow();
    expect(read(todo.id).humanAssignee).toBeNull();
  });

  it("a sub-Todo detached from a tree on the board keeps its person", async () => {
    const root = make(MINE);
    const child = store.createWorkItem({ title: "Child", parentId: root.id });
    reparent.reparentWorkItem(child.id, null, { actor: "operator" });
    expect(read(child.id)).toMatchObject({ humanAssignee: OP });
  });

  it("a personal board's owner cannot change, so no person has to follow one", () => {
    const actor = { by: bobId(), userId: bob, slots: [bobId()] };
    // Making a personal board private again, the only change the board routes offer it, leaves its owner alone.
    expect(privacy.changePrivacy(db, actor, THEIRS, { private: true, confirm: false })).toBeUndefined();
    expect(people.personalOwnerOfBoard(db, THEIRS)).toBe(bobId());
    expect(privacy.changePrivacy(db, actor, THEIRS, { private: false, confirm: true })?.body.code).toBe("personal_board");
    expect(people.personalOwnerOfBoard(db, THEIRS)).toBe(bobId());
  });
});

describe("the operator as the person does not make a Todo wait on the operator", () => {
  it("the operator's queue is the same with the person filled in as without it, for open, blocked and in-review Todos", async () => {
    const open = make(MINE);
    const blockedAlone = make(MINE);
    const blockedOnAgent = make(MINE);
    const inReview = make(MINE);
    store.updateWorkItem(blockedOnAgent.id, { assignee: "route-worker" });
    store.updateWorkItem(inReview.id, { assignee: "route-worker" });
    db.prepare("UPDATE work_items SET status = 'blocked' WHERE id IN (?, ?)").run(blockedAlone.id, blockedOnAgent.id);
    db.prepare("UPDATE work_items SET status = 'in_review' WHERE id = ?").run(inReview.id);
    const withPerson = queue();
    db.prepare("DELETE FROM todo_people").run();
    expect(queue()).toEqual(withPerson);
    // Blocked with nobody holding it is the operator's, as it was; blocked on an agent is the agent's; open work is nobody's.
    expect(withPerson).toContain(blockedAlone.id);
    expect(withPerson).not.toContain(blockedOnAgent.id);
    expect(withPerson).not.toContain(open.id);
    expect(withPerson).not.toContain(inReview.id);
  });

  it("makes no assignment, no hook event and no calendar run: nothing in the Todo's events but its creation", async () => {
    const seen: string[] = [];
    const { addWorkItemEventFollower } = await import("../../work-items/board-event-tap.js");
    const stop = addWorkItemEventFollower((event) => void seen.push(`${event.kind}:${event.workItemId}`));
    try {
      const todo = make(MINE);
      const base = seen.filter((entry) => entry.endsWith(todo.id));
      expect(base).toEqual([`created:${todo.id}`]);
      people.fillBoardPerson(db, [todo.id], { setBy: "test" });
      expect(seen.filter((entry) => entry.endsWith(todo.id))).toEqual(base);
    } finally { stop(); }
  });
});

describe("the one-time fill on upgrade", () => {
  /** Todos as a home from before this change holds them: on the boards, with no person. */
  function oldHome() {
    const open = make(MINE);
    const onAgent = make(MINE, { assignee: "route-worker" });
    const waiting = make(MINE, { assignee: OP });
    const blocked = make(MINE);
    const closed = make(MINE);
    const member = make(THEIRS);
    const elsewhere = make(SHARED);
    const child = store.createWorkItem({ title: "Child", parentId: open.id });
    db.prepare("UPDATE work_items SET status = 'blocked' WHERE id = ?").run(blocked.id);
    db.prepare("UPDATE work_items SET status = 'done', closed_at = ? WHERE id = ?").run(new Date().toISOString(), closed.id);
    db.prepare("DELETE FROM todo_people").run();
    db.prepare("DELETE FROM meta WHERE key = 'personal_board_person_filled'").run();
    return { open, onAgent, waiting, blocked, closed, member, elsewhere, child };
  }
  const snapshot = (ids: string[]) => ids.map((id) => {
    const item = read(id);
    return { id, assignee: item.assignee, status: item.status, version: item.version, updatedAt: item.updatedAt, person: item.humanAssignee, events: eventKinds(id) };
  });

  it("fills open Todos, leaves closed ones and other boards, and changes nothing but the person", () => {
    const old = oldHome();
    const all = Object.values(old).map((item) => item.id);
    const before = snapshot(all);
    const queueBefore = queue();
    const filled = people.fillPersonalBoardsOnce(db);
    expect(filled.sort()).toEqual([old.open.id, old.onAgent.id, old.blocked.id, old.child.id, old.member.id].sort());
    const after = snapshot(all);
    const person = Object.fromEntries(after.map((item) => [item.id, item.person]));
    expect(person).toMatchObject({
      [old.open.id]: OP, [old.onAgent.id]: OP, [old.waiting.id]: OP, [old.blocked.id]: OP, [old.child.id]: OP,
      [old.member.id]: bobId(), [old.closed.id]: null, [old.elsewhere.id]: null,
    });
    // Only the person differs: the agent, the status, the version, the time and the events are as they were.
    expect(after.map(({ person: _a, ...rest }) => rest)).toEqual(before.map(({ person: _b, ...rest }) => rest));
    expect(queue()).toEqual(queueBefore);
    // The Todo that waits on the operator needs no row: it reads as theirs already.
    expect(row(old.waiting.id)).toBeUndefined();
  });

  it("runs once, and running the fill again gives the same result and deletes nothing", () => {
    const old = oldHome();
    const total = Number(db.prepare("SELECT COUNT(*) FROM work_items").pluck().get());
    const first = people.fillPersonalBoardsOnce(db);
    expect(first.length).toBeGreaterThan(0);
    const rows = db.prepare("SELECT todo_id, person, set_by, set_at FROM todo_people ORDER BY todo_id").all();
    expect(people.fillPersonalBoardsOnce(db)).toEqual([]);
    expect(people.fillBoardPerson(db, people.todosMissingBoardPerson(db), { setBy: "again", skipClosed: true })).toEqual([]);
    expect(db.prepare("SELECT todo_id, person, set_by, set_at FROM todo_people ORDER BY todo_id").all()).toEqual(rows);
    expect(read(old.open.id)).toBeDefined();
    expect(Number(db.prepare("SELECT COUNT(*) FROM work_items").pluck().get())).toBe(total);
  });

  it("a person someone else had set is replaced by the owner, and a user's row beside a waiting Todo goes", () => {
    const todo = make(MINE, { assignee: OP });
    db.prepare("INSERT INTO todo_people (todo_id, person, set_by, set_at) VALUES (?, ?, 'operator', 't')").run(todo.id, `user:${carol}`);
    const other = make(MINE);
    db.prepare("INSERT OR REPLACE INTO todo_people (todo_id, person, set_by, set_at) VALUES (?, ?, 'operator', 't')").run(other.id, `user:${carol}`);
    db.prepare("DELETE FROM meta WHERE key = 'personal_board_person_filled'").run();
    people.fillPersonalBoardsOnce(db);
    expect(read(todo.id)).toMatchObject({ assignee: OP, humanAssignee: OP });
    expect(row(todo.id)).toBeUndefined();
    expect(read(other.id).humanAssignee).toBe(OP);
  });

  it("on a fresh home, with no personal board, there is nothing to fill and it is still marked done", () => {
    clearPrivacy(db);
    make(SHARED);
    expect(people.fillPersonalBoardsOnce(db)).toEqual([]);
    expect(db.prepare("SELECT 1 FROM meta WHERE key = 'personal_board_person_filled'").get()).toBeDefined();
  });
});

describe("how the two slots land on a personal board", () => {
  const plan = (agent: string | null, person: string | null, input: { assignee?: string | null; humanAssignee?: string | null }, owner: string) =>
    import("../../work-items/person-write.js").then(({ planOwnership }) => {
      const result = planOwnership({ assignee: agent }, person, input, owner);
      return { agent: result.assignee, person: result.person, to: result.to };
    });

  it("clearing the agent leaves the operator as the person instead of handing the Todo back to them", async () => {
    expect(await plan("route-worker", OP, { assignee: null }, OP)).toEqual({ agent: null, person: OP, to: OP });
    expect(await plan(OP, null, { assignee: null }, OP)).toEqual({ agent: null, person: OP, to: OP });
  });

  it("every start and every edit ends with the owner as the person", async () => {
    const agents = [null, OP, "route-worker"];
    const stored = [null, OP, `user:${carol}`];
    const edits = [{}, { assignee: null }, { assignee: OP }, { assignee: "other" }, { humanAssignee: OP }];
    const cases = [OP, bobId()].flatMap((owner) => agents.flatMap((agent) => stored.flatMap((person) => edits.map((edit) => ({ owner, agent, person, edit })))));
    for (const { owner, agent, person, edit } of cases) {
      if (agent === OP && person === OP) continue;
      expect([owner, agent, person, edit, (await plan(agent, person, edit, owner)).to]).toEqual([owner, agent, person, edit, owner]);
    }
  });
});
