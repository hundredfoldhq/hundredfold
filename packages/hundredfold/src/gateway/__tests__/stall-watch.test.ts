import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { logger } from "../../shared/logger.js";
import { createGatewayRequestHandler } from "../request-handler.js";
import { watchEventLoop, watchSlowRequest } from "../stall-watch.js";

const SLOW_MS = 150;

let warn: MockInstance<typeof logger.warn>;
const warnings = (): string[] => warn.mock.calls.map(([line]) => String(line));
const until = async (done: () => boolean): Promise<void> => {
  await vi.waitFor(() => expect(done()).toBe(true), { timeout: 5_000, interval: 10 });
};
/** Hold the event loop without spending CPU, as a wait on a lock or a child process does. */
const block = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

beforeEach(() => {
  warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("a blocked event loop", () => {
  it("is logged with how long it was held and the CPU spent meanwhile", async () => {
    const stop = watchEventLoop({ stallMs: 200, tickMs: 20 });
    try {
      block(500);
      await until(() => warnings().length > 0);
    } finally {
      stop();
    }
    const [, blockedMs, cpuMs] = /blocked for at least (\d+) ms \(process CPU (\d+) ms, memory \d+ MB\)/.exec(warnings()[0]!)!;
    expect(Number(blockedMs)).toBeGreaterThanOrEqual(450);
    expect(Number(cpuMs)).toBeLessThan(Number(blockedMs));
  });

  it("says nothing of a loop that keeps turning, or once stopped", async () => {
    const stop = watchEventLoop({ stallMs: 5_000, tickMs: 10 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    stop();
    const stopped = watchEventLoop({ stallMs: 50, tickMs: 10 });
    stopped();
    block(120);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(warnings()).toEqual([]);
  });
});

describe("a slow request", () => {
  let server: http.Server;
  let base: string;
  let release: () => void = () => {};
  let answered: Promise<void>;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      watchSlowRequest(req, res, SLOW_MS);
      if (req.url!.startsWith("/quick")) return void res.end("ok");
      if (req.url!.startsWith("/stream")) {
        res.writeHead(200);
        return void setTimeout(() => res.end("done"), SLOW_MS * 2);
      }
      if (req.url!.startsWith("/held")) {
        answered = new Promise((resolve) => {
          release = () => { res.statusCode = 201; res.end("late"); resolve(); };
        });
        return;
      }
      setTimeout(() => res.end("ok"), SLOW_MS * 2);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it("is logged with its route, status and time, without the query", async () => {
    await (await fetch(`${base}/api/work-items/ABC-1/dispatch?token=hunter2`, { method: "POST" })).text();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatch(/^Slow request: POST \/api\/work-items\/ABC-1\/dispatch was answered 200 after \d+ ms$/);
  });

  it("is not logged when the answer begins in time, however long it then streams", async () => {
    await (await fetch(`${base}/quick`)).text();
    await (await fetch(`${base}/stream`)).text();
    expect(warnings()).toEqual([]);
  });

  it("keeps ids and leaves out webhook addresses and other long segments", async () => {
    await (await fetch(`${base}/api/sessions/4da1f987-c444-4488-84af-faf91f16289b/message`)).text();
    await (await fetch(`${base}/hooks/shop/paid/s3cret`)).text();
    await (await fetch(`${base}/api/files/${"k".repeat(40)}`)).text();
    expect(warnings().map((line) => line.split(" ")[3])).toEqual([
      "/api/sessions/4da1f987-c444-4488-84af-faf91f16289b/message",
      "/hooks/…",
      "/api/files/…",
    ]);
  });

  it("is logged when the caller gives up, and again when it is answered after all", async () => {
    const caller = new AbortController();
    const gone = fetch(`${base}/held`, { method: "POST", signal: caller.signal }).catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, SLOW_MS * 2));
    caller.abort();
    await gone;
    await until(() => warnings().length === 1);
    expect(warnings()[0]).toMatch(/^Slow request: POST \/held was still unanswered when the caller gave up after \d+ ms$/);
    release();
    await answered;
    expect(warnings()[1]).toMatch(/^Slow request: POST \/held was answered 201, to a caller that had already gone, after \d+ ms$/);
  });

  it("is watched for on every request the gateway's handler takes", async () => {
    let now = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const handler = createGatewayRequestHandler({
      authRequired: () => false,
      gatewayAuthToken: "test-token",
      home: "/nonexistent",
      apiContext: { getConfig: () => ({ gateway: {} }) } as never,
      webDir: "/nonexistent",
      // Stands in for a route that takes this long to answer.
      remoteMcp: { handle: (_req: http.IncomingMessage, res: http.ServerResponse) => { now += 6_000; res.end(); }, serveStatus: () => false } as never,
    });
    const wired = http.createServer(handler);
    await new Promise<void>((resolve) => wired.listen(0, "127.0.0.1", resolve));
    try {
      await new Promise<void>((resolve, reject) => {
        http.get(`http://127.0.0.1:${(wired.address() as AddressInfo).port}/mcp`, (res) => res.resume().on("end", resolve)).on("error", reject);
      });
    } finally {
      wired.close();
    }
    expect(warnings()).toEqual(["Slow request: GET /mcp was answered 200 after 6000 ms"]);
  });
});
