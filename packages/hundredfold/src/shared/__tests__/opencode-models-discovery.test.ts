import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withConfiguredOverrides } from "../opencode-models.js";
import { discoverOpencodeModels } from "../opencode-discovery.js";
import type { EngineModelsConfig, ModelInfo } from "../types.js";

/**
 * `discoverOpencodeModels` against stand-in binaries: the builds that reject
 * `--verbose` (OpenCode 2.x), and a stderr that shares a run with the records.
 */
let dir: string;
let log: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "oc-discovery-"));
  log = path.join(dir, "calls.log");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** A binary that records its arguments, then runs `body` (a sh script). */
function fakeBin(body: string): string {
  const bin = path.join(dir, "opencode");
  fs.writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${log}"\n${body}\n`, { mode: 0o755 });
  return bin;
}

const calls = (): string[] => fs.readFileSync(log, "utf8").trim().split("\n");

describe("discoverOpencodeModels without --verbose support", () => {
  // What 2.0.29 does: `models --verbose` exits 1 with no model on stdout, and
  // plain `models` needs `--standalone` (it otherwise wants its background service).
  const REJECTS_VERBOSE = [
    'if [ "$2" = "--verbose" ]; then echo "Unrecognized flag: --verbose in command opencode models" >&2; exit 1; fi',
    'if [ "$2" != "--standalone" ]; then echo "Error: Server process exited with code 1" >&2; exit 1; fi',
    "printf 'opencode/alpha\\nopencode/beta\\nopencode/gamma\\n'",
  ].join("\n");

  it("falls back to the plain list, whose entries carry no windows", async () => {
    const models = (await discoverOpencodeModels(fakeBin(REJECTS_VERBOSE))).models;
    expect(models.map((m) => m.id)).toEqual(["opencode/alpha", "opencode/beta", "opencode/gamma"]);
    expect(models.every((m) => m.contextWindow === undefined)).toBe(true);
    expect(calls()).toEqual(["models --verbose", "api model.list --standalone", "models --standalone"]);
  });

  it("asks again without --standalone when the build rejects that flag too", async () => {
    const bin = fakeBin([
      'if [ "$2" = "--verbose" ] || [ "$2" = "--standalone" ]; then echo "unknown flag" >&2; exit 1; fi',
      "echo opencode/legacy",
    ].join("\n"));
    expect((await discoverOpencodeModels(bin)).models.map((m) => m.id)).toEqual(["opencode/legacy"]);
    expect(calls()).toEqual(["models --verbose", "api model.list --standalone", "models --standalone", "models"]);
  });

  it("falls back when --verbose exits 0 but prints no model", async () => {
    const bin = fakeBin('if [ "$2" = "--verbose" ]; then echo "nothing to show"; exit 0; fi\necho opencode/plain');
    expect((await discoverOpencodeModels(bin)).models.map((m) => m.id)).toEqual(["opencode/plain"]);
    expect(calls()).toEqual(["models --verbose", "api model.list --standalone", "models --standalone"]);
  });

  it("falls back when --verbose lists models but exits non-zero", async () => {
    const bin = fakeBin('if [ "$2" = "--verbose" ]; then echo opencode/partial; exit 3; fi\necho opencode/full-a; echo opencode/full-b');
    expect((await discoverOpencodeModels(bin)).models.map((m) => m.id)).toEqual(["opencode/full-a", "opencode/full-b"]);
  });

  it("keeps what --verbose printed when the plain run has nothing either", async () => {
    const bin = fakeBin('if [ "$2" = "--verbose" ]; then echo opencode/partial; exit 3; fi\nexit 1');
    expect((await discoverOpencodeModels(bin)).models.map((m) => m.id)).toEqual(["opencode/partial"]);
  });

  it("does not run the plain list when --verbose worked", async () => {
    const bin = fakeBin('if [ "$2" = "--verbose" ]; then printf "opencode/a\\n{\\n  \\"limit\\": { \\"context\\": 4096 }\\n}\\n"; else echo opencode/zzz; fi');
    const models = (await discoverOpencodeModels(bin)).models;
    expect(models.map((m) => [m.id, m.contextWindow])).toEqual([["opencode/a", 4096]]);
    expect(calls()).toEqual(["models --verbose"]);
  });

  it("returns an empty catalogue when both runs fail", async () => {
    expect((await discoverOpencodeModels(fakeBin("echo boom >&2; exit 1"))).models).toEqual([]);
  });
});

