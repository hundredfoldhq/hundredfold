import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Member } from "../../accounts/__tests__/board-harness.js";
import type { MemoryWorld } from "./api-world.js";
import { asMember, filtersShowNoMore, pageWorld, type Ask, type Listed, type PageWorld } from "./page-world.js";

let w: MemoryWorld;
let p: PageWorld;
/** A viewer on support and a collaborator on platform, and nothing else. */
let pat: Member;
let ask: Ask;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = pageWorld(w);
  pat = await w.h.join("pat@example.test", "viewer", "support", "Pat");
  await w.h.join("pat@example.test", "collaborator", "platform");
  ask = asMember(w, pat);
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const hide = async (department: string) => (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, department, { personalOwner: "user:somebody" });
const ids = (entries: Listed[]) => entries.map((entry) => entry.id).sort();
const moveTodo = (todo: string, department: string) => w.h.db.prepare("UPDATE work_items SET department = ? WHERE id = ?").run(department, todo);
const EVERY_SECRET = /company|walled|vault/i;

describe("a board member's stores", () => {
  it("are their boards' alone: listed, counted and searched", async () => {
    const mine = [await p.add("board:support", "support heron"), await p.add("board:platform", "platform heron")];
    await p.add("company", "company heron");
    await p.add("board:walled", "walled heron");
    await p.add("board:vault", "vault heron");
    const { body } = await ask("GET", "/api/memory/stores");
    expect(body.stores).toEqual([
      { id: "board:platform", name: "Platform", kind: "board", private: false, entries: 1, archived: 0, role: "collaborator", closed: false },
      { id: "board:support", name: "Support", kind: "board", private: false, entries: 1, archived: 0, role: "viewer", closed: false },
    ]);
    const { entries, total } = await p.all(ask, "limit=1");
    expect([ids(entries), total]).toEqual([[...mine].sort(), 2]);
    const found = (await ask("GET", "/api/memory/entries?q=heron")).body;
    expect([ids(found.entries), found.total]).toEqual([[...mine].sort(), 2]);
    for (const store of ["company", "walled", "board:vault", "board:no-such", "personal"]) {
      for (const url of [`/api/memory/entries?store=${store}`, `/api/memory/activity?store=${store}`]) {
        const reply = await ask("GET", url);
        expect([url, reply.status, reply.body]).toEqual([url, 403, { error: "That store is not available to you.", code: "store_not_available" }]);
      }
    }
    const activity = (await ask("GET", "/api/memory/activity")).body;
    expect(JSON.stringify(activity.activity.filter((line: { action: string }) => line.action !== "refused"))).not.toMatch(EVERY_SECRET);
  });

  it("reach an entry elsewhere by no route", async () => {
    const elsewhere = await p.add("company", "company only");
    for (const [method, path, body] of [
      ["GET", "", undefined], ["PATCH", "", { text: "x", version: 1 }], ["DELETE", "", { version: 1, confirm: true }], ["POST", "/archive", { version: 1 }],
      ["POST", "/restore", { version: 1 }], ["PUT", "/pin", { pinned: true }], ["POST", "/move", { store: "platform", version: 1 }],
    ] as const) {
      const reply = await ask(method, `/api/memory/entries/${elsewhere}${path}`, body);
      expect([method, path, reply.status, reply.body]).toEqual([method, path, 404, { error: "No such memory entry.", code: "not_found" }]);
    }
  });

  it("have no scope, recall or status of their own", async () => {
    for (const [method, url] of [["GET", "scope"], ["POST", "recall"], ["GET", "status"]] as const) {
      expect((await w.h.as(pat, method, `/api/member/memory/${url}`, method === "POST" ? { query: "x" } : undefined)).status).toBe(404);
    }
    expect((await w.h.as(pat, "GET", "/api/memory/entries")).status).toBe(403);
  });
});

