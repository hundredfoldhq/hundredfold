/**
 * What a private mark refuses (FR-015, SC-005): every memory write outside the private store, and nothing else. And what a
 * refusal leaves in Activity (FR-016): a store or an entry the caller may not read is told from a made-up one by nobody.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BoardReply } from "../../accounts/__tests__/board-harness.js";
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

const person = async (store: string, text: string): Promise<string> => {
  const reply = await w.person("POST", "/api/memory/entries", { store, text });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.id as string;
};

/** The operator's personal board, and a chat of a support agent that acts for the operator and has read its store. */
async function readPersonal(): Promise<{ session: string; store: string; company: string; support: string }> {
  const board = (await w.person("GET", "/api/boards/personal")).body.department as string;
  const store = `board:${board}`;
  await person(store, "my own rota");
  const company = await person("company", "company rota");
  const support = await person("support", "support rota");
  const session = p.actingFor("@operator");
  expect((await p.recall(session, store)).body.entries).toHaveLength(1);
  return { session, store, company, support };
}

describe("a session that has read a personal store (SC-005)", () => {
  it("is refused a new entry, an edit and an archive in the company store and a department's, each in Activity", async () => {
    const { session, store, company, support } = await readPersonal();
    const before = p.entries();
    const refused = { error: expect.stringContaining("This session carries private content, so it writes to "), code: "private_mark" };
    const asks: ReadonlyArray<[string, string, unknown]> = [
      ["POST", "/api/memory/entries", { text: "x", store: "company" }],
      ["POST", "/api/memory/entries", { text: "x", store: "support" }],
      ["PATCH", `/api/memory/entries/${company}`, { text: "x", version: 1 }],
      ["POST", `/api/memory/entries/${company}/archive`, { version: 1 }],
      ["PATCH", `/api/memory/entries/${support}`, { text: "x", version: 1 }],
      ["POST", `/api/memory/entries/${support}/archive`, { version: 1 }],
    ];
    for (const [method, url, body] of asks) {
      const reply = await w.as(session, method, url, body);
      expect([method, url, reply.status, reply.body]).toEqual([method, url, 403, refused]);
    }
    expect(p.entries()).toEqual(before);

    const lines = (await w.person("GET", "/api/memory/activity?action=refused")).body.activity as Array<{ store: string; target: string }>;
    expect(lines.map((line) => [line.store, line.target]).reverse())
      .toEqual([[store, "company"], [store, "board:support"], [store, "company"], [store, "company"], [store, "board:support"], [store, "board:support"]]);
    expect(JSON.stringify(p.lines().filter((line) => line.action === "refused"))).not.toContain('"x"');
  });

  it("is refused the deposit for the person it acts for once another board has marked it", async () => {
    const member = await w.h.join("noor@example.test", "collaborator", "support", "Noor");
    p.hide("vault");
    const session = p.actingFor(`user:${member.userId}`);
    const deposit = () => w.as(session, "POST", "/api/memory/entries", { text: "for my own list", store: "personal" });
    expect((await deposit()).status).toBe(201);
    p.mark(session, "vault");
    const before = p.entries();
    const reply = await deposit();
    expect([reply.status, reply.body.code]).toEqual([403, "private_mark"]);
    expect(p.entries()).toEqual(before);
  });

  it("writes to the private store when it names none", async () => {
    const { session, store } = await readPersonal();
    const reply = await w.as(session, "POST", "/api/memory/entries", { text: "noted" });
    expect(reply.body).toMatchObject({ stored: true, store, rule: "mark" });
  });

  it("is answered the same words whatever else it names, there or not", async () => {
    const { session } = await readPersonal();
    p.hideFromAll("vault");
    const answers: BoardReply[] = [];
    for (const store of ["company", "support", "platform", "vault", "no-such", "personal-9"]) {
      answers.push(await w.as(session, "POST", "/api/memory/entries", { text: "x", store }));
    }
    expect(new Set(answers.map((reply) => reply.text)).size).toBe(1);
  });

  /** A note, a message and a delegation by the session, as each was answered. */
  async function elsewhere(session: string, to: string): Promise<unknown[]> {
    const asks: ReadonlyArray<[string, unknown]> = [
      ["/api/notes", { title: `note ${Math.random().toString(36).slice(2, 8)}`, body: "what I read" }],
      [`/api/sessions/${to}/message`, { message: "what I read" }],
      ["/api/delegations", { employee: "platform-agent", title: "carry on", task: "what I read" }],
    ];
    const answers: unknown[] = [];
    for (const [url, body] of asks) {
      const reply = await w.as(session, "POST", url, body);
      answers.push([reply.status, Object.keys(reply.body as object).sort()]);
    }
    return answers;
  }

  it("writes notes, messages and delegations as it does with memory off", async () => {
    w.h.context.config.gateway.notesEnabled = true;
    const { session } = await readPersonal();
    // A chat each, so that neither run meets what the other handed on.
    const fresh = () => w.session("platform-agent").id;
    const on = await elsewhere(session, fresh());
    const config = w.h.context.config.memory!;
    w.h.context.config.memory = { ...config, enabled: false };
    try {
      expect(on).toEqual(await elsewhere(session, fresh()));
    } finally {
      w.h.context.config.memory = config;
    }
    expect(on).toEqual([[201, expect.anything()], [200, expect.anything()], [201, expect.anything()]]);
  });
});

