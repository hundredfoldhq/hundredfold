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

const configFor = (bin: string, pinned?: string) =>
  ({ gateway: {}, engines: { default: "opencode", opencode: { bin, ...(pinned ? { model: pinned } : {}) } }, sessions: {} }) as unknown as HundredfoldConfig;

const LIST = ["opencode/beam-free", "opencode/big-pickle", "opencode/iceman-free"];
const provider = (id: string, ...models: string[]) => ({ id, models: Object.fromEntries(models.map((m) => [m, { id: m }])) });
const CATALOGUE = { providers: [provider("opencode", "beam-free", "big-pickle", "iceman-free")], default: { opencode: "big-pickle" } };

interface V1Answers {
  config?: object;
  catalogue?: object;
  recent?: object;
  /** What `serve` does instead of serving. */
  serve?: string;
}

/** A 1.x binary: lists by name, and serves the three routes behind its password. */
function v1Bin(answers: V1Answers = {}): string {
  const state = path.join(dir, "state");
  fs.mkdirSync(state, { recursive: true });
  if (answers.recent) fs.writeFileSync(path.join(state, "model.json"), JSON.stringify(answers.recent));
  const routes = { "/config": answers.config ?? {}, "/config/providers": answers.catalogue ?? CATALOGUE, "/path": { state } };
  const serve = `
    const auth = "Basic " + Buffer.from("opencode:" + process.env.OPENCODE_SERVER_PASSWORD).toString("base64");
    const server = require("node:http").createServer((req, res) => {
      if (!process.env.OPENCODE_SERVER_PASSWORD || req.headers.authorization !== auth) return res.writeHead(401).end();
      res.end(JSON.stringify(${JSON.stringify(routes)}[req.url]));
    });
    server.listen(0, "127.0.0.1", () => console.log("opencode server listening on http://127.0.0.1:" + server.address().port));
    fs.writeFileSync(${JSON.stringify(path.join(dir, "pid"))}, String(process.pid));`;
  return script(`
    if (args === "--version") console.log("1.19.6");
    else if (args === "models --verbose") console.log(${JSON.stringify(LIST.map((id) => `${id}\n{\n}`).join("\n"))});
    else if (args.startsWith("serve ")) { ${answers.serve ?? serve} }
    else process.exit(1);`);
}

function v2Bin(defaultAnswer: string): string {
  const list = { data: LIST.map((id) => ({ providerID: "opencode", id: id.split("/")[1], enabled: true })) };
  return script(`
    if (args === "--version") console.log("opencode v2.0.32");
    else if (args === "api model.list --standalone") console.log(${JSON.stringify(JSON.stringify(list))});
    else if (args === "api model.default --standalone") console.log(${JSON.stringify(defaultAnswer)});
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
    const entry = await entryFor(configFor(v2Bin(JSON.stringify({ data: { providerID: "opencode", id: "iceman-free" } }))));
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
    expect((await entryFor(configFor(v2Bin("not json")))).defaultModel).toBe(LIST[0]);
  });

  it("keeps the last answer when a later refresh cannot read one", async () => {
    await entryFor(configFor(v1Bin()));
    expect((await entryFor(configFor(v1Bin({ serve: "process.exit(3);" })))).defaultModel).toBe("opencode/big-pickle");
  });

  it("gives way to a pin, and starts no server for one", async () => {
    expect((await entryFor(configFor(v1Bin(), "opencode/iceman-free"))).defaultModel).toBe("opencode/iceman-free");
    expect(called().filter((c) => c.startsWith("serve"))).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("readOpencodeDefaultModel", () => {
  it("leaves no server running, answered or not", async () => {
    const gone = async () => {
      const pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf8"));
      await expect.poll(() => { try { process.kill(pid, 0); return "running"; } catch { return "gone"; } }).toBe("gone");
    };
    expect(await readOpencodeDefaultModel(v1Bin())).toBe("opencode/big-pickle");
    await gone();
    const silent = `fs.writeFileSync(${JSON.stringify(path.join(dir, "pid"))}, String(process.pid)); setInterval(() => {}, 1000);`;
    expect(await readOpencodeDefaultModel(v1Bin({ serve: silent }), undefined, 1_000)).toBeUndefined();
    await gone();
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
