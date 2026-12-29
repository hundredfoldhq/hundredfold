import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import yaml from "js-yaml";
import type { HundredfoldConfig, ModelRegistry } from "../../shared/types.js";

/** An employee whose chain names a model its engine does not serve carries that in `fallbackProblems`, where get_employee reads it. */

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-org-unserved-"));
process.env.HUNDREDFOLD_HOME = home;
const orgDir = path.join(home, "org");
function employee(name: string, extra: Record<string, unknown> = {}): void {
  fs.mkdirSync(path.join(orgDir, "platform"), { recursive: true });
  fs.writeFileSync(
    path.join(orgDir, "platform", `${name}.yaml`),
    yaml.dump({ name, displayName: name, department: "platform", rank: "employee", engine: "codex", model: "gpt-5.6-sol", persona: "p", ...extra }),
  );
}
employee("served", { fallback: [{ engine: "claude", model: "haiku" }] });
employee("unserved", { fallback: [{ engine: "claude", model: "haiku" }, { engine: "claude", model: "claude-haiku-9" }] });
employee("remote", { remoteHost: "build.example", fallback: [{ engine: "claude", model: "claude-haiku-9" }] });

const model = (id: string) => ({ id, label: id, supportsEffort: false, effortLevels: [] });
const registry = {
  claude: { name: "claude", available: true, defaultModel: "opus", effortMechanism: "none", models: ["opus", "sonnet", "haiku", "claude-haiku-5-5"].map(model) },
  codex: { name: "codex", available: true, defaultModel: "gpt-5.6-sol", effortMechanism: "none", models: [model("gpt-5.6-sol")] },
} as unknown as ModelRegistry;

vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  getModelRegistry: () => registry,
  engineCatalogDiscovered: () => true,
}));

const dbModule = await import("../../shared/db.js");

type Api = typeof import("../api.js");

let api: Api;

const config = {
  gateway: { port: 7799, host: "127.0.0.1" },
  engines: { default: "codex", claude: { bin: "claude", model: "opus" }, codex: { bin: "codex", model: "gpt-5.6-sol" } },
  connectors: {},
  logging: { file: false, stdout: false, level: "error" },
  mcp: { gateway: { enabled: true } },
} as unknown as HundredfoldConfig;

const context = {
  getConfig: () => config,
  connectors: new Map(),
  startTime: Date.now(),
  gatewayAuthToken: "test-token",
  emit: () => {},
  reloadOrg: () => {},
  sessionManager: { getEngine: () => undefined, getEngines: () => new Map() },
} as unknown as import("../api.js").ApiContext;

function makeResponse() {
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(nextStatus: number) {
      status = nextStatus;
      return this;
    },
    setHeader() {
      return this;
    },
    end(chunk?: Buffer | string) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    },
  } as unknown as ServerResponse;
  return {
    res,
    get status() {
      return status;
    },
    get body(): any {
      const raw = Buffer.concat(chunks).toString("utf-8");
      return raw ? JSON.parse(raw) : undefined;
    },
  };
}

async function call(method: string, url: string, body?: unknown) {
  const request = Object.assign(
    Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]),
    {
      method,
      url,
      headers: {
        host: "localhost",
        authorization: "Bearer test-token",
        "content-type": "application/json",
      },
    },
  );
  const captured = makeResponse();
  await api.handleApiRequest(
    request as unknown as Parameters<Api["handleApiRequest"]>[0],
    captured.res,
    context,
  );
  return { status: captured.status, body: captured.body };
}

beforeAll(async () => {
  api = await import("../api.js");
  dbModule.initDb();
}, 60_000);

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true });
});

describe("GET /api/org/employees/:name fallbackProblems", () => {
  it("is absent for a chain whose models are all served, haiku alias included", async () => {
    const { status, body } = await call("GET", "/api/org/employees/served");
    expect(status).toBe(200);
    expect(body.fallbackProblems).toBeUndefined();
  });

  it("names a link whose model the engine does not serve", async () => {
    const { body } = await call("GET", "/api/org/employees/unserved");
    expect(body.fallbackProblems).toEqual([expect.stringContaining('fallback[1]: model "claude-haiku-9" is not served by claude')]);
  });

  it("leaves an employee on a remote host to that host's catalog", async () => {
    const { body } = await call("GET", "/api/org/employees/remote");
    expect(body.fallbackProblems).toBeUndefined();
  });
});
