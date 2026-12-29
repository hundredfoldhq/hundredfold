/**
 * The running backend over the mem0 adapter and the HTTP double: what is sent and when, the config followed without a
 * restart, and writes made while the backend is down (SC-006). The clock moves only when a test moves it, the timer is
 * faked, and a server that is down is refused at once rather than by a socket.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../../shared/logger.js";
import { BackendLink } from "../backend/link.js";
import { Mem0Backend } from "../backend/mem0.js";
import { MemoryBackendError, type MemoryBackend } from "../backend/types.js";
import { indexedOn, serverKey } from "../reindex.js";
import { memoryService, memoryStatus, startMemoryRuntime, type MemoryRuntime, type MemoryRuntimeDeps } from "../runtime.js";
import { InMemoryBackend } from "../test-support/in-memory-backend.js";
import { agent, at, setup, stores, support, type Harness } from "./harness.js";
import { KEY, startMem0Double, type Mem0Double } from "./mem0-double.js";

type Config = ReturnType<MemoryRuntimeDeps["getConfig"]>;

const SECOND = 1_000;

let h: Harness;
let double: Mem0Double;
let runtime: MemoryRuntime | null = null;
let config: Config;
let ahead: number;

const now = (): Date => at(ahead);

/** Addresses that refuse every connection. */
const unreachable = new Set<string>();

const connect: typeof fetch = async (url, init) => {
  if ([...unreachable].some((base) => String(url).startsWith(base))) {
    throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
  }
  return fetch(url, init);
};

const overDouble: MemoryRuntimeDeps["createBackend"] = (target) => new Mem0Backend({ ...target, fetch: connect });

const configured = (url: string, apiKey = KEY): Config =>
  ({ gateway: { port: 0, host: "127.0.0.1" }, memory: { enabled: true, backend: { url, apiKey } } });

const off = (): Config => ({ gateway: { port: 0, host: "127.0.0.1" }, memory: { enabled: false } });

async function tick(): Promise<void> {
  runtime!.tick();
  await runtime!.settle();
}

/** Move the clock on a second at a time, as the timer would tick. */
async function pass(seconds: number): Promise<void> {
  for (let second = 0; second < seconds; second += 1) {
    ahead += SECOND;
    await tick();
  }
}

async function start(createBackend = overDouble): Promise<void> {
  runtime = startMemoryRuntime({ getConfig: () => config, now, createBackend });
  await runtime.settle();
}

const write = (text: string): string => memoryService().write({ stores, store: support, text, by: agent }).id;
const recall = (query: string) => memoryService().recall({ stores, query, limit: 25 });
const sentPaths = (): string[] => double.sent().map((request) => `${request.method} ${request.path}`);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  h = await setup();
  double = await startMem0Double();
  config = configured(double.url);
  ahead = 0;
  unreachable.clear();
});

afterEach(async () => {
  await runtime?.stop();
  runtime = null;
  await double.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a backend that is not ok is sent nothing", () => {
  it("open: only the check, made without the key", async () => {
    double.open = true;
    write("the blue door");
    await start();
    expect(await recall("blue door")).toMatchObject({ degraded: true, entries: [{ text: "the blue door" }] });
    await pass(120);
    expect(double.sent()).toEqual([]);
    expect(double.requests.map((request) => request.key)).toEqual([undefined, undefined, undefined]);
    expect(memoryStatus()).toMatchObject({ state: "open", pendingJobs: 1 });
    expect(memoryStatus().error).toContain("without a key");
  });

  it("unauthorised: only the check", async () => {
    double.key = "another-key-9876543210fedcba";
    write("the blue door");
    await start();
    await recall("blue door");
    expect(memoryStatus()).toMatchObject({ state: "unauthorised", pendingJobs: 1 });
    expect(double.sent()).toEqual([]);
  });

  it("checks every 60 s", async () => {
    double.open = true;
    await start();
    double.requests.length = 0;
    await pass(59);
    expect(double.requests).toEqual([]);
    double.open = false;
    await pass(1);
    expect(memoryStatus()).toMatchObject({ state: "ok", error: null });
    expect(double.requests).toHaveLength(2);
    await pass(180);
    expect(double.requests).toHaveLength(8);
  });

  it("notices a server reopened without sign-in that no call has failed on", async () => {
    await start();
    double.open = true;
    await pass(60);
    expect(memoryStatus().state).toBe("open");
    write("the blue door");
    await recall("blue door");
    await tick();
    expect(double.sent()).toEqual([]);
  });
});

