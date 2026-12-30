/**
 * The background checks: which entries of a shared store are flagged as personal, which deposits are found to repeat an
 * older entry, and that neither says anything to anyone but the store's readers. All names are invented.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryChange } from "../live.js";
import type { MemoryWorld } from "./api-world.js";
import type { PrivateWorld } from "./private-world.js";
import type { InMemoryBackend } from "../test-support/in-memory-backend.js";

let w: MemoryWorld;
let p: PrivateWorld;
let checks: typeof import("../checks.js");
let service: import("../service.js").MemoryService;
let backend: InMemoryBackend;
let frames: MemoryChange[];

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = await (await import("./private-world.js")).privateWorld(w);
  checks = await import("../checks.js");
  service = (await import("../runtime.js")).memoryService();
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(async () => {
  w.reset();
  w.h.db.exec("DELETE FROM memory_suggestions; DELETE FROM memory_checks");
  backend = new (await import("../test-support/in-memory-backend.js")).InMemoryBackend();
  frames = [];
  (await import("../live.js")).setMemoryEmitter((change) => frames.push(change));
});

const PERSON = { kind: "person" as const, id: "@operator" };
const suggestions = () => w.h.db.prepare("SELECT entry_id, kind, target, source, note, state FROM memory_suggestions ORDER BY rowid").all() as
  Array<{ entry_id: string; kind: string; target: string | null; source: string; note: string; state: string }>;

/** An entry put in the index too, each written after the one before. */
async function put(store: string, text: string, deposit = false): Promise<string> {
  const { id } = service.write({ stores: [store], store, text, by: PERSON, deposit });
  const made = w.h.db.prepare("SELECT count(*) FROM memory_entries").pluck().get() as number;
  w.h.db.prepare("UPDATE memory_entries SET created_at = ? WHERE id = ?").run(new Date(Date.UTC(2020, 0, 1, 0, made)).toISOString(), id);
  const { namespaceOf } = await import("../stores.js");
  const ref = await backend.put(namespaceOf(w.h.db, store)!, id, text);
  w.h.db.prepare("UPDATE memory_entries SET index_ref = ?, index_state = 'indexed' WHERE id = ?").run(ref, id);
  backend.calls.length = 0;
  return id;
}

const due = (id: string) => w.h.db.prepare("SELECT duplicate_due FROM memory_checks WHERE entry_id = ?").pluck().get(id);
let clock = Date.parse("2027-02-01T00:00:00.000Z");
const now = () => new Date(clock);
/** Past the longest a deposit that could not be compared is made to wait. */
const later = () => { clock += 6 * 60_000; };
const compare = (using: InMemoryBackend | null = backend) => checks.checkDuplicates({ db: w.h.db, backend: using, now });

