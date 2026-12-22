import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildRegistry, refreshOpencodeModels } from "../models.js";
import { readOpencodeDefaultModel, resolveV1Default } from "../opencode-default-model.js";
import type { HundredfoldConfig } from "../types.js";

/**
 * With no model pinned, the default is the one opencode itself would use, not
 * the first of a list sorted by name. The stand-in binaries answer as 1.19.6
 * and 2.0.32 do; every list here starts with a model that is not the default.
 */
let dir: string;
let calls: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-default-"));
  calls = path.join(dir, "calls.log");
});

afterEach(async () => {
  // Leave no catalogue or default behind for the next test.
  await refreshOpencodeModels(configFor(path.join(dir, "missing")));
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Script text: record the pid of the process that serves, which a wrapper's is not. */
const NOTE_PID = 'fs.writeFileSync(require("node:path").join(__dirname, "pid"), String(process.pid));';
/** A server that never says it listens. */
const SILENT = `${NOTE_PID} setInterval(() => {}, 1000);`;

const configFor = (bin: string, pinned?: string) =>
  ({ gateway: {}, engines: { default: "opencode", opencode: { bin, ...(pinned ? { model: pinned } : {}) } }, sessions: {} }) as unknown as HundredfoldConfig;

const LIST = ["opencode/beam-free", "opencode/big-pickle", "opencode/iceman-free"];
const provider = (id: string, ...models: string[]) => ({ id, models: Object.fromEntries(models.map((m) => [m, { id: m }])) });
const CATALOGUE = { providers: [provider("opencode", "beam-free", "big-pickle", "iceman-free")], default: { opencode: "big-pickle" } };

interface V1Answers {
  config?: object;
  catalogue?: object;
  recent?: object;
  list?: string[];
  /** What `serve` does instead of serving. */
  serve?: string;
}

/** A `serve` that answers `routes` behind its password. A route's list is played one answer per read, the last one staying. */
function serving(routes: Record<string, unknown[]>): string {
  return `
    const auth = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64");
    const routes = ${JSON.stringify(routes)};
    const server = require("node:http").createServer((req, res) => {
      if (!process.env.OPENCODE_SERVER_PASSWORD || req.headers.authorization !== auth) return res.writeHead(401).end();
      const answers = routes[req.url];
      res.end(JSON.stringify(answers.length > 1 ? answers.shift() : answers[0]));
    });
    server.listen(0, "127.0.0.1", () => console.log("server listening on http://127.0.0.1:" + server.address().port));
    ${NOTE_PID}`;
}

/** A 1.x binary: lists by name, and serves the three routes its default is read from. */
function v1Bin(answers: V1Answers = {}): string {
  const state = path.join(dir, "state");
  fs.mkdirSync(state, { recursive: true });
  if (answers.recent) fs.writeFileSync(path.join(state, "model.json"), JSON.stringify(answers.recent));
  const routes = { "/config": [answers.config ?? {}], "/config/providers": [answers.catalogue ?? CATALOGUE], "/path": [{ state }] };
  return script(`
    if (args === "--version") console.log("1.19.6");
    else if (args === "models --verbose") console.log(${JSON.stringify((answers.list ?? LIST).map((id) => `${id}\n{\n}`).join("\n"))});
    else if (args.startsWith("serve ")) { ${answers.serve ?? serving(routes)} }
    else process.exit(1);`);
}

const v2Default = (id: string | null) => ({ data: id && { providerID: "opencode", id } });

/** A 2.x binary, its default answered as the server gets ready. */
function v2Bin(defaults: Array<string | null>, sources: object[] = []): string {
  const list = { data: LIST.map((id) => ({ providerID: "opencode", id: id.split("/")[1], enabled: true })) };
  return script(`
    if (args === "--version") console.log("opencode v2.6.7");
    else if (args === "api model.list --standalone") console.log(${JSON.stringify(JSON.stringify(list))});
    else if (args.startsWith("serve ")) { ${serving({ "/api/config": [sources], "/api/model/default": defaults.map(v2Default) })} }
    else process.exit(1);`);
}

function script(body: string): string {
  const bin = path.join(dir, "opencode");
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2).join(" ");
fs.appendFileSync(${JSON.stringify(calls)}, args + "\\n");
${body}
`, { mode: 0o755 });
  return bin;
}

const called = () => fs.readFileSync(calls, "utf8").trim().split("\n");

async function entryFor(config: HundredfoldConfig) {
  await refreshOpencodeModels(config);
  return buildRegistry(config).opencode;
}

describe.skipIf(process.platform === "win32")("the opencode registry default with no model pinned", () => {
  it("is the model a 1.x opencode would use, not the first listed", async () => {
    const entry = await entryFor(configFor(v1Bin()));
    expect(entry.models.map((m) => m.id)).toEqual(LIST);
    expect(entry.defaultModel).toBe("opencode/big-pickle");
  });

  it("is the model OpenCode 2 names as its default", async () => {
    const entry = await entryFor(configFor(v2Bin(["iceman-free"])));
    expect(entry.models.map((m) => m.id)).toEqual(LIST);
    expect(entry.defaultModel).toBe("opencode/iceman-free");
  });

  it("stays selectable when the list does not hold it yet", async () => {
    const entry = await entryFor(configFor(v1Bin({ config: { model: "local/qwen" } })));
    expect(entry.defaultModel).toBe("local/qwen");
    expect(entry.models.map((m) => m.id)).toEqual(["local/qwen", ...LIST]);
  });

  it("falls back to the list when opencode cannot say", async () => {
    expect((await entryFor(configFor(v1Bin({ serve: "process.exit(3);" })))).defaultModel).toBe(LIST[0]);
  });

  it("keeps the last answer when a later refresh cannot read one", async () => {
    await entryFor(configFor(v1Bin()));
    expect((await entryFor(configFor(v1Bin({ serve: "process.exit(3);" })))).defaultModel).toBe("opencode/big-pickle");
  });

  it("drops a remembered model the list has lost when a later refresh cannot read one", async () => {
    await entryFor(configFor(v1Bin()));
    const entry = await entryFor(configFor(v1Bin({ list: ["opencode/iceman-free", "opencode/new-free"], serve: "process.exit(3);" })));
    expect(entry.defaultModel).toBe("opencode/iceman-free");
    expect(entry.models.map((m) => m.id)).toEqual(["opencode/iceman-free", "opencode/new-free"]);
  });

  it("gives way to a pin, and starts no server for one", async () => {
    expect((await entryFor(configFor(v1Bin(), "opencode/iceman-free"))).defaultModel).toBe("opencode/iceman-free");
    expect(called().filter((c) => c.startsWith("serve"))).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("OpenCode 2's default, while its server is getting ready", () => {
  it("is the one it settles on, not null and not the built-in choice it names first", async () => {
    const answers = [null, null, "beam-free", "beam-free", "beam-free", "iceman-free"];
    expect(await readOpencodeDefaultModel(v2Bin(answers))).toBe("opencode/iceman-free");
  });

  const source = (model: string) => ({ info: { model: { providerID: "opencode", model } } });

  it("is the configured model as soon as it is named, the last source that names one winning", async () => {
    // Waiting for the answer to settle would read past it, to big-pickle.
    const bin = v2Bin([null, "beam-free", "iceman-free", "big-pickle"], [source("beam-free-old"), source("iceman-free"), { type: "directory" }]);
    expect(await readOpencodeDefaultModel(bin)).toBe("opencode/iceman-free");
  });

  it("is not a configured model that is no longer served", async () => {
    expect(await readOpencodeDefaultModel(v2Bin([null, "big-pickle"], [source("gone-model")]))).toBe("opencode/big-pickle");
  });

  it("is the configured model when the server names none in time", async () => {
    expect(await readOpencodeDefaultModel(v2Bin([null], [source("iceman-free")]), undefined, 3_000)).toBe("opencode/iceman-free");
    expect(await readOpencodeDefaultModel(v2Bin([null]), undefined, 3_000)).toBeUndefined();
    // Both reads run their whole 3s out, so the usual 5s limit can never be met.
  }, 20_000);
});

describe.skipIf(process.platform === "win32")("the private server", () => {
  const pid = () => Number(fs.readFileSync(path.join(dir, "pid"), "utf8"));
  const running = () => { try { process.kill(pid(), 0); return true; } catch { return false; } };
  const gone = () => expect.poll(running, { timeout: 5_000 }).toBe(false);

  /** Put a Node script in front of `bin`, as npm's package did before 1.16: it runs the real one and passes no signal on. */
  function wrapped(bin: string): string {
    fs.renameSync(bin, `${bin}-real`);
    fs.writeFileSync(bin, `#!${process.execPath}
process.exit(require("node:child_process").spawnSync(${JSON.stringify(`${bin}-real`)}, process.argv.slice(2), { stdio: "inherit" }).status ?? 1);
`, { mode: 0o755 });
    return bin;
  }

  it.each([["a binary", (bin: string) => bin], ["a wrapper script", wrapped]])("is gone once %s has answered, or run out of time", async (_what, as) => {
    expect(await readOpencodeDefaultModel(as(v1Bin()))).toBe("opencode/big-pickle");
    await gone();
    expect(await readOpencodeDefaultModel(as(v1Bin({ serve: SILENT })), undefined, 1_000)).toBeUndefined();
    await gone();
  });

  it("is killed when the process is told to end in the middle of a read", async () => {
    // Somebody else listens too, as the gateway does, so the signal is not raised again on this process.
    const other = () => {};
    process.on("SIGTERM", other);
    try {
      const reading = readOpencodeDefaultModel(wrapped(v1Bin({ serve: SILENT })), undefined, 10_000);
      await expect.poll(() => fs.existsSync(path.join(dir, "pid")) && running(), { timeout: 5_000 }).toBe(true);
      process.emit("SIGTERM", "SIGTERM");
      await gone();
      expect(await reading).toBeUndefined();
    } finally {
      process.off("SIGTERM", other);
    }
  });
});

describe("opencode 1.x's own rule", () => {
  const two = { providers: [provider("anthropic", "claude-sonnet-4"), provider("opencode", "beam-free", "big-pickle")], default: { anthropic: "claude-sonnet-4", opencode: "big-pickle" } };

  it("takes the configured model first", () => {
    const recent = { recent: [{ providerID: "opencode", modelID: "beam-free" }] };
    expect(resolveV1Default({ model: "opencode/iceman-free" }, two, recent)).toBe("opencode/iceman-free");
  });

  it("then the newest recent model that is still served", () => {
    const recent = { recent: [{ providerID: "gone", modelID: "x" }, { providerID: "opencode", modelID: "retired" }, { providerID: "opencode", modelID: "beam-free" }] };
    expect(resolveV1Default({}, two, recent)).toBe("opencode/beam-free");
  });

  it("then the first provider's default, of the providers the config names if it names any", () => {
    expect(resolveV1Default({}, two, {})).toBe("anthropic/claude-sonnet-4");
    expect(resolveV1Default({ provider: { opencode: {} } }, two, {})).toBe("opencode/big-pickle");
  });

  it("says nothing with no provider to choose from", () => {
    expect(resolveV1Default({}, { providers: [], default: {} }, {})).toBeUndefined();
    expect(resolveV1Default({ provider: { unreachable: {} } }, two, {})).toBeUndefined();
  });
});