describe.skipIf(process.platform === "win32")("discoverOpencodeModels on a 2.x that answers before its catalogue has loaded", () => {
  const record = (providerID: string, id: string) => ({ providerID, id, limit: { context: 4096 } });
  const configured = [{ type: "document", info: { providers: { mock: { models: { m1: {} } }, bare: { options: {} } } } }];

  /** OpenCode 2.6: `api model.list` answers with no model, `serve` fills its catalogue one provider at a time. */
  function loadingBin(answers: Array<unknown[] | "fails">, config: unknown = configured): string {
    const server = path.join(dir, "serve.mjs");
    fs.writeFileSync(server, [
      'import http from "node:http";',
      'import fs from "node:fs";',
      `const answers = ${JSON.stringify(answers)};`,
      `const config = ${JSON.stringify(config)};`,
      "let asked = 0;",
      "const server = http.createServer((req, res) => {",
      '  if (req.url === "/api/config") return res.end(JSON.stringify(config));',
      "  const answer = answers[Math.min(asked++, answers.length - 1)];",
      '  if (answer === "fails") res.statusCode = 500;',
      "  res.end(JSON.stringify({ data: answer }));",
      "});",
      `server.listen(0, "127.0.0.1", () => { fs.writeFileSync("${path.join(dir, "serve.pid")}", String(process.pid)); console.log(\`server listening on http://127.0.0.1:\${server.address().port} \`); });`,
    ].join("\n"));
    return fakeBin([
      'if [ "$2" = "--verbose" ]; then exit 1; fi',
      'if [ "$1" = "api" ]; then echo \'{"data":[]}\'; exit 0; fi',
      `if [ "$1" = "serve" ]; then exec "${process.execPath}" "${server}"; fi`,
      "echo opencode/alpha",
    ].join("\n"));
  }

  const serverGone = () => vi.waitFor(() => expect(() => process.kill(Number(fs.readFileSync(path.join(dir, "serve.pid"), "utf8")), 0)).toThrow());

  it("asks a server of its own until the configured providers are there and the list stands, then stops it", async () => {
    const whole = [record("opencode", "alpha"), record("mock", "m1")];
    const bin = loadingBin([[], [record("opencode", "alpha")], whole, [...whole, record("signed-in", "late")]]);
    const found = await discoverOpencodeModels(bin);
    expect(found.detailed).toBe(true);
    expect(found.models.map((m) => [m.id, m.contextWindow])).toEqual([["mock/m1", 4096], ["opencode/alpha", 4096], ["signed-in/late", 4096]]);
    expect(calls()).toEqual(["models --verbose", "api model.list --standalone", "serve --hostname 127.0.0.1 --port 0"]);
    await serverGone();
  }, 30_000);

  it("does not use a list still missing a configured provider when the time runs out", async () => {
    const found = await discoverOpencodeModels(loadingBin([[record("opencode", "other")]]), { timeoutMs: 2_000 });
    expect(found).toMatchObject({ detailed: false, models: [{ id: "opencode/alpha" }] });
    await serverGone();
  });

  it("does not use a list still filling when the time runs out or a read fails, with no configured provider to wait for", async () => {
    const growing = Array.from({ length: 60 }, (_, i) => Array.from({ length: i + 1 }, (_, n) => record("opencode", `m${n}`)));
    expect(await discoverOpencodeModels(loadingBin(growing, []), { timeoutMs: 2_000 })).toMatchObject({ detailed: false, models: [{ id: "opencode/alpha" }] });
    await serverGone();
    const failing = [[record("opencode", "other")], [record("opencode", "other")], "fails" as const];
    expect(await discoverOpencodeModels(loadingBin(failing, []))).toMatchObject({ detailed: false, models: [{ id: "opencode/alpha" }] });
    await serverGone();
  });

  it("uses a list that has stood when the time runs out before it stops waiting for a provider that never comes", async () => {
    const found = await discoverOpencodeModels(loadingBin([[record("opencode", "other")]]), { timeoutMs: 5_000 });
    expect(found).toMatchObject({ detailed: true, models: [{ id: "opencode/other" }] });
    await serverGone();
  }, 15_000);

  it("stops waiting for a configured provider that never comes", async () => {
    const started = Date.now();
    const found = await discoverOpencodeModels(loadingBin([[record("opencode", "alpha")]]), { timeoutMs: 25_000 });
    expect(found).toMatchObject({ detailed: true, models: [{ id: "opencode/alpha" }] });
    expect(Date.now() - started).toBeLessThan(20_000);
    await serverGone();
  }, 30_000);

  it("serves the plain list when the server never has a model", async () => {
    const found = await discoverOpencodeModels(loadingBin([[]]), { timeoutMs: 2_000 });
    expect(found).toMatchObject({ detailed: false, models: [{ id: "opencode/alpha" }] });
    await serverGone();
  });
});

