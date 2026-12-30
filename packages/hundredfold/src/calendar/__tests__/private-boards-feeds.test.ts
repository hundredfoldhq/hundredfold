import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, makePrivate, markSession } from "./private-boards-fixture.js";

/** The socket feeds: the operator's broadcast and the member's own filter, against a private `home` board. */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-private-feeds-"));
process.env.HUNDREDFOLD_HOME = tmp;

let feed: typeof import("../privacy/feed.js");
let memberFeed: typeof import("../../accounts/member-feed.js");
let serialise: typeof import("../../accounts/member-serialise.js");
let access: typeof import("../../accounts/member-access.js");
let store: typeof import("../../work-items/store.js");
let registry: typeof import("../../sessions/registry.js");
let db: import("better-sqlite3").Database;
let holder: string;
let outsider: string;
let secret: string;
let open: string;

beforeAll(async () => {
  feed = await import("../privacy/feed.js");
  memberFeed = await import("../../accounts/member-feed.js");
  serialise = await import("../../accounts/member-serialise.js");
  access = await import("../../accounts/member-access.js");
  store = await import("../../work-items/store.js");
  registry = await import("../../sessions/registry.js");
  db = (await import("../../shared/db.js")).initDb();
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const user = (name: string) => createUser(db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator" }).id;
  [holder, outsider] = [user("hal"), user("otto")];
  upsertGrant(db, { userId: holder, department: "home", role: "collaborator", grantedBy: "@operator" });
  upsertGrant(db, { userId: outsider, department: "ops", role: "collaborator", grantedBy: "@operator" });
  secret = store.createWorkItem({ title: "mortgage", department: "home", createdBy: "operator" }).id;
  open = store.createWorkItem({ title: "release", department: "ops", createdBy: "operator" }).id;
});

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home", { personalOwner: `user:${holder}` });
});

type Reader = import("../privacy/readable.js").Reader;
const reader = (userId?: string): Reader => ({ kind: "person", slots: userId ? [`user:${userId}`] : ["@operator"] });
const sent = (event: string, payload: unknown, who: Reader | undefined) => {
  const message = feed.operatorMessages(() => db, event, payload)(who && (() => who));
  return message === null ? null : (JSON.parse(message) as { event: string; payload: Record<string, unknown> });
};
const changed = (id: string, extra: Record<string, unknown> = {}) => ({ entity: "todo", action: "updated", id, value: { id, title: "t" }, ...extra });

describe("the operator's socket broadcast", () => {
  it("goes to no one when the private boards cannot be checked", () => {
    const unreadable = () => { throw new Error("database is locked"); };
    const send = feed.operatorMessages(unreadable, "company:changed", changed(open));
    expect([send(() => reader(holder)), send(() => reader()), send(undefined)]).toEqual([null, null, null]);
  });

  it("sends a private board's frames only to sockets on it", () => {
    for (const [event, payload] of [
      ["company:changed", changed(secret)],
      ["company:changed", { entity: "sprint", action: "moved", id: secret }],
      ["session:delta", { sessionId: "s", type: "block", content: "mortgage", block: { block: { payload: { todoId: secret } } } }],
      ["session:delta", { sessionId: "s", type: "block", content: "mortgage", block: { block: { payload: { workItemId: secret } } } }],
      ["session:delta", { sessionId: "s", type: "block", content: "mortgage", block: { block: { type: "decision", payload: { target: { kind: "todo", workItemId: secret } } } } }],
    ] as const) {
      expect(sent(event, payload, reader(holder))?.payload, event).toEqual(payload);
      expect(sent(event, payload, reader()), event).toBeNull();
      expect(sent(event, payload, undefined), event).toBeNull();
    }
  });

  it("holds every event of a session that carries the board", () => {
    const linked = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:linked" } as never).id;
    store.linkSession(secret, linked, null);
    const marked = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:marked" } as never).id;
    markSession(db, marked, "home");
    for (const sessionId of [linked, marked]) {
      expect(sent("session:delta", { sessionId, type: "text", content: "x" }, reader())).toBeNull();
      expect(sent("session:delta", { sessionId, type: "text", content: "x" }, reader(holder))).not.toBeNull();
    }
  });

  it("tells a socket to drop a Todo that moved onto a board it is not on", () => {
    expect(sent("company:changed", changed(secret, { fromDepartment: "ops" }), reader())?.payload)
      .toEqual({ entity: "todo", action: "removed", id: secret });
  });

  it("tells a socket off a private board that some department changed, naming none", () => {
    for (const action of ["created", "updated", "changed", "archived", "unarchived"]) {
      const payload = { entity: "department", action, id: "home" };
      expect(sent("company:changed", payload, reader(holder))?.payload, action).toEqual(payload);
      for (const who of [reader(), reader(outsider), undefined]) {
        expect(sent("company:changed", payload, who)?.payload, action).toEqual({ entity: "department", action: "changed", id: "" });
      }
    }
    const ordinary = { entity: "department", action: "updated", id: "ops" };
    expect(sent("company:changed", ordinary, undefined)?.payload).toEqual(ordinary);
  });

  it("does not name the private board a Todo left to a socket off it", () => {
    const moved = changed(open, { fromDepartment: "home" });
    expect(sent("company:changed", moved, reader(holder))?.payload).toEqual(moved);
    for (const who of [reader(), undefined]) expect(sent("company:changed", moved, who)?.payload).toEqual(changed(open));
    // Between two private boards, a socket on the destination alone gets the Todo and not where it was.
    makePrivate(db, "ops", { personalOwner: `user:${outsider}` });
    expect(sent("company:changed", moved, reader(outsider))?.payload).toEqual(changed(open));
    expect(sent("company:changed", moved, reader())).toBeNull();
    // A board everyone reads is still named.
    const fromOrdinary = changed(open, { fromDepartment: "design" });
    expect(sent("company:changed", fromOrdinary, reader(outsider))?.payload).toEqual(fromOrdinary);
  });

  it("names neither the private root a Todo left nor the private department it keeps to a socket off them", () => {
    const moved = changed(open, { fromDepartment: "home", fromRootId: secret, version: 2 });
    expect(sent("company:changed", moved, reader(holder))?.payload).toEqual(moved);
    expect(sent("company:changed", moved, reader())?.payload).toEqual(changed(open, { version: 2 }));
    // A sub-task on a board everyone reads can still be filed under a private one.
    const filed = changed(open, { version: 3, value: { id: open, department: "home" } });
    expect(sent("company:changed", filed, reader(holder))?.payload).toEqual(filed);
    for (const who of [reader(), reader(outsider), undefined]) {
      expect(sent("company:changed", filed, who)?.payload).toEqual({ entity: "todo", action: "updated", id: open, version: 3 });
    }
  });

  it("sends everything else to every socket, byte for byte as before", () => {
    for (const [event, payload] of [["company:changed", changed(open)], ["config:reloaded", {}], ["session:updated", { sessionId: "none" }]] as const) {
      expect(sent(event, payload, undefined)?.payload).toEqual(payload);
    }
    clearPrivacy(db);
    expect(sent("company:changed", changed(secret), undefined)?.payload).toEqual(changed(secret));
  });
});

