import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import yaml from "js-yaml";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HundredfoldConfig } from "../../shared/types.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-config-preserve-"));
const hundredfoldHome = path.join(root, "instance");
process.env.HUNDREDFOLD_HOME = hundredfoldHome;
fs.mkdirSync(hundredfoldHome, { recursive: true });

type Api = typeof import("../api.js");

let api: Api;
let currentConfig: HundredfoldConfig;

function baseConfig(): HundredfoldConfig {
  return {
    gateway: {},
    engines: { default: "codex", claude: {} },
    connectors: {},
    logging: { file: false, stdout: false, level: "info" },
  } as unknown as HundredfoldConfig;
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
      // The live gateway refreshes its in-memory copy before it answers the PUT, so a
      // follow-up GET reads what landed on disk rather than the pre-write object.
      reloadConfig: () => {
        currentConfig = yaml.load(fs.readFileSync(path.join(hundredfoldHome, "config.yaml"), "utf-8")) as HundredfoldConfig;
      },
      connectors: new Map(),
      startTime: Date.now(),
      emit: vi.fn(),
      sessionManager: { getEngines: () => new Map(), getEngine: () => undefined },
    } as unknown as import("../api.js").ApiContext,
  );
  return capture;
}

function savedConfig(): Record<string, any> {
  return yaml.load(fs.readFileSync(path.join(hundredfoldHome, "config.yaml"), "utf-8")) as Record<string, any>;
}

beforeAll(async () => {
  api = await import("../api.js");
}, 60_000);

const COMMENTED = `# My gateway
gateway:   # where it listens
  authRequired: true

engines:
  default: codex
  claude:
    bin: claude # the CLI
connectors:
  # telegram first
  telegram:
    botToken: "fake-telegram-token"   # from BotFather
    allowFrom: [1, 2]
  instances:
    - id: vox
      type: discord
      botToken: fake-discord-token
      guildId:   # fill this in
calendar:
#  runs:
`;

const file = path.join(hundredfoldHome, "config.yaml");
const onDisk = (): string => fs.readFileSync(file, "utf-8");

beforeEach(() => {
  currentConfig = baseConfig();
  fs.writeFileSync(file, COMMENTED);
});

afterAll(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {}
});

/** What the Settings page does: read the document, change something, send the whole of it back. */
async function saveFromPage(change: (document: any) => void) {
  const document = (await call("GET", "/api/config")).body;
  change(document);
  const response = await call("PUT", "/api/config", document);
  expect(response.body).toEqual({ status: "ok" });
}

describe("a Settings save of a commented config.yaml", () => {
  it("leaves the file byte for byte when nothing changed", async () => {
    await saveFromPage(() => {});
    expect(onDisk()).toBe(COMMENTED);
  });

  it("changes only the line that changed", async () => {
    await saveFromPage((document) => { document.engines.default = "claude"; });
    expect(onDisk()).toBe(COMMENTED.replace("default: codex", "default: claude"));
  });

  it("adds a section the file did not have at the end, and nothing else", async () => {
    await saveFromPage((document) => { document.logging = { ...document.logging, level: "debug" }; });
    expect(onDisk()).toBe(COMMENTED.replace("#  runs:\n", "logging:\n  level: debug\n#  runs:\n"));
  });

  it.each(["*", "**", "*****"])("never writes %j over a stored secret, in a section or an instance", async (mask) => {
    await saveFromPage((document) => {
      document.connectors.telegram.botToken = mask;
      document.connectors.instances[0].botToken = mask;
    });
    expect(onDisk()).toBe(COMMENTED);
  });

  it("writes no mask for a secret the file does not hold", async () => {
    await saveFromPage((document) => { document.connectors.slack = { botToken: "**" }; });
    expect(savedConfig().connectors.slack).toEqual({});
  });

  it("removes a token when it is sent as null, comment and all", async () => {
    await saveFromPage((document) => { document.connectors.telegram.botToken = null; });
    expect(onDisk()).toBe(COMMENTED.replace('    botToken: "fake-telegram-token"   # from BotFather\n', ""));
  });
});

describe("keys that hold nothing", () => {
  const EMPTY = `engines:
  default: codex
  claude:
    bin: claude
    maxLivePtys:   # default 8
connectors:
  # telegram:
  #   botToken: ...
logging:
  # level: debug
`;

  it("are left as written by a save that changes nothing", async () => {
    fs.writeFileSync(file, EMPTY);
    await saveFromPage(() => {});
    expect(onDisk()).toBe(EMPTY);
  });

  it("stay in the entries of a list when another entry is edited, or the list reordered", async () => {
    const list = `gateway: {}
engines:
  default: codex
  claude:
    fallback:
      - engine: grok
        note:      # fill in later
      - engine: hermes
        model: one
        note:      # and here
`;
    fs.writeFileSync(file, list);

    await saveFromPage((document) => { document.engines.claude.fallback[1].model = "two"; });
    expect(onDisk()).toBe(list.replace("model: one", "model: two"));

    await saveFromPage((document) => { document.engines.claude.fallback.reverse(); });
    expect(onDisk()).toContain("      - engine: grok\n        note:      # fill in later\n");
    expect(onDisk()).toContain("        note:      # and here\n");
  });
});

describe("a config.yaml that leaves sections out", () => {
  it("loads with each of them present, so that start has something to read", async () => {
    const { loadConfig } = await import("../../shared/config.js");
    fs.writeFileSync(file, "engines:\n  claude:\n    bin: claude\n");
    const config = loadConfig();
    expect([config.gateway, config.connectors, config.logging]).toEqual([{}, {}, {}]);
  });

  it("loads one that still carries gateway.streaming, which nothing reads", async () => {
    const { loadConfig } = await import("../../shared/config.js");
    fs.writeFileSync(file, "gateway:\n  streaming: true\nengines:\n  claude: {}\nlogging:\n");
    expect(loadConfig().logging).toEqual({});
  });
});
