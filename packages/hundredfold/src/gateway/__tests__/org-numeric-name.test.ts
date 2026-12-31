import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import type { HundredfoldConfig } from "../../shared/types.js";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-org-numeric-"));
process.env.HUNDREDFOLD_HOME = home;
const dir = path.join(home, "org", "platform");
fs.mkdirSync(dir, { recursive: true });
const write = (file: string, lines: string[]) => fs.writeFileSync(path.join(dir, file), [...lines, ""].join("\n"));

write("2024.yaml", ["name: 2024", "displayName: 2025", "rank: manager", "persona: Keeps the numbers"]);
write("report.yaml", ["name: report", "reportsTo: 2024", "persona: Reports to a numbered manager"]);
write("listed.yaml", ["name: listed", "reportsTo: [2024]", "persona: Lists a numbered manager"]);
write("numeric-persona.yaml", ["name: numeric-persona", "persona: 42"]);
write("map-name.yaml", ["name: {first: a}", "persona: Has a mapping for a name"]);
write("map-persona.yaml", ["name: map-persona", "persona: {role: none}"]);

const dbModule = await import("../../shared/db.js");
const { logger } = await import("../../shared/logger.js");
const { scanOrg, updateEmployeeYaml } = await import("../org.js");
const { employeeYamlPaths } = await import("../org-yaml-files.js");
const api = await import("../api.js");

const config = {
  gateway: { port: 7799, host: "127.0.0.1" },
  engines: { default: "claude", claude: { bin: "claude", model: "opus" } },
  connectors: {},
  logging: { file: false, stdout: false, level: "error" },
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

async function get(url: string) {
  let status = 200;
  const chunks: Buffer[] = [];
  const res = {
    writeHead(next: number) { status = next; return this; },
    setHeader() { return this; },
    end(chunk?: Buffer | string) { if (chunk) chunks.push(Buffer.from(chunk)); },
  } as unknown as ServerResponse;
  const req = Object.assign(Readable.from([]), { method: "GET", url, headers: { host: "127.0.0.1:7799", authorization: "Bearer test-token" } });
  await api.handleApiRequest(req as never, res, context);
  return { status, body: JSON.parse(Buffer.concat(chunks).toString("utf-8")) };
}

beforeAll(() => { dbModule.initDb(); });
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }); });

describe("an agent file whose YAML values are not text", () => {
  it("reads a numeric name and displayName as text", () => {
    const employee = scanOrg(config).get("2024");
    expect(employee?.name).toBe("2024");
    expect(employee?.displayName).toBe("2025");
  });

  it("matches a numeric reportsTo to that name", () => {
    const registry = scanOrg(config);
    expect(registry.get("report")?.reportsTo).toBe("2024");
    expect(registry.get("listed")?.reportsTo).toEqual(["2024"]);
  });

  it("reads a numeric persona as text", () => {
    expect(scanOrg(config).get("numeric-persona")?.persona).toBe("42");
  });

  it("skips only the file whose name or persona is a mapping, and says why", () => {
    const error = vi.spyOn(logger, "error");
    const registry = scanOrg(config);
    expect([...registry.keys()]).toEqual(expect.arrayContaining(["2024", "report", "listed", "numeric-persona"]));
    expect(registry.has("map-persona")).toBe(false);
    expect([...registry.keys()].every((key) => typeof key === "string" && key !== "[object Object]")).toBe(true);
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/map-name\.yaml: "name" must be text/));
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/map-persona\.yaml: "persona" must be text/));
    error.mockRestore();
  });

  it("finds the file of a numeric name, so it can be updated", () => {
    expect(employeeYamlPaths(path.join(home, "org")).get("2024")).toBe(path.join(dir, "2024.yaml"));
    expect(updateEmployeeYaml("2024", { persona: "Still keeps the numbers" })).toBe(true);
    expect(scanOrg(config).get("2024")?.persona).toBe("Still keeps the numbers");
  });

  it("answers GET /api/org with the numbered employee and its reports", async () => {
    const { status, body } = await get("/api/org");
    expect(status).toBe(200);
    const manager = body.employees.find((e: { name: string }) => e.name === "2024");
    expect(manager?.displayName).toBe("2025");
    expect(manager?.directReports).toEqual(expect.arrayContaining(["report", "listed"]));
  });
});
