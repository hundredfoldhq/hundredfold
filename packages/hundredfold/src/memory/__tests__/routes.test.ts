import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemoryWorld } from "./api-world.js";

let w: MemoryWorld;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const fixture = () => import("../../calendar/__tests__/private-boards-fixture.js");
const hide = async (department: string) => (await fixture()).makePrivate(w.h.db, department);
const UNKNOWN = "mem_000000000000";
const AT = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/);

const fullEntry = (over: Record<string, unknown>) => ({
  id: expect.stringMatching(/^mem_[0-9a-f]{12}$/), store: "board:support", storeName: "Support", private: false,
  text: "the build takes a while", kind: "fact",
  writer: { kind: "employee", id: "support-agent", name: "SUPPORT-AGENT" },
  sessionId: null, sessionTitle: null, todoId: null, project: null, deposited: false,
  createdAt: AT, updatedAt: AT, version: 1, strength: expect.any(Number), recallCount: 0, lastUsedAt: null,
  pinned: false, archivedAt: null, archivedReason: null, movedFrom: null, indexed: false, ...over,
});

/** A session on a Todo of the department, and an entry it wrote. */
async function written(department = "support", text = "the build takes a while") {
  const made = await w.working(`${department}-agent`, department);
  return { ...made, id: await w.write(made.session.id, text) };
}

const pin = (id: string) => w.h.db.prepare("UPDATE memory_entries SET pinned_at = '2026-01-01', pinned_by = '@operator' WHERE id = ?").run(id);
const row = (id: string) => w.h.db.prepare("SELECT text, version, archived_at FROM memory_entries WHERE id = ?").get(id) as { text: string; version: number; archived_at: string | null };