describe("a backend that fails while ok", () => {
  beforeEach(async () => {
    await start();
    write("the blue door");
    await tick();
    expect(memoryStatus()).toMatchObject({ state: "ok", pendingJobs: 0 });
    double.requests.length = 0;
  });

  it("a 401 shuts the gate and checks at once", async () => {
    double.key = "another-key-9876543210fedcba";
    expect((await recall("blue door")).degraded).toBe(true);
    await runtime!.settle();
    expect(memoryStatus().state).toBe("unauthorised");
    expect(sentPaths()).toEqual(["POST /search"]);
    write("the red door");
    await tick();
    expect(sentPaths()).toEqual(["POST /search"]);
  });

  it("a connection error shuts the gate and checks at once", async () => {
    unreachable.add(double.url);
    await recall("blue door");
    await runtime!.settle();
    expect(memoryStatus()).toMatchObject({ state: "down", error: "mem0 GET /memories could not be reached (ECONNREFUSED)" });
  });

  it("is seen to be down at the next check when it has lost its database", async () => {
    double.status = 500;
    write("the red door");
    await pass(60);
    expect(memoryStatus().state).toBe("down");
  });

  it("a server that answers the check and fails a put leaves the job to back off", async () => {
    let failures = 0;
    const honest = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (init?.method !== "POST") return honest(url, init);
      failures += 1;
      return new Response("", { status: 502 });
    });
    await runtime!.stop();
    await start();
    write("the red door");
    await pass(30);
    expect(failures).toBe(4);
    await pass(60);
    expect(memoryStatus()).toMatchObject({ state: "ok", pendingJobs: 1 });
  });
});

describe("down for an hour (SC-006)", () => {
  it("takes every write, and finds each by the index within two minutes of the return", async () => {
    await start();
    unreachable.add(double.url);
    const ids = Array.from({ length: 10 }, (_, i) => write(`fact number${i} about the door`));
    await pass(3_600);
    expect(await recall("door")).toMatchObject({ degraded: true });
    expect(memoryStatus()).toMatchObject({ state: "down", pendingJobs: 10 });

    unreachable.clear();
    let waited = 0;
    while (memoryStatus().pendingJobs > 0 && waited < 120) {
      await pass(1);
      waited += 1;
    }
    expect(waited).toBeLessThanOrEqual(60);
    const found = await recall("door");
    expect(found.degraded).toBe(false);
    expect(found.entries.map((entry) => entry.id).sort()).toEqual([...ids].sort());
    expect(found.entries.every((entry) => entry.indexed)).toBe(true);
    expect(double.copies.size).toBe(10);
  }, 30_000);

  it("runs at once what had backed off before the backend was seen to be down", async () => {
    await start();
    double.status = 500;
    write("the blue door");
    await tick();
    await pass(600);
    double.status = null;
    await pass(60);
    expect(memoryStatus()).toMatchObject({ state: "ok", pendingJobs: 0 });
  });
});

