import { describe, expect, it, vi } from "vitest";
import type { Employee, HundredfoldConfig } from "../../shared/types.js";

const hoisted = vi.hoisted(() => ({ config: {} as unknown }));
vi.mock("../../shared/config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/config.js")>()),
  loadConfig: vi.fn(() => hoisted.config),
}));

import { claudeAuthScope } from "../claude-auth-watch.js";
import { claudeOutageScope } from "../../shared/engine-logins.js";
import { claudeAccountsFor } from "../../shared/engine-limits-accounts.js";

/**
 * The turn path files a Claude outage under `claudeAuthScope`; the login watch reads and writes the same ledger under
 * `claudeOutageScope`. If they disagree for a login, the Engines page misses its refusal and a told expiry is told twice.
 */
function scopes(employee: Employee, config: HundredfoldConfig): { turn: string; watch: string } {
  hoisted.config = config;
  const info = claudeAccountsFor([employee], config).find((account) => account.employees.includes(employee.name));
  if (!info) throw new Error("employee has no account");
  return { turn: claudeAuthScope(employee), watch: claudeOutageScope(info) };
}

const base = { name: "r", department: "d", rank: "senior", engine: "claude", persona: "" };
const cfg = (remote?: { claudeConfigDir?: string }) => ({ engines: { default: "claude", claude: {} }, ...(remote ? { remote } : {}) }) as unknown as HundredfoldConfig;

describe("claudeAuthScope and claudeOutageScope name the same login", () => {
  it("a remote account with its own profile directory", () => {
    const { turn, watch } = scopes({ ...base, remoteHost: "buildbox", remoteUser: "dev", remoteClaudeConfigDir: "/home/dev/.claude-work" } as Employee, cfg());
    expect(turn).toBe("dev@buildbox:/home/dev/.claude-work");
    expect(watch).toBe(turn);
  });

  it("a remote account on the shared profile directory from config", () => {
    const { turn, watch } = scopes({ ...base, remoteHost: "buildbox", remoteUser: "dev" } as Employee, cfg({ claudeConfigDir: "/home/dev/.claude-shared" }));
    expect(turn).toBe("dev@buildbox:/home/dev/.claude-shared");
    expect(watch).toBe(turn);
  });

  it("a remote account's own directory wins over the shared one, as at launch", () => {
    const { turn, watch } = scopes({ ...base, remoteHost: "buildbox", remoteClaudeConfigDir: "/home/dev/.claude-own" } as Employee, cfg({ claudeConfigDir: "/home/dev/.claude-shared" }));
    expect(turn).toBe("buildbox:/home/dev/.claude-own");
    expect(watch).toBe(turn);
  });

  it("a remote account on the host's default directory, with padded names", () => {
    const { turn, watch } = scopes({ ...base, remoteHost: " buildbox ", remoteUser: " dev ", remoteClaudeConfigDir: "  " } as Employee, cfg());
    expect(turn).toBe("dev@buildbox");
    expect(watch).toBe(turn);
  });

  it("a remote directory spelled with a trailing slash, joined to a declared account on the same directory", () => {
    const config = { engines: { default: "claude", claude: { accounts: { box: { remoteHost: "buildbox", remoteUser: "dev", configDir: "/home/dev/.claude-work" } } } } } as unknown as HundredfoldConfig;
    const { turn, watch } = scopes({ ...base, remoteHost: "buildbox", remoteUser: "dev", remoteClaudeConfigDir: "/home/dev/.claude-work/" } as Employee, config);
    expect(turn).toBe("dev@buildbox:/home/dev/.claude-work");
    expect(watch).toBe(turn);
  });

  it("a session moved onto a declared remote account", () => {
    const config = { engines: { default: "claude", claude: { accounts: { box: { remoteHost: "buildbox", remoteUser: "dev", configDir: "/home/dev/.claude-b/" } } } } } as unknown as HundredfoldConfig;
    hoisted.config = config;
    const employee = { ...base, remoteHost: "buildbox", remoteUser: "dev" } as Employee;
    const info = claudeAccountsFor([employee], config).find((account) => account.remote?.configDir?.startsWith("/home/dev/.claude-b"));
    if (!info) throw new Error("no declared account");
    const turn = claudeAuthScope(employee, { transportMeta: { engineOverride: { originalAccount: "claude@dev@buildbox", substituteAccount: info.key, substituteConfigDir: "/home/dev/.claude-b" } } as never });
    expect(turn).toBe("dev@buildbox:/home/dev/.claude-b");
    expect(claudeOutageScope(info)).toBe(turn);
  });

  it("a local named profile and the default login", () => {
    const named = scopes({ ...base, claudeConfigDir: "/home/me/.claude-work" } as Employee, cfg());
    expect(named.turn).toMatch(/^local:[0-9a-f]{8}$/);
    expect(named.watch).toBe(named.turn);
    const local = scopes(base as Employee, cfg());
    expect(local.turn).toBe("local");
    expect(local.watch).toBe(local.turn);
  });
});