describe("each route, field by field", () => {
  it("answers scope", async () => {
    const { session, todo } = await w.working("support-agent", "support");
    const reply = await w.as(session.id, "GET", "/api/memory/scope");
    expect([reply.status, reply.body]).toEqual([200, {
      writeStore: { id: "board:support", name: "Support" }, rule: "todo", because: `this session started on ${todo}, on the Support board`,
      recall: [{ id: "board:support", name: "Support" }, { id: "company", name: "Company" }],
      mayName: ["company"], private: [], deposit: null, marked: false,
    }]);
  });

  it("answers a write, naming the store and the rule that chose it", async () => {
    const { session } = await w.working("support-agent", "support");
    const own = await w.as(session.id, "POST", "/api/memory/entries", { text: "a fact" });
    expect([own.status, own.body]).toEqual([201, { id: expect.any(String), stored: true, store: "board:support", storeName: "Support", rule: "todo" }]);
    const named = await w.as(session.id, "POST", "/api/memory/entries", { text: "for everyone", store: "company", kind: "log" });
    expect(named.body).toMatchObject({ store: "company", storeName: "Company", rule: "named" });
    const namedOwn = await w.as(session.id, "POST", "/api/memory/entries", { text: "for my board", store: "board:support" });
    expect(namedOwn.body).toMatchObject({ store: "board:support", rule: "named" });
    const person = await w.person("POST", "/api/memory/entries", { text: "from the page", store: "platform" });
    expect([person.status, person.body]).toEqual([201, { id: expect.any(String), stored: true, store: "board:platform", storeName: "Platform", rule: "named" }]);
  });

  it("answers recall", async () => {
    const { session, id } = await written();
    const reply = await w.as(session.id, "POST", "/api/memory/recall", { query: "build" });
    expect([reply.status, reply.body]).toEqual([200, {
      entries: [{ id, store: "board:support", text: "the build takes a while", kind: "fact", project: null, writer: "support-agent", createdAt: AT, strength: expect.any(Number) }],
      stores: ["board:support", "company"], degraded: true,
    }]);
  });

  it("answers an entry by id, with its history, and what a person may do to it", async () => {
    const { session, todo, id } = await written();
    const entry = fullEntry({ sessionId: session.id, sessionTitle: session.title ?? null, todoId: todo });
    const line = {
      id: expect.stringMatching(/^mac_[0-9a-f]{12}$/), at: AT, action: "write", entryId: id, store: "board:support", target: null,
      actor: { kind: "employee", id: "support-agent", name: "SUPPORT-AGENT" }, sessionId: session.id, todoId: todo, rule: "todo", detail: null,
    };
    const mine = await w.as(session.id, "GET", `/api/memory/entries/${id}`);
    expect([mine.status, mine.body]).toEqual([200, { entry, history: [line] }]);
    const theirs = await w.person("GET", `/api/memory/entries/${id}`);
    expect(theirs.body).toEqual({ entry, history: [line], can: { edit: true, move: true, archive: true, restore: false, pin: true, delete: false } });
  });

  it("answers an edit, an archive and a restore with the entry", async () => {
    const { session, id } = await written();
    const edited = await w.as(session.id, "PATCH", `/api/memory/entries/${id}`, { text: "the build is quick now", version: 1 });
    expect([edited.status, Object.keys(edited.body)]).toEqual([200, ["entry"]]);
    expect(edited.body.entry).toMatchObject({ text: "the build is quick now", version: 2 });
    const archived = await w.as(session.id, "POST", `/api/memory/entries/${id}/archive`, { version: 2 });
    expect(archived.body.entry).toMatchObject({ archivedAt: AT, archivedReason: "session", version: 3 });
    const restored = await w.person("POST", `/api/memory/entries/${id}/restore`, { version: 3 });
    expect(restored.body.entry).toMatchObject({ archivedAt: null, archivedReason: null, version: 4 });
    const history = (await w.person("GET", `/api/memory/entries/${id}`)).body.history;
    expect(history.map((line: { action: string }) => line.action)).toEqual(["write", "edit", "archive", "restore"]);
    expect(history[1].detail).toEqual({ before: "the build takes a while", after: "the build is quick now" });
    expect(history[3].actor).toEqual({ kind: "person", id: "@operator", name: "Operator" });
    // Each line answers with its own random id, the one kept with it, and never the row number.
    const ids = history.map((line: { id: string }) => line.id);
    expect(new Set(ids).size).toBe(4);
    expect(ids).toEqual(w.h.db.prepare("SELECT ref FROM memory_activity WHERE entry_id = ? ORDER BY id").pluck().all(id));
    for (const line of ids) expect(line).toMatch(/^mac_[0-9a-f]{12}$/);
  });

  it("answers status to a person and not to a session", async () => {
    const reply = await w.person("GET", "/api/memory/status");
    expect([reply.status, reply.body]).toEqual([200, { enabled: true, backend: { type: "mem0", state: "down", error: "memory is not running" }, pendingJobs: 0, oldestPendingAt: null }]);
    const session = w.session("support-agent");
    expect((await w.as(session.id, "GET", "/api/memory/status")).body).toMatchObject({ code: "not_allowed" });
  });

  it("answers status from the running backend and the jobs that wait for it", async () => {
    const { session } = await w.working("support-agent", "support");
    await w.write(session.id, "a fact");
    const status = async () => (await w.person("GET", "/api/memory/status")).body;
    expect(await status()).toMatchObject({ pendingJobs: 1, oldestPendingAt: AT });
    const { startMemoryRuntime } = await import("../runtime.js");
    const { InMemoryBackend } = await import("../test-support/in-memory-backend.js");
    const runtime = startMemoryRuntime({ getConfig: () => w.h.context.getConfig(), createBackend: () => new InMemoryBackend() });
    try {
      await runtime.settle();
      runtime.tick();
      await runtime.settle();
      expect(await status()).toEqual({ enabled: true, backend: { type: "mem0", state: "ok", error: null }, pendingJobs: 0, oldestPendingAt: null });
    } finally {
      await runtime.stop();
    }
  });

  it("keeps recall and scope for sessions, and restore for people", async () => {
    const { session, id } = await written();
    for (const [method, url, body] of [["GET", "/api/memory/scope"], ["POST", "/api/memory/recall", { query: "build" }]] as const) {
      expect((await w.person(method, url, body)).body).toMatchObject({ code: "not_allowed" });
    }
    await w.person("POST", `/api/memory/entries/${id}/archive`, { version: 1 });
    const reply = await w.as(session.id, "POST", `/api/memory/entries/${id}/restore`, { version: 2 });
    expect([reply.status, reply.body.code]).toEqual([403, "not_allowed"]);
    expect(row(id).archived_at).not.toBeNull();
  });

  it("is not there while memory is off, for anyone", async () => {
    const session = w.session("support-agent");
    const config = w.h.context.config;
    const on = config.memory;
    config.memory = { ...on, enabled: false };
    try {
      for (const reply of [
        await w.as(session.id, "GET", "/api/memory/scope"), await w.person("GET", "/api/memory/status"),
        await w.bare("POST", "/api/memory/recall", { query: "x" }), await w.as(session.id, "POST", "/api/memory/entries", { text: "x" }),
      ]) expect([reply.status, reply.body]).toEqual([404, { error: "Not found" }]);
      expect(w.h.db.prepare("SELECT COUNT(*) FROM session_memory_scope").pluck().get()).toBe(0);
    } finally {
      config.memory = on;
    }
  });
});

