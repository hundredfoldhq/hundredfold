/** `company:changed` for memory: to whoever may read the store as it goes out, with no text. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Member } from "../../accounts/__tests__/board-harness.js";
import type { MemoryWorld } from "./api-world.js";
import { pageWorld, type PageWorld } from "./page-world.js";

let w: MemoryWorld;
let p: PageWorld;
/** A viewer on support, and nothing else. */
let pat: Member;
let heard: any[];
let paired: string;

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  p = pageWorld(w);
  pat = await w.h.join("pat@example.test", "viewer", "support", "Pat");
  const { setMemoryEmitter } = await import("../live.js");
  setMemoryEmitter((change) => w.h.context.emit("company:changed", change));
  w.h.rt.memberSockets.add({ readyState: 1, send: (data) => heard.push(JSON.parse(data)), close: () => {} }, pat.sessionId);
  paired = await (await import("../../accounts/__tests__/operator-world.js")).pairBrowser(w.h);
}, 60_000);
afterAll(async () => {
  (await import("../live.js")).setMemoryEmitter(null);
  await w?.h.close();
});
beforeEach(() => {
  w.reset();
  heard = [];
  w.h.broadcasts.length = 0;
});

const changes = () => w.h.broadcasts.filter((frame) => frame.payload.entity === "memory").map((frame) => frame.payload);
const url = (id: string, suffix = "") => `/api/memory/entries/${id}${suffix}`;

/** Who of the operator's sockets is sent a change to this store. */
async function hears(headers: Record<string, string>, store: string): Promise<boolean> {
  const { memoryMessages } = await import("../live.js");
  const message = memoryMessages(() => w.h.db, w.h.home, "company:changed", { entity: "memory", action: "updated", id: "mem_1", store });
  return message!(headers) !== null;
}

describe("live updates", () => {
  it("announces each change to an entry, naming it and its store and nothing of it", async () => {
    const id = await p.add("board:support", "a very private sentence");
    await w.person("PATCH", url(id), { text: "another sentence", version: 1 });
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    await w.person("PUT", url(id, "/pin"), { pinned: true });
    await w.person("PUT", url(id, "/pin"), { pinned: false });
    await w.person("POST", url(id, "/archive"), { version: 2 });
    await w.person("POST", url(id, "/restore"), { version: 3 });
    await w.person("POST", url(id, "/archive"), { version: 4 });
    await w.person("DELETE", url(id), { version: 5, confirm: true });
    const expected = ["created", "updated", "pinned", "unpinned", "archived", "restored", "archived", "deleted"];
    expect(changes()).toEqual(expected.map((action) => ({ entity: "memory", action, id, store: "board:support" })));
    expect(heard.map((frame) => frame.payload)).toEqual(changes());
    expect(Object.keys(heard[0]).sort()).toEqual(["event", "payload", "ts"]);
    expect(JSON.stringify(heard)).not.toContain("sentence");
  });

  it("sends each side of a move its own half", async () => {
    const id = await p.add("board:support");
    w.h.broadcasts.length = 0;
    heard = [];
    await w.person("POST", url(id, "/move"), { store: "platform", version: 1 });
    expect(changes()).toEqual(["board:support", "board:platform"].map((store) => ({ entity: "memory", action: "moved", id, store })));
    expect(heard.map((frame) => frame.payload)).toEqual([{ entity: "memory", action: "moved", id, store: "board:support" }]);
    expect(JSON.stringify(heard)).not.toContain("platform");
  });

  it("says nothing of a store the listener may not read, or of a change that was refused", async () => {
    await p.add("board:platform");
    await p.add("company");
    expect(heard).toEqual([]);
    const id = await p.add("board:support");
    heard = [];
    await w.h.as(pat, "PATCH", `/api/member/memory/entries/${id}`, { text: "no", version: 1 });
    await w.person("PATCH", url(id), { text: "stale", version: 9 });
    expect(heard).toEqual([]);
  });

  it("reaches operator sockets by the sign-in behind each, as it stands", async () => {
    const browser = { cookie: w.op.cookie };
    expect(await Promise.all([hears(browser, "company"), hears(browser, "board:support"), hears({ cookie: paired }, "company")])).toEqual([true, true, true]);
    const { GATEWAY_TOKEN } = await import("../../accounts/__tests__/accounts-harness.js");
    expect(await hears({ authorization: `Bearer ${GATEWAY_TOKEN}` }, "company")).toBe(false);
    expect(await hears({ cookie: pat.cookie }, "board:support")).toBe(false);
    expect(await hears({}, "company")).toBe(false);
    const { makePrivate } = await import("../../calendar/__tests__/private-boards-fixture.js");
    makePrivate(w.h.db, "support", { personalOwner: "user:somebody" });
    expect(await hears(browser, "board:support")).toBe(false);
  });

  it("goes quiet for whoever is no member of a board that turns private", async () => {
    const id = await p.add("board:support");
    const { makePrivate } = await import("../../calendar/__tests__/private-boards-fixture.js");
    makePrivate(w.h.db, "support", { personalOwner: "user:somebody" });
    heard = [];
    const { announce } = await import("../live.js");
    announce("updated", id, "board:support");
    expect(heard).toEqual([]);
  });

  it("announces an adopted bank as one frame for its store, and a dry run not at all", async () => {
    const entries = ["one", "two", "three"].map((word) => ({ id: `bank-${word}`, text: `${word} from a bank` }));
    const adopt = (dryRun: boolean) => w.person("POST", "/api/memory/adopt", { store: "support", namespace: "a-bank", entries, dryRun });
    expect((await adopt(true)).body).toMatchObject({ adopted: 3 });
    expect(changes()).toEqual([]);
    expect((await adopt(false)).body).toMatchObject({ adopted: 3 });
    expect((await adopt(false)).body).toMatchObject({ adopted: 0, skipped: 3 });
    expect(changes()).toEqual([{ entity: "memory", action: "created", id: null, store: "board:support" }]);
  });

  it("announces what the daily sweep archives as one frame for each store, naming no entry", async () => {
    for (const store of ["board:support", "board:support", "board:support", "company"]) {
      p.set(await p.add(store), { strength_at: "2020-01-01T00:00:00.000Z" });
    }
    heard = [];
    w.h.broadcasts.length = 0;
    const { sweepFaded } = await import("../sweep.js");
    expect(sweepFaded(w.h.db, new Date())).toBe(4);
    const frames = (changes() as { store: string }[]).sort((a, b) => a.store.localeCompare(b.store));
    expect(frames).toEqual([
      { entity: "memory", action: "archived", id: null, store: "board:support" },
      { entity: "memory", action: "archived", id: null, store: "company" },
    ]);
    // A viewer on one board hears of that board's store alone.
    expect(heard.map((frame) => frame.payload)).toEqual([frames[0]]);
  });
});
