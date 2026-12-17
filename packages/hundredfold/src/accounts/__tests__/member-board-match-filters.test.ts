import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBoardHarness, type BoardHarness, type Member } from "./board-harness.js";

/** The `is.<field>` / `not.<field>` list filters on the board routes a member and a member's held employee read. */

let h: BoardHarness;
let ann: Member;
let known: Member;
let stranger: Member;
let store: typeof import("../../work-items/store.js");
let held: typeof import("../../gateway/held/todos.js");
let serialise: typeof import("../member-serialise.js");
let people: typeof import("../../work-items/todo-people.js");
let sprints: typeof import("../../work-items/sprints.js");
const todos: Record<string, string> = {};

beforeAll(async () => {
  h = await startBoardHarness();
  store = await import("../../work-items/store.js");
  held = await import("../../gateway/held/todos.js");
  serialise = await import("../member-serialise.js");
  people = await import("../../work-items/todo-people.js");
  sprints = await import("../../work-items/sprints.js");
  ann = await h.join("ann@example.test", "collaborator", "ops", "Ann Member");
  known = await h.join("kim@example.test", "collaborator", "ops", "Kim Known");
  stranger = await h.join("sue@example.test", "owner", "design", "Sue Stranger");
  const sprint = sprints.createSprint({ name: "Ops sprint" });
  const make = (title: string, person?: Member, extra: Record<string, unknown> = {}) => {
    const id = store.createWorkItem({ title, department: "ops", sprint: "none", ...extra } as never).id;
    if (person) people.writeTodoPerson(h.db, id, `user:${person.userId}`, "operator", new Date().toISOString());
    todos[title] = id;
  };
  make("held by ann", ann, { priority: 1, sprint: sprint.id });
  make("held by kim", known, { priority: 2 });
  make("held by sue", stranger, { priority: 3 });
  make("held by nobody", undefined, { priority: 2 });
}, 60_000);
afterAll(async () => { await h.close(); });

const list = async (member: Member, qs: string) => {
  const reply = await h.as(member, "GET", `/api/member/boards/ops/todos?${qs}&limit=100`);
  expect(reply.status, qs).toBe(200);
  return (reply.body.workItems as Array<{ title: string }>).map((item) => item.title).sort();
};
const user = (m: Member) => encodeURIComponent(`user:${m.userId}`);
const NOBODY = encodeURIComponent("user:00000000-0000-4000-8000-000000000000");

describe("a member's board list: the person check applies to every value of a match", () => {
  it("`not` naming a person the member does not know leaves the list as it was, whoever holds a Todo", async () => {
    const everything = await list(ann, "");
    expect(everything).toEqual(["held by ann", "held by kim", "held by nobody", "held by sue"]);
    // Sue holds a Todo; an id nobody holds gives the same answer, so the filter cannot tell who holds what.
    expect(await list(ann, `not.humanAssignee=${user(stranger)}`)).toEqual(await list(ann, `not.humanAssignee=${NOBODY}`));
    expect(await list(ann, `not.humanAssignee=${user(stranger)}`)).toEqual(everything);
  });

  it("`is` naming a person the member does not know finds nothing, the same as an id nobody holds", async () => {
    expect(await list(ann, `is.humanAssignee=${user(stranger)}`)).toEqual([]);
    expect(await list(ann, `is.humanAssignee=${NOBODY}`)).toEqual([]);
  });

  it("a known value cannot carry an unknown one past the check, in either direction", async () => {
    expect(await list(ann, `is.humanAssignee=${user(known)}&is.humanAssignee=${user(stranger)}`)).toEqual(["held by kim"]);
    expect(await list(ann, `not.humanAssignee=${user(known)}&not.humanAssignee=${user(stranger)}`)).toEqual(["held by ann", "held by nobody", "held by sue"]);
  });

  it("people the member knows, themself and none work as they do for anyone", async () => {
    expect(await list(ann, `is.humanAssignee=${user(ann)}`)).toEqual(["held by ann"]);
    expect(await list(ann, `not.humanAssignee=${user(known)}`)).toEqual(["held by ann", "held by nobody", "held by sue"]);
    expect(await list(ann, "is.humanAssignee=@unassigned")).toEqual(["held by nobody"]);
    expect(await list(ann, "not.humanAssignee=@unassigned")).toEqual(["held by ann", "held by kim", "held by sue"]);
  });

  it("the single humanAssignee param keeps its check beside a match", async () => {
    expect(await list(ann, `humanAssignee=${user(stranger)}&not.priority=0`)).toEqual([]);
  });

  it("other fields filter the board as they do anywhere, and cannot reach another board", async () => {
    expect(await list(ann, "is.priority=2&is.priority=3")).toEqual(["held by kim", "held by nobody", "held by sue"]);
    expect(await list(ann, "not.priority=2&not.label=@none")).toEqual([]);
    const bad = await h.as(ann, "GET", "/api/member/boards/ops/todos?is.nope=1");
    expect(bad.status).toBe(400);
  });
});