describe("the config, followed without a restart", () => {
  it("memory off sends nothing and touches no job", async () => {
    config = off();
    const warn = vi.spyOn(logger, "warn");
    const info = vi.spyOn(logger, "info");
    await start();
    write("the blue door");
    await pass(120);
    expect(double.requests).toEqual([]);
    expect(h.db.prepare("SELECT attempts FROM memory_index_jobs").all()).toEqual([{ attempts: 0 }]);
    expect(memoryStatus()).toMatchObject({ state: "down", error: "memory is off" });
    expect([...warn.mock.calls, ...info.mock.calls]).toEqual([]);
  });

  it("turned on, then off with a write in flight, then on again", async () => {
    config = off();
    await start();
    const id = write("the blue door");
    config = configured(double.url);
    await tick();
    expect(double.copies.size).toBe(1);

    memoryService().edit({ stores, id, version: 1, by: agent, text: "the green door" });
    runtime!.tick();
    config = off();
    await tick();
    write("the red door");
    await pass(5);
    expect([...double.copies.values()].map((copy) => copy.text)).toEqual(["the green door"]);
    expect(memoryStatus().pendingJobs).toBe(1);
    expect((await recall("door")).degraded).toBe(true);

    config = configured(double.url);
    await tick();
    expect(double.copies.size).toBe(2);
    expect(memoryStatus().pendingJobs).toBe(0);
  });

  it("a new url is checked before anything is sent to it", async () => {
    await start();
    const next = await startMem0Double();
    next.open = true;
    config = configured(next.url);
    write("the blue door");
    await pass(3);
    expect(next.sent()).toEqual([]);
    expect(double.sent()).toEqual([]);
    expect(memoryStatus().state).toBe("open");
    await next.stop();
  });

  it("a new key is used, and checked first", async () => {
    double.key = "another-key-9876543210fedcba";
    await start();
    write("the blue door");
    config = configured(double.url, double.key);
    await tick();
    expect(memoryStatus()).toMatchObject({ state: "ok", pendingJobs: 0 });
    expect(double.sent().map((request) => request.key)).toEqual([double.key]);
  });

  it("is run by the timer, over the adapter the runtime makes itself", async () => {
    runtime = startMemoryRuntime({ getConfig: () => config, now });
    await runtime.settle();
    write("the blue door");
    vi.advanceTimersByTime(SECOND);
    await runtime!.settle();
    expect(double.copies.size).toBe(1);
    await runtime!.stop();
    write("the red door");
    vi.advanceTimersByTime(5 * SECOND);
    expect(double.copies.size).toBe(1);
    expect(memoryStatus()).toMatchObject({ state: "down", error: "memory is not running", pendingJobs: 1 });
  });
});

