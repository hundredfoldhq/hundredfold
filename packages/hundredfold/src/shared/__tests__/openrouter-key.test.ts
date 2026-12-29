import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HundredfoldConfig } from "../types.js";
import { declaredOpenrouterProviders, isOpenrouterProvider, openrouterKeyFor } from "../openrouter-key.js";

const config = (accounts: Record<string, unknown> = {}) =>
  ({ engines: { default: "claude", claude: {}, opencode: { accounts } } }) as unknown as HundredfoldConfig;

const ACCOUNTS = {
  main: { provider: "openrouter" },
  second: { provider: "router-b", base: "openrouter", keyEnv: "ROUTER_B_KEY" },
  go: { provider: "opencode-go" },
};

let dataHome: string;
let processEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  dataHome = fs.mkdtempSync(path.join(os.tmpdir(), "openrouter-key-"));
  processEnv = { XDG_DATA_HOME: dataHome };
});
afterEach(() => fs.rmSync(dataHome, { recursive: true, force: true }));

function writeAuthFile(content: unknown): void {
  fs.mkdirSync(path.join(dataHome, "opencode"), { recursive: true });
  fs.writeFileSync(path.join(dataHome, "opencode", "auth.json"), JSON.stringify(content));
}

describe("which providers the OpenRouter usage endpoints cover", () => {
  it("covers openrouter and accounts cloning it, and no other provider", () => {
    const cfg = config(ACCOUNTS);
    expect(isOpenrouterProvider(cfg, "openrouter")).toBe(true);
    expect(isOpenrouterProvider(cfg, "router-b")).toBe(true);
    expect(isOpenrouterProvider(cfg, "opencode-go")).toBe(false);
    expect(declaredOpenrouterProviders(cfg)).toEqual(["openrouter", "router-b"]);
  });
});

describe("openrouterKeyFor", () => {
  it("gives an alias account the key its variable holds, and nothing when the variable is unset", () => {
    expect(openrouterKeyFor(config(ACCOUNTS), "router-b", { env: { ROUTER_B_KEY: "  alias-key  " }, processEnv })).toBe("alias-key");
    expect(openrouterKeyFor(config(ACCOUNTS), "router-b", { env: {}, processEnv })).toBeUndefined();
  });

  it("never gives an alias account the built-in key", () => {
    writeAuthFile({ openrouter: { type: "api", key: "built-in-key" } });
    expect(openrouterKeyFor(config(ACCOUNTS), "router-b", { env: {}, processEnv: { ...processEnv, OPENROUTER_API_KEY: "env-key" } })).toBeUndefined();
  });

  it("gives the built-in provider what opencode stored for it, else OPENROUTER_API_KEY", () => {
    expect(openrouterKeyFor(config(), "openrouter", { processEnv })).toBeUndefined();
    expect(openrouterKeyFor(config(), "openrouter", { processEnv: { ...processEnv, OPENROUTER_API_KEY: " env-key " } })).toBe("env-key");
    writeAuthFile({ openrouter: { type: "api", key: "stored-key" } });
    expect(openrouterKeyFor(config(), "openrouter", { processEnv: { ...processEnv, OPENROUTER_API_KEY: "env-key" } })).toBe("stored-key");
  });
});
