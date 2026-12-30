/**
 * The background checks: which entries of a shared store are flagged as personal, which deposits are found to repeat an
 * older entry, and that neither says anything to anyone but the store's readers. All names are invented.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

const now = () => new Date("2027-02-01T00:00:00.000Z");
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
    expect(w.h.db.prepare("SELECT count(*) FROM memory_checks WHERE entry_id = ? AND duplicate_version IS NOT NULL").pluck().get(waiting)).toBe(0);
    backend.state = "down";
    expect(await compare()).toBe(0);
    backend.state = "ok";
    expect(await compare()).toBe(1);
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
