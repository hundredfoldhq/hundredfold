import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";

/**
 * A gateway listening on the network keeps listening there until it restarts, so nothing a reload reads may turn its
 * sign-in off that start would not have. Requests arrive over loopback; the rule goes by the host, not the caller.
 */

// paths.js reads HUNDREDFOLD_HOME once, so every gateway import is dynamic and comes after this.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-signin-bound-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

let port: number;
let token: string;
let cleanup: (() => Promise<void>) | undefined;

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function writeConfig(gateway: Record<string, unknown>): void {
  fs.writeFileSync(path.join(tmpHome, "config.yaml"), yaml.dump({
    gateway: { port, host: "0.0.0.0", ...gateway },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "Bound host", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, logging: { level: "error", stdout: false },
  }));
}

function get(pathname: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: pathname, headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    }).on("error", reject);
  });
}

/** Save a gateway setting as the Settings page does. The gateway re-reads its config before it answers. */
function save(gateway: Record<string, unknown>): Promise<number> {
  const body = JSON.stringify({ gateway });
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) };
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "PUT", path: "/api/config", headers }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end(body);
  });
}

const anonymous = async (): Promise<number> => (await get("/api/sessions")).status;

beforeAll(async () => {
  port = await freePort();
  writeConfig({ authRequired: false });
  const { startGateway } = await import("../server.js");
  const { loadConfig } = await import("../../shared/config.js");
  cleanup = await startGateway(loadConfig());
  token = (JSON.parse(fs.readFileSync(path.join(tmpHome, "gateway.json"), "utf8")) as { token: string }).token;
}, 60_000);

afterAll(async () => {
  await cleanup?.();
  fs.rmSync(tmpHome, { recursive: true, force: true });
}, 30_000);

describe("a gateway started on the network", () => {
  it("requires sign-in although the file says authRequired: false", async () => {
    expect(await anonymous()).toBe(401);
  });

  it("still requires it once the host is narrowed to loopback without a restart", async () => {
    expect(await save({ host: "127.0.0.1" })).toBe(200);
    // The running config has the new host, and the listener is where it was.
    expect(JSON.parse((await get("/api/auth/state")).body)).toMatchObject({ authRequired: true, networkExposed: false });
    expect(await anonymous()).toBe(401);
  });

  it("takes authDisabled only with the override start demands, and drops it again with the override", async () => {
    expect(await save({ authDisabled: true })).toBe(200);
    expect(await anonymous()).toBe(401);
    expect(await save({ insecureAllowUnauthenticatedNetwork: true })).toBe(200);
    expect(await anonymous()).toBe(200);
    expect(await save({ insecureAllowUnauthenticatedNetwork: false })).toBe(200);
    expect(await anonymous()).toBe(401);
  });
});