describe("discoverOpencodeModels with a slow --verbose", () => {
  // A fresh opencode home bootstraps before it lists anything: the first
  // `--verbose` can run far past the discovery timeout while the plain list is quick.
  const SLOW_VERBOSE = (seconds: number) => [
    `if [ "$2" = "--verbose" ]; then sleep ${seconds}; printf 'opencode/a\\n{\\n  "limit": { "context": 4096 },\\n  "variants": { "high": {} }\\n}\\n'; exit 0; fi`,
    "echo opencode/a",
  ].join("\n");

  it("serves the plain list at the timeout and hands over the verbose catalogue when that same run finishes", async () => {
    const discovery = await discoverOpencodeModels(fakeBin(SLOW_VERBOSE(1)), { timeoutMs: 200, detailsTimeoutMs: 10_000 });
    expect(discovery.detailed).toBe(false);
    expect(discovery.models.map((m) => [m.id, m.contextWindow, m.effortLevels])).toEqual([["opencode/a", undefined, []]]);
    const details = await discovery.details;
    expect(details?.map((m) => [m.id, m.contextWindow, m.effortLevels])).toEqual([["opencode/a", 4096, ["high"]]]);
    // One --verbose run, not a retry: the slow one was left to finish.
    expect(calls()).toEqual(["models --verbose", "api model.list --standalone", "models --standalone"]);
  });

  it("hands over nothing when the run outlives the details timeout too", async () => {
    const discovery = await discoverOpencodeModels(fakeBin(SLOW_VERBOSE(5)), { timeoutMs: 100, detailsTimeoutMs: 400 });
    expect(discovery.models.map((m) => m.id)).toEqual(["opencode/a"]);
    expect(await discovery.details).toBeUndefined();
  });

  it("has no details to wait for when the API answered with records meanwhile, and stops the slow run", async () => {
    const api = path.join(__dirname, "fixtures", "opencode-api-model-list.json");
    const pidFile = path.join(dir, "verbose.pid");
    const bin = fakeBin([
      `if [ "$2" = "--verbose" ]; then echo $$ > "${pidFile}"; exec sleep 30; fi`,
      `if [ "$1 $2 $3" = "api model.list --standalone" ]; then cat "${api}"; exit 0; fi`,
      "echo opencode/plain",
    ].join("\n"));
    const discovery = await discoverOpencodeModels(bin, { timeoutMs: 100, detailsTimeoutMs: 60_000 });
    expect(discovery.detailed).toBe(true);
    expect(discovery.details).toBeUndefined();
    expect(discovery.models.some((m) => m.contextWindow !== undefined)).toBe(true);
    const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
    const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    for (let i = 0; i < 40 && alive(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(alive()).toBe(false);
  });

  it("has no details to wait for when --verbose finished in time", async () => {
    const discovery = await discoverOpencodeModels(fakeBin(SLOW_VERBOSE(0)), { timeoutMs: 5_000 });
    expect(discovery.detailed).toBe(true);
    expect(discovery.details).toBeUndefined();
    expect(calls()).toEqual(["models --verbose"]);
  });
});

describe("discoverOpencodeModels on OpenCode 2.x", () => {
  const API_LIST = path.join(__dirname, "fixtures", "opencode-api-model-list.json");
  // 2.0.29: no `--verbose`, and the records come from `api model.list --standalone`.
  const v2 = (api: string) => fakeBin([
    'if [ "$2" = "--verbose" ]; then echo "Unrecognized flag: --verbose in command opencode models" >&2; exit 1; fi',
    `if [ "$1 $2 $3" = "api model.list --standalone" ]; then ${api}; fi`,
    "printf 'opencode/alpha\\nopencode/beta\\n'",
  ].join("\n"));

  it("takes windows and variants from the server API, and runs no plain list", async () => {
    const models = (await discoverOpencodeModels(v2(`cat "${API_LIST}"; exit 0`))).models;
    expect(models.map((m) => [m.id, m.supportsEffort ? m.effortLevels : null, m.contextWindow])).toEqual([
      ["opencode/big-pickle", null, 200000],
      ["opencode/deepseek-v4.1-flash-free", ["low", "high", "max"], 200000],
      ["opencode/space-bunny-free", ["low", "medium", "high", "xhigh", "max"], 1048576],
    ]);
    expect(calls()).toEqual(["models --verbose", "api model.list --standalone"]);
  });

  it("falls back to the plain list when the API run fails", async () => {
    expect((await discoverOpencodeModels(v2(`cat "${API_LIST}"; exit 1`))).models.map((m) => m.id)).toEqual(["opencode/alpha", "opencode/beta"]);
    expect(calls()).toEqual(["models --verbose", "api model.list --standalone", "models --standalone"]);
  });

  it("falls back to the plain list when the API answers with something else", async () => {
    for (const answer of ['echo "not json"; exit 0', `echo '{"data":[]}'; exit 0`]) {
      fs.rmSync(log, { force: true });
      const models = (await discoverOpencodeModels(v2(answer))).models;
      expect(models.map((m) => [m.id, m.supportsEffort])).toEqual([["opencode/alpha", false], ["opencode/beta", false]]);
    }
  });
});

describe("discoverOpencodeModels environment", () => {
  // Records the variable on every run, then behaves like a 2.x whose API gives
  // nothing: `--verbose` is rejected, `api model.list` fails and the plain list
  // needs `--standalone`, so three spawns are made.
  const RECORDS_ENV = [
    'echo "DISABLE_FFF=${OPENCODE_DISABLE_FFF-unset} GATEWAY_ONLY=${GATEWAY_ONLY-unset}" >> "$ENV_LOG"',
    'if [ "$2" = "--verbose" ]; then exit 1; fi',
    'if [ "$2" != "--standalone" ]; then exit 1; fi',
    "echo opencode/alpha",
  ].join("\n");

  afterEach(() => vi.unstubAllEnvs());

  it("starts every run with the env it is given, not the gateway's", async () => {
    vi.stubEnv("GATEWAY_ONLY", "leaked");
    const envLog = path.join(dir, "env.log");
    const { models } = await discoverOpencodeModels(fakeBin(RECORDS_ENV), {
      env: { PATH: process.env.PATH ?? "", ENV_LOG: envLog, OPENCODE_DISABLE_FFF: "1" },
    });
    expect(models.map((m) => m.id)).toEqual(["opencode/alpha"]);
    expect(fs.readFileSync(envLog, "utf8").trim().split("\n")).toEqual(Array(3).fill("DISABLE_FFF=1 GATEWAY_ONLY=unset"));
  });

  it("inherits the gateway's env when none is given", async () => {
    vi.stubEnv("ENV_LOG", path.join(dir, "env.log"));
    vi.stubEnv("GATEWAY_ONLY", "inherited");
    await discoverOpencodeModels(fakeBin(RECORDS_ENV));
    expect(fs.readFileSync(path.join(dir, "env.log"), "utf8").trim().split("\n")[0]).toBe("DISABLE_FFF=unset GATEWAY_ONLY=inherited");
  });
});

describe("discoverOpencodeModels reads stdout only", () => {
  it("keeps a model's window when stderr writes between the lines of its record", async () => {
    const bin = fakeBin([
      "echo opencode/first",
      "echo '{'",
      "echo 'warning: slow provider lookup' >&2",
      "echo '  \"limit\": { \"context\": 64000 }'",
      "echo '}'",
      "echo opencode/second",
      "echo '{'",
      "echo '  \"limit\": { \"context\": 8000 }'",
      "echo 'opencode/not-a-model-from-stderr' >&2",
      "echo '}'",
    ].join("\n"));
    const models = (await discoverOpencodeModels(bin)).models;
    expect(models.map((m) => [m.id, m.contextWindow])).toEqual([["opencode/first", 64000], ["opencode/second", 8000]]);
  });

  it("does not take a model from stderr", async () => {
    const bin = fakeBin('echo "opencode/from-stderr" >&2\nexit 0');
    expect((await discoverOpencodeModels(bin)).models).toEqual([]);
  });
});

describe("withConfiguredOverrides", () => {
  const discovered = (): ModelInfo[] => [
    { id: "opencode/a", label: "a", supportsEffort: false, effortLevels: [], contextWindow: 200_000 },
    { id: "opencode/b", label: "b", supportsEffort: false, effortLevels: [] },
  ];
  const block = (...windows: Array<[string, number]>): EngineModelsConfig =>
    ({ models: windows.map(([id, contextWindow]) => ({ id, label: id, contextWindow })) }) as unknown as EngineModelsConfig;

  it("applies a positive configured window", () => {
    const out = withConfiguredOverrides(discovered(), block(["opencode/a", 128_000], ["opencode/b", 32_000]));
    expect(out.map((m) => m.contextWindow)).toEqual([128_000, 32_000]);
  });

  it("ignores a window of 0, a negative one, NaN or Infinity, keeping the discovered one", () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const out = withConfiguredOverrides(discovered(), block(["opencode/a", bad], ["opencode/b", bad]));
      expect(out.map((m) => m.contextWindow)).toEqual([200_000, undefined]);
    }
  });
});

