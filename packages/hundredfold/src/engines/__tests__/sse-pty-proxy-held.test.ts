import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { SsePtyProxy } from "../sse-pty-proxy.js";
import { MAIN_AGENT_SENTINEL } from "../main-agent-sentinel.js";
import { heldRequestCheck } from "../claude-held.js";
import type { HeldTurn } from "../../sessions/held/turn.js";

/** A held session's requests are checked by the gateway's proxy before any of them can reach the model. */

const held: HeldTurn = { sessionId: "h", engine: "claude", toolset: "held-chat", tools: ["held_check"], serverName: "hundredfold", version: "1.0.0" };
const TOOL = "mcp__hundredfold__held_check";
const marked = { system: [{ type: "text", text: `persona ${MAIN_AGENT_SENTINEL}` }] };

let upstream: http.Server;
let reached: string[];
let proxy: SsePtyProxy;
let refusals: Array<{ kind: string; reason: string }>;

async function start(): Promise<number> {
  reached = [];
  refusals = [];
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      reached.push(Buffer.concat(chunks).toString());
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  proxy = new SsePtyProxy("held-test", () => {}, {
    requestFn: http.request,
    upstream: { hostname: "127.0.0.1", port: (upstream.address() as AddressInfo).port },
    primaryAgent: false,
    heldCheck: heldRequestCheck(held),
    onHeldRefusal: (violation) => refusals.push(violation),
  });
  return proxy.start();
}

function post(port: number, body: unknown, url = "/v1/messages"): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: url, method: "POST", agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(typeof body === "string" ? body : JSON.stringify(body));
  });
}

afterEach(async () => {
  proxy?.stop();
  await new Promise((resolve) => upstream?.close(resolve));
});

describe("the proxy of a held Claude Code session", () => {
  it("lets a request with exactly the session's tools go to the model", async () => {
    const port = await start();
    expect(await post(port, { ...marked, tools: [{ name: TOOL }] })).toBe(200);
    expect(reached).toHaveLength(1);
    expect(refusals).toEqual([]);
  });

  it("lets one of the engine's small requests go, with no tools", async () => {
    const port = await start();
    expect(await post(port, { system: "the engine's own", messages: [] })).toBe(200);
    expect(reached).toHaveLength(1);
  });

  it("refuses a request with one tool more before it is forwarded, and says so, as loose", async () => {
    const port = await start();
    expect(await post(port, { ...marked, tools: [{ name: TOOL }, { name: "OneMore" }] })).toBe(403);
    expect(reached).toHaveLength(0);
    expect(refusals).toEqual([expect.objectContaining({ kind: "loose" })]);
  });

  it("refuses a small request that carries a tool", async () => {
    const port = await start();
    expect(await post(port, { system: "the engine's own", tools: [{ name: TOOL }] })).toBe(403);
    expect(reached).toHaveLength(0);
  });

  it("refuses a request without the gateway's tools as only missing, and one that cannot be read as loose", async () => {
    const port = await start();
    expect(await post(port, { ...marked, tools: [] })).toBe(403);
    expect(await post(port, "{ not json")).toBe(403);
    expect(reached).toHaveLength(0);
    expect(refusals.map((r) => r.kind)).toEqual(["missing", "loose"]);
  });

  it("checks nothing of a proxy that has no held session", async () => {
    reached = [];
    upstream = http.createServer((req, res) => { req.resume(); req.on("end", () => { reached.push("x"); res.end("{}"); }); });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    proxy = new SsePtyProxy("plain", () => {}, { requestFn: http.request, upstream: { hostname: "127.0.0.1", port: (upstream.address() as AddressInfo).port }, primaryAgent: false });
    const port = await proxy.start();
    expect(await post(port, { ...marked, tools: [{ name: "Anything" }] })).toBe(200);
    expect(reached).toEqual(["x"]);
  });
});