describe("a bad request", () => {
  it("names the field, and is judged alike whatever the id or the store names", async () => {
    const { session, id } = await written();
    const elsewhere = (await written("platform", "theirs")).id;
    const cases: Array<[string, string, unknown, number, string]> = [
      ["PATCH", "", {}, 400, "bad_request"],
      ["PATCH", "", { text: "x" }, 400, "bad_request"],
      ["PATCH", "", { kind: "rumour", version: 1 }, 400, "bad_request"],
      ["PATCH", "", { text: "x".repeat(4001), version: 1 }, 413, "too_long"],
      ["POST", "/archive", { version: "1" }, 400, "bad_request"],
      ["POST", "/restore", {}, 400, "bad_request"],
    ];
    for (const [method, suffix, body, status, code] of cases) {
      for (const target of [id, elsewhere, UNKNOWN]) {
        const reply = await w.as(session.id, method, `/api/memory/entries/${target}${suffix}`, body);
        expect([reply.status, reply.body.code], `${method} ${suffix} ${JSON.stringify(body).slice(0, 60)}`).toEqual([status, code]);
      }
    }
    for (const store of ["board:platform", "board:nowhere", "company"]) {
      expect((await w.as(session.id, "POST", "/api/memory/entries", { text: "", store })).body.code).toBe("bad_request");
      expect((await w.as(session.id, "POST", "/api/memory/recall", { query: "x", limit: 26, store })).body.code).toBe("bad_request");
    }
    expect((await w.person("POST", "/api/memory/entries", { text: "x" })).body).toEqual({ error: "store is required", code: "bad_request" });
    expect((await w.as(session.id, "POST", "/api/memory/entries", [1])).body.code).toBe("bad_request");
  });
});

describe("a body that cannot be read", () => {
  it("is refused in the shape every error has", async () => {
    const { session } = await w.working("support-agent", "support");
    const send = async (body: string) => {
      const reply = await w.h.request("POST", "/api/memory/entries", { bearer: true, headers: w.headersOf(session.id), rawBody: Buffer.from(body) });
      return [reply.status, reply.body];
    };
    const refused = (status: number, code: string) => [status, { error: expect.any(String), code }];
    expect(await send("{nope")).toEqual(refused(400, "bad_request"));
    expect(await send("")).toEqual(refused(400, "bad_request"));
    expect(await send("[1]")).toEqual(refused(400, "bad_request"));
    expect(await send(JSON.stringify({ text: "x".repeat(70_000) }))).toEqual(refused(413, "too_long"));
  });
});