describe("what a board member's pages are told of memory", () => {
  const asked = async () => [
    (await w.h.as(pat, "GET", "/api/features")).body.memoryEnabled,
    (await ask("GET", "/api/memory/stores")).status,
  ];

  it("is on exactly while their memory routes answer", async () => {
    const config = w.h.context.config;
    const { memory, gateway } = config;
    try {
      expect(await asked()).toEqual([true, 200]);
      config.memory = { ...memory, enabled: false };
      expect(await asked()).toEqual([false, 404]);
      // Asked for and unable to run: memory needs sign-in.
      config.memory = memory;
      config.gateway = { ...gateway, host: "127.0.0.1", authDisabled: true, insecureAllowUnauthenticatedNetwork: true };
      expect((await asked())[0]).toBe(false);
    } finally {
      config.memory = memory;
      config.gateway = gateway;
    }
  });

  it("offers the Memory page to the operator's search, and to no member or session", async () => {
    const url = "/api/search/global?q=memory&scope=page";
    const pages = (body: { results: Array<{ id: string }> }) => body.results.map((result) => result.id);
    expect(pages((await w.person("GET", url)).body)).toContain("page-memory");
    expect(pages((await w.as(w.session("support-agent").id, "GET", url)).body)).not.toContain("page-memory");
    expect((await w.h.as(pat, "GET", url)).status).toBe(403);
  });
});

describe("a board member's role", () => {
  it("lets a viewer read and change nothing", async () => {
    const id = await p.add("board:support", "read me");
    const read = await ask("GET", `/api/memory/entries/${id}`);
    expect([read.status, read.body.entry.text, read.body.can])
      .toEqual([200, "read me", { edit: false, move: false, archive: false, restore: false, pin: false, delete: false }]);
    for (const [method, path, body] of [
      ["PATCH", "", { text: "x", version: 1 }], ["POST", "/archive", { version: 1 }], ["PUT", "/pin", { pinned: true }],
      ["POST", "/move", { store: "platform", version: 1 }], ["DELETE", "", { version: 1, confirm: true }],
    ] as const) {
      const reply = await ask(method, `/api/memory/entries/${id}${path}`, body);
      expect([method, path, reply.status, reply.body.code]).toEqual([method, path, 403, "not_allowed"]);
    }
    expect((await ask("POST", "/api/memory/entries", { store: "support", text: "no" })).body.code).toBe("store_not_available");
    expect((await ask("GET", `/api/memory/entries/${id}`)).body.entry).toMatchObject({ text: "read me", version: 1, pinned: false });
  });

  it("lets a collaborator add, edit, archive, restore and pin, and delete nothing for good", async () => {
    const added = await ask("POST", "/api/memory/entries", { store: "platform", text: "from a member" });
    expect(added.status).toBe(201);
    const id = added.body.id as string;
    const url = `/api/memory/entries/${id}`;
    expect((await ask("PATCH", url, { text: "edited", version: 1 })).body.entry).toMatchObject({ text: "edited", version: 2 });
    expect((await ask("PUT", `${url}/pin`, { pinned: true })).body.entry).toMatchObject({ pinned: true });
    expect((await ask("POST", `${url}/archive`, { version: 2 })).body.entry).toMatchObject({ pinned: false, archivedReason: "person" });
    expect((await ask("GET", url)).body.can).toEqual({ edit: true, move: true, archive: false, restore: true, pin: false, delete: false });
    expect((await ask("DELETE", url, { version: 3, confirm: true })).body.code).toBe("not_allowed");
    expect((await ask("POST", `${url}/restore`, { version: 3 })).body.entry).toMatchObject({ archivedAt: null, writer: { kind: "person", id: `user:${pat.userId}`, name: "Pat" } });
  });

  it("moves only where it may change both stores, and names where an entry has been only to its readers", async () => {
    const id = await p.add("board:platform", "moves");
    for (const store of ["support", "company", "walled", "board:vault"]) {
      const reply = await ask("POST", `/api/memory/entries/${id}/move`, { store, version: 1 });
      expect([store, reply.status, reply.body.code]).toEqual([store, 403, "store_not_available"]);
    }
    // Moved by the operator from a store the member cannot read into one they can, and from one they can to one they cannot.
    const arrived = await p.add("company", "arrived");
    await w.person("POST", `/api/memory/entries/${arrived}/move`, { store: "support", version: 1 });
    const left = await p.add("board:support", "left");
    await w.person("POST", `/api/memory/entries/${left}/move`, { store: "company", version: 1 });
    const read = await ask("GET", `/api/memory/entries/${arrived}`);
    expect([read.body.entry.movedFrom, read.body.history.map((line: { action: string; target: string | null }) => [line.action, line.target])])
      .toEqual([null, [["move", "another store"]]]);
    expect((await ask("GET", `/api/memory/entries/${left}`)).status).toBe(404);
    const { activity } = (await ask("GET", "/api/memory/activity?action=move")).body;
    expect(activity.map((line: { store: string; target: string }) => [line.store, line.target]))
      .toEqual([["board:support", "another store"], ["board:support", "another store"]]);
  });
});

