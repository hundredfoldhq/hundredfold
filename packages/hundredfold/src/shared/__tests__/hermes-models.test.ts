import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseHermesModels, knownHermesModels, discoverHermesModels } from "../hermes-models.js";

const NEW_SESSION = {
  sessionId: "abc",
  models: {
    currentModelId: "openai-codex:gpt-5.5",
    availableModels: [
      { modelId: "openai-codex:gpt-5.5", name: "gpt-5.5", description: "Provider: OpenAI Codex • current" },
      { modelId: "openai-codex:gpt-5.4", name: "gpt-5.4", description: "Provider: OpenAI Codex" },
    ],
  },
};

describe("parseHermesModels", () => {
  it("extracts models + default from a session/new result", () => {
    const r = parseHermesModels(NEW_SESSION);
    expect(r.defaultModel).toBe("openai-codex:gpt-5.5");
    expect(r.models.map((m) => m.id)).toEqual(["openai-codex:gpt-5.5", "openai-codex:gpt-5.4"]);
    expect(r.models[0]).toMatchObject({ id: "openai-codex:gpt-5.5", label: "gpt-5.5", supportsEffort: false, effortLevels: [] });
  });
  it("returns empty discovery when models block is absent", () => {
    expect(parseHermesModels({ sessionId: "x" })).toEqual({ defaultModel: undefined, models: [] });
  });
});

describe("knownHermesModels", () => {
  it("provides a non-empty static fallback and honors a pinned id", () => {
    const r = knownHermesModels("openai-codex:gpt-5.4");
    expect(r.defaultModel).toBe("openai-codex:gpt-5.4");
    expect(r.models.length).toBeGreaterThan(0);
    expect(r.models.every((m) => m.supportsEffort === false)).toBe(true);
  });
});

describe.skipIf(process.platform === "win32")("discoverHermesModels when the child stops reading stdin", () => {
  const dirs: string[] = [];
  const uncaught: unknown[] = [];
  const record = (e: unknown) => { uncaught.push(e); };
  process.on("uncaughtException", record);
  process.on("unhandledRejection", record);

  afterEach(() => {
    uncaught.length = 0;
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  function stub(script: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-hermes-stub-"));
    dirs.push(dir);
    const bin = path.join(dir, "hermes");
    fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return bin;
  }

  const settle = () => new Promise((r) => setTimeout(r, 50));

  it("resolves empty, with no unhandled error, when the child exits without reading", async () => {
    const bin = stub("exit 0");
    for (let i = 0; i < 20; i++) {
      await expect(discoverHermesModels(bin)).resolves.toEqual({ models: [] });
    }
    await settle();
    expect(uncaught).toEqual([]);
  });

  it("resolves empty, with no unhandled error, when the child closes stdin after the handshake's first reply", async () => {
    // Reads initialize, answers it, then closes its end of stdin while staying alive: the follow-up session/new write has no reader (EPIPE).
    const bin = stub(`read line\nexec 0<&-\nprintf '{"jsonrpc":"2.0","id":1,"result":{}}\\n'\nsleep 5`);
    const started = Date.now();
    await expect(discoverHermesModels(bin)).resolves.toEqual({ models: [] });
    expect(Date.now() - started).toBeLessThan(4000);
    await settle();
    expect(uncaught).toEqual([]);
  });
});
