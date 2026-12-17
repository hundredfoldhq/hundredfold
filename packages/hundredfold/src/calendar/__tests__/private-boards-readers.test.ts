import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "./private-boards-fixture.js";

import type { ListWorkItemsFilter } from "../../work-items/store.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-private-readers-"));
process.env.HUNDREDFOLD_HOME = tmp;

let readable: typeof import("../privacy/readable.js");
let detect: typeof import("../privacy/detect.js");
let requesters: typeof import("../privacy/requesters.js");
let store: typeof import("../../work-items/store.js");
let db: import("better-sqlite3").Database;

/** Employees' departments, as the roster would give them. */
const DEPARTMENTS: Record<string, string> = { "home-hand": "home", "ops-hand": "ops", "scoped-hand": "ops" };

let member: string;
let viewer: string;
let owner: string;
let stranger: string;
let homeTodo: string;
let homeSubTodo: string;
let opsTodo: string;
let openTodo: string;

beforeAll(async () => {
  readable = await import("../privacy/readable.js");
  detect = await import("../privacy/detect.js");
  requesters = await import("../privacy/requesters.js");
  store = await import("../../work-items/store.js");
  db = (await import("../../shared/db.js")).initDb();
  (await import("../../work-items/department-scope.js")).setEmployeeDepartmentResolver((name) => DEPARTMENTS[name]);
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const user = (name: string, instanceRole: "member" | "owner" = "member") =>
    createUser(db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id;
  [member, viewer, owner, stranger] = [user("mia"), user("vic"), user("olive", "owner"), user("sam")];
  upsertGrant(db, { userId: member, department: "home", role: "collaborator", grantedBy: "@operator" });
  upsertGrant(db, { userId: viewer, department: "home", role: "viewer", grantedBy: "@operator" });
  const create = (title: string, department: string, parentId?: string) =>
    store.createWorkItem({ title, department, createdBy: "operator", ...(parentId ? { parentId } : {}) }).id;
  homeTodo = create("roof quote", "home");
  homeSubTodo = create("call the roofer", "ops", homeTodo);
  opsTodo = create("ship the build", "ops");
  openTodo = create("public work", "platform");
});

beforeEach(() => clearPrivacy(db));

type Reader = import("../privacy/readable.js").Reader;
const see = (reader: Reader) => new readable.Visibility(db, reader);
const person = (userId?: string): Reader => ({ kind: "person", slots: readable.personSlots(db, userId) });
const session = (sessionId: string, employee: string | null = null): Reader => ({ kind: "session", sessionId, employee });

describe("while no board is private", () => {
  it("every reader reads everything and nothing is hidden", () => {
    for (const reader of [person(), person(stranger), session("s", "ops-hand"), { kind: "nobody" } as const]) {
      const visibility = see(reader);
      expect(visibility.active).toBe(false);
      expect(visibility.canReadTodo(homeTodo)).toBe(true);
      expect(visibility.canSee).toBeUndefined();
      expect(visibility.hiddenBoards()).toEqual([]);
      expect(readable.visibleFilter(visibility, { text: "roof" })).toEqual({ text: "roof" });
    }
  });
});

describe("who is on a private board", () => {
  it("a user with any role on it, and nobody without one", () => {
    makePrivate(db, "home");
    expect([member, viewer, stranger].map((id) => see(person(id)).canReadTodo(homeTodo))).toEqual([true, true, false]);
  });

  it("a disabled user no longer", async () => {
    makePrivate(db, "home");
    const { updateUser } = await import("../../accounts/users.js");
    updateUser(db, viewer, { status: "disabled" });
    expect(see(person(viewer)).canReadTodo(homeTodo)).toBe(false);
    updateUser(db, viewer, { status: "active" });
  });

  it("a disabled instance owner neither as themselves nor as the operator, in person or through a session", async () => {
    const { updateUser } = await import("../../accounts/users.js");
    requesters.recordRequester(db, "s-olive", requesters.startedRequester(owner));
    const read = () => [see(person(owner)).canReadTodo(homeTodo), see(session("s-olive")).canReadTodo(homeTodo)];
    for (const personalOwner of [undefined, `user:${owner}`, "@operator"]) {
      makePrivate(db, "home", { personalOwner });
      expect([personalOwner, read()]).toEqual([personalOwner, [true, true]]);
      updateUser(db, owner, { status: "disabled" });
      expect([personalOwner, read()]).toEqual([personalOwner, [false, false]]);
      updateUser(db, owner, { status: "active" });
    }
  });

  it("the operator when the operator made it private, and an instance owner with them", () => {
    makePrivate(db, "home");
    expect([see(person()).canReadTodo(homeTodo), see(person(owner)).canReadTodo(homeTodo)]).toEqual([true, true]);
  });

  it("not the operator on a board a member owns and made private", async () => {
    const { upsertGrant, removeGrant } = await import("../../accounts/board-members.js");
    upsertGrant(db, { userId: stranger, department: "design", role: "owner", grantedBy: "@operator" });
    makePrivate(db, "design", { changedBy: `user:${stranger}` });
    const designTodo = store.createWorkItem({ title: "moodboard", department: "design", createdBy: "operator" }).id;
    expect(see(person()).canReadTodo(designTodo)).toBe(false);
    expect(see(person(owner)).canReadTodo(designTodo)).toBe(false);
    expect(see(person(stranger)).canReadTodo(designTodo)).toBe(true);
    // Nobody left owning it, the board would otherwise be unreachable: it falls back to the operator.
    removeGrant(db, stranger, "design");
    expect(see(person()).canReadTodo(designTodo)).toBe(true);
  });

  it("only its owner on a personal board, grant or no grant", () => {
    makePrivate(db, "home", { personalOwner: `user:${member}` });
    expect([member, viewer, owner].map((id) => see(person(id)).canReadTodo(homeTodo))).toEqual([true, false, false]);
    expect(see(person()).canReadTodo(homeTodo)).toBe(false);
  });

  it("the operator's personal board is read by the operator and instance owners", () => {
    makePrivate(db, "home", { personalOwner: "@operator" });
    expect([see(person()), see(person(owner)), see(person(member))].map((v) => v.canReadTodo(homeTodo))).toEqual([true, true, false]);
  });

  it("an employee of its department or granted on it", () => {
    makePrivate(db, "home");
    expect(see(session("a", "home-hand")).canReadTodo(homeTodo)).toBe(true);
    expect(see(session("b", "ops-hand")).canReadTodo(homeTodo)).toBe(false);
    grantEmployee(db, "home", "ops-hand");
    expect(see(session("b", "ops-hand")).canReadTodo(homeTodo)).toBe(true);
  });

  it("on a personal board, only an employee its owner granted", () => {
    makePrivate(db, "home", { personalOwner: "@operator" });
    expect(see(session("a", "home-hand")).canReadTodo(homeTodo)).toBe(false);
    grantEmployee(db, "home", "home-hand");
    expect(see(session("a", "home-hand")).canReadTodo(homeTodo)).toBe(true);
  });

  it("a session through the person it acts for, on the board it is scoped to", () => {
    makePrivate(db, "home");
    requesters.recordRequester(db, "full", requesters.startedRequester(undefined));
    requesters.recordRequester(db, "dispatched-here", { person: `user:${member}`, source: "dispatch", scopeBoard: "home" });
    requesters.recordRequester(db, "dispatched-elsewhere", { person: `user:${member}`, source: "dispatch", scopeBoard: "ops" });
    requesters.recordRequester(db, "stranger", requesters.startedRequester(stranger));
    const reads = ["full", "dispatched-here", "dispatched-elsewhere", "stranger", "nobody"].map((id) => see(session(id)).canReadTodo(homeTodo));
    expect(reads).toEqual([true, true, false, false, false]);
  });

  it("a sub-task on its root's board, whatever department it carries itself", () => {
    makePrivate(db, "home");
    expect(see(person(stranger)).canReadTodo(homeSubTodo)).toBe(false);
    expect(see(person(stranger)).canReadTodo(opsTodo)).toBe(true);
  });

  it("a caller nobody identified, never", () => {
    makePrivate(db, "home");
    expect(see({ kind: "nobody" }).canReadTodo(homeTodo)).toBe(false);
    expect(see({ kind: "nobody" }).canReadTodo(openTodo)).toBe(true);
  });
});

describe("what a list leaves out", () => {
  const hidden = (reader: Reader, filter: Parameters<typeof readable.visibleFilter>[1]) =>
    readable.visibleFilter(see(reader), filter).excludeBoards ?? [];

  it("people in the app keep their private boards; sessions only when they name one", () => {
    makePrivate(db, "home");
    expect(hidden(person(), {})).toEqual([]);
    expect(hidden(person(stranger), {})).toEqual(["home"]);
    requesters.recordRequester(db, "mine", requesters.startedRequester(undefined));
    expect(hidden(session("mine"), {})).toEqual(["home"]);
    for (const filter of [{ department: "home" }, { rootDepartment: "home" }, { parentId: homeTodo }, { rootId: homeTodo },
      { descendantOf: homeSubTodo }, { text: homeTodo.toLowerCase() }]) {
      expect(hidden(session("mine"), filter), JSON.stringify(filter)).toEqual([]);
    }
    expect(hidden(session("mine"), { department: "ops" })).toEqual(["home"]);
  });

  it("naming a board gives a non-member nothing", () => {
    makePrivate(db, "home");
    expect(hidden(session("outsider", "ops-hand"), { department: "home" })).toEqual(["home"]);
    const page = store.queryWorkItems(readable.visibleFilter(see(person(stranger)), { department: "home" }));
    expect([page.total, page.workItems]).toEqual([0, []]);
  });

  it("takes the whole tree out of the list, the totals and a text search", () => {
    makePrivate(db, "home");
    const page = store.queryWorkItems(readable.visibleFilter(see(person(stranger)), {}));
    expect(page.workItems.map((item) => item.id)).not.toEqual(expect.arrayContaining([homeTodo]));
    expect(page.total).toBe(page.workItems.length);
    expect(store.queryWorkItems(readable.visibleFilter(see(person(stranger)), { text: "roofer" })).total).toBe(0);
    expect(store.queryWorkItems(readable.visibleFilter(see(person(member)), { text: "roofer" })).total).toBe(1);
  });
});

describe("a match filter on a private board", () => {
  const onHome = (not: boolean) => ({ match: [{ field: "department" as const, values: ["home"], not }] });

  it("does not name the board, so an agent session's list still leaves it out", () => {
    makePrivate(db, "home");
    requesters.recordRequester(db, "mine", requesters.startedRequester(undefined));
    expect(readable.namedBoards(onHome(false)).size).toBe(0);
    expect(readable.namedBoards(onHome(true)).size).toBe(0);
    for (const reader of [session("mine"), session("outsider", "ops-hand")]) {
      for (const not of [false, true]) {
        const filter: ListWorkItemsFilter = readable.visibleFilter(see(reader), onHome(not));
        expect(filter.excludeBoards, `not=${not}`).toEqual(["home"]);
        const page = store.queryWorkItems(filter);
        expect(page.workItems.map((item) => item.id)).not.toEqual(expect.arrayContaining([homeTodo]));
        expect(page.workItems.map((item) => item.id)).not.toContain(homeSubTodo);
      }
    }
    // Only the board's own filter names it: the match narrows, it never opens a board.
    const named: ListWorkItemsFilter = readable.visibleFilter(see(session("mine")), { department: "home", ...onHome(false) });
    expect(named.excludeBoards ?? []).toEqual([]);
  });

  it("shows a person who is not on the board nothing of it either", () => {
    makePrivate(db, "home");
    const page = store.queryWorkItems(readable.visibleFilter(see(person(stranger)), onHome(false)));
    expect([page.total, page.workItems]).toEqual([0, []]);
  });
});

describe("the private-content detector", () => {
  const carried = (content: Parameters<typeof detect.privateBoardsCarried>[1]) => detect.privateBoardsCarried(db, content);

  it("names the private board behind each kind of payload", () => {
    makePrivate(db, "home");
    for (const [kind, content] of [
      ["todos by id", { todos: [homeTodo] }],
      ["todo rows", { todos: [{ id: homeSubTodo }] }],
      ["sessions", { sessions: [{ id: "s1", workItemId: homeTodo }] }],
      ["comments", { comments: [{ workItemId: homeTodo }] }],
      ["relations", { relations: [{ other: { id: homeSubTodo } }] }],
      ["tree rows", { trees: [{ id: openTodo, children: [{ id: opsTodo, children: [{ id: homeSubTodo }] }] }] }],
    ] as const) {
      expect(carried(content), kind).toEqual(["home"]);
    }
  });

  it("names what a session has already received, whatever it is linked to now", () => {
    makePrivate(db, "home");
    markSession(db, "s2", "home");
    expect(carried({ sessions: [{ id: "s2", workItemId: null }] })).toEqual(["home"]);
  });

  it("names nothing for open work, an unknown id or a board that is no longer private", () => {
    makePrivate(db, "home");
    markSession(db, "s3", "design");
    expect(carried({ todos: [openTodo, "ZZZ-999", "not a todo"], sessions: [{ id: "s3" }] })).toEqual([]);
  });

  it("names every private board once, sorted", () => {
    makePrivate(db, "home");
    makePrivate(db, "ops");
    expect(carried({ todos: [opsTodo, homeTodo, homeSubTodo] })).toEqual(["home", "ops"]);
  });
});