describe("the personal-looking check", () => {
  it("flags what looks personal in a shared store once, and calls nothing", async () => {
    const flagged = await put("company", "my daughter's school is closed on Friday");
    await put("company", "the release goes out on Friday");
    expect(checks.checkPersonal(w.h.db, now())).toBe(2);
    expect(suggestions()).toEqual([
      { entry_id: flagged, kind: "personal", target: null, source: "check", note: "Looks personal: it speaks of the writer's family.", state: "open" },
    ]);
    expect(checks.checkPersonal(w.h.db, now())).toBe(0);
    expect([backend.calls, w.h.db.prepare("SELECT count(*) FROM memory_activity WHERE action = 'refused'").pluck().get()]).toEqual([[], 0]);
  });

  it("leaves private stores alone", async () => {
    await put("board:vault", "my daughter's school is closed on Friday");
    p.hide("vault");
    checks.checkPersonal(w.h.db, now());
    expect(suggestions()).toEqual([]);
  });

  it("flags what was saved while its store was private, once it is shared", async () => {
    await put("board:vault", "my daughter's school is closed on Friday");
    p.hide("vault");
    const open = await put("company", "my salary is paid on the 25th");
    // A private entry is not read, and takes no place in the batch.
    expect(checks.checkPersonal(w.h.db, now(), 1)).toBe(1);
    expect(suggestions().map((found) => found.entry_id)).toEqual([open]);
    w.h.db.exec("DELETE FROM board_privacy; DELETE FROM board_employee_grants");
    expect(checks.checkPersonal(w.h.db, now())).toBe(1);
    expect(suggestions()).toHaveLength(2);
  });

  it("does not flag again what somebody has filed elsewhere", async () => {
    await put("company", "my doctor is on Tuesdays");
    checks.checkPersonal(w.h.db, now());
    const id = w.h.db.prepare("SELECT id FROM memory_suggestions").pluck().get() as string;
    const reply = await w.person("POST", "/api/memory/review/decide", { decisions: [{ id, decision: "change", target: "support" }] });
    expect(reply.body.results).toEqual([{ id, ok: true }]);
    expect(checks.checkPersonal(w.h.db, now())).toBe(1);
    expect(suggestions().map((found) => found.state)).toEqual(["changed"]);
  });

  it("finds nothing to read once everything has been looked at, by its own indexes", async () => {
    await put("company", "the heron rota changes on Monday", true);
    const prepare = vi.spyOn(w.h.db, "prepare");
    checks.checkPersonal(w.h.db, now());
    await compare();
    const reads = prepare.mock.calls.map(([sql]) => sql as string).filter((sql) => /^\s*SELECT[^]*memory_checks/.test(sql));
    prepare.mockRestore();
    const plans = reads.map((sql) => (w.h.db.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...(sql.includes("@now") ? [{ now: 1, farthest: 2, limit: 20 }] : ["company", 20])) as Array<{ detail: string }>).map((step) => step.detail).join("; "));
    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatch(/idx_memory_checks_personal/);
    expect(plans[1]).toMatch(/idx_memory_checks_duplicate/);
    expect(plans.join()).not.toMatch(/TEMP B-TREE/);
  });

  it("looks again at what has changed, and does not raise a rejected flag until the text does", async () => {
    const id = await put("company", "my salary is paid on the 25th");
    checks.checkPersonal(w.h.db, now());
    w.h.db.prepare("UPDATE memory_suggestions SET state = 'rejected'").run();
    // Moved and back: the same words, so no second flag.
    service.move({ stores: ["company", "board:support"], id, version: 1, to: "board:support", by: PERSON });
    checks.checkPersonal(w.h.db, now());
    expect(suggestions()).toHaveLength(1);
    service.edit({ stores: ["board:support"], id, version: 2, text: "my salary is paid on the 26th", by: PERSON });
    checks.checkPersonal(w.h.db, now());
    expect(suggestions().map((found) => found.state)).toEqual(["rejected", "open"]);
  });
});

