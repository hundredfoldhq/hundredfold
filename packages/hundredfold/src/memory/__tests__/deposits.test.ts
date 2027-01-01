/**
 * Deposits (FR-012 to FR-014, SC-004): a write into a private store by a session that does not carry its mark or may not
 * read it. It is told an id and "stored", and nothing about the store.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

const STORED = { id: expect.stringMatching(/^mem_[0-9a-f]{12}$/), stored: true };
const write = (sessionId: string, store?: string, text = "likes tea without milk") =>
  w.as(sessionId, "POST", "/api/memory/entries", { text, ...(store === undefined ? {} : { store }) });

let joined = 0;
/** A board member of their own, with no personal board yet. */
const person = async () => w.h.join(`user${++joined}@example.test`, "collaborator", "support", `User ${joined}`);

const personalBoards = (owner: string) => w.h.db.prepare("SELECT department FROM board_privacy WHERE personal_owner = ?").pluck().all(owner) as string[];

describe("a deposit", () => {
  it("is told an id and nothing else, marks nothing, and makes the personal board on the first one", async () => {
    const { userId } = await person();
    const chat = p.actingFor(`user:${userId}`);
    expect(personalBoards(`user:${userId}`)).toEqual([]);
    expect((await p.scope(chat)).deposit).toEqual({ store: "personal", for: `User ${joined}` });

    const reply = await write(chat, "personal");
    expect([reply.status, reply.body]).toEqual([201, STORED]);
    const [board] = personalBoards(`user:${userId}`);
    expect(p.entries()).toEqual([expect.objectContaining({ store: `board:${board}`, deposited: 1, session_id: chat })]);
    expect(p.lines()).toEqual([expect.objectContaining({ action: "deposit", store: `board:${board}` })]);
    expect(p.marks(chat)).toEqual([]);

    await write(chat, "personal", "and coffee black");
    expect(personalBoards(`user:${userId}`)).toEqual([board]);
  });

  it("is what a session acting for a user on one board only may do, though it may not read the store", async () => {
    const { userId } = await person();
    const narrow = p.actingFor(`user:${userId}`, "support-agent", "support");
    expect((await write(narrow, "personal")).body).toEqual(STORED);
    expect((await p.scope(narrow)).private).toEqual([]);
    expect((await p.recall(narrow, "personal", "tea")).body.code).toBe("store_not_available");
  });

  it("is every write into a private store by a session not marked with it, a member's among them (FR-014)", async () => {
    p.hide("vault");
    const member = w.session("vault-agent").id;
    // Named, and by the default of an employee of a private department with no Todo (FR-005a).
    for (const store of ["board:vault", undefined]) expect((await write(member, store)).body).toEqual(STORED);
    expect(p.entries().map((entry) => [entry.store, entry.deposited])).toEqual([["board:vault", 1], ["board:vault", 1]]);
    expect(p.marks(member)).toEqual([]);
  });

  it("is what a marked session that is no member writes", async () => {
    p.hide("vault");
    const chat = w.session("support-agent").id;
    p.mark(chat, "vault");
    const reply = await write(chat);
    expect([reply.status, reply.body]).toEqual([201, STORED]);
    expect(p.entries()).toEqual([expect.objectContaining({ store: "board:vault", deposited: 1 })]);
  });

  it("is not what a marked member writes, who is told the store", async () => {
    p.hide("vault");
    const reply = await write(p.member());
    expect(reply.body).toEqual({ ...STORED, store: "board:vault", storeName: "Vault", rule: "mark" });
  });

  it("is refused to a session acting for nobody, in the words for a store that is not there", async () => {
    const nobody = w.session("support-agent").id;
    const [personal, invented] = [await write(nobody, "personal"), await write(nobody, "board:no-such")];
    expect([personal.status, personal.body]).toEqual([403, invented.body]);
    expect((await p.scope(nobody)).deposit).toBeNull();
    expect(p.entries()).toEqual([]);
  });

  it("is refused into the store of a user whose account is disabled", async () => {
    const { userId } = await person();
    const chat = p.actingFor(`user:${userId}`);
    w.h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(userId);
    expect((await write(chat, "personal")).body.code).toBe("store_not_available");
    expect([p.entries(), personalBoards(`user:${userId}`)]).toEqual([[], []]);
  });
});

describe("the personal store of an account that has since been disabled", () => {
  it("takes nothing from a session marked before, by default or by name, a member's among them", async () => {
    const { userId } = await person();
    const chat = p.actingFor(`user:${userId}`);
    const id = (await write(chat, "personal")).body.id as string;
    const [board] = personalBoards(`user:${userId}`) as [string];
    p.grant(board, "vault-agent");
    const member = p.member(board, "vault-agent");
    p.mark(chat, board);
    const unmarked = w.session("vault-agent").id;
    const before = p.entries();
    w.h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(userId);

    for (const session of [chat, member]) {
      expect((await p.scope(session)).writeStore).toBeNull();
      for (const store of [undefined, "personal", `board:${board}`]) {
        const reply = await write(session, store);
        expect([store, reply.status, reply.body]).toEqual([store, 403, {
          error: "This session carries private content, so it has nowhere to write.", code: "private_mark",
        }]);
      }
    }
    expect((await w.as(member, "PATCH", `/api/memory/entries/${id}`, { text: "x", version: 1 })).body.code).toBe("private_mark");
    const named = await write(unmarked, `board:${board}`);
    expect([named.status, named.body]).toEqual([409, { error: "That store takes no new entries.", code: "store_closed" }]);
    expect(p.entries()).toEqual(before);
  });
});

describe("a deposit into a store that holds the fact already (SC-004)", () => {
  /** What the database was asked while the request was answered. */
  async function statements(run: () => Promise<unknown>): Promise<string[]> {
    const asked: string[] = [];
    const prepare = w.h.db.prepare.bind(w.h.db);
    const spy = vi.spyOn(w.h.db, "prepare").mockImplementation(((sql: string) => {
      asked.push(sql);
      return prepare(sql);
    }) as typeof w.h.db.prepare);
    try {
      await run();
    } finally {
      spy.mockRestore();
    }
    return asked;
  }

  it("answers as for an empty one, takes the same path and changes no other row", async () => {
    const { userId } = await person();
    const chat = p.actingFor(`user:${userId}`);
    // The board is there before either is measured, so that only what the store holds differs.
    const first = await write(chat, "personal");
    w.h.db.exec("DELETE FROM memory_entries");
    w.h.db.exec("DELETE FROM memory_index_jobs");

    let empty!: Awaited<ReturnType<typeof write>>;
    const intoEmpty = await statements(async () => { empty = await write(chat, "personal"); });
    const before = p.entries();
    let full!: Awaited<ReturnType<typeof write>>;
    const intoFull = await statements(async () => { full = await write(chat, "personal"); });

    expect(first.status).toBe(201);
    expect({ ...full.body, id: "" }).toEqual({ ...empty.body, id: "" });
    expect(intoFull).toEqual(intoEmpty);
    expect(intoFull.length).toBeGreaterThan(0);
    expect(p.entries().slice(0, -1)).toEqual(before);
    expect(p.entries()).toHaveLength(2);
  });
});
