import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import WebSocket from "ws";
import { buildWorkerEntry } from "../../apps/__tests__/worker-entry.js";
import type { SharedChange, SharedItem, SharedSnapshot } from "../../apps/shared-types.js";

/**
 * Shared data over a real gateway: its socket at the gateway's own upgrade switch, its routes, the command line, and an
 * app's worker writing to it (contract §9, research R10).
 */

const workerEntry = await buildWorkerEntry();
vi.mock("../../apps/runtime.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../apps/runtime.js")>();
  return { ...real, startAppRuntime: (options: import("../../apps/runtime.js").AppRuntimeOptions) => real.startAppRuntime({ ...options, workerEntry, watch: false }) };
});

// HUNDREDFOLD_HOME before anything reaches paths.js, which reads it once.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-shared-ws-"));
process.env.HUNDREDFOLD_HOME = home;

const PANTRY = `
import { shared } from "@hundredfold/app"
export const steps = shared.list("steps")
export const freezer = shared.map("freezer")
export const session = shared.value("session", { startedAt: null })
export const server = {
  /** Add a step. */
  async add({ title }) { return steps.push({ title }) },
  async titles() { return steps.all().map((step) => step.title) },
}
`;

for (const [id, text] of [["pantry", PANTRY], ["switched-off", PANTRY], ["cleared", PANTRY], ["turned-off", PANTRY]] as const) {
  fs.mkdirSync(path.join(home, "apps", id), { recursive: true });
  fs.writeFileSync(path.join(home, "apps", id, "app.ts"), text);
}

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

let port: number;
let origin: string;
let cleanup: (() => Promise<void>) | undefined;
let operator: Record<string, string>;
let session: Record<string, string>;
let scoped: Record<string, string>;
let unidentified: Record<string, string>;
const anonymous: Record<string, string> = {};

beforeAll(async () => {
  port = await freePort();
  origin = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(home, "config.yaml"), yaml.dump({
    gateway: { port, host: "127.0.0.1", authRequired: false },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "Shared data", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, logging: { level: "error", stdout: false },
    apps: { enabled: ["pantry", "cleared", "turned-off"] },
  }));
  const { startGateway } = await import("../server.js");
  const { loadConfig } = await import("../../shared/config.js");
  cleanup = await startGateway(loadConfig());
  const token = (await import("../auth.js")).readGatewayAuthToken(home)!;
  operator = { authorization: `Bearer ${token}` };
  unidentified = { ...operator, "x-hundredfold-tool-call": "hundredfold-mcp" };
  const { createSession } = await import("../../sessions/registry.js");
  const { ensureSessionCapability } = await import("../../mcp/identity.js");
  const identified = (id: string) => ({ ...unidentified, "x-hundredfold-caller-session": id, "x-hundredfold-session-capability": ensureSessionCapability(id)! });
  session = identified(createSession({ engine: "claude", source: "web", sourceRef: "shared-ws" }).id);
  const fixtures = await import("./department-fixtures.js");
  fixtures.writeDepartmentFile("side-project", "name: side-project\nscope: scoped\n");
  fixtures.writeEmployeeFile("side-project", "side-dev");
  (await import("../org-registry.js")).refreshOrg(loadConfig());
  scoped = identified(createSession({ engine: "claude", source: "web", sourceRef: "shared-ws-scoped", employee: "side-dev" }).id);
}, 60_000);

const open: WebSocket[] = [];
afterAll(async () => {
  for (const socket of open) socket.terminate();
  await cleanup?.();
  fs.rmSync(home, { recursive: true, force: true });
}, 30_000);

type Frame = ({ type: "snapshot" } & SharedSnapshot) | (SharedChange & { type?: undefined });

interface Client {
  socket: WebSocket;
  frames: Frame[];
  closed: Promise<number>;
  /** The `count`th frame, once it has arrived. */
  frame(count: number, withinMs?: number): Promise<Frame>;
}

