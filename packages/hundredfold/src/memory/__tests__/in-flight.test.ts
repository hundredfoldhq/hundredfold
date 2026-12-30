/**
 * What a request may do is decided once all of it has arrived. Each case sends part of a body, changes what the caller
 * may use while the gateway waits for the rest, and finds the request judged by how things stand then.
 */
import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";

let w: MemoryWorld;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const fixture = () => import("../../calendar/__tests__/private-boards-fixture.js");
const rows = () => w.h.db.prepare("SELECT id, store, text, version, archived_at FROM memory_entries ORDER BY rowid").all();

async function asSession(sessionId: string): Promise<Record<string, string>> {
  const { GATEWAY_TOKEN } = await import("../../accounts/__tests__/accounts-harness.js");
  return { ...w.headersOf(sessionId), authorization: `Bearer ${GATEWAY_TOKEN}` };
}

const asBrowser = (cookie: string): Record<string, string> => ({ cookie, origin: w.h.baseUrl });

interface Slow {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
  /** Run once the gateway has made its first checks and started to read the body. */
  between(): unknown;
}

function slowly({ method, path, headers, body, between }: Slow): Promise<{ status: number; body: any }> {
  const text = JSON.stringify(body);
  const reading = w.h.bodyReadStarted(path);
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(w.h.baseUrl + path), { method, headers: { ...headers, "content-type": "application/json", "transfer-encoding": "chunked" } }, (res) => {
      let got = "";
      res.on("data", (chunk) => (got += chunk));
      // An answer given before the body was read would prove nothing: the test fails, naming it.
      res.on("end", () => void reading.then(() => resolve({ status: res.statusCode!, body: JSON.parse(got) }), reject));
    });
    req.on("error", reject);
    req.write(text.slice(0, 5));
    void reading.then(async () => { await between(); req.end(text.slice(5)); }, reject);
  });
}

const CHANGES: ReadonlyArray<[string, string, string, unknown]> = [
  ["a write", "POST", "", { text: "new" }],
  ["an edit", "PATCH", "/:id", { text: "edited", version: 1 }],
  ["a stale edit", "PATCH", "/:id", { text: "late", version: 9 }],
  ["an archive", "POST", "/:id/archive", { version: 1 }],
];

const pathOf = (suffix: string, id: string) => `/api/memory/entries${suffix.replace(":id", id)}`;

describe("a store that closes while a request is still arriving", () => {
  /** Private to somebody else: neither the department's agent nor the operator is a member. */
  const closeToOthers = async () => (await fixture()).makePrivate(w.h.db, "vault", { personalOwner: "user:somebody" });

  it.each(CHANGES.slice(1))("refuses %s by a session on that board, and changes nothing", async (_label, method, suffix, body) => {
    const { session } = await w.working("vault-agent", "vault");
    const id = await w.write(session.id, "vault rota");
    const before = rows();
    const reply = await slowly({ method, path: pathOf(suffix, id), headers: await asSession(session.id), body, between: closeToOthers });
    expect([reply.status, reply.body]).toEqual([404, { error: expect.any(String), code: "not_found" }]);
    expect(rows()).toEqual(before);
  });

  it("takes a write by a session on that board as a deposit, told of nothing but the id", async () => {
    const { session } = await w.working("vault-agent", "vault");
    const reply = await slowly({ method: "POST", path: "/api/memory/entries", headers: await asSession(session.id), body: { text: "new" }, between: closeToOthers });
    expect([reply.status, reply.body]).toEqual([201, { id: expect.any(String), stored: true }]);
    expect(w.h.db.prepare("SELECT deposited FROM memory_entries").pluck().all()).toEqual([1]);
  });

  it.each(CHANGES.slice(1))("refuses the operator %s of an entry in it, and answers none of its text", async (_label, method, suffix, body) => {
    const { session } = await w.working("vault-agent", "vault");
    const id = await w.write(session.id, "vault rota");
    const before = rows();
    const reply = await slowly({ method, path: pathOf(suffix, id), headers: asBrowser(w.op.cookie), body, between: closeToOthers });
    expect([reply.status, reply.body]).toEqual([404, { error: expect.any(String), code: "not_found" }]);
    expect(rows()).toEqual(before);
  });

  it("refuses the operator a restore into it", async () => {
    const { session } = await w.working("vault-agent", "vault");
    const id = await w.write(session.id, "vault rota");
    expect((await w.person("POST", `/api/memory/entries/${id}/archive`, { version: 1 })).status).toBe(200);
    const before = rows();
    const reply = await slowly({ method: "POST", path: `/api/memory/entries/${id}/restore`, headers: asBrowser(w.op.cookie), body: { version: 2 }, between: closeToOthers });
    expect(reply.status).toBe(404);
    expect(rows()).toEqual(before);
  });

  it("refuses a write to the company store by a session marked while the body arrives", async () => {
    const { session } = await w.working("support-agent", "support");
    const { makePrivate, markSession } = await fixture();
    makePrivate(w.h.db, "vault");
    const reply = await slowly({
      method: "POST", path: "/api/memory/entries", headers: await asSession(session.id), body: { text: "from the vault", store: "company" },
      between: () => markSession(w.h.db, session.id, "vault"),
    });
    expect([reply.status, reply.body.code]).toEqual([403, "private_mark"]);
    expect(rows()).toEqual([]);
  });

  it("refuses an owner whose account is disabled while the body arrives", async () => {
    const world = await import("../../accounts/__tests__/operator-world.js");
    expect((await world.confirm(w.h, w.op)).status).toBe(200);
    const second = await world.makeOwner(w.h, "sid@example.test");
    const id = (await w.person("POST", "/api/memory/entries", { text: "company fact", store: "company" })).body.id;
    const before = rows();
    const reply = await slowly({
      method: "PATCH", path: `/api/memory/entries/${id}`, headers: asBrowser(second.cookie), body: { text: "too late", version: 1 },
      between: () => w.h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(second.id),
    });
    expect([reply.status, reply.body.code]).toEqual([403, "identify_session"]);
    expect(rows()).toEqual(before);
  });

  it("answers no entry of it to a recall that was searching when it closed", async () => {
    const { session } = await w.working("vault-agent", "vault");
    await w.write(session.id, "vault rota");
    const ask = () => w.as(session.id, "POST", "/api/memory/recall", { query: "vault rota" });
    expect((await ask()).body.entries).toHaveLength(1);
    const { memoryService } = await import("../runtime.js");
    const service = memoryService();
    const search = service.recall.bind(service);
    const spy = vi.spyOn(service, "recall").mockImplementation(async (input) => {
      const found = await search(input);
      await closeToOthers();
      return found;
    });
    try {
      const reply = await ask();
      expect([reply.status, reply.body.entries, reply.body.stores]).toEqual([200, [], ["company"]]);
    } finally {
      spy.mockRestore();
    }
  });
});
