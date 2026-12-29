import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import type { HundredfoldConfig } from "../config-types.js";
import { memoryConfigured, memoryKeyEnvNames, memoryOn, memoryProblems } from "../memory-config.js";

const KEY_VAR = "TEST_MEM0_KEY";
const KEY = "m0-test-key-value";

const backend = { type: "mem0" as const, url: "http://127.0.0.1:8888", apiKey: "literal-key" };

const settings = (memory: unknown, gateway: Record<string, unknown> = { host: "127.0.0.1" }) =>
  ({ gateway, memory }) as unknown as Pick<HundredfoldConfig, "gateway" | "memory">;

describe("the memory config", () => {
  it("is off and without problems until it is asked for", () => {
    for (const memory of [undefined, null, {}, { enabled: false }, { enabled: false, backend: {} }]) {
      expect(memoryProblems(settings(memory))).toEqual([]);
      expect(memoryOn(settings(memory))).toBe(false);
    }
  });

  it("is on with sign-in, an address and a key", () => {
    expect(memoryProblems(settings({ enabled: true, backend }))).toEqual([]);
    expect(memoryOn(settings({ enabled: true, backend }))).toBe(true);
    expect(memoryOn(settings({ enabled: true, backend: { url: backend.url, apiKey: "k" } }))).toBe(true);
  });

  it.each([
    ["sign-in off", { enabled: true, backend }, { host: "127.0.0.1", authDisabled: true }, "memory needs gateway sign-in"],
    ["sign-in not required", { enabled: true, backend }, { host: "127.0.0.1", authRequired: false }, "memory needs gateway sign-in"],
    ["no backend", { enabled: true }, undefined, "memory.backend.url is missing"],
    ["no url", { enabled: true, backend: { apiKey: "k" } }, undefined, "memory.backend.url is missing"],
    ["a url that is none", { enabled: true, backend: { ...backend, url: "localhost 8888" } }, undefined, "must be an http or https address"],
    ["another scheme", { enabled: true, backend: { ...backend, url: "ftp://memory" } }, undefined, "must be an http or https address"],
    ["a password in the url", { enabled: true, backend: { ...backend, url: "http://a:b@memory" } }, undefined, "must not carry a user name or password"],
    ["no key", { enabled: true, backend: { url: backend.url } }, undefined, "memory.backend.apiKey is missing"],
    ["a key variable that is unset", { enabled: true, backend: { ...backend, apiKey: "${TEST_UNSET_MEM0_KEY}" } }, undefined, "names a variable that is not set"],
    ["another type", { enabled: true, backend: { ...backend, type: "other" } }, undefined, "memory.backend.type must be mem0"],
    ["enabled that is no boolean", { enabled: "yes", backend }, undefined, "memory.enabled must be a boolean"],
    ["no mapping", "on", undefined, "memory must be a mapping"],
  ])("stays off with %s", (_label, memory, gateway, problem) => {
    const config = settings(memory, gateway);
    expect(memoryProblems(config).join("; ")).toContain(problem);
    expect(memoryOn(config)).toBe(false);
  });

  it("tells a process that lacks the key's variable that memory is on, and the gateway that it is not", () => {
    const config = settings({ enabled: true, backend: { ...backend, apiKey: "${TEST_UNSET_MEM0_KEY}" } });
    expect(memoryConfigured(config)).toBe(true);
    expect(memoryOn(config)).toBe(false);
    expect(memoryConfigured(settings({ enabled: true }))).toBe(false);
    expect(memoryConfigured(settings({ enabled: false, backend }))).toBe(false);
  });

  it("names the key's variable whether or not memory is on", () => {
    expect(memoryKeyEnvNames({ enabled: true, backend: { apiKey: "${MEM0_API_KEY}" } })).toEqual(["MEM0_API_KEY"]);
    expect(memoryKeyEnvNames({ enabled: false, backend: { apiKey: "$MEM0_API_KEY" } })).toEqual(["MEM0_API_KEY"]);
    expect(memoryKeyEnvNames({ backend: { apiKey: "literal" } })).toEqual([]);
    expect(memoryKeyEnvNames(undefined)).toEqual([]);
  });
});

describe("memory.backend.apiKey", () => {
  let tmpHome: string;
  const prevHome = process.env.HUNDREDFOLD_HOME;

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-memory-key-"));
    process.env.HUNDREDFOLD_HOME = tmpHome;
    process.env[KEY_VAR] = KEY;
    vi.resetModules();
    fs.writeFileSync(path.join(tmpHome, "config.yaml"), yaml.dump({
      gateway: { port: 7799, host: "127.0.0.1" },
      engines: { default: "claude", claude: { bin: "claude", model: "opus" } },
      memory: { enabled: true, backend: { type: "mem0", url: "http://127.0.0.1:8888", apiKey: `\${${KEY_VAR}}` } },
    }));
  });

  afterEach(async () => {
    const { resetOpencodeAccountKeysForTest } = await import("../child-env.js");
    resetOpencodeAccountKeysForTest();
    delete process.env[KEY_VAR];
    if (prevHome === undefined) delete process.env.HUNDREDFOLD_HOME;
    else process.env.HUNDREDFOLD_HOME = prevHome;
    vi.resetModules();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it("is in no child's environment after the config loads, and the gateway can still resolve it", async () => {
    const { loadConfig } = await import("../config.js");
    const { buildEngineChildEnv } = await import("../child-env.js");
    const { resolveEnvVar } = await import("../env-ref.js");
    const { memoryOn: loadedOn } = await import("../memory-config.js");
    const config = loadConfig();

    expect(process.env[KEY_VAR]).toBeUndefined();
    for (const options of [{}, { scrubClaudeCode: true }, { scrubCodex: true }, { scrubOpencode: true }, { scopedSession: true }]) {
      expect(buildEngineChildEnv(process.env, options)).not.toHaveProperty(KEY_VAR);
      expect(buildEngineChildEnv({ ...process.env, [KEY_VAR]: KEY }, options)).not.toHaveProperty(KEY_VAR);
    }
    expect(resolveEnvVar(config.memory!.backend!.apiKey)).toBe(KEY);
    expect(loadedOn(config)).toBe(true);
  });

  it("is missed quietly by a process that was never given it", async () => {
    delete process.env[KEY_VAR];
    const { loadConfig } = await import("../config.js");
    const { logger } = await import("../logger.js");
    const { memoryConfigured: configured } = await import("../memory-config.js");
    const warn = vi.spyOn(logger, "warn");
    const printed = vi.spyOn(console, "log");

    expect(configured(loadConfig())).toBe(true);
    expect([...warn.mock.calls, ...printed.mock.calls].flat().join(" ")).not.toContain("memory");
  });

  it("is not in the config the API serves, and saving the mask back keeps it", async () => {
    const { configDocumentForApi, mergeConfigUpdate } = await import("../../gateway/config-payload.js");
    const { CONFIG_TOP_LEVEL_KEYS } = await import("../config.js");
    const onFile = { memory: { enabled: true, backend: { url: "http://127.0.0.1:8888", apiKey: "m0-literal-secret" } } };
    const served = configDocumentForApi(onFile, CONFIG_TOP_LEVEL_KEYS);

    expect(JSON.stringify(served)).not.toContain("m0-literal-secret");
    expect(served).toMatchObject({ memory: { backend: { apiKey: "***" } } });
    expect(mergeConfigUpdate(onFile, served)).toEqual(onFile);
  });
});
