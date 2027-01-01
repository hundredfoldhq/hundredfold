/**
 * Suggestions and what is decided about them, over HTTP: who is shown one, who may file and decide one, and what a
 * suggestion that no longer stands answers. All names are invented.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Member } from "../../accounts/__tests__/board-harness.js";
import type { MemoryWorld } from "./api-world.js";
import type { PrivateWorld } from "./private-world.js";

let w: MemoryWorld;
let p: PrivateWorld;
let service: import("../service.js").MemoryService;
let cole: Member;
let vera: Member;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = await (await import("./private-world.js")).privateWorld(w);
  service = (await import("../runtime.js")).memoryService();
  cole = await w.h.join("cole@example.test", "collaborator", "support", "Cole");
  await w.h.join("cole@example.test", "collaborator", "platform");
  vera = await w.h.join("vera@example.test", "viewer", "support", "Vera");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => {
  w.reset();
  w.h.db.exec("DELETE FROM memory_suggestions; DELETE FROM memory_checks");
});

const PERSON = { kind: "person" as const, id: "@operator" };
const put = (store: string, text = "the heron rota changes on Monday"): string =>
  service.write({ stores: [store], store, text, by: PERSON }).id;
const row = (id: string) => w.h.db.prepare("SELECT * FROM memory_entries WHERE id = ?").get(id) as Record<string, unknown>;
const stateOf = (id: string) => w.h.db.prepare("SELECT state FROM memory_suggestions WHERE id = ?").pluck().get(id);

const asMember = (member: Member) => (method: string, url: string, body?: unknown) =>
  w.h.as(member, method, url.replace("/api/memory/", "/api/member/memory/"), body);

async function suggest(entryId: string, target: string, ask = w.person, note?: string): Promise<string> {
  const reply = await ask("POST", "/api/memory/suggestions", { entryId, target, ...(note === undefined ? {} : { note }) });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.id as string;
}

const listed = async (ask = w.person, query = "") => {
  const reply = await ask("GET", `/api/memory/review${query}`);
  expect(reply.status, reply.text).toBe(200);
  return reply.body as { suggestions: Array<Record<string, any>>; counts: Record<string, number>; nextCursor: string | null };
};

const decide = (decisions: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}, ask = w.person) =>
  ask("POST", "/api/memory/review/decide", { decisions, ...extra });

const results = async (decisions: Array<Record<string, unknown>>, ask = w.person) => {
  const reply = await decide(decisions, {}, ask);
  expect(reply.status, reply.text).toBe(200);
  return reply.body.results as Array<{ id: string; ok: boolean; code?: string }>;
};

describe("the review list", () => {
  it("answers each suggestion with its entry, and counts them by kind", async () => {
    const entry = put("company");
    const id = await suggest(entry, "support", w.person, "it is the support desk's");
    const body = await listed();
    expect(body).toEqual({
      suggestions: [{ id, kind: "move", entry: expect.objectContaining({ id: entry, store: "company" }), target: "board:support", source: "api", note: "it is the support desk's" }],
      counts: { move: 1, personal: 0, duplicate: 0 },
      nextCursor: null,
    });
  });

  it("pages newest first and narrows by kind and store", async () => {
    const ids: string[] = [];
    for (let at = 0; at < 3; at += 1) ids.push(await suggest(put("company", `fact ${at}`), "support"));
    w.h.db.prepare("UPDATE memory_suggestions SET created_at = '2027-01-0' || rowid || 'T00:00:00.000Z'").run();
    const order = (await listed()).suggestions.map((found) => found.id);
    const first = await listed(w.person, "?limit=2");
    const rest = await listed(w.person, `?limit=2&cursor=${first.nextCursor}`);
    expect([...first.suggestions, ...rest.suggestions].map((found) => found.id)).toEqual(order);
    expect([rest.nextCursor, (await listed(w.person, "?kind=personal")).suggestions]).toEqual([null, []]);
    expect((await listed(w.person, "?store=support")).counts.move).toBe(0);
    expect((await w.person("GET", "/api/memory/review?kind=nonsense")).status).toBe(400);
  });

  it("is for people, and lists no one whose target they may not read, in the list or the counts", async () => {
    const entry = put("company");
    put("board:vault");
    // Filed while the target was open; its owner made it private to themselves afterwards.
    await suggest(entry, "vault");
    p.hideFromAll("vault");
    expect(await listed()).toEqual({ suggestions: [], counts: { move: 0, personal: 0, duplicate: 0 }, nextCursor: null });
    const { session } = await w.working("support-agent", "support");
    expect((await w.as(session.id, "GET", "/api/memory/review")).body.code).toBe("not_allowed");
    expect((await w.as(session.id, "POST", "/api/memory/review/decide", { decisions: [{ id: "mss_1", decision: "reject" }] })).body.code).toBe("not_allowed");
  });

  it("is a board member's for their own boards: a viewer reads, and changes nothing", async () => {
    const mine = put("board:support");
    const company = put("company");
    const id = await suggest(mine, "platform", asMember(cole));
    await suggest(company, "support");
    expect((await listed(asMember(vera))).suggestions).toEqual([]);
    await w.h.join("vera@example.test", "viewer", "platform");
    expect((await listed(asMember(vera))).suggestions.map((found) => found.id)).toEqual([id]);
    expect((await listed(asMember(vera))).counts).toEqual({ move: 1, personal: 0, duplicate: 0 });
    expect(await results([{ id, decision: "accept" }], asMember(vera))).toEqual([{ id, ok: false, code: "not_allowed" }]);
    expect((await asMember(vera)("POST", "/api/memory/suggestions", { entryId: mine, target: "platform" })).body.code).toBe("not_allowed");
    // A store a member may not read is refused in the words for one there is none of.
    const company_ = await asMember(cole)("POST", "/api/memory/suggestions", { entryId: mine, target: "company" });
    const none = await asMember(cole)("POST", "/api/memory/suggestions", { entryId: mine, target: "no-such" });
    expect([company_.status, company_.body]).toEqual([403, none.body]);
    expect(await results([{ id, decision: "change", target: "company" }], asMember(cole))).toEqual([{ id, ok: false, code: "store_not_available" }]);
    expect(await results([{ id, decision: "accept" }], asMember(cole))).toEqual([{ id, ok: true }]);
    expect(row(mine).store).toBe("board:platform");
  });
});

describe("filing a suggestion", () => {
  it("keeps one open per entry, kind and target, and does not raise a rejected one again until the text changes", async () => {
    const entry = put("company");
    const id = await suggest(entry, "support", w.person, "first");
    expect(await suggest(entry, "support", w.person, "second")).toBe(id);
    const other = await suggest(entry, "platform");
    expect(other).not.toBe(id);
    expect((await listed()).suggestions.map((found) => found.note)).toContain("first");

    expect(await results([{ id, decision: "reject" }])).toEqual([{ id, ok: true }]);
    expect(await suggest(entry, "support")).toBe(id);
    expect((await listed()).suggestions.map((found) => found.id)).toEqual([other]);
    service.edit({ stores: ["company"], id: entry, version: 1, text: "the rota changes on Tuesday", by: PERSON });
    const again = await suggest(entry, "support");
    expect(again).not.toBe(id);
    expect((await listed()).suggestions.map((found) => found.id)).toEqual([again]);
  });

  it("refuses the entry's own store, an archived entry, a long note and a missing field", async () => {
    const entry = put("company");
    const gone = put("company", "old");
    service.archive({ stores: ["company"], id: gone, version: 1, by: PERSON });
    for (const [body, status] of [
      [{ entryId: entry, target: "company" }, 400], [{ entryId: gone, target: "support" }, 403],
      [{ entryId: entry, target: "support", note: "x".repeat(281) }, 413], [{ target: "support" }, 400], [{ entryId: entry }, 400],
      [{ entryId: "mem_000000000000", target: "support" }, 404],
    ] as const) {
      expect([body, (await w.person("POST", "/api/memory/suggestions", body)).status]).toEqual([body, status]);
    }
  });

  it("answers a session that may only deposit there the same for a personal store whether or not it is there", async () => {
    const dana = await w.h.join("dana@example.test", "collaborator", "support", "Dana");
    const chat = p.actingFor(`user:${dana.userId}`, "support-agent", "support");
    const entry = put("company");
    const ask = async (target: string) => {
      const reply = await w.as(chat, "POST", "/api/memory/suggestions", { entryId: entry, target });
      return [reply.status, reply.body];
    };
    const without = [await ask("personal"), await ask("board:personal")];
    expect(without[0]![0]).toBe(403);
    expect((await w.as(chat, "POST", "/api/memory/entries", { text: "likes tea", store: "personal" })).status).toBe(201);
    const slug = w.h.db.prepare("SELECT department FROM board_privacy WHERE personal_owner = ?").pluck().get(`user:${dana.userId}`) as string;
    expect([await ask("personal"), await ask(`board:${slug}`)]).toEqual(without);
  });

  it("is a session's for what its scope covers, and a marked one's only in its private store", async () => {
    const { session } = await w.working("support-agent", "support");
    const as = (method: string, url: string, body?: unknown) => w.as(session.id, method, url, body);
    const own = put("board:support");
    const elsewhere = put("board:platform");
    await suggest(own, "company", as);
    expect((await as("POST", "/api/memory/suggestions", { entryId: elsewhere, target: "company" })).status).toBe(404);
    put("board:vault");
    p.hideFromAll("vault");
    const hidden = await as("POST", "/api/memory/suggestions", { entryId: own, target: "vault" });
    const none = await as("POST", "/api/memory/suggestions", { entryId: own, target: "no-such" });
    expect([hidden.status, hidden.body]).toEqual([403, none.body]);

    w.h.db.exec("DELETE FROM board_privacy; DELETE FROM board_employee_grants");
    p.hide("vault");
    const member = p.member("vault");
    const company = put("company");
    const refused = await w.as(member, "POST", "/api/memory/suggestions", { entryId: company, target: "support" });
    expect([refused.status, refused.body.code]).toEqual([403, "private_mark"]);
    const secret = put("board:vault", "a vault fact");
    await suggest(secret, "company", (method, url, body) => w.as(member, method, url, body));
    // Listed only to who may read the private store.
    expect((await listed(asMember(cole))).suggestions).toEqual([]);
    expect((await listed()).suggestions.map((found) => found.entry.id)).toContain(secret);
  });
});

describe("deciding", () => {
  it("accepts a move, which makes the entry's other moves stale", async () => {
    const entry = put("company");
    const id = await suggest(entry, "support");
    const other = await suggest(entry, "platform");
    expect(await results([{ id, decision: "accept" }, { id: other, decision: "accept" }])).toEqual([{ id, ok: true }, { id: other, ok: false, code: "stale" }]);
    expect([row(entry).store, row(entry).moved_from, stateOf(id), stateOf(other)]).toEqual(["board:support", "company", "accepted", "stale"]);
    expect(w.h.db.prepare("SELECT decided_by FROM memory_suggestions WHERE id = ?").pluck().get(id)).toBe("@operator");
  });

  it("changes where it goes, or leaves it where it is", async () => {
    const [first, second] = [put("company", "one"), put("company", "two")];
    const changed = await suggest(first, "support");
    const rejected = await suggest(second, "support");
    expect(await results([{ id: changed, decision: "change", target: "platform" }, { id: rejected, decision: "reject" }]))
      .toEqual([{ id: changed, ok: true }, { id: rejected, ok: true }]);
    expect([row(first).store, stateOf(changed), row(second).store, stateOf(rejected)]).toEqual(["board:platform", "changed", "company", "rejected"]);
  });

  it.each([
    ["edited", (id: string) => service.edit({ stores: ["company"], id, version: 1, text: "new words", by: PERSON })],
    ["moved", (id: string) => service.move({ stores: ["company", "board:platform"], id, version: 1, to: "board:platform", by: PERSON })],
    ["archived", (id: string) => service.archive({ stores: ["company"], id, version: 1, by: PERSON })],
  ])("answers stale for an entry %s since, and does nothing", async (_how, change) => {
    const entry = put("company");
    const id = await suggest(entry, "support");
    change(entry);
    const before = row(entry);
    expect(await results([{ id, decision: "accept" }])).toEqual([{ id, ok: false, code: "stale" }]);
    expect([row(entry), (await listed()).suggestions]).toEqual([before, []]);
  });

  it("answers stale alike for one there is none of and one its decider may no longer see", async () => {
    const entry = put("board:vault");
    put("board:support");
    const id = await suggest(entry, "support");
    p.hideFromAll("vault");
    expect(await results([{ id, decision: "accept" }, { id: "mss_000000000000", decision: "accept" }]))
      .toEqual([{ id, ok: false, code: "stale" }, { id: "mss_000000000000", ok: false, code: "stale" }]);
    expect([row(entry).store, stateOf(id)]).toEqual(["board:vault", "open"]);
  });

  it("asks to be confirmed before anything moves out of a private store, and then does nothing else either", async () => {
    const secret = put("board:vault", "a vault fact");
    const open = put("company");
    p.hide("vault");
    const leaving = await suggest(secret, "support");
    const other = await suggest(open, "support");
    const asked = await decide([{ id: other, decision: "reject" }, { id: leaving, decision: "accept" }]);
    expect([asked.status, asked.body.code]).toEqual([409, "confirm_move"]);
    expect(asked.body.readers).toEqual(expect.arrayContaining(["Cole", "Vera", "olive"]));
    expect([row(secret).store, stateOf(leaving), stateOf(other)]).toEqual(["board:vault", "open", "open"]);
    const done = await decide([{ id: other, decision: "reject" }, { id: leaving, decision: "accept" }], { confirm: true });
    expect(done.body.results).toEqual([{ id: other, ok: true }, { id: leaving, ok: true }]);
    expect(row(secret).store).toBe("board:support");
  });

  it("answers stale to every decision on a move whose target its decider may no longer see", async () => {
    const entry = put("company");
    put("board:support");
    const id = await suggest(entry, "support");
    p.hideFromAll("support");
    const asked = [{ id, decision: "accept" }, { id, decision: "reject" }, { id, decision: "change", target: "platform" }];
    expect(await results(asked)).toEqual(Array(3).fill({ id, ok: false, code: "stale" }));
    expect([row(entry).store, stateOf(id)]).toEqual(["company", "open"]);
  });

  it("looks through every batch for a move to confirm before it does any of them", async () => {
    const decisions: Array<{ id: string; decision: string }> = [];
    for (let at = 0; at < 30; at += 1) decisions.push({ id: await suggest(put("company", `fact ${at}`), "support"), decision: "reject" });
    const secret = put("board:vault", "a vault fact");
    p.hide("vault");
    decisions.push({ id: await suggest(secret, "support"), decision: "accept" });
    const asked = await decide(decisions);
    expect([asked.status, asked.body.code]).toEqual([409, "confirm_move"]);
    expect(w.h.db.prepare("SELECT DISTINCT state FROM memory_suggestions").pluck().all()).toEqual(["open"]);
  });

  it("cannot accept a flag that names no store, and takes one with change", async () => {
    const entry = put("company");
    const id = service.suggest({ entry: { id: entry, text: row(entry).text as string }, kind: "personal", target: null, source: "check" });
    expect(await results([{ id, decision: "accept" }])).toEqual([{ id, ok: false, code: "no_target" }]);
    expect(await results([{ id, decision: "change", target: "company" }])).toEqual([{ id, ok: false, code: "bad_request" }]);
    expect(await results([{ id, decision: "change", target: "support" }])).toEqual([{ id, ok: true }]);
    expect(row(entry).store).toBe("board:support");
  });

  it("takes the pin off an entry moved by an accepted suggestion", async () => {
    const entry = put("company");
    service.pin({ stores: ["company"], id: entry, pinned: true, by: PERSON });
    const id = await suggest(entry, "support");
    expect(await results([{ id, decision: "accept" }])).toEqual([{ id, ok: true }]);
    expect(row(entry)).toMatchObject({ store: "board:support", pinned_at: null });
    expect(w.h.db.prepare("SELECT store FROM memory_activity WHERE action = 'unpin'").pluck().all()).toEqual(["company"]);
  });

  it("archives the newer entry of an accepted duplicate, pinned or not, and takes no change", async () => {
    const older = put("company", "same words");
    const newer = put("company", "same words");
    service.pin({ stores: ["company"], id: newer, pinned: true, by: PERSON });
    const id = service.suggest({ entry: { id: newer, text: "same words" }, kind: "duplicate", target: older, source: "check" });
    expect(await results([{ id, decision: "change", target: "support" }])).toEqual([{ id, ok: false, code: "bad_request" }]);
    expect(await results([{ id, decision: "accept" }])).toEqual([{ id, ok: true }]);
    expect([row(newer).archived_reason, row(older).archived_at, stateOf(id)]).toEqual(["person", null, "accepted"]);
  });

  it("refuses a request that is not a list of decisions", async () => {
    for (const body of [{}, { decisions: [] }, { decisions: [{ id: "a", decision: "maybe" }] }, { decisions: [{ decision: "accept" }] },
      { decisions: [{ id: "a", decision: "accept" }], confirm: "yes" }]) {
      expect((await w.person("POST", "/api/memory/review/decide", body)).status).toBe(400);
    }
  });
});

describe("deleting for good", () => {
  it("leaves nothing suggested about the entry, or naming it, and no note that may quote it", async () => {
    const older = put("company", "the quokka password");
    const newer = put("company", "the quokka password");
    const move = await suggest(older, "support", w.person, "the quokka password belongs to support");
    service.suggest({ entry: { id: newer, text: "the quokka password" }, kind: "duplicate", target: older, source: "check" });
    service.archive({ stores: ["company"], id: older, version: 1, by: PERSON });
    service.remove({ stores: ["company"], id: older, version: 2, by: PERSON });
    expect(stateOf(move)).toBeUndefined();
    for (const table of ["memory_suggestions", "memory_checks"]) {
      expect(JSON.stringify(w.h.db.prepare(`SELECT * FROM ${table}`).all())).not.toContain(older);
    }
  });
});

describe("a bank's suggestions", () => {
  const adopt = (entries: unknown[], extra: Record<string, unknown> = {}) =>
    w.person("POST", "/api/memory/adopt", { store: "company", namespace: "a-bank", entries, ...extra });
  const fact = (id: string, suggest?: unknown) => ({ id, text: `fact ${id}`, ...(suggest === undefined ? {} : { suggest }) });

  it("come in with its rows, and again only where nobody has said no", async () => {
    const first = await adopt([fact("a1", { store: "support", note: "the desk's" }), fact("a2")]);
    expect(first.body).toMatchObject({ adopted: 2, rejected: [] });
    expect((await listed()).suggestions).toEqual([expect.objectContaining({ kind: "move", target: "board:support", source: "import", note: "the desk's" })]);
    const [{ id }] = (await listed()).suggestions;
    await results([{ id, decision: "reject" }]);
    // The same file again, now naming a store for a row already there.
    const again = await adopt([fact("a1", { store: "support" }), fact("a2", { store: "platform" })]);
    expect(again.body).toMatchObject({ adopted: 0, skipped: 2 });
    expect((await listed()).suggestions.map((found) => [found.entry.id, found.target])).toEqual([["a2", "board:platform"]]);
  });

  it("rejects a row whose store the operator may not read in the words for one there is none of, dry run included", async () => {
    put("board:vault");
    p.hideFromAll("vault");
    const rows = [fact("b1", { store: "vault" }), fact("b2", { store: "no-such" }), fact("b3", { store: 3 })];
    for (const dryRun of [true, false]) {
      const reply = await adopt(rows, { dryRun });
      expect(reply.body.rejected.map((found: { reason: string }) => found.reason).slice(0, 2)).toEqual(["suggest names an unknown store", "suggest names an unknown store"]);
      expect(reply.body).toMatchObject({ adopted: 0, rejected: [{ line: 1 }, { line: 2 }, { line: 3 }] });
    }
    expect(w.h.db.prepare("SELECT count(*) FROM memory_suggestions").pluck().get()).toBe(0);
  });
});