function connect(app = "pantry", headers: Record<string, string> = operator, from?: string): Promise<Client> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/apps/${app}/shared`, { headers, ...(from ? { origin: from } : {}) });
    open.push(socket);
    const frames: Frame[] = [];
    socket.on("message", (raw) => frames.push(JSON.parse(String(raw)) as Frame));
    const closed = new Promise<number>((done) => socket.on("close", done));
    const frame = async (count: number, withinMs = 1_000) => {
      const deadline = Date.now() + withinMs;
      while (frames.length < count) {
        if (Date.now() > deadline) throw new Error(`no frame ${count} within ${withinMs} ms; got ${frames.length}`);
        await new Promise((done) => setTimeout(done, 5));
      }
      return frames[count - 1]!;
    };
    socket.on("open", () => resolve({ socket, frames, closed, frame }));
    socket.on("error", reject);
    socket.on("unexpected-response", (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
  });
}

async function request(method: string, url: string, body?: unknown, headers: Record<string, string> = operator): Promise<{ status: number; body: any }> {
  const response = await fetch(`${origin}${url}`, { method, headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
}

const write = (key: string, op: unknown, app = "pantry", headers?: Record<string, string>) => request("POST", `/api/apps/${app}/shared/${key}`, op, headers);

describe("the socket", () => {
  it("sends a snapshot, then every change from a worker or a page to every client within a second", async () => {
    const [first, second] = [await connect(), await connect("pantry", {}, origin)];
    const snapshot = await first.frame(1);
    expect(snapshot).toEqual({ type: "snapshot", version: 0, data: { steps: { kind: "list", value: [] }, freezer: { kind: "map", value: {} }, session: { kind: "value", value: { startedAt: null }, unset: true } } });
    expect(await second.frame(1)).toEqual(snapshot);

    const added = await request("POST", "/api/apps/pantry/call/add", { title: "from the worker" });
    const step = added.body.result as SharedItem;
    for (const client of [first, second]) expect(await client.frame(2)).toEqual({ key: "steps", op: "push", item: step, index: 0, version: 1 });

    const posted = await write("steps", { op: "push", item: { title: "from a page" } });
    expect(posted).toEqual({ status: 200, body: { version: 2, item: { title: "from a page", id: expect.any(String), updatedAt: expect.any(Number) } } });
    for (const client of [first, second]) expect(await client.frame(3)).toMatchObject({ op: "push", index: 1, version: 2 });
    // The worker's copy has the page's write by its next call.
    expect((await request("POST", "/api/apps/pantry/call/titles", {})).body.result).toEqual(["from the worker", "from a page"]);
  });

  it("gives a client that misses a version the current snapshot when it reconnects", async () => {
    const client = await connect();
    const before = (await client.frame(1)) as { version: number };
    await write("freezer", { op: "mapSet", mapKey: "curry", value: 1 });
    await write("freezer", { op: "mapSet", mapKey: "stew", value: 2 });
    await client.frame(3);
    // As if the first change had been lost: the second is not the next version, so the client reopens.
    const [, , second] = client.frames as SharedChange[];
    expect(second!.version).toBe(before.version + 2);
    client.socket.close();
    const again = await connect();
    const snapshot = (await again.frame(1)) as { version: number; data: SharedSnapshot["data"] };
    expect(snapshot.version).toBe(second!.version);
    expect(snapshot.data.freezer).toEqual({ kind: "map", value: { curry: 1, stew: 2 } });
  });

  it("cuts off a client that has fallen too far behind", async () => {
    const { attachShared, MAX_BEHIND_BYTES } = await import("../apps-shared-ws.js");
    const { appRuntime } = await import("../../apps/runtime.js");
    const store = await appRuntime()!.sharedFor("pantry");
    const sent: string[] = [];
    const behind = { OPEN: 1, readyState: 1, bufferedAmount: 0, send: (text: string) => void sent.push(text), terminate: vi.fn(), close: vi.fn(), on: vi.fn() };
    attachShared(behind as unknown as WebSocket, store, "pantry");
    behind.bufferedAmount = MAX_BEHIND_BYTES + 1;
    await write("session", { op: "set", value: { startedAt: 1 } });
    expect(sent).toHaveLength(1);
    expect(behind.terminate).toHaveBeenCalledOnce();
    behind.readyState = 3;
  });

  it("closes when the app's data is deleted, and reopens empty", async () => {
    await write("steps", { op: "push", item: { title: "a" } }, "cleared");
    await write("session", { op: "set", value: { startedAt: 9 } }, "cleared");
    const client = await connect("cleared");
    await client.frame(1);
    expect((await request("DELETE", "/api/apps/cleared/data")).status).toBe(204);
    await expect(client.closed).resolves.toBe(1012);
    expect(await (await connect("cleared")).frame(1)).toEqual({ type: "snapshot", version: 0, data: { steps: { kind: "list", value: [] }, freezer: { kind: "map", value: {} }, session: { kind: "value", value: { startedAt: null }, unset: true } } });
  });

  it("closes when the app is turned off", async () => {
    const client = await connect("turned-off");
    await client.frame(1);
    expect((await request("POST", "/api/apps/turned-off/enabled", { enabled: false })).status).toBe(200);
    await expect(client.closed).resolves.toBe(1012);
  });
});

describe("the shared routes", () => {
  it("answers one key with its kind, value and version", async () => {
    const reply = await request("GET", "/api/apps/pantry/shared/session");
    expect(reply.status).toBe(200);
    expect(Object.keys(reply.body).sort()).toEqual(["key", "kind", "value", "version"]);
    expect(reply.body).toMatchObject({ key: "session", kind: "value" });
  });

  it("answers 409 for the wrong kind, 413 past the cap, 404 for what there is not and 400 for no operation", async () => {
    expect(await write("steps", { op: "set", value: 1 })).toEqual({ status: 409, body: { error: '"steps" is a list, and this operation is for a value' } });
    expect(await write("session", { op: "set", value: "x".repeat(256 * 1024) })).toEqual({ status: 413, body: { error: expect.stringContaining("capped at 256 KB") } });
    expect((await write("session", { op: "set", value: "x".repeat(3 * 1024 * 1024) })).status).toBe(413);
    for (let i = 0; i < 21; i++) await write("freezer", { op: "mapSet", mapKey: `big${i}`, value: "x".repeat(250 * 1024) });
    expect(await write("freezer", { op: "mapSet", mapKey: "more", value: "x".repeat(250 * 1024) })).toEqual({ status: 413, body: { error: expect.stringContaining("capped at 5 MB per app") } });
    for (let i = 0; i < 21; i++) await write("freezer", { op: "mapDelete", mapKey: `big${i}` });
    expect((await write("undeclared", { op: "set", value: 1 })).status).toBe(404);
    expect((await write("steps", { op: "update", id: "nosuchid", patch: {} })).status).toBe(404);
    expect((await write("steps", { op: "nothing" })).status).toBe(400);
    expect((await request("GET", "/api/apps/pantry/shared/undeclared")).status).toBe(404);
  });

  it("answers unknown and disabled apps alike", async () => {
    for (const app of ["switched-off", "no-such-app"]) {
      expect((await request("GET", `/api/apps/${app}/shared/steps`)).status).toBe(404);
      expect((await write("steps", { op: "clear" }, app)).status).toBe(404);
      await expect(connect(app)).rejects.toThrow("refused 404");
    }
  });
});

describe("who may read and write it", () => {
  const routes = async (headers: Record<string, string>) => [
    (await request("GET", "/api/apps/pantry/shared/steps", undefined, headers)).status,
    (await write("steps", { op: "push", item: {} }, "pantry", headers)).status,
  ];
  const socketAs = (headers: Record<string, string>, from?: string) => connect("pantry", headers, from).then(async (client) => ((await client.frame(1)).type === "snapshot" ? "open" : "odd"), (error: Error) => error.message);

  it("is the operator and a session that proves itself", async () => {
    for (const headers of [operator, session]) {
      expect(await routes(headers)).toEqual([200, 200]);
      expect(await socketAs(headers)).toBe("open");
    }
    // A signed-out dashboard on a gateway with no sign-in: the page's own origin.
    expect(await socketAs({}, origin)).toBe("open");
  });

  it("is not a caller with no identity, an unidentified tool or a department-scoped session", async () => {
    for (const headers of [anonymous, unidentified, scoped]) {
      expect(await routes(headers)).toEqual([403, 403]);
      expect(await socketAs(headers)).toBe("refused 403");
    }
  });

  it("is not another website, whatever it sends", async () => {
    expect(await socketAs(operator, "http://example.com")).toBe("refused 403");
    expect(await socketAs({}, "http://example.com")).toBe("refused 403");
  });
});

describe("hundredfold app <id> state", () => {
  async function run(...args: string[]) {
    const { runApp } = await import("../../cli/app.js");
    const out: string[] = [];
    const err: string[] = [];
    const code = await runApp(args, { out: (text) => out.push(text), err: (text) => err.push(text), env: { HUNDREDFOLD_GATEWAY_URL: origin, HUNDREDFOLD_GATEWAY_TOKEN: operator.authorization!.slice("Bearer ".length) }, fetch });
    return { code, out: out.join("\n"), err: err.join("\n") };
  }

  it("prints every key, or one, and what a function changed", async () => {
    await write("steps", { op: "clear" });
    expect((await run("pantry", "add", "--title", "from the shell")).code).toBe(0);
    const one = await run("pantry", "state", "steps");
    expect(one.code).toBe(0);
    expect(JSON.parse(one.out)).toEqual({ key: "steps", kind: "list", version: expect.any(Number), value: [{ title: "from the shell", id: expect.any(String), updatedAt: expect.any(Number) }] });
    const all = await run("pantry", "state");
    expect(all.code).toBe(0);
    expect(JSON.parse(all.out)).toEqual({ version: JSON.parse(one.out).version, data: { steps: { kind: "list", value: JSON.parse(one.out).value }, freezer: expect.anything(), session: expect.anything() } });
  });

  it("fails on one line, naming the app and the reason", async () => {
    expect(await run("pantry", "state", "nothing")).toEqual({ code: 1, out: "", err: 'pantry state: the app has no shared data "nothing"' });
    expect(await run("switched-off", "state")).toEqual({ code: 1, out: "", err: 'switched-off state: no app "switched-off" is enabled' });
    expect((await run("pantry", "state", "a", "b")).err).toBe("pantry state: name at most one key");
  });
});
