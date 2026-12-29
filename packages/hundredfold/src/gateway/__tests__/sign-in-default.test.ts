import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import WebSocket from "ws";
import { buildWorkerEntry } from "../../apps/__tests__/worker-entry.js";

/**
 * A config.yaml that says nothing about sign-in leaves it on, on a loopback host too: a proxy or tunnel makes such a
 * gateway reachable from further than its host says. Driven on a real gateway, at start and across reloads.
 */

// paths.js reads HUNDREDFOLD_HOME once, so every gateway import is dynamic and comes after this.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-signin-default-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

const configFile = path.join(tmpHome, "config.yaml");

const APP_ID = "streamer";
fs.mkdirSync(path.join(tmpHome, "apps", APP_ID), { recursive: true });
fs.writeFileSync(path.join(tmpHome, "apps", APP_ID, "app.ts"), `import { shared } from "@hundredfold/app"\nexport const steps = shared.list("steps")\n`);

const workerEntry = await buildWorkerEntry();
/** Holds a shared-data upgrade where the real one waits: between the gate and the socket, while the app is read. */
const reading = vi.hoisted(() => ({ held: undefined as Promise<void> | undefined, waiting: 0 }));
vi.mock("../../apps/runtime.js", async (original) => {
  const real = await original<typeof import("../../apps/runtime.js")>();
  return {
    ...real,
    startAppRuntime: (options: import("../../apps/runtime.js").AppRuntimeOptions) => {
      const starting = real.startAppRuntime({ ...options, workerEntry, watch: false });
      const { runtime } = starting;
      const sharedFor = runtime.sharedFor.bind(runtime);
      runtime.sharedFor = async (id) => {
        if (reading.held) {
          reading.waiting += 1;
          await reading.held;
        }
        return sharedFor(id);
      };
      return starting;
    },
  };
});
const SHARED = `/api/apps/${APP_ID}/shared`;

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

let port: number;
let token: string;
let sessionId: string;
let cleanup: (() => Promise<void>) | undefined;

function writeConfig(signIn: Record<string, unknown>): void {
  fs.writeFileSync(configFile, yaml.dump({
    gateway: { port, host: "127.0.0.1", ...signIn },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "Sign-in default", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, voice: { enabled: true }, apps: { enabled: [APP_ID] }, logging: { level: "error", stdout: false },
  }));
}

/** What a tunnel or reverse proxy on this machine sends: a loopback socket carrying its own Host or forwarded headers. */
const PROXIED: Record<string, Record<string, string>> = {
  "a public Host": { host: "gateway.example.test" },
  "a public Host and forwarded headers": { host: "gateway.example.test", "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https" },
  "a rewritten Host and forwarded headers": { "x-forwarded-for": "203.0.113.7", "x-forwarded-host": "gateway.example.test" },
  "nothing to tell it from a local caller": {},
};

function get(pathname: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: pathname, headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    }).on("error", reject);
  });
}

/** A browser-shaped upgrade: its Origin matches the Host it sends, as a page served through the proxy would. */
function connect(pathname: string, headers: Record<string, string> = {}): Promise<{ socket: WebSocket; status: "open" | number }> {
  const host = headers.host ?? `127.0.0.1:${port}`;
  const socket = new WebSocket(`ws://127.0.0.1:${port}${pathname}`, { headers: { origin: `http://${host}`, ...headers } });
  return new Promise((resolve) => {
    socket.on("open", () => resolve({ socket, status: "open" }));
    socket.on("unexpected-response", (_req, res) => { resolve({ socket, status: res.statusCode ?? 0 }); socket.terminate(); });
    socket.on("error", () => resolve({ socket, status: 0 }));
  });
}

const signInRequired = async (): Promise<boolean> => (JSON.parse((await get("/api/auth/state")).body) as { authRequired: boolean }).authRequired;

/** Resolves once the gateway has cut this socket, and says so soon when it has not. */
const cut = (socket: WebSocket): Promise<void> => vi.waitFor(() => expect(socket.readyState).toBe(WebSocket.CLOSED), { timeout: 5_000 });

/** Rewrite config.yaml under the running gateway and wait for it to be read. */
async function reload(signIn: Record<string, unknown>, expected: boolean): Promise<void> {
  writeConfig(signIn);
  await vi.waitFor(async () => expect(await signInRequired()).toBe(expected), { timeout: 20_000, interval: 100 });
}

async function expectRefusedWithoutCredential(): Promise<void> {
  for (const [shape, headers] of Object.entries(PROXIED)) {
    for (const pathname of ["/api/sessions", "/api/config", "/api/org"]) {
      expect((await get(pathname, headers)).status, `GET ${pathname} with ${shape}`).toBe(401);
    }
    for (const pathname of ["/ws", `/ws/pty/${sessionId}`, SHARED]) {
      expect((await connect(pathname, headers)).status, `${pathname} with ${shape}`).toBe(401);
    }
    // The voice socket has a gate of its own, past the upgrade gate.
    expect((await connect(`/ws/voice/${sessionId}`, headers)).status, `voice with ${shape}`).toBe(403);
  }
  const bearer = { authorization: `Bearer ${token}` };
  expect((await get("/api/sessions", bearer)).status).toBe(200);
  expect((await get("/api/sessions", { ...PROXIED["a public Host and forwarded headers"], ...bearer })).status).toBe(200);
  for (const pathname of ["/ws", `/ws/pty/${sessionId}`, `/ws/voice/${sessionId}`, SHARED]) {
    const { socket, status } = await connect(pathname, bearer);
    expect(status, `${pathname} with the token`).toBe("open");
    socket.close();
  }
}