describe("a session on one board and another department's store", () => {
  it("cannot recall it, name it, write to it, or reach an entry of it by id", async () => {
    const theirs = (await written("platform", "platform rota secret")).id;
    const { session } = await w.working("support-agent", "support");
    const as = (method: string, url: string, body?: unknown) => w.as(session.id, method, url, body);
    expect((await as("POST", "/api/memory/recall", { query: "platform rota secret" })).body.entries).toEqual([]);
    const refusal = {
      error: "That store is not available to this session. It writes to Support and recalls Support and Company.",
      code: "store_not_available",
    };
    // The same words whether the store exists or not.
    for (const store of ["board:platform", "platform", "board:nowhere", "personal", "support:website", "board:"]) {
      const recalled = await as("POST", "/api/memory/recall", { query: "rota", store });
      const wrote = await as("POST", "/api/memory/entries", { text: "intruding", store });
      expect([recalled.status, recalled.body, wrote.status, wrote.body]).toEqual([403, refusal, 403, refusal]);
    }
    for (const [method, suffix, body] of [["GET", "", undefined], ["PATCH", "", { text: "mine", version: 9 }], ["POST", "/archive", { version: 1 }], ["POST", "/restore", { version: 1 }]] as const) {
      const reply = await as(method, `/api/memory/entries/${theirs}${suffix}`, body);
      const missing = await as(method, `/api/memory/entries/${UNKNOWN}${suffix}`, body);
      expect([reply.status, reply.body]).toEqual([404, { error: "No such memory entry.", code: "not_found" }]);
      expect([missing.status, missing.body]).toEqual([reply.status, reply.body]);
    }
    expect(row(theirs)).toEqual({ text: "platform rota secret", version: 1, archived_at: null });
  });

  it("records each refusal under the session's own store, never with the refused text, an id that names nothing included", async () => {
    const theirs = (await written("platform", "theirs")).id;
    const { session } = await w.working("support-agent", "support");
    await w.as(session.id, "POST", "/api/memory/entries", { text: "do not keep these words", store: "board:platform" });
    await w.as(session.id, "PATCH", `/api/memory/entries/${theirs}`, { text: "nor these words", version: 1 });
    await w.as(session.id, "GET", `/api/memory/entries/${UNKNOWN}`);
    expect(w.refusals()).toEqual([
      { store: "board:support", target: "board:platform", rule: "store_not_available", entry_id: null, detail: JSON.stringify({ kind: "write", route: "POST /api/memory/entries" }) },
      { store: "board:support", target: null, rule: "not_found", entry_id: theirs, detail: JSON.stringify({ kind: "edit", route: "PATCH /api/memory/entries/:id" }) },
      { store: "board:support", target: "another store", rule: "not_found", entry_id: null, detail: JSON.stringify({ kind: "read", route: "GET /api/memory/entries/:id" }) },
    ]);
    expect(JSON.stringify(w.h.db.prepare("SELECT * FROM memory_activity WHERE action = 'refused'").all())).not.toMatch(/these words/);
  });

  it("is held to its own and the company's when scoped, and edits and archives the company's", async () => {
    const theirs = (await written("support", "support rota")).id;
    const company = await w.person("POST", "/api/memory/entries", { text: "company rota", store: "company" });
    const { session } = await w.working("walled-agent", "walled");
    const recalled = await w.as(session.id, "POST", "/api/memory/recall", { query: "rota" });
    expect([recalled.body.stores, recalled.body.entries.map((entry: { id: string }) => entry.id)]).toEqual([["board:walled", "company"], [company.body.id]]);
    expect((await w.as(session.id, "GET", `/api/memory/entries/${theirs}`)).status).toBe(404);
    expect((await w.as(session.id, "POST", "/api/memory/entries", { text: "x", store: "board:support" })).status).toBe(403);
    expect((await w.as(session.id, "PATCH", `/api/memory/entries/${company.body.id}`, { text: "company rota, revised", version: 1 })).status).toBe(200);
  });
});