describe("the duplicate-deposit check", () => {
  it("names the older entry a deposit repeats, exactly or nearly", async () => {
    const older = await put("company", "The heron rota changes on Monday.");
    const exact = await put("company", "the heron rota changes on monday", true);
    const long = await put("company", "deploys pause over the winter break and resume in January again and again");
    const near = await put("company", "over the winter break deploys pause and resume in January", true);
    const fresh = await put("company", "kitchen order goes in on Thursday", true);
    expect(await compare()).toBe(3);
    expect(suggestions().map((found) => [found.entry_id, found.target])).toEqual([[exact, older], [near, long]]);
    expect(suggestions().every((found) => found.kind === "duplicate" && found.source === "check")).toBe(true);
    expect(fresh).not.toBe(older);
    expect(await compare()).toBe(0);
  });

  it("measures nearness against the deposit's own score, whatever scale the backend answers on", async () => {
    const older = await put("company", "spare badges are kept at the front desk");
    const near = await put("company", "spare badges are kept at the desk", true);
    await put("company", "badges are printed on the second floor on request", true);
    const search = backend.search.bind(backend);
    backend.search = async (...args) => (await search(...args)).map((hit) => ({ ...hit, score: hit.score / 2 }));
    expect(await compare()).toBe(2);
    expect(suggestions().map((found) => [found.entry_id, found.target])).toEqual([[near, older]]);
  });

  it("waits for a deposit to be indexed before it compares more than the words", async () => {
    await put("company", "spare badges are kept at the front desk");
    const near = await put("company", "spare badges are kept at the desk", true);
    w.h.db.prepare("UPDATE memory_entries SET index_ref = NULL, index_state = 'pending' WHERE id = ?").run(near);
    expect([await compare(), backend.calls, suggestions()]).toEqual([0, [], []]);
  });

  it("never names another store's entry, a newer one, an archived one or an entry nobody deposited", async () => {
    await put("board:support", "the same words here");
    const first = await put("company", "the same words here", true);
    await put("company", "the same words here");
    const gone = await put("company", "archived words here");
    service.archive({ stores: ["company"], id: gone, version: 1, by: PERSON });
    await put("company", "archived words here", true);
    await compare();
    expect([suggestions(), first]).toEqual([[], first]);
  });

  it("finds exact copies while the backend is down, and compares the rest when it is back", async () => {
    await put("company", "the gate code is on the noticeboard");
    await put("company", "the gate code is on the noticeboard", true);
    const waiting = await put("company", "spare badges are at reception", true);
    expect(await compare(null)).toBe(1);
    expect(due(waiting)).toBe(1);
    backend.state = "down";
    later();
    expect(await compare()).toBe(0);
    backend.state = "ok";
    later();
    expect(await compare()).toBe(1);
  });

  it("is not held up by deposits that are waiting to be indexed", async () => {
    for (const text of ["alpha is first", "bravo is second"]) {
      const id = await put("company", text, true);
      w.h.db.prepare("UPDATE memory_entries SET index_ref = NULL, index_state = 'pending' WHERE id = ?").run(id);
    }
    await put("company", "the gate code is on the noticeboard");
    await put("company", "the gate code is on the noticeboard", true);
    const two = () => checks.checkDuplicates({ db: w.h.db, backend, now }, 2);
    expect([await two(), await two()]).toEqual([0, 1]);
    expect(suggestions()).toHaveLength(1);
  });

  it.each([
    // What the backend refuses is its own text's fault; after any other failure the rest are compared by their words.
    ["refused" as const, 2],
    ["unreachable" as const, 1],
  ])("goes on to the other deposits after a search that answers %s", async (kind, found) => {
    const { MemoryBackendError } = await import("../backend/types.js");
    await put("company", "spare badges are kept at the front desk");
    const bad = await put("company", "this one is never answered", true);
    await put("company", "spare badges are kept at the desk", true);
    await put("company", "the gate code is on the noticeboard");
    await put("company", "the gate code is on the noticeboard", true);
    const search = backend.search.bind(backend);
    backend.search = async (namespace, query, limit) => {
      if (query === "this one is never answered") throw new MemoryBackendError(kind, "no");
      return search(namespace, query, limit);
    };
    expect(await compare()).toBe(found);
    expect(due(bad)).toBe(1);
  });

  it("asks ever less often about a deposit that cannot be compared, and says why once", async () => {
    const { MemoryBackendError } = await import("../backend/types.js");
    const { logger } = await import("../../shared/logger.js");
    const refused = await put("company", "this one is never answered", true);
    let searches = 0;
    backend.search = async () => { searches += 1; throw new MemoryBackendError("refused", "no"); };
    const warn = vi.spyOn(logger, "warn");
    const checker = new checks.Checker({ backend: () => backend, now });
    // Ten minutes, a pass every ten seconds: 2 s, 4 s and so on up to five minutes apart makes nine tries, not sixty.
    for (let pass = 0; pass < 60; pass += 1) {
      checker.pump();
      await checker.settle();
      clock += 10_000;
    }
    const warned = warn.mock.calls.length;
    warn.mockRestore();
    expect([warned, due(refused)]).toEqual([1, 1]);
    expect(searches).toBe(9);
  });

  it("leaves a deposit due when the backend does not answer with its own copy", async () => {
    await put("company", "spare badges are kept at the front desk");
    const near = await put("company", "spare badges are kept at the desk", true);
    const search = backend.search.bind(backend);
    backend.search = async () => [];
    expect([await compare(), due(near)]).toEqual([0, 1]);
    backend.search = search;
    later();
    expect([await compare(), due(near), suggestions().length]).toEqual([1, 0, 1]);
  });

  it("compares a deposit again when an older entry was not indexed yet", async () => {
    const older = await put("company", "spare badges are kept at the front desk");
    const ref = w.h.db.prepare("SELECT index_ref FROM memory_entries WHERE id = ?").pluck().get(older);
    w.h.db.prepare("UPDATE memory_entries SET index_ref = NULL, index_state = 'pending' WHERE id = ?").run(older);
    const near = await put("company", "spare badges are kept at the desk", true);
    expect([await compare(), due(near), suggestions()]).toEqual([0, 1, []]);
    w.h.db.prepare("UPDATE memory_entries SET index_ref = ?, index_state = 'indexed' WHERE id = ?").run(ref, older);
    later();
    expect([await compare(), suggestions().map((found) => found.target)]).toEqual([1, [older]]);
  });

  it("finds a pair again after the older entry's kind changes, or it is archived and restored", async () => {
    const older = await put("company", "the gate code is on the noticeboard");
    await put("company", "the gate code is on the noticeboard", true);
    await compare();
    service.edit({ stores: ["company"], id: older, version: 1, kind: "log", by: PERSON });
    await compare();
    expect(suggestions().map((found) => found.state)).toEqual(["stale", "open"]);
    service.archive({ stores: ["company"], id: older, version: 2, by: PERSON });
    await compare();
    service.restore({ stores: ["company"], id: older, version: 3, by: PERSON });
    await compare();
    expect(suggestions().map((found) => found.state)).toEqual(["stale", "stale", "open"]);
  });

  it("does not raise an accepted pair again when the newer entry is restored", async () => {
    await put("company", "the gate code is on the noticeboard");
    const newer = await put("company", "the gate code is on the noticeboard", true);
    await compare();
    const id = w.h.db.prepare("SELECT id FROM memory_suggestions").pluck().get() as string;
    await w.person("POST", "/api/memory/review/decide", { decisions: [{ id, decision: "accept" }] });
    const version = w.h.db.prepare("SELECT version FROM memory_entries WHERE id = ?").pluck().get(newer) as number;
    service.restore({ stores: ["company"], id: newer, version, by: PERSON });
    expect([await compare(), suggestions().map((found) => found.state)]).toEqual([1, ["accepted"]]);
  });

  it("tells a private store's duplicate to its readers only, and sends its text to the backend alone", async () => {
    await put("board:vault", "vault heron code is 4411");
    await put("board:vault", "code 4411 vault heron", true);
    p.hide("vault");
    const outsider = await w.h.join("outsider@example.test", "owner", "support", "Outsider");
    backend.calls.length = 0;
    await compare();
    expect(backend.calls.map((call) => call.method)).toEqual(["search"]);
    expect(suggestions()).toHaveLength(1);
    expect((await w.h.as(outsider, "GET", "/api/member/memory/review")).body).toMatchObject({ suggestions: [], counts: { duplicate: 0 } });
    expect((await w.person("GET", "/api/memory/review")).body.counts).toMatchObject({ duplicate: 1 });
  });
});