describe("a changed server", () => {
  let next: Mem0Double | null = null;
  let ids: string[];

  const rows = () => h.db.prepare("SELECT id, index_ref, index_state FROM memory_entries ORDER BY id").all() as
    Array<{ id: string; index_ref: string | null; index_state: string }>;
  const texts = (of: Mem0Double) => [...of.copies.values()].map((copy) => copy.text).sort();
  const adds = (of: Mem0Double) => of.sent().filter((request) => request.method === "POST" && request.path === "/memories");

  beforeEach(async () => {
    await start();
    ids = [write("the blue door"), write("the red door"), memoryService().write({ stores, store: "company", text: "the old door", by: agent }).id];
    await tick();
    const gone = write("the archived door");
    await tick();
    memoryService().archive({ stores, id: gone, version: 1, by: agent });
    await tick();
    expect(double.copies.size).toBe(3);
    double.requests.length = 0;
  });

  afterEach(async () => {
    await next?.stop();
    next = null;
  });

  async function moveTo(to: Mem0Double): Promise<void> {
    config = configured(to.url);
    await pass(3);
  }

  it("is given every live entry again, and each is found by meaning", async () => {
    next = await startMem0Double();
    await moveTo(next);
    expect(texts(next)).toEqual(["the blue door", "the old door", "the red door"]);
    const found = await recall("door");
    expect(found.degraded).toBe(false);
    expect(found.entries.map((entry) => entry.id).sort()).toEqual([...ids].sort());
    expect(found.entries.every((entry) => entry.indexed)).toBe(true);
    expect(rows().filter((row) => row.index_ref !== null).every((row) => next!.copies.has(row.index_ref!))).toBe(true);
    expect(memoryStatus().pendingJobs).toBe(0);
  });

  it("at a new address has its texts replaced, and no second copy", async () => {
    next = await startMem0Double(double.copies);
    const before = rows();
    await moveTo(next);
    expect(next.sent().map((request) => request.method)).toEqual(["PUT", "PUT", "PUT"]);
    expect(double.copies.size).toBe(3);
    expect(rows()).toEqual(before);
  });

  it("is not what a new key, a trailing slash, a restart or a switch off and on makes", async () => {
    double.key = "another-key-9876543210fedcba";
    config = configured(double.url, double.key);
    await pass(2);
    config = configured(`${double.url}/`, double.key);
    await pass(2);
    await runtime!.stop();
    await start();
    config = off();
    await pass(2);
    config = configured(double.url, double.key);
    await pass(2);
    expect(memoryStatus()).toMatchObject({ state: "ok", pendingJobs: 0 });
    expect(double.sent()).toEqual([]);
  });

  it("has the reindex finished after a stop halfway through it, and nothing put twice", async () => {
    next = await startMem0Double();
    h.db.exec(`CREATE TEMP TRIGGER memory_test_halfway BEFORE UPDATE OF indexed_on ON memory_stores WHEN new.id = 'company'
      BEGIN SELECT RAISE(ABORT, 'stopped'); END`);
    try {
      config = configured(next.url);
      await tick();
      expect(texts(next)).toEqual([]);
      await runtime!.stop();
    } finally {
      h.db.exec("DROP TRIGGER memory_test_halfway");
    }
    await start();
    await pass(2);
    expect(texts(next)).toEqual(["the blue door", "the old door", "the red door"]);
    expect(adds(next)).toHaveLength(3);
    expect(memoryStatus().pendingJobs).toBe(0);
  });

  it("is sent the removals queued for the old one, which count as done", async () => {
    next = await startMem0Double();
    memoryService().archive({ stores, id: ids[0]!, version: 1, by: agent });
    await moveTo(next);
    expect(next.sent().filter((request) => request.method === "DELETE")).toHaveLength(1);
    expect(memoryStatus().pendingJobs).toBe(0);
    expect(double.copies.size).toBe(3);
  });
});

describe("a config that reads differently once", () => {
  const [usual, odd] = ["http://usual.test", "http://odd.test"];

  /**
   * Index one entry, then write another, the config naming another server on its `nth` read after that and on no other.
   * Returns every put made under a key that is not its server's, and every entry not left indexed on the usual one.
   */
  async function oddAt(nth: number): Promise<string[]> {
    const servers = new Map([usual, odd].map((url) => [url, new InMemoryBackend(url)]));
    const wrong: string[] = [];
    let reads = -1_000_000;
    let armed = false;
    runtime = startMemoryRuntime({
      getConfig: () => {
        reads += 1;
        return configured(armed && reads === nth ? odd : usual);
      },
      now,
      createBackend: ({ url }) => {
        const server = servers.get(url)!;
        const backend = new InMemoryBackend();
        backend.put = async (namespace, entryId, text) => {
          const store = h.db.prepare("SELECT id FROM memory_stores WHERE namespace = ?").pluck().get(namespace) as string;
          if (indexedOn(h.db, store) !== serverKey(url)) wrong.push(`a put to ${url} under another server's key`);
          return server.put(namespace, entryId, text);
        };
        backend.replace = (ref, text) => server.replace(ref, text);
        return backend;
      },
    });
    await runtime.settle();
    write("the blue door");
    await tick();
    write("the red door");
    [reads, armed] = [0, true];
    await pass(5);

    const rows = h.db.prepare("SELECT text, index_ref, index_state FROM memory_entries").all() as
      Array<{ text: string; index_ref: string; index_state: string }>;
    for (const row of rows) {
      if (row.index_state !== "indexed" || servers.get(usual)!.copies.get(row.index_ref)?.text !== row.text) {
        wrong.push(`"${row.text}" is not indexed on the usual server`);
      }
    }
    await runtime.stop();
    for (const table of ["memory_stores", "memory_entries", "memory_index_jobs"]) h.db.exec(`DELETE FROM ${table}`);
    return wrong;
  }

  // The reads the second put makes, and a few after it: each in turn is the odd one.
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))("never stamps one server's key for another's backend: read %i", async (nth) => {
    expect(await oddAt(nth)).toEqual([]);
  });
});

