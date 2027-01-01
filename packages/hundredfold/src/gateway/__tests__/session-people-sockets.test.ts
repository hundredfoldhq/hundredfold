import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import WebSocket from "ws";

/**
 * Who is behind a session when somebody types into its terminal view or speaks to it, as the gateway wires its own sockets (call
 * C85): the person its upgrade names, not nobody and not the gateway's by default. Driven on a real gateway.
 */

// The voice runtime is the real one; only what the gateway hands it is kept, to be asked as an upgrade would ask.
let voiceOptions: import("../../voice/runtime.js").VoiceRuntimeOptions | undefined;
vi.mock("../../voice/runtime.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../voice/runtime.js")>();
  return { ...real, createVoiceRuntime: (options: import("../../voice/runtime.js").VoiceRuntimeOptions) => { voiceOptions = options; return real.createVoiceRuntime(options); } };
});

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-people-sockets-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

let port: number;
let cleanup: (() => Promise<void>) | undefined;
let token: string;

beforeAll(async () => {
  port = await freePort();
  fs.writeFileSync(path.join(tmpHome, "config.yaml"), yaml.dump({
    gateway: { port, host: "127.0.0.1" },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "People sockets", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, voice: { enabled: true }, logging: { level: "error", stdout: false },
  }));
  const { startGateway } = await import("../server.js");
  const { loadConfig } = await import("../../shared/config.js");
  cleanup = await startGateway(loadConfig());
  token = (await import("../auth.js")).readGatewayAuthToken(tmpHome) ?? "";
}, 60_000);

afterAll(async () => {
  await cleanup?.();
  fs.rmSync(tmpHome, { recursive: true, force: true });
}, 30_000);

const behind = async (id: string): Promise<string[]> =>
  (await import("../../calendar/privacy/session-people.js")).peopleOf((await import("../../shared/db.js")).initDb(), id).sort();

describe("the terminal view's socket", () => {
  it("records the person behind it when something is typed, once for the socket", async () => {
    const registry = await import("../../sessions/registry.js");
    const { NOTE_NOBODY, startPeople } = await import("../../calendar/privacy/session-people.js");
    const { initDb } = await import("../../shared/db.js");
    const id = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:typed", sessionKey: "web:typed", employee: "alice" } as never).id;
    startPeople(initDb(), id, ["nobody"], NOTE_NOBODY);
    expect(token, "the gateway wrote its token").toBeTruthy();
    const opened = await new Promise<WebSocket>((resolve, reject) => {
      const socket = new WebSocket(`ws://127.0.0.1:${port}/ws/pty/${id}`, { headers: { authorization: `Bearer ${token}` }, origin: `http://127.0.0.1:${port}` });
      socket.on("open", () => resolve(socket));
      socket.on("error", reject);
      socket.on("unexpected-response", (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
    });
    opened.send(JSON.stringify({ type: "stdin", data: "x" }));
    for (let i = 0; i < 40 && !(await behind(id)).includes("@operator"); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    opened.close();
    expect(await behind(id)).toEqual(["@operator", "nobody"]);
  });
});

describe("the voice socket", () => {
  it("names the person its upgrade is made by: an account's token is the operator, a request with no credential is unknown", () => {
    expect(voiceOptions, "the gateway made a voice runtime").toBeDefined();
    const withToken = { headers: { authorization: `Bearer ${token}` } } as never;
    const without = { headers: {} } as never;
    expect(voiceOptions!.behindOf!(withToken)()).toEqual(["@operator"]);
    expect(voiceOptions!.behindOf!(without)()).toEqual(["unknown"]);
  });
});