describe("a depositor", () => {
  it("is answered alike whether the store held the fact or not, and no line or frame says it did", async () => {
    await put("board:vault", "the vault fire drill is in May");
    p.hide("vault");
    const depositor = w.session("support-agent");
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    recordRequester(w.h.db, depositor.id, { person: "@operator", source: "started", scopeBoard: null });
    const deposit = (text: string) => w.as(depositor.id, "POST", "/api/memory/entries", { text, store: "vault" });
    const repeat = await deposit("the vault fire drill is in May");
    const novel = await deposit("the vault lift is serviced in June");
    expect(Object.keys(repeat.body).sort()).toEqual(["id", "stored"]);
    expect([repeat.status, Object.keys(novel.body).sort()]).toEqual([201, ["id", "stored"]]);
    const said = () => [frames.length, w.h.db.prepare("SELECT count(*) FROM memory_activity").pluck().get()];
    // Nothing is compared while the request is answered.
    expect(suggestions()).toEqual([]);
    const before = said();
    await compare();
    expect([suggestions().length, said()]).toEqual([1, before]);
  });
});

describe("the runtime", () => {
  it("runs both checks in the background while memory is on, and neither while it is off", async () => {
    const { startMemoryRuntime } = await import("../runtime.js");
    await put("company", "my doctor is on Tuesdays");
    await put("company", "the heron rota changes on Monday");
    await put("company", "the heron rota changes on Monday", true);
    const config = w.h.context.getConfig();
    const off = startMemoryRuntime({ getConfig: () => ({ ...config, memory: { ...config.memory!, enabled: false } }), createBackend: () => backend });
    await off.settle();
    await off.stop();
    expect(suggestions()).toEqual([]);
    const runtime = startMemoryRuntime({ getConfig: () => config, createBackend: () => backend });
    await runtime.settle();
    runtime.tick();
    await runtime.settle();
    await runtime.stop();
    expect(suggestions().map((found) => found.kind).sort()).toEqual(["duplicate", "personal"]);
  });
});