describe("what a board member is shown of where an entry came from", () => {
  it("is what their own routes would show them, filters and totals included", async () => {
    const held = await w.working("support-agent", "support");
    const movedToOpen = await w.working("support-agent", "support");
    const movedToClosed = await w.working("support-agent", "support");
    const shown = await w.write(held.session.id, "from a held board");
    const open = await w.write(movedToOpen.session.id, "its Todo moved to an open board the member is not on");
    const closed = await w.write(movedToClosed.session.id, "its Todo moved to a private board");
    const website = await p.project("support", "website", held.todo);
    moveTodo(movedToOpen.todo, "walled");
    moveTodo(movedToClosed.todo, "vault");
    const elsewhere = await p.project("walled", "elsewhere", movedToOpen.todo);
    const secret = await p.project("vault", "secret", movedToClosed.todo);
    await hide("vault");

    const every = await filtersShowNoMore(p, ask, {
      todos: [held.todo, movedToOpen.todo, movedToClosed.todo],
      sessions: [held.session.id, movedToOpen.session.id, movedToClosed.session.id],
      projects: [website, elsewhere, secret],
    });
    expect(ids(every)).toEqual([shown, open, closed].sort());
    // Company sessions are not a member's to read, whatever board they worked on.
    expect(every.every((entry) => entry.sessionId === null && entry.sessionTitle === null)).toBe(true);
    expect(every.find((entry) => entry.id === shown)).toMatchObject({ todoId: held.todo, project: { ref: website.ref, name: "WEBSITE" } });
    for (const id of [open, closed]) expect(every.find((entry) => entry.id === id)).toMatchObject({ todoId: null, project: null });
    for (const query of [`todo=${movedToOpen.todo}`, `project=${elsewhere.ref}`, `project=${elsewhere.id}`, "project=walled:-", `session=${held.session.id}`]) {
      const { body } = await ask("GET", `/api/memory/entries?${query}`);
      expect([query, body.total, body.entries]).toEqual([query, 0, []]);
    }
    // The operator, for contrast, is shown them: the Todo's board is open.
    expect((await w.person("GET", `/api/memory/entries?todo=${movedToOpen.todo}`)).body.total).toBe(1);
    const history = (await ask("GET", `/api/memory/entries/${open}`)).body;
    expect(JSON.stringify(history)).not.toContain(movedToOpen.todo);
    expect(JSON.stringify((await ask("GET", "/api/memory/activity")).body)).not.toContain(movedToOpen.todo);
  });

  it("loses a store at once when their grant goes, or the board turns private", async () => {
    await p.add("board:platform", "platform");
    const id = await p.add("board:support", "support");
    await hide("platform");
    const { entries, total } = await p.all(ask);
    expect([ids(entries), total]).toEqual([[id], 1]);
  });
});
