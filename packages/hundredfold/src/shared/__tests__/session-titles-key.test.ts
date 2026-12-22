import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";

/**
 * The chat titles' API key is named in config (`sessions.titles.apiKey: ${VAR}`). Loading the config takes the variable
 * out of the gateway's environment, so no child process inherits it, and only the title call reads it back.
 */
describe("sessions.titles.apiKey", () => {
  let tmpHome: string;
  const prevHome = process.env.HUNDREDFOLD_HOME;
  const KEY_VAR = "TEST_TITLES_KEY";
  const KEY = "sk-titles-test-value";

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-titles-key-"));
    process.env.HUNDREDFOLD_HOME = tmpHome;
    process.env[KEY_VAR] = KEY;
    vi.resetModules();
  });

  afterEach(async () => {
    const { resetOpencodeAccountKeysForTest } = await import("../child-env.js");
    resetOpencodeAccountKeysForTest();
    delete process.env[KEY_VAR];
    delete process.env.ANTHROPIC_API_KEY;
    if (prevHome === undefined) delete process.env.HUNDREDFOLD_HOME;
    else process.env.HUNDREDFOLD_HOME = prevHome;
    vi.resetModules();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  const writeConfig = (titles: Record<string, unknown>): void => {
    fs.writeFileSync(path.join(tmpHome, "config.yaml"), yaml.dump({
      gateway: { port: 7778, host: "127.0.0.1" },
      engines: { default: "claude", claude: { bin: "claude", model: "opus" } },
      sessions: { titles },
    }));
  };

  const titleReply = () => vi.fn(async () => new Response(JSON.stringify({ content: [{ type: "text", text: "Backup job fails monthly" }] }), { status: 200 }));

  it("no child env built after config load carries the key, and the title call still sends it", async () => {
    writeConfig({ provider: "claude", apiKey: `\${${KEY_VAR}}` });
    const { loadConfig } = await import("../config.js");
    const { buildEngineChildEnv, withOpencodeAccountKeys } = await import("../child-env.js");
    const { requestSessionTitle } = await import("../../sessions/title-generation.js");
    const config = loadConfig();

    expect(process.env[KEY_VAR]).toBeUndefined();
    for (const options of [{}, { scrubClaudeCode: true }, { scrubCodex: true }, { scrubOpencode: true }, { scopedSession: true }]) {
      expect(buildEngineChildEnv(process.env, options)).not.toHaveProperty(KEY_VAR);
      expect(buildEngineChildEnv({ ...process.env, [KEY_VAR]: KEY }, options)).not.toHaveProperty(KEY_VAR);
    }
    // The gateway's own successor reads it again at its own config load.
    expect(withOpencodeAccountKeys({ PATH: "/usr/bin" })[KEY_VAR]).toBe(KEY);

    const fetchImpl = titleReply();
    expect(await requestSessionTitle(config, "our nightly backup fails on the first of the month", { fetch: fetchImpl as unknown as typeof fetch })).toBe("Backup job fails monthly");
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe(KEY);
  });

  it("with no apiKey nothing is sent, even with ANTHROPIC_API_KEY in the gateway's environment, and that variable is left alone", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-bare-anthropic";
    writeConfig({ provider: "claude" });
    const { loadConfig } = await import("../config.js");
    const { requestSessionTitle } = await import("../../sessions/title-generation.js");
    const config = loadConfig();
    expect(process.env.ANTHROPIC_API_KEY).toBe("sk-bare-anthropic");
    expect(process.env[KEY_VAR]).toBe(KEY);
    const fetchImpl = titleReply();
    expect(await requestSessionTitle(config, "anything", { fetch: fetchImpl as unknown as typeof fetch })).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a literal key in apiKey is ignored, never sent", async () => {
    writeConfig({ provider: "claude", apiKey: "sk-literal-in-config" });
    const { loadConfig } = await import("../config.js");
    const { requestSessionTitle } = await import("../../sessions/title-generation.js");
    const fetchImpl = titleReply();
    expect(await requestSessionTitle(loadConfig(), "anything", { fetch: fetchImpl as unknown as typeof fetch })).toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("titles off: the variable stays the operator's ordinary variable, and turning titles off later gives it back", async () => {
    writeConfig({ provider: "off", apiKey: `\${${KEY_VAR}}` });
    const { loadConfig } = await import("../config.js");
    loadConfig();
    expect(process.env[KEY_VAR]).toBe(KEY);

    writeConfig({ provider: "claude", apiKey: `\${${KEY_VAR}}` });
    loadConfig();
    expect(process.env[KEY_VAR]).toBeUndefined();
    writeConfig({ provider: "off", apiKey: `\${${KEY_VAR}}` });
    loadConfig();
    expect(process.env[KEY_VAR]).toBe(KEY);
  });

  it("GET /api/config shows the reference redacted", async () => {
    const { sanitizeConfigForApi } = await import("../../gateway/config-payload.js");
    expect(sanitizeConfigForApi({ sessions: { titles: { apiKey: `\${${KEY_VAR}}` } } })).toEqual({ sessions: { titles: { apiKey: "***" } } });
  });
});