beforeAll(async () => {
  port = await freePort();
  writeConfig({});
  const { startGateway } = await import("../server.js");
  const { loadConfig } = await import("../../shared/config.js");
  cleanup = await startGateway(loadConfig());
  const { createSession } = await import("../../sessions/registry.js");
  sessionId = createSession({ engine: "claude", source: "web", sourceRef: "web:sign-in" }).id;
  token = (JSON.parse(fs.readFileSync(path.join(tmpHome, "gateway.json"), "utf8")) as { token: string }).token;
}, 60_000);

afterAll(async () => {
  await cleanup?.();
  fs.rmSync(tmpHome, { recursive: true, force: true });
}, 30_000);

describe("a loopback gateway whose config.yaml has no sign-in key", () => {
  it("refuses whoever shows no credential, however the request arrives", async () => {
    await expectRefusedWithoutCredential();
  });

  it("still offers the local bootstrap to a browser on this machine, and to nobody behind a public Host", async () => {
    const state = async (headers?: Record<string, string>) => JSON.parse((await get("/api/auth/state", headers)).body) as { authRequired: boolean; canBootstrapLocal: boolean };
    expect(await state()).toMatchObject({ authRequired: true, canBootstrapLocal: true });
    expect(await state(PROXIED["a public Host"])).toMatchObject({ authRequired: true, canBootstrapLocal: false });
  });
});

describe("sign-in changed while the gateway runs", () => {
  it.each([
    ["removed", {}],
    ["left empty", { authRequired: null }],
    ["set to an empty string", { authRequired: "" }],
  ])("requires sign-in again once the key that turned it off is %s, and drops the sockets let in meanwhile", async (_how, after) => {
    await reload({ authRequired: false }, false);
    const stranger = PROXIED["a public Host and forwarded headers"];
    expect((await get("/api/sessions", stranger)).status).toBe(200);
    // An app's data is for the operator and proven sessions even now.
    expect((await connect(SHARED, stranger)).status).toBe(403);
    const feed = await connect("/ws", stranger);
    // The app, terminal and voice sockets of a browser on this machine, which needed no credential either.
    const others = await Promise.all([SHARED, `/ws/pty/${sessionId}`, `/ws/voice/${sessionId}`].map((pathname) => connect(pathname)));
    const admitted = [feed, ...others];
    expect(admitted.map((one) => one.status)).toEqual(["open", "open", "open", "open"]);

    await reload(after, true);
    await Promise.all(admitted.map((one) => cut(one.socket)));
    await expectRefusedWithoutCredential();
  }, 60_000);

  it("refuses an app socket whose app is still being read when sign-in came on", async () => {
    await reload({ authRequired: false }, false);
    let release = (): void => {};
    reading.held = new Promise<void>((resolve) => { release = resolve; });
    const waitingBefore = reading.waiting;
    const pending = connect(SHARED);
    await vi.waitFor(() => expect(reading.waiting).toBeGreaterThan(waitingBefore));

    await reload({}, true);
    reading.held = undefined;
    release();
    expect((await pending).status).toBe(401);
  }, 60_000);

  it("stays off when authDisabled turns it off in writing", async () => {
    await reload({ authDisabled: true }, false);
    expect((await get("/api/sessions", PROXIED["a public Host"])).status).toBe(200);
    await reload({}, true);
  }, 60_000);
});

describe("shouldRequireGatewayAuth", () => {
  it.each<[string, Record<string, unknown>, boolean]>([
    ["127.0.0.1", {}, true],
    ["localhost", {}, true],
    ["::1", {}, true],
    ["0.0.0.0", {}, true],
    ["127.0.0.1", { authRequired: true }, true],
    ["127.0.0.1", { authRequired: null }, true],
    ["127.0.0.1", { authRequired: "" }, true],
    ["127.0.0.1", { authDisabled: false }, true],
    ["127.0.0.1", { authDisabled: null }, true],
    ["127.0.0.1", { authRequired: false }, false],
    ["0.0.0.0", { authRequired: false }, true],
    ["192.0.2.10", { authRequired: false }, true],
    ["127.0.0.1", { authDisabled: true }, false],
    ["0.0.0.0", { authDisabled: true }, true],
    ["0.0.0.0", { authDisabled: true, insecureAllowUnauthenticatedNetwork: true }, false],
  ])("on %s with %o is %s", async (host, signIn, required) => {
    const { shouldRequireGatewayAuth } = await import("../auth.js");
    expect(shouldRequireGatewayAuth({ gateway: { port: 7000, host, ...signIn } })).toBe(required);
  });
});

describe("the startup line", () => {
  it.each<[Record<string, unknown>, string]>([
    [{ authRequired: false }, "gateway.authRequired: false"],
    [{ authDisabled: true }, "gateway.authDisabled: true"],
  ])("warns once, naming the setting, for %o", async (signIn, setting) => {
    const { logSignInState } = await import("../sign-in-state.js");
    const log = { info: vi.fn(), warn: vi.fn() };
    logSignInState({ gateway: { port: 7000, host: "127.0.0.1", ...signIn } }, log);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]![0]).toContain(setting);
    expect(log.info).not.toHaveBeenCalled();
  });

  it("does not warn when sign-in is on", async () => {
    const { logSignInState } = await import("../sign-in-state.js");
    const log = { info: vi.fn(), warn: vi.fn() };
    logSignInState({ gateway: { port: 7000, host: "127.0.0.1" } }, log);
    expect(log.warn).not.toHaveBeenCalled();
  });
});