describe("a pinned entry", () => {
  it("is refused a session's edit and archive, whatever version it read, and left as it was", async () => {
    const { session, id } = await written();
    pin(id);
    for (const [method, suffix, body] of [["PATCH", "", { text: "changed", version: 1 }], ["POST", "/archive", { version: 7 }]] as const) {
      const reply = await w.as(session.id, method, `/api/memory/entries/${id}${suffix}`, { ...body, allowPinned: true });
      expect([reply.status, reply.body.code]).toEqual([403, "not_allowed"]);
    }
    expect(row(id)).toEqual({ text: "the build takes a while", version: 1, archived_at: null });
    expect(w.refusals().map((line) => [line.rule, line.entry_id])).toEqual([["not_allowed", id], ["not_allowed", id]]);
  });

  it("is a person's to edit and archive", async () => {
    const { id } = await written();
    pin(id);
    expect((await w.person("PATCH", `/api/memory/entries/${id}`, { text: "changed", version: 1 })).status).toBe(200);
    expect((await w.person("POST", `/api/memory/entries/${id}/archive`, { version: 2 })).body.entry).toMatchObject({ pinned: false, archivedReason: "person" });
  });
});

describe("a version conflict", () => {
  it("answers the entry as it stands, with no more of it than the caller may see", async () => {
    const { id } = await written();
    const { session } = await w.working("support-agent", "support");
    await w.person("PATCH", `/api/memory/entries/${id}`, { text: "changed", version: 1 });
    const reply = await w.as(session.id, "PATCH", `/api/memory/entries/${id}`, { text: "late", version: 1 });
    const read = await w.as(session.id, "GET", `/api/memory/entries/${id}`);
    // Strength is computed at the moment of each answer.
    const current = { ...read.body.entry, strength: expect.any(Number) };
    expect([reply.status, reply.body]).toEqual([409, { error: expect.any(String), code: "version_conflict", current }]);
    expect(w.refusals()).toEqual([]);
  });
});

describe("an archived department's store", () => {
  it("takes no new entry and keeps what it holds editable", async () => {
    const { session, id } = await written();
    w.h.db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('support', '2026-01-01')").run();
    try {
      const reply = await w.as(session.id, "POST", "/api/memory/entries", { text: "late" });
      expect([reply.status, reply.body.code]).toEqual([409, "store_closed"]);
      expect((await w.as(session.id, "PATCH", `/api/memory/entries/${id}`, { text: "still editable", version: 1 })).status).toBe(200);
    } finally {
      w.h.db.prepare("DELETE FROM department_archives").run();
    }
  });
});