describe("status", () => {
  it("counts the jobs waiting and says since when the oldest has", async () => {
    expect(memoryStatus()).toMatchObject({ pendingJobs: 0, oldestPendingAt: null });
    double.open = true;
    await start();
    const id = write("the blue door");
    const first = h.db.prepare("SELECT created_at FROM memory_index_jobs").pluck().get();
    ahead += 10 * SECOND;
    write("the red door");
    // A later edit collapses into the waiting put, which has been waiting since it was queued.
    memoryService().edit({ stores, id, version: 1, by: agent, text: "the green door" });
    expect(memoryStatus()).toMatchObject({ pendingJobs: 2, oldestPendingAt: first });
  });
});

describe("logs", () => {
  it("never carry entry text, a query or the key, whatever the backend says", async () => {
    const lines: string[] = [];
    for (const level of ["debug", "info", "warn", "error"] as const) {
      vi.spyOn(logger, level).mockImplementation((line) => void lines.push(line));
    }
    await start();
    write("secretword is behind the door");
    await tick();
    double.status = 500;
    write("secretword is under the mat");
    await recall("secretquery door");
    await tick();
    double.status = 401;
    await pass(60);
    double.status = null;
    unreachable.add(double.url);
    await recall("secretquery door");
    await pass(60);
    const kept = h.db.prepare("SELECT last_error FROM memory_index_jobs").pluck().all() as Array<string | null>;
    const everything = [...lines, ...kept, memoryStatus().error].join("\n");
    expect(lines.length).toBeGreaterThan(2);
    expect(everything).not.toContain("secretword");
    expect(everything).not.toContain("secretquery");
    expect(everything).not.toContain(KEY);
  });
});

describe("a call that fails after its backend is no longer the config's", () => {
  it.each([
    ["memory turned off", (): Config => off()],
    ["a new url", (): Config => configured("http://127.0.0.1:9/elsewhere")],
  ])("sends it nothing more: %s", async (_what, changed) => {
    const made: InMemoryBackend[] = [];
    let fail = (_error: Error): void => {};
    await start(() => {
      const backend = new InMemoryBackend();
      if (made.length === 0) backend.put = () => new Promise<string>((_resolve, reject) => (fail = reject));
      made.push(backend);
      return backend;
    });
    write("the blue door");
    runtime!.tick();
    config = changed();
    runtime!.tick();
    const sent = made[0]!.calls.length;
    fail(new MemoryBackendError("unauthorised", "refused"));
    await runtime!.settle();
    await pass(120);
    expect(made[0]!.calls).toHaveLength(sent);
  });
});

describe("a check begun before a failure", () => {
  it("is not believed", async () => {
    const backend = new InMemoryBackend();
    const answers: Array<(result: { state: "ok" | "down" }) => void> = [];
    backend.check = () => new Promise((resolve) => answers.push(resolve));
    backend.put = () => Promise.reject(new MemoryBackendError("unreachable", "no answer"));
    const link = new BackendLink(backend as MemoryBackend, { now, current: () => true, ready: () => {} }, "server-a");

    const first = link.check();
    answers.shift()!({ state: "ok" });
    await first;
    backend.state = "ok";
    const second = link.check();
    await expect(link.gated.put("ns", "mem_1", "text")).rejects.toThrow("no answer");
    answers.shift()!({ state: "ok" });
    await new Promise((resolve) => setImmediate(resolve));
    expect(link.open).toBe(false);
    answers.shift()!({ state: "down" });
    await second;
    expect(link.state).toBe("down");
    await expect(link.gated.put("ns", "mem_1", "text")).rejects.toThrow("nothing was sent");
  });
});
