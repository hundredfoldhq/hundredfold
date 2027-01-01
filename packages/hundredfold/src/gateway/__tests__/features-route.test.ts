import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import { validateConfigShape } from "../../shared/config.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-features-route-"));

type Api = typeof import("../api.js");
let api: Api;
let calendar: { enabled?: boolean } | undefined;
let memory: Record<string, unknown> | undefined;
let notes: { notesEnabled?: boolean } = {};

const apiContext = {
  getConfig: () => ({ gateway: notes, engines: { default: "codex" }, sessions: {}, ...(calendar ? { calendar } : {}), ...(memory ? { memory } : {}) }),
  connectors: new Map(),
  startTime: Date.now(),
  emit: () => {},
  gatewayAuthToken: "test-token",
} as unknown as import("../api.js").ApiContext;

async function features(): Promise<Record<string, unknown>> {
  const req = Object.assign(Readable.from([]), {
    method: "GET",
    url: "/api/features",
    headers: { host: "gateway.test", authorization: "Bearer test-token" },
  });
  const chunks: Buffer[] = [];
  const res = {
    writeHead() { return this; },
    setHeader() { return this; },
    end(chunk?: Buffer | string) { if (chunk) chunks.push(Buffer.from(chunk)); },
  } as unknown as ServerResponse;
  await api.handleApiRequest(req as unknown as Parameters<Api["handleApiRequest"]>[0], res, apiContext);
  return JSON.parse(Buffer.concat(chunks).toString("utf-8"));
}

beforeAll(async () => {
  api = await import("../api.js");
}, 60_000);

describe("GET /api/features notesEnabled", () => {
  it.each([
    ["missing", {}, true],
    ["true", { notesEnabled: true }, true],
    ["false", { notesEnabled: false }, false],
  ])("is on unless gateway.notesEnabled is false: the key %s", async (_label, gateway, expected) => {
    notes = gateway;
    expect(await features()).toMatchObject({ notesEnabled: expected });
    notes = {};
  });
});

describe("GET /api/features calendarEnabled", () => {
  it.each([
    ["on", { enabled: true }, true],
    ["off", { enabled: false }, false],
    ["without its key", {}, true],
    ["missing", undefined, true],
  ])("is read from calendar.enabled: the block %s", async (_label, block, expected) => {
    calendar = block;
    expect(await features()).toMatchObject({ notesEnabled: true, calendarEnabled: expected });
  });

  it("is a top-level config key a save may carry", () => {
    expect(validateConfigShape({ gateway: {}, engines: { claude: {} }, calendar: { enabled: true } })).toEqual([]);
  });
});

describe("GET /api/features memoryEnabled", () => {
  const backend = { url: "http://127.0.0.1:8888", apiKey: "k" };

  it.each([
    ["missing", undefined, false],
    ["off", { enabled: false, backend }, false],
    ["on without a backend", { enabled: true }, false],
    ["on and configured", { enabled: true, backend }, true],
  ])("is true only when memory can run: the block %s", async (_label, block, expected) => {
    memory = block;
    expect(await features()).toMatchObject({ memoryEnabled: expected });
  });

  it("is a top-level config key a save may carry", () => {
    expect(validateConfigShape({ gateway: {}, engines: { claude: {} }, memory: { enabled: true } })).toEqual([]);
  });
});
