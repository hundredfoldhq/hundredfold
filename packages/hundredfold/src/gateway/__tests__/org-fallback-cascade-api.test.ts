import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import yaml from "js-yaml";
import type { HundredfoldConfig } from "../../shared/types.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-org-raw-"));
process.env.HUNDREDFOLD_HOME = home;
const orgDir = path.join(home, "org");
function employee(dir: string, name: string, extra: Record<string, unknown> = {}): void {
  fs.mkdirSync(path.join(orgDir, dir), { recursive: true });
  fs.writeFileSync(
    path.join(orgDir, dir, `${name}.yaml`),
    yaml.dump({ name, displayName: name, department: dir, rank: "employee", engine: "codex", model: "gpt-5.6-sol", persona: "p", ...extra }),
  );
}
const readYaml = (dir: string, name: string): Record<string, unknown> => yaml.load(fs.readFileSync(path.join(orgDir, dir, `${name}.yaml`), "utf-8")) as Record<string, unknown>;

// platform: boss -> lead -> worker-a, worker-b ; lead -> other-dept-report (ops) -> ops-deep (ops)
// platform: boss -> lead -> deep-platform (under the ops report); sibling is unrelated
employee("platform", "boss", { rank: "manager" });
employee("platform", "lead", { reportsTo: "boss" });
employee("platform", "worker-a", { reportsTo: "lead" });
employee("platform", "worker-b", { reportsTo: "lead", fallback: [{ engine: "claude" }] });
employee("platform", "sibling", { reportsTo: "boss" });
employee("ops", "ops-report", { reportsTo: "lead" });
employee("ops", "ops-deep", { reportsTo: "ops-report" });
employee("platform", "deep-platform", { reportsTo: "ops-deep" });
employee("platform", "loner", { rank: "manager" });
// worker-claude runs on claude itself, so a chain naming claude is invalid for it
employee("platform", "claude-boss", { rank: "manager" });
employee("platform", "claude-report", { reportsTo: "claude-boss", engine: "claude", model: "opus" });
employee("platform", "codex-report", { reportsTo: "claude-boss" });

const dbModule = await import("../../shared/db.js");

type Api = typeof import("../api.js");

let api: Api;