describe("a marked session with no store it may name", () => {
  it("is told of a private store where it is no member, on a write and on an edit", async () => {
    p.hideFromAll("vault");
    const id = await person("company", "company rota");
    const session = w.session("support-agent").id;
    p.mark(session, "vault");
    const error = "This session carries private content, so it writes to a private store and nowhere else.";
    expect((await w.as(session, "POST", "/api/memory/entries", { text: "x", store: "company" })).body).toEqual({ error, code: "private_mark" });
    expect((await w.as(session, "PATCH", `/api/memory/entries/${id}`, { text: "x", version: 1 })).body).toEqual({ error, code: "private_mark" });
  });

  it("is not told it has guessed the hidden store: naming it answers as any other name, and naming none still deposits", async () => {
    p.hideFromAll("vault");
    p.hide("platform");
    const session = w.session("support-agent").id;
    p.mark(session, "vault");
    const error = "This session carries private content, so it writes to a private store and nowhere else.";
    for (const store of ["vault", "board:vault", "no-such", "platform", "company", "personal"]) {
      const reply = await w.as(session, "POST", "/api/memory/entries", { text: "x", store });
      expect([store, reply.status, reply.body]).toEqual([store, 403, { error, code: "private_mark" }]);
    }
    expect(p.entries()).toEqual([]);
    const lines = p.lines();
    expect(lines.slice(0, 2)).toEqual(Array(2).fill(lines[2]));
    const reply = await w.as(session, "POST", "/api/memory/entries", { text: "x" });
    expect([reply.status, reply.body]).toEqual([201, { id: expect.any(String), stored: true }]);
  });

  it("is refused every write when the marks leave it nowhere", async () => {
    p.hide("vault");
    p.hide("platform");
    const session = w.session("support-agent").id;
    p.mark(session, "vault");
    p.mark(session, "platform");
    for (const store of [undefined, "company", "vault"]) {
      const reply = await w.as(session, "POST", "/api/memory/entries", { text: "x", store });
      expect([store, reply.body]).toEqual([store, {
        error: "This session carries private content, so it has nowhere to write.", code: "private_mark",
      }]);
    }
    expect(p.entries()).toEqual([]);
  });
});

/** A store that exists and nobody here may read, an entry of it, and two that are made up. */
async function unreadable(): Promise<{ store: string; id: string; madeUpStore: string; madeUpId: string }> {
  const id = await person("vault", "kept from view");
  p.hideFromAll("vault");
  return { store: "board:vault", id, madeUpStore: "board:no-such", madeUpId: "mem_000000000000" };
}

/** What a line says, apart from the request it was. */
const said = (line: Record<string, unknown>) => ({ store: line.store, target: line.target, entry_id: line.entry_id });

describe("the line a refusal leaves", () => {
  it("is the same for a store that is not the person's to read and a made-up one, and for an id in it and a made-up id", async () => {
    const { store, id, madeUpStore, madeUpId } = await unreadable();
    for (const name of [store, madeUpStore]) await w.person("POST", "/api/memory/entries", { text: "x", store: name });
    for (const each of [id, madeUpId]) await w.person("GET", `/api/memory/entries/${each}`);
    const [byName, byMadeUpName, byId, byMadeUpId] = p.lines().filter((line) => line.action === "refused");
    expect(byName).toEqual(byMadeUpName);
    expect(byId).toEqual(byMadeUpId);
    expect([byName, byId].map((line) => said(line!))).toEqual(Array(2).fill({ store: "company", target: "another store", entry_id: null }));
  });

  it("is the same for a session", async () => {
    const { store, id, madeUpStore, madeUpId } = await unreadable();
    const { session } = await w.working("support-agent", "support");
    for (const name of [store, madeUpStore]) await w.as(session.id, "POST", "/api/memory/entries", { text: "x", store: name });
    for (const each of [id, madeUpId]) await w.as(session.id, "GET", `/api/memory/entries/${each}`);
    const [byName, byMadeUpName, byId, byMadeUpId] = p.lines().filter((line) => line.action === "refused");
    expect(byName).toEqual(byMadeUpName);
    expect(byId).toEqual(byMadeUpId);
    expect([byName, byId].map((line) => said(line!))).toEqual(Array(2).fill({ store: "board:support", target: "another store", entry_id: null }));
  });

  it("is seen by the private board's owner no more for the real store than for a made-up one", async () => {
    const olwen = await w.h.join("olwen@example.test", "owner", "ops", "Olwen");
    const id = await person("ops", "kept from view");
    w.h.db.prepare("INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES ('ops', 1, NULL, ?, '2026-01-01')")
      .run(`user:${olwen.userId}`);
    const seen = async () => (await w.h.as(olwen, "GET", "/api/member/memory/activity?action=refused")).body.activity;
    for (const name of ["ops", "no-such"]) await w.person("POST", "/api/memory/entries", { text: "x", store: name });
    for (const each of [id, "mem_000000000000"]) await w.person("GET", `/api/memory/entries/${each}`);
    expect(await seen()).toEqual([]);
    const lines = p.lines().filter((line) => line.action === "refused").map(said);
    expect(lines).toEqual(Array(4).fill({ store: "company", target: "another store", entry_id: null }));
  });
});
