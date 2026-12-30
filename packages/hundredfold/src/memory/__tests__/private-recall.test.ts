/**
 * Reading a private store (FR-009, FR-010, FR-033): only a member, only by naming it or carrying its mark, and the mark
 * is on the session before anything is answered.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemoryWorld } from "./api-world.js";
import type { PrivateWorld } from "./private-world.js";

let w: MemoryWorld;
let p: PrivateWorld;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = await (await import("./private-world.js")).privateWorld(w);
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const TEXT = "vault rota is on the wall";
const NOTICE = expect.stringContaining('PRIVATE BOARD "vault"');
const gone = { error: "No such memory entry.", code: "not_found" };

/** The vault board is private, with one entry written by a member. */
async function stocked(): Promise<string> {
  p.hide("vault");
  return w.write(p.member(), TEXT);
}

const vaultAgent = () => w.session("vault-agent").id;

describe("a recall that names no store", () => {
  it("leaves a private store out, and marks nothing", async () => {
    await stocked();
    const session = vaultAgent();
    const reply = await p.recall(session);
    expect(reply.body).toEqual({ entries: [], stores: ["company"], degraded: true });
    expect(p.marks(session)).toEqual([]);
  });

  it("covers it once the session carries its mark", async () => {
    const id = await stocked();
    const reply = await p.recall(p.member());
    expect(reply.body).toMatchObject({ stores: ["board:vault", "company"], privateNotice: NOTICE, entries: [{ id, private: true }] });
  });
});

describe("a recall that names a private store", () => {
  it("labels what it finds, carries the notice and marks the session", async () => {
    const id = await stocked();
    const session = vaultAgent();
    const reply = await p.recall(session, "board:vault");
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body).toEqual({
      privateNotice: NOTICE, stores: ["board:vault"], degraded: true,
      entries: [expect.objectContaining({ id, store: "board:vault", private: true, text: TEXT })],
    });
    expect(p.marks(session)).toEqual(["vault"]);
    expect(await p.scope(session)).toMatchObject({ rule: "mark", marked: true, recall: [{ id: "board:vault" }, { id: "company" }] });
  });

  it("marks the session though nothing matches", async () => {
    await stocked();
    const session = vaultAgent();
    expect((await p.recall(session, "vault", "zebra")).body).toMatchObject({ entries: [], privateNotice: NOTICE });
    expect(p.marks(session)).toEqual(["vault"]);
  });

  it("answers nothing of the store when the mark cannot be written", async () => {
    await stocked();
    const session = vaultAgent();
    w.h.db.exec("CREATE TRIGGER no_marks BEFORE INSERT ON session_private_marks BEGIN SELECT RAISE(ABORT, 'no marks'); END");
    try {
      const reply = await p.recall(session, "board:vault");
      expect(reply.status).toBe(500);
      expect(reply.text).not.toContain("on the wall");
      expect(reply.body.entries).toBeUndefined();
    } finally {
      w.h.db.exec("DROP TRIGGER no_marks");
    }
    expect(p.marks(session)).toEqual([]);
  });

  it.each(["marked by a reply", "unmarked"])("gives a non-member that is %s nothing, in the words for a made-up name", async (which) => {
    await stocked();
    const session = w.session("support-agent").id;
    if (which === "marked by a reply") p.mark(session, "vault");
    const real = await p.recall(session, "board:vault");
    const invented = await p.recall(session, "board:no-such");
    expect([real.status, real.body.code]).toEqual([403, "store_not_available"]);
    expect(real.body).toEqual(invented.body);
    expect(real.text).not.toMatch(/vault/i);
    expect((await p.recall(session)).body.entries).toEqual([]);
  });

  it("takes `personal` for the store of whoever the session acts for, and nobody else's", async () => {
    const member = await w.h.join("ines@example.test", "collaborator", "support", "Ines");
    const chat = p.actingFor(`user:${member.userId}`);
    expect((await w.as(chat, "POST", "/api/memory/entries", { text: "my own rota", store: "personal" })).status).toBe(201);
    const nobody = w.session("support-agent").id;
    expect((await p.recall(nobody, "personal")).body).toEqual((await p.recall(nobody, "board:no-such")).body);
    const reply = await p.recall(chat, "personal");
    expect(reply.body).toMatchObject({ entries: [{ text: "my own rota", private: true }] });
    expect(p.marks(chat)).toHaveLength(1);
  });
});

describe("an entry of a private store by its id", () => {
  const asks = (id: string): ReadonlyArray<[string, string, unknown?]> => [
    ["GET", `/api/memory/entries/${id}`],
    ["PATCH", `/api/memory/entries/${id}`, { text: "changed", version: 1 }],
    ["PATCH", `/api/memory/entries/${id}`, { text: "changed", version: 9 }],
    ["POST", `/api/memory/entries/${id}/archive`, { version: 1 }],
    ["POST", `/api/memory/entries/${id}/restore`, { version: 1 }],
  ];

  it.each(["a member that is not marked", "a non-member that is marked"])("is not found by %s", async (who) => {
    const id = await stocked();
    const session = who === "a member that is not marked" ? vaultAgent() : w.session("support-agent").id;
    if (who === "a non-member that is marked") p.mark(session, "vault");
    const before = p.entries();
    for (const [method, url, body] of asks(id)) {
      const reply = await w.as(session, method, url, body);
      expect([method, url, reply.status, reply.body]).toEqual([method, url, 404, gone]);
    }
    expect(p.entries()).toEqual(before);
    expect(p.marks(session)).toEqual(who === "a member that is not marked" ? [] : ["vault"]);
  });

  it("is read, edited and archived by a member that carries the mark, each answer with the notice", async () => {
    const id = await stocked();
    const session = p.member();
    const url = `/api/memory/entries/${id}`;
    const read = await w.as(session, "GET", url);
    expect(read.body).toMatchObject({ privateNotice: NOTICE, entry: { id, private: true, store: "board:vault" } });
    const conflict = await w.as(session, "PATCH", url, { text: "late", version: 9 });
    expect([conflict.status, conflict.body]).toEqual([409, expect.objectContaining({ privateNotice: NOTICE, current: expect.objectContaining({ id }) })]);
    const edited = await w.as(session, "PATCH", url, { text: "vault rota moved", version: 1 });
    expect([edited.status, edited.body.privateNotice]).toEqual([200, NOTICE]);
    const archived = await w.as(session, "POST", `${url}/archive`, { version: 2 });
    expect([archived.status, archived.body.privateNotice]).toEqual([200, NOTICE]);
  });

  it("shows where it came from to a session that carries that board's mark, and to no other", async () => {
    p.hide("vault");
    const writer = await w.working("vault-agent", "vault");
    const id = await w.write(writer.session.id, TEXT);
    const read = (await w.as(p.member(), "GET", `/api/memory/entries/${id}`)).body.entry;
    expect(read).toMatchObject({ todoId: writer.todo, sessionId: writer.session.id });
  });
});