describe("where an entry came from", () => {
  const inCompany = async (department: string) => {
    const made = await w.working(`${department}-agent`, department);
    return { ...made, id: await w.write(made.session.id, "shared rota note", { store: "company" }) };
  };
  const projectOn = async (department: string, todo: string) => {
    const projects = await import("../../work-items/projects.js");
    const project = projects.createProject({ department, name: "Website", createdBy: "@operator" });
    const { id } = project as { id: string };
    w.h.db.prepare("INSERT INTO work_item_projects (work_item_id, project_id, added_at) VALUES (?, ?, '2026-01-01')").run(todo, id);
    return id;
  };
  const recalled = async (sessionId: string, id: string) =>
    (await w.as(sessionId, "POST", "/api/memory/recall", { query: "shared rota note" })).body.entries.find((entry: { id: string }) => entry.id === id);

  it("names its project to a session that may be told it", async () => {
    const from = await inCompany("support");
    await projectOn("support", from.todo);
    const reader = await w.working("platform-agent", "platform");
    expect((await recalled(reader.session.id, from.id)).project).toBe("Website");
    expect((await w.as(reader.session.id, "GET", `/api/memory/entries/${from.id}`)).body.entry.project).toEqual({ ref: "support:website", name: "Website" });
  });

  it("shows a scoped session no Todo, session or project of another department", async () => {
    const from = await inCompany("support");
    await projectOn("support", from.todo);
    const scoped = await w.working("walled-agent", "walled");
    expect((await recalled(scoped.session.id, from.id)).project).toBeNull();
    const read = (await w.as(scoped.session.id, "GET", `/api/memory/entries/${from.id}`)).body;
    expect(read.entry).toMatchObject({ sessionId: null, sessionTitle: null, todoId: null, project: null });
    expect(read.history[0]).toMatchObject({ sessionId: null, todoId: null });
  });

  it("shows a member of a private board nothing of a Todo moved there, in any answer, and marks it with nothing", async () => {
    const from = await inCompany("support");
    await projectOn("support", from.todo);
    const member = (await w.working("platform-agent", "platform")).session;
    const { grantEmployee } = await fixture();
    grantEmployee(w.h.db, "support", "platform-agent");
    await hide("support");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const seen = new Visibility(w.h.db, { kind: "session", sessionId: member.id, employee: "platform-agent" });
    expect(seen.canReadTodo(from.todo), "the session is a member who could read the Todo").toBe(true);

    const url = `/api/memory/entries/${from.id}`;
    const nothing = { sessionId: null, sessionTitle: null, todoId: null, project: null };
    const carriesNone = (label: string, text: string) => {
      for (const trace of [from.todo, from.session.id, "Website"]) expect({ label, trace, found: text.includes(trace) }).toEqual({ label, trace, found: false });
      expect({ label, marks: w.h.db.prepare("SELECT COUNT(*) FROM session_private_marks").pluck().get() }).toEqual({ label, marks: 0 });
    };

    expect((await recalled(member.id, from.id)).project).toBeNull();
    carriesNone("recall", (await w.as(member.id, "POST", "/api/memory/recall", { query: "shared rota note" })).text);
    const read = await w.as(member.id, "GET", url);
    expect(read.body.entry).toMatchObject(nothing);
    expect(read.body.history[0]).toMatchObject({ sessionId: null, todoId: null });
    carriesNone("read and history", read.text);
    const conflict = await w.as(member.id, "PATCH", url, { text: "late", version: 9 });
    expect([conflict.status, conflict.body.current]).toEqual([409, expect.objectContaining(nothing)]);
    carriesNone("version conflict", conflict.text);
    const edited = await w.as(member.id, "PATCH", url, { text: "shared rota note, edited", version: 1 });
    expect([edited.status, edited.body.entry]).toEqual([200, expect.objectContaining(nothing)]);
    carriesNone("edit", edited.text);
    const archived = await w.as(member.id, "POST", `${url}/archive`, { version: 2 });
    expect([archived.status, archived.body.entry]).toEqual([200, expect.objectContaining(nothing)]);
    carriesNone("archive", archived.text);
    const wrote = await w.as(member.id, "POST", "/api/memory/entries", { text: "another note", store: "company" });
    expect(wrote.status).toBe(201);
    carriesNone("write", wrote.text);
  });

  it("marks a member with nothing when an entry's own words are a private project's id", async () => {
    const from = await inCompany("support");
    const projectId = await projectOn("support", from.todo);
    const id = await w.write((await w.working("platform-agent", "platform")).session.id, projectId, { store: "company" });
    const member = (await w.working("platform-agent", "platform")).session;
    (await fixture()).grantEmployee(w.h.db, "support", "platform-agent");
    await hide("support");
    const marks = () => w.h.db.prepare("SELECT COUNT(*) FROM session_private_marks").pluck().get();
    const url = `/api/memory/entries/${id}`;
    const asks: ReadonlyArray<[string, string, unknown?]> = [
      ["POST", "/api/memory/recall", { query: projectId }],
      ["GET", url],
      ["PATCH", url, { text: projectId, kind: "log", version: 9 }],
      ["PATCH", url, { kind: "log", version: 1 }],
      ["POST", `${url}/archive`, { version: 2 }],
    ];
    for (const [method, path, body] of asks) {
      const reply = await w.as(member.id, method, path, body);
      expect({ method, path, said: reply.text.includes(projectId), marks: marks() }).toEqual({ method, path, said: true, marks: 0 });
    }
    // The same session is marked by what does hand it the project's board, so a mark would have been seen.
    expect((await w.as(member.id, "GET", `/api/work-items/${from.todo}`)).status).toBe(200);
    expect(marks()).toBe(1);
  });

  it("shows an owner who is off a private board nothing of it, and the operator who is on it all of it", async () => {
    const world = await import("../../accounts/__tests__/operator-world.js");
    expect((await world.confirm(w.h, w.op)).status).toBe(200);
    const second = await world.makeOwner(w.h, "remy@example.test");
    const from = await inCompany("support");
    await projectOn("support", from.todo);
    await hide("support");
    const url = `/api/memory/entries/${from.id}`;
    const theirs = await world.asOwner(w.h, second, "GET", url);
    expect(theirs.body.entry).toMatchObject({ sessionId: null, sessionTitle: null, todoId: null, project: null });
    expect(theirs.body.history[0]).toMatchObject({ sessionId: null, todoId: null });
    const conflict = await world.asOwner(w.h, second, "PATCH", url, { text: "late", version: 9 });
    expect(conflict.status).toBe(409);
    for (const reply of [theirs, conflict]) {
      expect(reply.text).not.toContain(from.todo);
      expect(reply.text).not.toContain(from.session.id);
    }
    expect((await w.person("GET", url)).body.entry).toMatchObject({ sessionId: from.session.id, todoId: from.todo });
  });

  it("does not name to a session the session of a scheduler run on somebody's calendar", async () => {
    const run = w.session(null, { title: "Week ahead" });
    const id = await w.write(run.id, "from a run");
    const reader = (await w.working("support-agent", "support")).session;
    const read = async () => (await w.as(reader.id, "GET", `/api/memory/entries/${id}`)).body.entry;
    expect(await read()).toMatchObject({ sessionId: run.id, sessionTitle: "Week ahead" });
    w.h.db.prepare(`INSERT INTO calendar_runs (id, owner, "trigger", status, fingerprint, started_at, session_id)
      VALUES ('run_memory', 'user:somebody', 'manual', 'applied', 'f', '2026-01-01', ?)`).run(run.id);
    try {
      expect(await read()).toMatchObject({ sessionId: null, sessionTitle: null });
    } finally {
      w.h.db.prepare("DELETE FROM calendar_runs WHERE id = 'run_memory'").run();
    }
  });

  it("names a store it was moved out of only to its readers, and one line of the move to whoever reads both", async () => {
    const { id } = await written("support", "moved note");
    const { createMemoryService } = await import("../service.js");
    createMemoryService({ backend: () => null }).move({ stores: ["board:support", "company"], id, version: 1, to: "company", by: { kind: "person", id: "@operator" } });
    const both = (await w.person("GET", `/api/memory/entries/${id}`)).body;
    expect(both.entry.movedFrom).toBe("board:support");
    expect(both.history.filter((line: { action: string }) => line.action === "move")).toEqual([
      expect.objectContaining({ store: "board:support", target: "company", detail: { direction: "out" } }),
    ]);
    const one = (await w.as((await w.working("platform-agent", "platform")).session.id, "GET", `/api/memory/entries/${id}`)).body;
    expect(one.entry.movedFrom).toBeNull();
    expect(one.history).toEqual([expect.objectContaining({ action: "move", store: "company", target: "another store", detail: { direction: "in" } })]);
  });
});

