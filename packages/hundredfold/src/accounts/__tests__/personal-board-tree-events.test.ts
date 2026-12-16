import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startBoardHarness, type BoardHarness } from "./board-harness.js";

/**
 * A sub-Todo is on its root's board, so when a root moves onto or off a personal board every open Todo in its tree reads
 * differently (`personalBoard`, whether Dispatch is offered) without its own row having changed. The page open on one of
 * them is told by a Todo event naming it, so each Todo of the tree must get one.
 */

let h: BoardHarness;
let store: typeof import("../../work-items/store.js");

const MINE = "mine-tree";

beforeAll(async () => {
  h = await startBoardHarness();
  store = await import("../../work-items/store.js");
  store.ensureDepartmentRegistered(MINE);
  h.db.prepare("INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at, created_by) VALUES (?, 1, '@operator', '@operator', 't', '@operator')").run(MINE);
}, 60_000);
afterAll(async () => { await h.close(); });
beforeEach(() => { h.broadcasts.length = 0; });

/** The Todos a Todo event named since the last clear. */
const told = async (): Promise<string[]> => {
  await new Promise((resolve) => setTimeout(resolve, 30));
  return [...new Set(h.broadcasts.filter((entry) => entry.event === "company:changed" && entry.payload?.entity === "todo").map((entry) => entry.payload.id as string))].sort();
};

function tree(department = "ops") {
  const root = store.createWorkItem({ title: "Root", department });
  const child = store.createWorkItem({ title: "Child", parentId: root.id });
  const grandchild = store.createWorkItem({ title: "Grandchild", parentId: child.id });
  return { root, child, grandchild, all: [root.id, child.id, grandchild.id].sort() };
}

describe("a tree that changes board is announced Todo by Todo", () => {
  it("by an edit of the root's department, onto the board and off it", async () => {
    const t = tree();
    h.broadcasts.length = 0;
    expect((await h.operator("PATCH", `/api/work-items/${t.root.id}`, { department: MINE, expectedVersion: store.getWorkItem(t.root.id)!.version })).status).toBe(200);
    expect(await told()).toEqual(t.all);
    h.broadcasts.length = 0;
    expect((await h.operator("PATCH", `/api/work-items/${t.root.id}`, { department: "ops", confirm: true, expectedVersion: store.getWorkItem(t.root.id)!.version })).status).toBe(200);
    expect(await told()).toEqual(t.all);
  });

  it("by the department move, with and without its sub-tasks", async () => {
    for (const includeSubtasks of [true, false]) {
      const t = tree();
      h.broadcasts.length = 0;
      expect((await h.operator("POST", `/api/work-items/${t.root.id}/department`, { department: MINE, includeSubtasks })).status).toBe(200);
      expect([includeSubtasks, await told()]).toEqual([includeSubtasks, t.all]);
    }
  });

  it("by assigning the root to an employee whose department is another board", async () => {
    const t = tree("design");
    h.broadcasts.length = 0;
    expect((await h.operator("POST", `/api/work-items/${t.root.id}/assign`, { assignee: "alice" })).status).toBe(200);
    expect(store.getWorkItem(t.root.id)!.department).toBe("ops");
    expect(await told()).toEqual(t.all);
  });

  it("by making the root a sub-Todo of one on the board, and by detaching it again", async () => {
    const home = store.createWorkItem({ title: "Home", department: MINE });
    const t = tree();
    h.broadcasts.length = 0;
    const moved = await h.operator("PUT", `/api/work-items/${t.root.id}/parent`, { parentId: home.id });
    expect(moved.status).toBe(200);
    expect(await told()).toEqual(expect.arrayContaining(t.all));
    h.broadcasts.length = 0;
    expect((await h.operator("PUT", `/api/work-items/${t.root.id}/parent`, { parentId: null, confirm: true })).status).toBe(200);
    expect(await told()).toEqual(expect.arrayContaining(t.all));
  });
});
