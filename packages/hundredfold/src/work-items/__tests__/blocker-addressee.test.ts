import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-blocker-addressee-"));

let store: typeof import("../store.js");
let addressee: typeof import("../blocker-addressee.js");
let users: typeof import("../../accounts/users.js");
let members: typeof import("../../accounts/board-members.js");
let people: typeof import("../todo-people.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  addressee = await import("../blocker-addressee.js");
  users = await import("../../accounts/users.js");
  members = await import("../../accounts/board-members.js");
  people = await import("../todo-people.js");
  db = (await import("../../shared/db.js")).initDb();
});

let n = 0;
const todo = (department = "ops") => store.createWorkItem({ title: `addressee ${++n}`, status: "executing", assignee: "builder", department });
const user = (name: string, instanceRole: "member" | "owner" = "member") =>
  users.createUser(db, { email: `${name.toLowerCase()}-${++n}@example.test`, displayName: name, passwordHash: null, createdBy: "operator", instanceRole });
const grant = (userId: string, department = "ops") => members.upsertGrant(db, { userId, department, role: "collaborator", grantedBy: "operator" });
const setPerson = (todoId: string, person: string) => people.writeTodoPerson(db, todoId, person, "operator", new Date().toISOString());

describe("blockerAddressee", () => {
  it("is the operator when the Todo has no person responsible", () => {
    expect(addressee.blockerAddressee(db, todo())).toEqual({ person: "@operator", tag: "@operator", label: "the operator" });
  });

  it("is the member who is the person responsible and holds a grant on the Todo's board", () => {
    const alice = user("Alice");
    grant(alice.id);
    const item = todo();
    setPerson(item.id, `user:${alice.id}`);
    expect(addressee.blockerAddressee(db, item)).toEqual({
      person: `user:${alice.id}`,
      tag: `@${alice.id}`,
      label: "Alice, the person responsible",
    });
  });

  it("is the operator once that member is disabled", () => {
    const bob = user("Bob");
    grant(bob.id);
    const item = todo();
    setPerson(item.id, `user:${bob.id}`);
    expect(addressee.blockerAddressee(db, item).person).toBe(`user:${bob.id}`);
    users.updateUser(db, bob.id, { status: "disabled" });
    expect(addressee.blockerAddressee(db, item)).toMatchObject({ person: "@operator", tag: "@operator" });
  });

  it("is the operator once the member's grant on the board is removed", () => {
    const carol = user("Carol");
    grant(carol.id);
    const item = todo();
    setPerson(item.id, `user:${carol.id}`);
    expect(addressee.blockerAddressee(db, item).person).toBe(`user:${carol.id}`);
    members.removeGrant(db, carol.id, "ops");
    expect(addressee.blockerAddressee(db, item)).toMatchObject({ person: "@operator", tag: "@operator" });
  });

  it("is a member with a grant on a different board only as far as that board goes", () => {
    const dana = user("Dana");
    grant(dana.id, "other");
    const item = todo();
    setPerson(item.id, `user:${dana.id}`);
    expect(addressee.blockerAddressee(db, item).person).toBe("@operator");
  });

  it("is the operator when the person is an instance owner, with or without a grant, so no owner id is required in text members read", () => {
    const erin = user("Erin", "owner");
    const item = todo();
    setPerson(item.id, `user:${erin.id}`);
    expect(addressee.blockerAddressee(db, item)).toMatchObject({ person: "@operator", tag: "@operator" });
    grant(erin.id);
    expect(addressee.blockerAddressee(db, item)).toMatchObject({ person: "@operator", tag: "@operator" });
  });

  it("is the operator when the stored person is the operator, and when it names a user that does not exist", () => {
    const named = todo();
    setPerson(named.id, "@operator");
    expect(addressee.blockerAddressee(db, named).person).toBe("@operator");
    const gone = todo();
    setPerson(gone.id, "user:usr_0123456789ab");
    expect(addressee.blockerAddressee(db, gone).person).toBe("@operator");
  });

  it("reads a sub-task against its root's board", () => {
    const frank = user("Frank");
    grant(frank.id);
    const root = todo();
    const child = store.createWorkItem({ title: "child", status: "executing", assignee: "builder", parentId: root.id });
    setPerson(child.id, `user:${frank.id}`);
    expect(addressee.blockerAddressee(db, child).person).toBe(`user:${frank.id}`);
  });
});

describe("humanTagOf and isHumanTag", () => {
  it("tags the operator as @operator and a member by their user id", () => {
    expect(addressee.humanTagOf("@operator")).toBe("@operator");
    expect(addressee.humanTagOf("user:usr_0123456789ab")).toBe("@usr_0123456789ab");
  });

  it.each(["operator", "usr_0123456789ab"])("accepts %s", (slug) => expect(addressee.isHumanTag(slug)).toBe(true));
  it.each(["usr_0123456789a", "usr_0123456789abc", "usr_0123456789AB", "usr_short", "coo", "user:usr_0123456789ab", "operator2", ""])("refuses %s", (slug) =>
    expect(addressee.isHumanTag(slug)).toBe(false));
});
