import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import yaml from "js-yaml";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-onboarding-team-"));
const hundredfoldHome = path.join(root, "instance");
process.env.HUNDREDFOLD_HOME = hundredfoldHome;
fs.mkdirSync(hundredfoldHome, { recursive: true });

type Api = typeof import("../api.js");

let api: Api;
let currentConfig: HundredfoldConfig;
const reloadOrg = vi.fn();

function baseConfig(): HundredfoldConfig {
  return {
    gateway: {},
    engines: { default: "codex", claude: {}, codex: { bin: process.execPath }, opencode: { bin: process.execPath }, grok: { bin: "/nowhere/grok" } },
    connectors: {},
    logging: { file: false, stdout: false, level: "info" },
    portal: { companyName: "Example Company", operatorName: "Operator", onboarded: false },
  } as unknown as HundredfoldConfig;
}

function readPortal(): Record<string, unknown> {
  const parsed = yaml.load(fs.readFileSync(path.join(hundredfoldHome, "config.yaml"), "utf-8")) as Record<string, any>;
  return parsed.portal;
}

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
    get body() {
      const raw = Buffer.concat(chunks).toString("utf8");
      return raw ? JSON.parse(raw) : null;
    },
  };
}

async function call(method: string, url: string, body?: unknown) {
  const raw = body === undefined ? "" : JSON.stringify(body);
  const req = Object.assign(Readable.from(raw ? [Buffer.from(raw)] : []), {
    method,
    url,
    headers: {
      host: "localhost",
      authorization: "Bearer test-token",
      ...(raw ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(raw)) } : {}),
    },
    socket: { remoteAddress: "127.0.0.1" },
  });
  const capture = makeResponse();
  await api.handleApiRequest(
    req as unknown as Parameters<Api["handleApiRequest"]>[0],
    capture.res,
    {
      gatewayAuthToken: "test-token",
      hundredfoldHome,
      getConfig: () => currentConfig,
      // The live gateway refreshes its in-memory copy right after the write, so
      // a follow-up GET reads what actually landed on disk rather than the
      // pre-write object.
      reloadConfig: () => {
        currentConfig = yaml.load(fs.readFileSync(path.join(hundredfoldHome, "config.yaml"), "utf-8")) as HundredfoldConfig;
      },
      connectors: new Map(),
      startTime: Date.now(),
      emit: vi.fn(),
      reloadOrg,
      sessionManager: {
        getEngines: () => new Map(),
        getEngine: () => undefined,
      },
    } as unknown as import("../api.js").ApiContext,
  );
  return capture;
}

beforeAll(async () => {
  api = await import("../api.js");
}, 60_000);

beforeEach(() => {
  fs.rmSync(hundredfoldHome, { recursive: true, force: true });
  fs.mkdirSync(hundredfoldHome, { recursive: true });
  currentConfig = baseConfig();
  fs.writeFileSync(path.join(hundredfoldHome, "config.yaml"), yaml.dump(currentConfig));
  reloadOrg.mockClear();
});

afterAll(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
});

describe("starter teams on /api/onboarding", () => {
  const installed = async () => ((await call("GET", "/api/onboarding")).body.starterTeams as { id: string; installed: boolean }[]).filter((team) => team.installed).map((team) => team.id);

  it("offers the team with its agents and what it starts by itself, not installed in a new home", async () => {
    const { starterTeams } = (await call("GET", "/api/onboarding")).body;
    expect(starterTeams.map((team: { id: string }) => team.id)).toEqual(["software-team"]);
    expect(starterTeams[0].agents[0]).toMatchObject({ displayName: "Principal Developer", does: expect.any(String) });
    expect(starterTeams[0].hookNote).toMatch(/uses your AI account/);
    expect(await installed()).toEqual([]);
  });

  it("adds the chosen team on the engine chosen with it, then marks onboarding done", async () => {
    const response = await call("POST", "/api/onboarding", { operatorName: "Operator", engine: "opencode", team: "software-team" });
    expect(response.status).toBe(200);
    expect(readPortal().onboarded).toBe(true);
    expect(await installed()).toEqual(["software-team"]);
    expect(fs.readFileSync(path.join(hundredfoldHome, "org", "engineering", "senior-qa.yaml"), "utf-8")).toMatch(/^engine: opencode$/m);
    expect(fs.existsSync(path.join(hundredfoldHome, ".claude", "skills", "software-team", "SKILL.md"))).toBe(true);
    expect(reloadOrg).toHaveBeenCalled();
    expect(currentConfig).toMatchObject({ engines: { default: "opencode" }, hooks: [{ name: "software-team-first-look" }, { name: "software-team-clean-up" }] });
  });

  it("keeps the hooks that were there beside the team's", async () => {
    const own = { name: "mine", event: "todo.created", action: { command: { run: "true" } } };
    fs.writeFileSync(path.join(hundredfoldHome, "config.yaml"), yaml.dump({ ...baseConfig(), hooks: [own] }));
    expect((await call("POST", "/api/onboarding", { team: "software-team" })).status).toBe(200);
    expect(currentConfig.hooks).toMatchObject([own, { name: "software-team-first-look" }, { name: "software-team-clean-up" }]);
  });

  it("adds none when none is chosen", async () => {
    expect((await call("POST", "/api/onboarding", { operatorName: "Operator" })).status).toBe(200);
    expect(await installed()).toEqual([]);
    expect(fs.existsSync(path.join(hundredfoldHome, "org"))).toBe(false);
  });

  it.each(["../template", "nope", 7])("refuses %j and leaves onboarding open", async (team) => {
    const response = await call("POST", "/api/onboarding", { team });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe("UNKNOWN_TEAM");
    expect(readPortal().onboarded).toBe(false);
  });

  it("adds no team while its engine is missing, and says what to do; without a team the setup can be finished", async () => {
    const refused = await call("POST", "/api/onboarding", { engine: "grok", team: "software-team" });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ code: "TEAM_NOT_ADDED", error: expect.stringMatching(/grok is not installed.*choose Just the assistant/) });
    expect(readPortal().onboarded).toBe(false);
    expect(fs.existsSync(path.join(hundredfoldHome, "org"))).toBe(false);

    expect((await call("POST", "/api/onboarding", { engine: "grok" })).status).toBe(200);
    expect(readPortal().onboarded).toBe(true);
  });

  it("does not report the team as missing when only its skill links fail", async () => {
    fs.mkdirSync(path.join(hundredfoldHome, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(hundredfoldHome, ".claude", "skills"), "in the way");
    expect((await call("POST", "/api/onboarding", { team: "software-team" })).status).toBe(200);
    expect(readPortal().onboarded).toBe(true);
    expect(await installed()).toEqual(["software-team"]);
  });

  it("leaves onboarding open and nothing behind when the team cannot be added", async () => {
    fs.mkdirSync(path.join(hundredfoldHome, "cron"), { recursive: true });
    fs.writeFileSync(path.join(hundredfoldHome, "cron", "jobs.json"), "{");
    const response = await call("POST", "/api/onboarding", { team: "software-team" });
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ code: "TEAM_NOT_ADDED", error: expect.stringContaining("cron/jobs.json") });
    expect(readPortal().onboarded).toBe(false);
    expect(await installed()).toEqual([]);
  });
});