describe("withConfiguredOverrides effort levels", () => {
  const discovered = (): ModelInfo[] => [
    { id: "opencode/a", label: "a", supportsEffort: true, effortLevels: ["high"] },
    { id: "opencode/b", label: "b", supportsEffort: false, effortLevels: [] },
  ];
  const entries = (...models: Array<Record<string, unknown>>): EngineModelsConfig => ({ models }) as unknown as EngineModelsConfig;

  it("lets a configured list win over the discovered one, and with supportsEffort: true give a model without any its own", () => {
    const out = withConfiguredOverrides(discovered(), entries(
      { id: "opencode/a", effortLevels: ["low", "high"] },
      { id: "opencode/b", supportsEffort: true, effortLevels: ["medium"], contextWindow: 9000 },
    ));
    expect(out).toEqual([
      { id: "opencode/a", label: "a", supportsEffort: true, effortLevels: ["low", "high"] },
      { id: "opencode/b", label: "b", supportsEffort: true, effortLevels: ["medium"], contextWindow: 9000 },
    ]);
  });

  it("does not turn effort on for a model without it from a list alone, as a block with no discovery does not", () => {
    const out = withConfiguredOverrides(discovered(), entries({ id: "opencode/b", effortLevels: ["medium"], contextWindow: 9000 }));
    expect(out[1]).toEqual({ id: "opencode/b", label: "b", supportsEffort: false, effortLevels: [], contextWindow: 9000 });
  });

  it("keeps the discovered levels when the configured list names none", () => {
    for (const effortLevels of [[], [""], undefined, "high"]) {
      expect(withConfiguredOverrides(discovered(), entries({ id: "opencode/a", effortLevels }))).toEqual(discovered());
    }
  });

  it("switches effort off for a model configured with supportsEffort: false", () => {
    const out = withConfiguredOverrides(discovered(), entries({ id: "opencode/a", supportsEffort: false, effortLevels: ["low"] }));
    expect(out[0]).toEqual({ id: "opencode/a", label: "a", supportsEffort: false, effortLevels: [] });
  });

  it("does not add a model the discovery did not list", () => {
    expect(withConfiguredOverrides(discovered(), entries({ id: "opencode/c", effortLevels: ["high"] }))).toEqual(discovered());
  });
});