describe("a private board's store", () => {
  it("is closed on every route, by name and by id, once a board in use is made private", async () => {
    const { session, id } = await written("vault", "vault rota");
    const member = w.session("vault-agent");
    const outsider = (await w.working("support-agent", "support")).session;
    await hide("vault");
    const notMine = { error: "That store is not available to you.", code: "store_not_available" };
    const gone = { error: "No such memory entry.", code: "not_found" };
    const none = { error: "Memory is not available to this session yet, because it works with a private board.", code: "private_mark" };

    for (const [who, expected] of [[outsider, gone], [null, gone], [session, none], [member, none]] as const) {
      const call = (method: string, url: string, body?: unknown) => (who ? w.as(who.id, method, url, body) : w.person(method, url, body));
      for (const [method, suffix, body] of [["GET", "", undefined], ["PATCH", "", { text: "x", version: 1 }], ["POST", "/archive", { version: 1 }], ["POST", "/restore", { version: 1 }]] as const) {
        const reply = await call(method, `/api/memory/entries/${id}${suffix}`, body);
        expect(reply.body, `${who?.employee ?? "person"} ${method} ${suffix}`).toEqual(expected);
      }
    }
    for (const store of ["board:vault", "vault"]) {
      expect((await w.person("POST", "/api/memory/entries", { text: "x", store })).body).toEqual(notMine);
      expect((await w.as(outsider.id, "POST", "/api/memory/recall", { query: "vault rota", store })).body.code).toBe("store_not_available");
      expect((await w.as(outsider.id, "POST", "/api/memory/entries", { text: "x", store })).body.code).toBe("store_not_available");
    }
    expect((await w.as(outsider.id, "POST", "/api/memory/recall", { query: "vault rota" })).body.entries).toEqual([]);
    for (const sessionId of [session.id, member.id]) {
      expect((await w.as(sessionId, "POST", "/api/memory/recall", { query: "vault rota" })).body).toEqual(none);
      expect((await w.as(sessionId, "POST", "/api/memory/entries", { text: "x", store: "company" })).body).toEqual(none);
      expect((await w.as(sessionId, "GET", "/api/memory/status")).body).toEqual(none);
      expect((await w.as(sessionId, "GET", "/api/memory/scope")).body).toEqual({
        writeStore: null, rule: "unavailable", because: "this session works with a private board",
        recall: [], mayName: [], private: [], deposit: null, marked: false,
      });
    }
    expect(row(id)).toEqual({ text: "vault rota", version: 1, archived_at: null });
  });

  it("has its members' refusals filed under itself, where nobody is shown them yet", async () => {
    await hide("vault");
    const member = w.session("vault-agent");
    await w.as(member.id, "POST", "/api/memory/entries", { text: "kept out", store: "company" });
    expect(w.refusals()).toEqual([expect.objectContaining({ store: "board:vault", rule: "private_mark" })]);
  });
});

