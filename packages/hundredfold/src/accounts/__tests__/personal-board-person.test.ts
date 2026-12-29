import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBoardHarness, type BoardHarness, type Member } from "./board-harness.js";

/** A member's own board: the person on it is the member, and the member's routes cannot say otherwise. */

let h: BoardHarness;
let bob: Member;
let eve: Member;
let store: typeof import("../../work-items/store.js");

const PERSONAL = "bobs-board";

beforeAll(async () => {
  h = await startBoardHarness();
  store = await import("../../work-items/store.js");
  bob = await h.join("bob@example.test", "owner", "ops", "Bob Board");
  eve = await h.join("eve@example.test", "collaborator", "ops", "Eve Else");
  store.ensureDepartmentRegistered(PERSONAL);
  h.db.prepare("INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at, created_by) VALUES (?, 1, ?, ?, 't', ?)")
    .run(PERSONAL, `user:${bob.userId}`, `user:${bob.userId}`, `user:${bob.userId}`);
  h.db.prepare("INSERT INTO board_members (user_id, department, role, granted_by, granted_at) VALUES (?, ?, 'owner', 'operator', 0)").run(bob.userId, PERSONAL);
}, 60_000);
afterAll(async () => { await h.close(); });

const put = (m: Member, id: string, person: unknown) => h.as(m, "PUT", `/api/member/todos/${id}/person`, { person });
const mine = () => `user:${bob.userId}`;
const events = (id: string) => store.listWorkItemEvents(id).map((event) => event.kind);

describe("on a member's personal board", () => {
  it("a Todo the member makes has the member as its person, and so does a sub-Todo", async () => {
    const made = await h.as(bob, "POST", `/api/member/boards/${PERSONAL}/todos`, { title: "Mine" });
    expect(made.status).toBe(201);
    const id = made.body.workItem.id as string;
    expect(store.getWorkItem(id)!.humanAssignee).toBe(mine());
    const sub = await h.as(bob, "POST", `/api/member/boards/${PERSONAL}/todos`, { title: "Sub", parentId: id });
    expect(store.getWorkItem(sub.body.workItem.id)!.humanAssignee).toBe(mine());
  });

  it("naming someone else, or no one, is refused with the reason, and naming the member again is not a change", async () => {
    const id = (await h.as(bob, "POST", `/api/member/boards/${PERSONAL}/todos`, { title: "Mine" })).body.workItem.id as string;
    const before = store.getWorkItem(id)!;
    for (const person of [null, `user:${eve.userId}`]) {
      const reply = await put(bob, id, person);
      expect([person, reply.status, reply.body.code]).toEqual([person, 409, "todo_person_fixed_on_personal_board"]);
      expect(reply.body.error).toMatch(/personal board/);
    }
    const same = await put(bob, id, mine());
    expect(same.status).toBe(200);
    expect(store.getWorkItem(id)).toMatchObject({ humanAssignee: mine(), version: before.version });
    expect(events(id)).toEqual(["created"]);
  });

  it("another member cannot see it, so cannot change it", async () => {
    const id = (await h.as(bob, "POST", `/api/member/boards/${PERSONAL}/todos`, { title: "Mine" })).body.workItem.id as string;
    expect((await put(eve, id, null)).status).toBe(404);
    expect(store.getWorkItem(id)!.humanAssignee).toBe(mine());
  });
});

describe("on an ordinary board nothing changed", () => {
  it("the member's route still clears and names a person", async () => {
    const id = (await h.as(bob, "POST", "/api/member/boards/ops/todos", { title: "Shared" })).body.workItem.id as string;
    expect(store.getWorkItem(id)!.humanAssignee).toBe(mine());
    expect((await put(bob, id, null)).status).toBe(200);
    expect(store.getWorkItem(id)!.humanAssignee).toBeNull();
  });
});