describe("a member and a private board", () => {
  const frame = (userId: string, id: string, boards: string[], extra: Record<string, unknown> = {}) =>
    memberFeed.memberFrameFor(memberFeed.readTodoChange("company:changed", changed(id, extra))!, new Set(boards), new serialise.Viewer(db, userId));

  it("loses their grant's sight of someone else's personal board", async () => {
    const { upsertGrant, removeGrant } = await import("../../accounts/board-members.js");
    upsertGrant(db, { userId: outsider, department: "home", role: "owner", grantedBy: "@operator" });
    const item = store.getWorkItem(secret)!;
    expect(access.todoAccess(db, outsider, item)).toBeUndefined();
    expect(access.todoAccess(db, holder, item)?.via).toBe("board");
    expect(new serialise.Viewer(db, outsider).holdsBoard("home")).toBe(false);
    expect(new serialise.Viewer(db, outsider).holdsTodo(secret)).toBe(false);
    removeGrant(db, outsider, "home");
  });

  it("no longer reads a Todo they filed once it is on a private board they are not on", () => {
    clearPrivacy(db);
    const filed = store.createWorkItem({ title: "filed", department: "ops", createdBy: `user:${outsider}` }).id;
    db.prepare("UPDATE work_item_events SET detail = json_set(COALESCE(detail, '{}'), '$.createdOnBoard', 'ops') WHERE work_item_id = ? AND kind = 'created'").run(filed);
    db.prepare("UPDATE work_items SET department = 'home' WHERE id = ?").run(filed);
    expect(access.creatorAccess(db, outsider, filed)).toBeDefined();
    makePrivate(db, "home");
    expect(access.creatorAccess(db, outsider, filed)).toBeUndefined();
    expect(access.todoAccess(db, outsider, store.getWorkItem(filed)!)).toBeUndefined();
    expect(frame(outsider, filed, ["ops"])).toBeUndefined();
    expect(frame(outsider, filed, ["ops"], { fromDepartment: "ops" })?.payload).toEqual({ entity: "todo", action: "removed", id: filed });
  });

  it("is not told of a relation or a wait that names a private Todo", async () => {
    const { addRelation } = await import("../../work-items/relations.js");
    clearPrivacy(db);
    addRelation(open, secret, "relates", "operator");
    makePrivate(db, "home", { personalOwner: `user:${holder}` });
    const detail = serialise.memberDetailPayload(new serialise.Viewer(db, outsider), store.getWorkItem(open)!);
    expect(detail.relations).toEqual([]);
    expect(JSON.stringify(detail)).not.toContain(secret);
    expect(JSON.stringify(detail)).not.toContain("mortgage");
  });
});
