import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import WebSocket from "ws";

/** FR-078 on the gateway's own upgrade handler: it opens no session stream for someone who may not read the session. */

// paths.js reads HUNDREDFOLD_HOME once, so every gateway import is dynamic and comes after this.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-private-socket-"));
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
let marked: string;
let plain: string;

beforeAll(async () => {
  port = await freePort();
  fs.writeFileSync(path.join(tmpHome, "config.yaml"), yaml.dump({
    gateway: { port, host: "127.0.0.1" },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "Private sockets", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, logging: { level: "error", stdout: false },
  }));
  const registry = await import("../../sessions/registry.js");
  const { startGateway } = await import("../server.js");
  const { loadConfig } = await import("../../shared/config.js");
  cleanup = await startGateway(loadConfig());
  const db = (await import("../../shared/db.js")).initDb();
  const { makePrivate, markSession } = await import("../../calendar/__tests__/private-boards-fixture.js");
  [marked, plain] = ["marked", "plain"].map((name) => registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${name}` }).id);
  // Another person's own board: the operator is not on it.
  makePrivate(db, "home", { personalOwner: "user:someone", changedBy: "user:someone" });
  markSession(db, marked!, "home");
}, 60_000);

afterAll(async () => {
  await cleanup?.();
  fs.rmSync(tmpHome, { recursive: true, force: true });
}, 30_000);

/** Whether the operator's browser, on the gateway's own origin, gets the socket. */
function opens(url: string): Promise<boolean> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${url}`, { origin: `http://127.0.0.1:${port}` });
  return new Promise((resolve) => {
    socket.on("open", () => { socket.close(); resolve(true); });
    socket.on("error", () => resolve(false));
  });
}

describe("the terminal socket", () => {
  it("opens for a session that holds nothing private, and not for one that does", async () => {
    expect([await opens(`/ws/pty/${plain}`), await opens(`/ws/pty/${marked}`)]).toEqual([true, false]);
  });
});
