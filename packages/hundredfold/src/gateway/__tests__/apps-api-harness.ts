import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import { buildWorkerEntry } from "../../apps/__tests__/worker-entry.js";

/**
 * A gateway with the apps runtime, over a private instance home, behind a real HTTP server: requests pass the gateway's
 * own handler, auth gate and dispatch, and calls run in real workers.
 *
 * HUNDREDFOLD_HOME is set here, at module scope, because paths.js reads it once — every gateway import comes after.
 */
export const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-api-"));
process.env.HUNDREDFOLD_HOME = home;
export const appsDir = path.join(home, "apps");
export const configPath = path.join(home, "config.yaml");
export const TOKEN = "test-token";

fs.mkdirSync(path.join(home, "sessions"), { recursive: true });
fs.mkdirSync(path.join(home, "org"), { recursive: true });

export const events: Array<{ event: string; payload: unknown }> = [];

export function writeConfig(apps: Record<string, unknown> = {}): void {
  fs.writeFileSync(
    configPath,
    yaml.dump({
      gateway: { authRequired: false },
      engines: { default: "codex", claude: {}, codex: { bin: "codex", model: "gpt-5.5" } },
      portal: { portalName: "Portal COO", setupComplete: true },
      connectors: {},
      mcp: {},
      sessions: {},
      apps,
    }),
  );
}

export function savedConfig(): { apps: { enabled?: string[]; settings?: Record<string, Record<string, unknown>> } } {
  return yaml.load(fs.readFileSync(configPath, "utf-8")) as ReturnType<typeof savedConfig>;
}

export function install(id: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(appsDir, id, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  body: any;
}

export async function startGateway() {
  const workerEntry = await buildWorkerEntry();
  writeConfig();
  const { loadConfig } = await import("../../shared/config.js");
  let config = loadConfig();
  const apiContext = {
    getConfig: () => config,
    reloadConfig: () => {
      config = loadConfig();
    },
    reloadOrg: () => {},
    connectors: new Map(),
    startTime: Date.now(),
    gatewayAuthToken: TOKEN,
    emit: (event: string, payload: unknown) => void events.push({ event, payload }),
    sessionManager: {
      getEngines: () => new Map([["codex", {}]]),
      getEngine: () => undefined,
      getQueue: () => ({ getPendingCount: () => 0, getRowlessWaitingCount: () => 0, getTransportState: (_key: string, status: string) => status }),
    },
  } as unknown as import("../api.js").ApiContext;

  (await import("../../shared/db.js")).initDb();
  const auth = await import("../auth.js");
  const { createGatewayRequestHandler } = await import("../request-handler.js");
  const handler = createGatewayRequestHandler({
    authRequired: () => auth.shouldRequireGatewayAuth(config),
    gatewayAuthToken: TOKEN,
    home,
    apiContext,
    webDir: path.join(home, "web"),
  });
  const { startAppRuntime, stopAppRuntime } = await import("../../apps/runtime.js");
  const { hostGatewayFor } = await import("../../apps/host/context-gateway.js");
  const hostGateway = hostGatewayFor(apiContext, (appId, message, level) => apiContext.emit("app:notice", { appId, message, level }));
  const { runtime, started } = startAppRuntime({ getConfig: () => config, emit: apiContext.emit, hostGateway, workerEntry, watch: false });
  await started;

  const server = http.createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  async function request(method: string, url: string, options: { headers?: Record<string, string>; body?: unknown } = {}): Promise<Reply> {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: { ...(options.headers ?? { authorization: `Bearer ${TOKEN}` }), ...(options.body === undefined ? {} : { "content-type": "application/json" }) },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: response.status, headers: response.headers, text, body };
  }

  return {
    base,
    runtime,
    request,
    reload: apiContext.reloadConfig!,
    async close(): Promise<void> {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await stopAppRuntime();
    },
  };
}