// Production hands the same config object out on every getConfig() call, so the
// read owner's cache is live here — a stale re-read would surface.
const config = {
  gateway: { port: 7799, host: "127.0.0.1" },
  engines: {
    default: "codex",
    claude: { bin: "claude", model: "opus" },
    codex: { bin: "codex", model: "gpt-5.6-sol", effortLevel: "high" },
  },
  models: {
    claude: { default: "opus", models: [{ id: "opus", supportsEffort: false }] },
    codex: {
      default: "gpt-5.6-sol",
      models: [
        { id: "gpt-5.6-sol", supportsEffort: true, effortLevels: ["low", "medium", "high"] },
        { id: "gpt-5.5", supportsEffort: true, effortLevels: ["low", "medium", "high"] },
      ],
    },
  },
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
  // The gateway wires this to a real refresh; harnesses stub it, which is
  // exactly the case the write path must not depend on.
  reloadOrg: () => {},
  sessionManager: {
    getEngine: () => undefined,
    getEngines: () => new Map(),
  },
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

afterAll(async () => {
  dbModule.__closeDbForTest();
  try {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch { /* Windows can keep a handle past close; the suite already passed. */ }
});

const chain = [{ engine: "claude", model: "opus" }];

describe("PATCH /api/org/employees/:name with applyToReports", () => {
  it("lists who the cascade would reach on the employee read: direct reports, and deeper ones in the same department", async () => {
    const lead = await call("GET", "/api/org/employees/lead");
    expect(lead.status).toBe(200);
    // ops-deep is deeper and in another department; deep-platform sits under it and is not reached through it.
    expect([...lead.body.fallbackReports].sort()).toEqual(["ops-report", "worker-a", "worker-b"]);
    expect((await call("GET", "/api/org/employees/worker-a")).body.fallbackReports).toEqual([]);
  });

  it("writes the chain to every report and leaves siblings, the manager and other teams alone", async () => {
    const res = await call("PATCH", "/api/org/employees/lead", { fallback: chain, applyToReports: true });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.employee.fallback).toEqual(chain);
    expect([...res.body.cascade.changed].sort()).toEqual(["ops-report", "worker-a", "worker-b"]);
    expect(res.body.cascade.failed).toEqual([]);
    for (const [dir, name] of [["platform", "lead"], ["platform", "worker-a"], ["platform", "worker-b"], ["ops", "ops-report"]]) {
      expect(readYaml(dir, name).fallback, name).toEqual(chain);
    }
    for (const [dir, name] of [["platform", "boss"], ["platform", "sibling"], ["ops", "ops-deep"], ["platform", "deep-platform"], ["platform", "loner"]]) {
      expect(readYaml(dir, name).fallback, name).toBeUndefined();
    }
    // The roster the next read sees carries it too.
    expect((await call("GET", "/api/org/employees/worker-a")).body.fallback).toEqual(chain);
  });

  it("an employee with no reports saves as a single update and reports nothing changed below it", async () => {
    const res = await call("PATCH", "/api/org/employees/loner", { fallback: chain, applyToReports: true });
    expect(res.status).toBe(200);
    expect(res.body.cascade).toEqual({ changed: [], failed: [] });
    expect(readYaml("platform", "loner").fallback).toEqual(chain);
  });

  it("null clears the chain below as well", async () => {
    const res = await call("PATCH", "/api/org/employees/lead", { fallback: null, applyToReports: true });
    expect(res.status).toBe(200);
    expect(readYaml("platform", "worker-b").fallback).toBeUndefined();
    expect(readYaml("ops", "ops-report").fallback).toBeUndefined();
  });

  it("a chain one report cannot take refuses the whole request, writing nothing", async () => {
    // claude-report runs on claude/opus, which the chain names: invalid for it, valid for codex-report and the boss.
    const res = await call("PATCH", "/api/org/employees/claude-boss", { fallback: chain, applyToReports: true, persona: "new persona" });
    expect(res.status).toBe(400);
    expect(res.body.failed).toHaveLength(1);
    expect(res.body.failed[0].name).toBe("claude-report");
    expect(res.body.changed).toEqual([]);
    expect(readYaml("platform", "claude-boss").fallback).toBeUndefined();
    expect(readYaml("platform", "claude-boss").persona).toBe("p");
    expect(readYaml("platform", "codex-report").fallback).toBeUndefined();
    expect(readYaml("platform", "claude-report").fallback).toBeUndefined();
  });

  it("without the flag only the one employee changes, as before", async () => {
    const res = await call("PATCH", "/api/org/employees/lead", { fallback: chain });
    expect(res.status).toBe(200);
    expect(res.body.cascade).toBeUndefined();
    expect(readYaml("platform", "lead").fallback).toEqual(chain);
    expect(readYaml("platform", "worker-a").fallback).toBeUndefined();
  });

  it("refuses a flag that is not a boolean, or one with no fallback to apply", async () => {
    expect((await call("PATCH", "/api/org/employees/lead", { fallback: chain, applyToReports: "yes" })).status).toBe(400);
    const bare = await call("PATCH", "/api/org/employees/lead", { persona: "x", applyToReports: true });
    expect(bare.status).toBe(400);
    expect(bare.body.error).toMatch(/needs a fallback/);
    expect(readYaml("platform", "lead").persona).toBe("p");
  });

  it("names a report whose file could not be written and still writes the rest (207)", async () => {
    const file = path.join(orgDir, "platform", "worker-a.yaml");
    fs.chmodSync(file, 0o444);
    try {
      if (process.getuid?.() === 0) return; // root writes through a read-only file
      const res = await call("PATCH", "/api/org/employees/lead", { fallback: chain, applyToReports: true });
      expect(res.status).toBe(207);
      expect(res.body.status).toBe("partial");
      expect(res.body.cascade.failed.map((f: { name: string }) => f.name)).toEqual(["worker-a"]);
      expect([...res.body.cascade.changed].sort()).toEqual(["ops-report", "worker-b"]);
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });
});