/** A sub-Todo of the ops board in a department Ann does not hold reads as having none; `work` runs while it is there. */
async function withHiddenDepartment(work: () => Promise<void> | void): Promise<void> {
  const id = store.createWorkItem({ title: "sub in design", department: "design", parentId: todos["held by ann"] } as never).id;
  h.db.prepare("UPDATE work_items SET department = 'design', created_by = ? WHERE id = ?").run(`user:${stranger.userId}`, id);
  expect(h.db.prepare("SELECT department FROM work_items WHERE id = ?").pluck().get(id)).toBe("design");
  try { await work(); } finally { h.db.prepare("DELETE FROM work_items WHERE id = ?").run(id); }
}
const HIDDEN_PAIRS = [
  ["is.department=design", "is.department=made-up"],
  ["not.department=design", "not.department=made-up"],
  ["is.department=@none", "is.department=made-up"],
  ["not.department=@none", "not.department=made-up"],
  ["is.department=design&is.department=ops", "is.department=made-up&is.department=ops"],
  ["department=design", "department=made-up"],
] as const;

describe("what a member's rows hide, a filter does not tell", () => {
  it("a department they do not hold answers as one that does not exist, rows and totals", async () => {
    await withHiddenDepartment(async () => {
      const ask = async (qs: string) => (await h.as(ann, "GET", `/api/member/boards/ops/todos?${qs}&limit=100`)).body;
      const row = ((await ask("")).workItems as Array<{ title: string; department: string | null }>).find((item) => item.title === "sub in design");
      expect(row?.department).toBeNull();
      for (const [hidden, madeUp] of HIDDEN_PAIRS) expect(await ask(hidden), hidden).toEqual(await ask(madeUp));
      expect(await list(ann, "department=design")).toEqual([]);
    });
  });

  it("a creator they do not know answers as one that does not exist", async () => {
    await withHiddenDepartment(async () => {
      expect(await list(ann, `createdBy=${user(stranger)}`)).toEqual(await list(ann, `createdBy=${NOBODY}`));
    });
  });
});

describe("a member's held employee list drops sprint entries of a match", () => {
  /** Asks the held list the way the router does: the request, and what the answer was. */
  function ask(qs: string): string[] {
    let body = "";
    const res = {
      statusCode: 200, headersSent: false,
      setHeader() {}, writeHead(code: number) { this.statusCode = code; return this; }, write(chunk: string) { body += chunk; return true; }, end(chunk?: string) { if (chunk) body += chunk; },
    };
    const route = { url: new URL(`http://x/api/work-items?${qs}&limit=100`), pathname: "/api/work-items", method: "GET" };
    held.listTodos({ res, route, db: h.db, userId: ann.userId, viewer: new serialise.Viewer(h.db, ann.userId) } as never);
    expect(res.statusCode, qs).toBe(200);
    return (JSON.parse(body).workItems as Array<{ title: string }>).map((item) => item.title).sort();
  }

  it("answers an ordinary match, and ignores a sprint inside it as it ignores the sprint param", () => {
    const all = ask("");
    expect(all).toContain("held by ann");
    expect(ask("sprint=Ops%20sprint")).toEqual(all);
    expect(ask("is.sprint=Ops%20sprint")).toEqual(all);
    expect(ask("not.sprint=Ops%20sprint")).toEqual(all);
    expect(ask("is.sprint=none&is.priority=2")).toEqual(ask("is.priority=2"));
    expect(ask("is.priority=2")).toEqual(["held by kim", "held by nobody"]);
    expect(ask("not.priority=2&is.sprint=active")).toEqual(ask("not.priority=2"));
  });

  it("a department or a creator the viewer is not shown answers as one that does not exist", async () => {
    await withHiddenDepartment(() => {
      expect(ask("")).toContain("sub in design");
      for (const [hidden, madeUp] of HIDDEN_PAIRS) expect(ask(hidden), hidden).toEqual(ask(madeUp));
      expect(ask(`createdBy=${user(stranger)}`)).toEqual(ask(`createdBy=${NOBODY}`));
    });
  });

  it("reads people as the member does: a person the viewer does not know cannot be told apart from nobody", () => {
    const everything = ask("");
    const unknown = `user:${stranger.userId}`;
    const nobody = "user:00000000-0000-4000-8000-000000000000";
    // The single param, with someone known and someone not.
    expect(ask(`humanAssignee=${encodeURIComponent(`user:${known.userId}`)}`)).toEqual(["held by kim"]);
    expect(ask(`humanAssignee=${encodeURIComponent(unknown)}`)).toEqual(ask(`humanAssignee=${encodeURIComponent(nobody)}`));
    expect(ask(`humanAssignee=${encodeURIComponent(unknown)}`)).toEqual([]);
    expect(ask(`humanAssignee=${encodeURIComponent(`user:${known.userId},${unknown}`)}`)).toEqual(["held by kim"]);
    // `is`.
    expect(ask(`is.humanAssignee=${encodeURIComponent(`user:${known.userId}`)}`)).toEqual(["held by kim"]);
    expect(ask(`is.humanAssignee=${encodeURIComponent(unknown)}`)).toEqual([]);
    expect(ask(`is.humanAssignee=${encodeURIComponent(`user:${known.userId}`)}&is.humanAssignee=${encodeURIComponent(unknown)}`)).toEqual(["held by kim"]);
    // `not`: the unknown person's Todo stays in the list, as it does for an id nobody holds.
    expect(ask(`not.humanAssignee=${encodeURIComponent(`user:${known.userId}`)}`)).toEqual(["held by ann", "held by nobody", "held by sue"]);
    expect(ask(`not.humanAssignee=${encodeURIComponent(unknown)}`)).toEqual(everything);
    expect(ask(`not.humanAssignee=${encodeURIComponent(unknown)}`)).toEqual(ask(`not.humanAssignee=${encodeURIComponent(nobody)}`));
    expect(ask("not.humanAssignee=@unassigned")).toEqual(["held by ann", "held by kim", "held by sue"]);
  });
});