describe("the gates ahead of the routes", () => {
  it("refuse the remote connector as on every route outside its profile", async () => {
    const { REMOTE_MCP_ALLOWED_ROUTES } = await import("../../gateway/remote-mcp/rules.js") as { REMOTE_MCP_ALLOWED_ROUTES?: unknown };
    expect(JSON.stringify(REMOTE_MCP_ALLOWED_ROUTES ?? [])).not.toContain("/api/memory");
    const anchor = w.session(null, { source: "remote-mcp" });
    for (const [method, url, body] of [["GET", "/api/memory/scope"], ["POST", "/api/memory/recall", { query: "x" }]] as const) {
      expect((await w.as(anchor.id, method, url, body)).status).toBe(403);
    }
  });

  it("refuse a held session", async () => {
    const { recordHold } = await import("../../sessions/held/held-sessions.js");
    const session = w.session("support-agent");
    recordHold(w.h.db, session.id, { person: "user:someone", toolset: "held-chat", tools: [] });
    for (const [method, url, body] of [["GET", "/api/memory/scope"], ["POST", "/api/memory/recall", { query: "x" }], ["POST", "/api/memory/entries", { text: "x" }]] as const) {
      expect((await w.as(session.id, method, url, body)).status).toBeGreaterThanOrEqual(403);
    }
    expect(w.h.db.prepare("SELECT COUNT(*) FROM memory_entries").pluck().get()).toBe(0);
  });
});
