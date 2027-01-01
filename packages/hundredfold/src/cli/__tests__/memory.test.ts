/** `memory adopt` and `memory reindex` against a real gateway: the pairing sign-in, the batches and what is printed. */
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MemoryWorld } from "../../memory/__tests__/api-world.js";
import type { MemoryCliDeps } from "../memory.js";

let w: MemoryWorld;
let cli: typeof import("../memory.js");
let auth: typeof import("../../gateway/auth.js");
let printed: string[];
let asked: Array<{ path: string; headers: Headers }>;

beforeAll(async () => {
  const { startMemoryWorld } = await import("../../memory/__tests__/api-world.js");
  w = await startMemoryWorld();
  cli = await import("../memory.js");
  auth = await import("../../gateway/auth.js");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => {
  w.reset();
  printed = [];
  asked = [];
});
afterEach(() => { process.exitCode = undefined; });

const recording: typeof fetch = (url, init) => {
  asked.push({ path: new URL(String(url)).pathname, headers: new Headers(init?.headers) });
  return fetch(url, init);
};

function deps(over: Partial<MemoryCliDeps> = {}): MemoryCliDeps {
  return {
    home: w.h.home, port: Number(new URL(w.h.baseUrl).port), env: {}, fetchImpl: recording,
    log: (line) => printed.push(line), error: (line) => printed.push(line), ...over,
  };
}

const signedIn = () => auth.listAuthSessions(w.h.home).length;
const count = () => w.h.db.prepare("SELECT count(*) FROM memory_entries").pluck().get();

function bank(lines: string[]): string {
  const file = path.join(w.h.home, "bank.jsonl");
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
const line = (id: string, over: Record<string, unknown> = {}) => JSON.stringify({ id, text: `secret words of ${id}`, extra: "not sent", ...over });

describe("memory adopt", () => {
  it("signs in by the pairing challenge, sends batches of 500, and signs out", async () => {
    const before = signedIn();
    const file = bank(Array.from({ length: 1001 }, (_, index) => line(`e-${index}`)));
    await cli.runMemoryAdopt(file, { namespace: "old-bank" }, deps());
    expect(printed).toEqual(["Adopted 1001, skipped 0, rejected 0."]);
    expect(count()).toBe(1001);
    expect(asked.map((request) => request.path)).toEqual([
      "/api/auth/pairing-challenges", "/api/auth/pairing-codes", "/api/auth/pair",
      "/api/memory/adopt", "/api/memory/adopt", "/api/memory/adopt", "/api/auth/logout",
    ]);
    expect(asked.some((request) => request.headers.has("authorization"))).toBe(false);
    expect(signedIn()).toBe(before);
    expect(process.exitCode).toBeUndefined();
  }, 60_000);

  it("reports bad lines by the file's line number, across batches, without quoting them", async () => {
    const good = Array.from({ length: 500 }, (_, index) => line(`e-${index}`));
    const file = bank([
      "\uFEFF" + line("first"), "", "{ secret words, not json", "[1]", ...good,
      line("late", { strength: 7 }), line("huge", { text: "secret".repeat(10_000) }),
    ]);
    await cli.runMemoryAdopt(file, { namespace: "old-bank" }, deps());
    expect(printed).toEqual([
      "Adopted 501, skipped 0, rejected 4.",
      "  line 3: not valid JSON",
      "  line 4: not a JSON object",
      "  line 505: strength must be a number from 0 to 1",
      "  line 506: too long to be an entry",
    ]);
    expect(process.exitCode).toBe(1);
  }, 60_000);

  it("cuts the file at line feeds only, so a text may hold the other line separators", async () => {
    const text = `before\u2028between\u2029after ${"x".repeat(100)}`;
    // Long enough to be read in several chunks.
    const many = Array.from({ length: 700 }, (_, index) => line(`e-${index}`, { text }));
    await cli.runMemoryAdopt(bank([...many, "broken"]), { namespace: "old-bank" }, deps());
    expect(printed).toEqual(["Adopted 700, skipped 0, rejected 1.", "  line 701: not valid JSON"]);
    expect(w.h.db.prepare("SELECT DISTINCT text FROM memory_entries").pluck().all()).toEqual([text]);
  }, 60_000);

  it("says memory is not on, where the gateway only answers that there is no such route", async () => {
    const memory = w.h.context.config.memory;
    delete w.h.context.config.memory;
    try {
      await cli.runMemoryAdopt(bank([line("a1")]), { namespace: "old-bank" }, deps());
      await cli.runMemoryReindex({}, deps());
    } finally {
      w.h.context.config.memory = memory;
    }
    expect(printed).toEqual([expect.stringContaining("Memory is not on"), expect.stringContaining("Memory is not on")]);
    expect(process.exitCode).toBe(1);
  });

  it("stops a sign-in that hangs when interrupted", async () => {
    const before = signedIn();
    const hanging: typeof fetch = (url, init) => {
      if (!String(url).endsWith("/api/auth/pairing-codes")) return recording(url, init);
      return new Promise((_resolve, reject) => {
        init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
        process.emit("SIGHUP", "SIGHUP");
      });
    };
    await cli.runMemoryReindex({}, deps({ fetchImpl: hanging }));
    expect(printed).toEqual(["Interrupted."]);
    expect(process.exitCode).toBe(130);
    expect(signedIn()).toBe(before);
    expect(fs.readdirSync(w.h.home).filter((name) => name.startsWith("pair-challenge-"))).toEqual([]);
  });

  it("sends a row's suggested store, which is filed and moves nothing", async () => {
    w.h.db.exec("DELETE FROM memory_suggestions");
    const file = bank([line("s1", { suggest: { store: "support", note: "the desk's" } })]);
    await cli.runMemoryAdopt(file, { namespace: "old-bank" }, deps());
    expect(printed).toEqual(["Adopted 1, skipped 0, rejected 0."]);
    expect(w.h.db.prepare("SELECT entry_id, target, note, source FROM memory_suggestions").all())
      .toEqual([{ entry_id: "s1", target: "board:support", note: "the desk's", source: "import" }]);
  });

  it("says what a dry run would do and writes nothing", async () => {
    await cli.runMemoryAdopt(bank([line("a1", { strength: 0.01 })]), { namespace: "old-bank", dryRun: true }, deps());
    expect(printed).toEqual([
      "Dry run, nothing changed. Would adopt 1, skip 0 and reject 0.",
      "1 of them have faded so far that the next daily sweep archives them.",
    ]);
    expect(count()).toBe(0);
  });

  it("signs out when the gateway refuses the run", async () => {
    const before = signedIn();
    await cli.runMemoryAdopt(bank([line("a1")]), { namespace: "old-bank", store: "no-such" }, deps());
    expect(printed).toEqual(["That store is not available to you."]);
    expect(process.exitCode).toBe(1);
    expect(signedIn()).toBe(before);
  });

  it("gives the gateway's reason alone when nothing of the file was taken", async () => {
    await cli.runMemoryAdopt(bank([line("a1")]), { namespace: "old-bank" }, deps());
    printed = [];
    await cli.runMemoryAdopt(bank(["not json", line("a1")]), { namespace: "another" }, deps());
    expect(printed).toEqual(["This store was adopted from a bank with another namespace."]);
  });

  it.each([
    ["while signing in", "/api/auth/pair", 0],
    ["between two batches", "/api/memory/adopt", 500],
  ])("signs out when interrupted %s", async (_when, at, adopted) => {
    const before = signedIn();
    const listeners = process.listenerCount("SIGHUP");
    const interrupting: typeof fetch = async (url, init) => {
      const response = await recording(url, init);
      if (String(url).endsWith(at)) process.emit("SIGHUP", "SIGHUP");
      return response;
    };
    const file = bank(Array.from({ length: 700 }, (_, index) => line(`e-${index}`)));
    await cli.runMemoryAdopt(file, { namespace: "old-bank" }, deps({ fetchImpl: interrupting }));
    expect(printed.at(-1)).toBe("Interrupted.");
    expect(process.exitCode).toBe(130);
    expect(asked.at(-1)!.path).toBe("/api/auth/logout");
    expect(signedIn()).toBe(before);
    expect(process.listenerCount("SIGHUP")).toBe(listeners);
    // A batch whose answer never came may or may not have landed; running it again settles it.
    expect(count()).toBeGreaterThanOrEqual(adopted === 0 ? 0 : adopted);
    await cli.runMemoryAdopt(file, { namespace: "old-bank" }, deps());
    expect(count()).toBe(700);
  }, 60_000);

  it("will not run inside a session, or without the file", async () => {
    await cli.runMemoryAdopt(bank([line("a1")]), { namespace: "old-bank" }, deps({ env: { HUNDREDFOLD_SESSION_ID: "s-1" } }));
    await cli.runMemoryAdopt(path.join(w.h.home, "nowhere.jsonl"), { namespace: "old-bank" }, deps());
    expect(printed).toEqual([expect.stringContaining("not from inside a session"), "There is no such file."]);
    expect(asked).toEqual([]);
  });
});

describe("memory reindex", () => {
  it("queues one store or all, signed in the same way", async () => {
    await cli.runMemoryAdopt(bank([line("a1"), line("a2")]), { namespace: "old-bank" }, deps());
    const before = signedIn();
    printed = [];
    await cli.runMemoryReindex({ store: "company" }, deps());
    await cli.runMemoryReindex({}, deps());
    expect(printed).toEqual([
      "Queued 2 entries in 1 store to be indexed again.",
      "Queued 0 entries in 1 store to be indexed again.",
      // Said of every run over all stores, whether or not there is one the operator cannot read.
      "Stores you cannot read are reindexed too and are not counted.",
    ]);
    expect(signedIn()).toBe(before);
  });
});
