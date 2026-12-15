import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

// The auth ledger freezes its path from HUNDREDFOLD_HOME at import; give this suite its own.
const TEST_HOME = path.join(os.tmpdir(), "hundredfold-engine-logins-test");
vi.mock("../paths.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../paths.js")>()),
  HUNDREDFOLD_HOME: path.join(os.tmpdir(), "hundredfold-engine-logins-test"),
}));

// Which CLIs this machine has is not what these tests are about: every engine counts as installed unless one says otherwise.
vi.mock("../models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../models.js")>()),
  engineAvailable: () => true,
}));

import { noteClaudeAuthFailure } from "../claude-auth-outage.js";
import {
  FIRST_READ_PENDING,
  claudeLoginVerdict,
  codexFactsFromAuthJson,
  codexLoginVerdict,
  collectEngineLogins,
  enginesOnRemoteHosts,
  isLoginRefusal,
  loginOutageScope,
  opencodeFactsFromAuthJson,
  installedEngineNames,
  registerRemoteLoginReader,
  UNREACHABLE,
  type EngineLogin,
  type RemoteLoginFacts,
} from "../engine-logins.js";
import type { ClaudeAccountInfo } from "../engine-limits-accounts.js";
import type { Employee, HundredfoldConfig } from "../types.js";

const NOW = new Date("2026-12-12T12:00:00.000Z");
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const SECRETS = ["sk-ant-oat01-ACCESS", "sk-ant-ort01-REFRESH", "sk-live-APIKEY", "eyJ.jwt.ACCESS", "rt-codex-REFRESH"];
const config = { engines: { default: "claude" } } as unknown as HundredfoldConfig;
const DEFAULT_ACCOUNT: ClaudeAccountInfo = { key: "claude", label: "claude", location: { kind: "local" }, profile: null, employees: [] };

let dir: string;
const env = (): NodeJS.ProcessEnv => ({ CODEX_HOME: path.join(dir, "codex"), XDG_DATA_HOME: path.join(dir, "data"), HOME: dir });

function writeClaude(configDir: string, oauth: Record<string, unknown> | undefined): void {
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, ".credentials.json"), JSON.stringify(oauth ? { claudeAiOauth: oauth } : { other: true }));
}

function claudePair(refreshIn: number | undefined, accessIn = 6 * HOUR): Record<string, unknown> {
  return {
    accessToken: SECRETS[0], refreshToken: SECRETS[1], expiresAt: NOW.getTime() + accessIn,
    ...(refreshIn === undefined ? {} : { refreshTokenExpiresAt: NOW.getTime() + refreshIn }),
  };
}

beforeEach(() => {
  fs.rmSync(TEST_HOME, { recursive: true, force: true });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "logins-fixture-"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "claude"));
  vi.stubEnv("CLAUDE_CODE_OAUTH_TOKEN", "");
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  registerRemoteLoginReader(undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  registerRemoteLoginReader(undefined);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(TEST_HOME, { recursive: true, force: true });
});

const byKey = (logins: EngineLogin[], key: string): EngineLogin => {
  const found = logins.find((login) => login.key === key);
  if (!found) throw new Error(`no login ${key} in ${logins.map((l) => l.key).join(", ")}`);
  return found;
};

describe("claudeLoginVerdict", () => {
  it("ok far from the refresh expiry, expiring inside the window, expired past it — each with the stated date", () => {
    const far = claudeLoginVerdict({ state: "ok", refreshExpiresAt: NOW.getTime() + 20 * DAY }, NOW);
    expect(far).toMatchObject({ state: "ok", auth: "oauth", expiresAt: new Date(NOW.getTime() + 20 * DAY).toISOString() });
    expect(claudeLoginVerdict({ state: "access-expired", refreshExpiresAt: NOW.getTime() + 47 * HOUR }, NOW).state).toBe("expiring");
    const gone = claudeLoginVerdict({ state: "refresh-expired", refreshExpiresAt: NOW.getTime() - HOUR }, NOW);
    expect(gone).toMatchObject({ state: "expired", expiresAt: new Date(NOW.getTime() - HOUR).toISOString() });
  });

  it("never invents a date: no stated expiry, no expiresAt", () => {
    expect(claudeLoginVerdict({ state: "ok" }, NOW)).not.toHaveProperty("expiresAt");
    expect(claudeLoginVerdict({ state: "env" }, NOW)).toMatchObject({ state: "ok", auth: "env" });
    expect(claudeLoginVerdict({ state: "env" }, NOW)).not.toHaveProperty("expiresAt");
  });

  it("a missing file is expired; a shape it cannot read is unknown", () => {
    expect(claudeLoginVerdict({ state: "missing" }, NOW).state).toBe("expired");
    expect(claudeLoginVerdict({ state: "unknown" }, NOW).state).toBe("unknown");
  });
});

describe("collectEngineLogins: Claude", () => {
  it("reads the default login, a named profile and a remote login, each on its own", async () => {
    writeClaude(path.join(dir, "claude"), claudePair(20 * DAY));
    const workDir = path.join(dir, "claude-work");
    writeClaude(workDir, claudePair(10 * HOUR));
    const accounts: ClaudeAccountInfo[] = [
      DEFAULT_ACCOUNT,
      { key: "claude:work", label: "work", location: { kind: "local" }, profile: { dir: workDir, key: "work" }, employees: [] },
      { key: "claude@dev@buildbox", label: "dev@buildbox", location: { kind: "remote", host: "buildbox" }, profile: null, remote: { destination: "dev@buildbox" }, employees: [] },
    ];
    const remote: RemoteLoginFacts = { claude: { "": { found: true, hasAccess: true, hasRefresh: true, refreshExpiresAt: NOW.getTime() + 5 * DAY } } };
    registerRemoteLoginReader(async (request) => (request.destination === "dev@buildbox" ? remote : undefined));

    const logins = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: accounts, employees: [], env: env() });

    expect(byKey(logins, "claude")).toMatchObject({ engine: "claude", account: "default", location: "local", state: "ok", expiresAt: new Date(NOW.getTime() + 20 * DAY).toISOString() });
    expect(byKey(logins, "claude:work")).toMatchObject({ account: "work", state: "expiring", location: "local" });
    expect(byKey(logins, "claude@dev@buildbox")).toMatchObject({ host: "buildbox", location: "remote", state: "ok", expiresAt: new Date(NOW.getTime() + 5 * DAY).toISOString() });
    for (const login of logins) expect(login.checkedAt).toBe(NOW.toISOString());
  });

  it("an unreachable remote host is unknown, never ok and never expired", async () => {
    const accounts: ClaudeAccountInfo[] = [
      { key: "claude@dev@buildbox", label: "dev@buildbox", location: { kind: "remote", host: "buildbox" }, profile: null, remote: { destination: "dev@buildbox" }, employees: [] },
    ];
    registerRemoteLoginReader(async () => undefined);
    const [login] = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: accounts, employees: [], env: env() });
    expect(login).toMatchObject({ state: "unknown", detail: UNREACHABLE });
    expect(login).not.toHaveProperty("expiresAt");

    registerRemoteLoginReader(async () => { throw new Error("ssh blew up"); });
    const [thrown] = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: accounts, employees: [], env: env() });
    expect(thrown.state).toBe("unknown");
  });

  it("a remote host with no credentials file is unknown, not signed out: it may authenticate by an environment token", async () => {
    const accounts: ClaudeAccountInfo[] = [
      { key: "claude@dev@buildbox", label: "dev@buildbox", location: { kind: "remote", host: "buildbox" }, profile: null, remote: { destination: "dev@buildbox" }, employees: [] },
    ];
    registerRemoteLoginReader(async () => ({ claude: { "": { found: false, hasAccess: false, hasRefresh: false } } }));
    const [login] = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: accounts, employees: [], env: env() });
    expect(login.state).toBe("unknown");
    expect(login.detail).toContain("environment token");
  });

  it("a default login that no employee runs on is listed as unknown, not as a fault; a used or declared one is judged", async () => {
    const used: ClaudeAccountInfo = { ...DEFAULT_ACCOUNT, employees: ["dev"] };
    const [unused] = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: [DEFAULT_ACCOUNT], employees: [], env: env() });
    expect(unused).toMatchObject({ state: "unknown", detail: "Not signed in, and no employee runs on this login." });
    const [judged] = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: [used], employees: [], env: env() });
    expect(judged.state).toBe("expired");
  });

  it("a host whose first read is still under way is unknown and says so, not that it did not answer", async () => {
    const accounts: ClaudeAccountInfo[] = [
      { key: "claude@dev@buildbox", label: "dev@buildbox", location: { kind: "remote", host: "buildbox" }, profile: null, remote: { destination: "dev@buildbox" }, employees: [] },
    ];
    registerRemoteLoginReader(async () => "pending");
    const [login] = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: accounts, employees: [], env: env() });
    expect(login).toMatchObject({ state: "unknown", detail: FIRST_READ_PENDING });
  });

  it("a Claude outage in the ledger makes a working-looking login refused; an expired one stays expired", async () => {
    writeClaude(path.join(dir, "claude"), claudePair(20 * DAY));
    noteClaudeAuthFailure("local", "authentication_failed", undefined, NOW);
    const [refused] = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: [DEFAULT_ACCOUNT], employees: [], env: env() });
    expect(refused.state).toBe("refused");

    writeClaude(path.join(dir, "claude"), { ...claudePair(undefined), refreshTokenExpiresAt: NOW.getTime() - HOUR });
    const [expired] = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: [{ ...DEFAULT_ACCOUNT, employees: ["dev"] }], employees: [], env: env() });
    expect(expired.state).toBe("expired");
  });

  it("returns no token, refresh secret or key anywhere", async () => {
    writeClaude(path.join(dir, "claude"), claudePair(20 * DAY));
    const logins = await collectEngineLogins(config, ["claude"], { now: NOW, claudeAccounts: [DEFAULT_ACCOUNT], employees: [], env: env() });
    const text = JSON.stringify(logins);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  });
});

describe("collectEngineLogins: Codex", () => {
  const home = () => path.join(dir, "codex");

  it("ChatGPT sign-in is oauth with no date; an API key says so; nothing on disk is unknown, not expired", async () => {
    fs.mkdirSync(home(), { recursive: true });
    fs.writeFileSync(path.join(home(), "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: SECRETS[3], refresh_token: SECRETS[4] }, last_refresh: "2026-12-01T00:00:00Z" }));
    let [login] = await collectEngineLogins(config, ["codex"], { now: NOW, employees: [], env: env() });
    expect(login).toMatchObject({ key: "codex", auth: "oauth", state: "ok" });
    expect(login).not.toHaveProperty("expiresAt");

    fs.writeFileSync(path.join(home(), "auth.json"), JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: SECRETS[2] }));
    [login] = await collectEngineLogins(config, ["codex"], { now: NOW, employees: [], env: env() });
    expect(login).toMatchObject({ auth: "api-key", state: "ok" });
    expect(login.detail).toContain("no expiry");
    expect(JSON.stringify(login)).not.toContain(SECRETS[2]);

    fs.rmSync(path.join(home(), "auth.json"));
    [login] = await collectEngineLogins(config, ["codex"], { now: NOW, employees: [], env: env() });
    expect(login.state).toBe("unknown");
  });

  it("an auth.json with no login in it is expired", () => {
    expect(codexLoginVerdict(codexFactsFromAuthJson(JSON.stringify({ auth_mode: "chatgpt", tokens: {} }))).state).toBe("expired");
  });

  it("a remote host's Codex login is read over the registered reader, and unknown when it is not reached", async () => {
    const remoteDev = { name: "r", department: "d", rank: "senior", engine: "codex", persona: "", remoteHost: "buildbox", remoteUser: "dev" } as Employee;
    registerRemoteLoginReader(async () => ({ claude: {}, codex: { found: true, mode: "chatgpt", hasTokens: true } }));
    let logins = await collectEngineLogins(config, ["codex"], { now: NOW, employees: [remoteDev], env: env() });
    expect(byKey(logins, "codex@dev@buildbox")).toMatchObject({ host: "buildbox", location: "remote", state: "ok", auth: "oauth" });

    registerRemoteLoginReader(async () => undefined);
    logins = await collectEngineLogins(config, ["codex"], { now: NOW, employees: [remoteDev], env: env() });
    expect(byKey(logins, "codex@dev@buildbox").state).toBe("unknown");
  });
});

describe("collectEngineLogins: opencode", () => {
  function writeDatabase(rows: { id: string; provider: string; value: Record<string, unknown>; active?: number }[]): void {
    const file = path.join(dir, "data", "opencode", "opencode.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const db = new Database(file);
    db.exec("CREATE TABLE credential (id text PRIMARY KEY, integration_id text, label text NOT NULL, value text NOT NULL, connector_id text, method_id text, active integer, time_created integer NOT NULL, time_updated integer NOT NULL)");
    const insert = db.prepare("INSERT INTO credential (id, integration_id, label, value, active, time_created, time_updated) VALUES (?, ?, 'l', ?, ?, 1, 1)");
    for (const row of rows) insert.run(row.id, row.provider, JSON.stringify(row.value), row.active ?? 1);
    db.close();
  }

  it("lists every stored credential as its own login: OAuth with no login date, API keys plainly without one", async () => {
    writeDatabase([
      { id: "a", provider: "opencode", value: { type: "oauth", refresh: "rt-x", access: "at-x", expires: NOW.getTime() + HOUR } },
      { id: "b", provider: "opencode-go", value: { type: "key", key: SECRETS[2] } },
    ]);
    const logins = await collectEngineLogins(config, ["opencode"], { now: NOW, employees: [], env: env(), health: {} });
    expect(byKey(logins, "opencode/opencode")).toMatchObject({ auth: "oauth", state: "ok", account: "opencode" });
    expect(byKey(logins, "opencode/opencode")).not.toHaveProperty("expiresAt");
    expect(byKey(logins, "opencode/opencode-go")).toMatchObject({ auth: "api-key", state: "ok" });
    expect(byKey(logins, "opencode/opencode-go").detail).toContain("no expiry");
    expect(JSON.stringify(logins)).not.toContain(SECRETS[2]);
  });

  it("reads opencode 1.x's auth.json when there is no database", async () => {
    const file = path.join(dir, "data", "opencode", "auth.json");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ openrouter: { type: "api", key: SECRETS[2] } }));
    const logins = await collectEngineLogins(config, ["opencode"], { now: NOW, employees: [], env: env(), health: {} });
    expect(byKey(logins, "opencode/openrouter")).toMatchObject({ auth: "api-key", state: "ok" });
    expect(opencodeFactsFromAuthJson("{")).toEqual([]);
  });

  it("a provider the health store holds out for an auth failure is refused", async () => {
    writeDatabase([{ id: "b", provider: "opencode-go", value: { type: "key", key: SECRETS[2] } }]);
    const health = { "opencode/opencode-go": { state: "exhausted" as const, failureClass: "auth" as const, reason: "401 invalid key", observedAt: NOW.toISOString() } };
    const logins = await collectEngineLogins(config, ["opencode"], { now: NOW, employees: [], env: env(), health });
    expect(byKey(logins, "opencode/opencode-go").state).toBe("refused");
  });

  it("a refusal stamped with this machine's own name counts, and one stamped with another host's does not", async () => {
    writeDatabase([{ id: "b", provider: "opencode-go", value: { type: "key", key: SECRETS[2] } }]);
    const record = { state: "exhausted" as const, failureClass: "auth" as const, reason: "401", observedAt: NOW.toISOString() };
    const own = await collectEngineLogins(config, ["opencode"], { now: NOW, employees: [], env: env(), health: { "opencode/opencode-go": { ...record, host: os.hostname() } } });
    expect(byKey(own, "opencode/opencode-go").state).toBe("refused");
    const other = await collectEngineLogins(config, ["opencode"], { now: NOW, employees: [], env: env(), health: { "opencode/opencode-go": { ...record, host: "some-other-host" } } });
    expect(byKey(other, "opencode/opencode-go").state).toBe("ok");
  });

  it("nothing stored is unknown", async () => {
    const [login] = await collectEngineLogins(config, ["opencode"], { now: NOW, employees: [], env: env(), health: {} });
    expect(login.state).toBe("unknown");
  });
});

describe("collectEngineLogins: engines whose login is not read", () => {
  it("are unknown with the reason, until a turn on them is refused", async () => {
    const [login] = await collectEngineLogins(config, ["grok"], { now: NOW, employees: [], env: env() });
    expect(login).toMatchObject({ key: "grok", engine: "grok", state: "unknown", auth: "unknown" });
    expect(login.detail).toContain("no expiry is known");

    noteClaudeAuthFailure(loginOutageScope("grok"), "401 unauthorized", undefined, NOW);
    const [refused] = await collectEngineLogins(config, ["grok"], { now: NOW, employees: [], env: env() });
    expect(refused.state).toBe("refused");
  });
});

describe("where an engine is installed", () => {
  const remote = (engine: string, extra: Partial<Employee> = {}) => ({ name: "r", department: "d", rank: "senior", engine, persona: "", remoteHost: "buildbox", remoteUser: "dev", ...extra }) as Employee;
  const both = async (from: HundredfoldConfig, engines: string[], options: Parameters<typeof collectEngineLogins>[2] & { employees: Employee[]; onGateway: (engine: string) => boolean }) => {
    const logins = await collectEngineLogins(from, engines, options);
    return { logins, installed: installedEngineNames(from, engines, options.employees, options.claudeAccounts ?? [], options.onGateway) };
  };
  const read = (engines: string[], employees: Employee[], onGateway: string[]) =>
    both(config, engines, { now: NOW, employees, env: env(), onGateway: (engine) => onGateway.includes(engine) });
  const answers = (installed: string[]) => registerRemoteLoginReader(async () => ({ claude: {}, installed }));
  const keys = (logins: EngineLogin[]) => logins.map((login) => login.key);

  it("lists no login for an engine installed nowhere, even with a credential left on disk", async () => {
    fs.mkdirSync(path.join(dir, "codex"), { recursive: true });
    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "apikey" }));
    const reading = await read(["codex", "grok"], [], []);
    expect(reading.logins).toEqual([]);
    expect([...reading.installed]).toEqual([]);
  });

  it("an engine installed only on a remote host is listed for that host alone", async () => {
    answers(["musecode"]);
    const reading = await read(["musecode"], [remote("musecode")], []);
    expect(keys(reading.logins)).toEqual(["musecode@dev@buildbox"]);
    expect(reading.installed.has("musecode")).toBe(true);
  });

  it("an engine a host has that nobody there runs is listed there only when the gateway lacks it", async () => {
    answers(["pi"]);
    const employees = [remote("claude")];
    expect(keys((await read(["pi"], employees, [])).logins)).toEqual(["pi@dev@buildbox"]);
    expect(keys((await read(["pi"], employees, ["pi"])).logins)).toEqual(["pi"]);
  });

  it("a host that does not answer keeps what employees there run, chains included, and nothing else", async () => {
    registerRemoteLoginReader(async () => undefined);
    const reading = await read(["musecode", "pi", "grok"], [remote("musecode", { fallback: [{ engine: "pi" }] })], []);
    expect([...reading.installed].sort()).toEqual(["musecode", "pi"]);
  });

  it("a host that stops answering keeps what it last said it had", async () => {
    let answer: RemoteLoginFacts | undefined = { claude: {}, installed: ["pi"] };
    registerRemoteLoginReader(async () => answer);
    await read(["pi"], [remote("claude")], []);
    answer = undefined;
    expect((await read(["pi"], [remote("claude")], [])).installed.has("pi")).toBe(true);
  });

  it("a host that says it lacks an engine employees run there does not count as having it", async () => {
    answers(["claude"]);
    const reading = await read(["musecode"], [remote("musecode")], []);
    expect(reading.logins).toEqual([]);
    expect(reading.installed.has("musecode")).toBe(false);
  });

  it("a remote Claude login is left out when its host has no claude, and the gateway's when the gateway has none", async () => {
    const info: ClaudeAccountInfo = { key: "claude:r", label: "dev@buildbox", location: { kind: "remote", host: "buildbox" }, profile: null, remote: { destination: "dev@buildbox" }, employees: ["r"] };
    const options = { now: NOW, employees: [remote("claude")], claudeAccounts: [DEFAULT_ACCOUNT, info], env: env() };
    answers([]);
    expect(keys(await collectEngineLogins(config, ["claude"], { ...options, onGateway: () => true }))).toEqual(["claude"]);
    answers(["claude"]);
    expect(keys(await collectEngineLogins(config, ["claude"], { ...options, onGateway: () => false }))).toEqual(["claude:r"]);
  });

  it("a chain link with no remote support is never counted on a remote host", async () => {
    const chained = { engines: { default: "claude", claude: { fallback: ["codex"] } } } as unknown as HundredfoldConfig;
    const options = { now: NOW, employees: [remote("claude")], env: env(), onGateway: () => false };
    registerRemoteLoginReader(async () => ({ claude: {}, installed: ["claude", "codex"], codex: { found: true, mode: "chatgpt", tokens: {} } }));
    let found = await both(chained, ["codex"], options);
    expect(found.logins).toEqual([]);
    expect(found.installed.has("codex")).toBe(false);
    registerRemoteLoginReader(async () => undefined);
    found = await both(chained, ["codex"], options);
    expect(found.logins).toEqual([]);
    expect(found.installed.has("codex")).toBe(false);
  });

  it("a host that stops answering keeps the sign-in it last showed", async () => {
    let answer: RemoteLoginFacts | undefined = { claude: {}, installed: ["opencode"], opencode: [{ provider: "openrouter", type: "api" }] };
    registerRemoteLoginReader(async () => answer);
    const signedIn = async () => (await read(["opencode"], [remote("claude")], [])).logins.map((login) => [login.key.split("@")[0], login.signedIn ?? false]);
    expect(await signedIn()).toEqual([["opencode/openrouter", true]]);
    answer = undefined;
    expect(await signedIn()).toEqual([["opencode", true]]);
    // A later answer with no credential is news, not something to remember over.
    answer = { claude: {}, installed: ["opencode"], opencode: [] };
    expect(await signedIn()).toEqual([["opencode", false]]);
    answer = undefined;
    expect(await signedIn()).toEqual([["opencode", false]]);
  });

  it("says which engines a remote host has or may have, without asking one", async () => {
    const employees = [remote("claude")];
    expect([...enginesOnRemoteHosts(config, employees)].sort()).toEqual(["claude", "musecode", "opencode", "pi"]);
    answers(["claude", "pi"]);
    await read(["claude"], employees, []);
    expect([...enginesOnRemoteHosts(config, employees)].sort()).toEqual(["claude", "pi"]);
    expect([...enginesOnRemoteHosts(config, [])]).toEqual([]);
  });

  it("marks a login signed in only where something shows a sign-in", async () => {
    const signedIn = async (engine: string, extra: NodeJS.ProcessEnv = {}) =>
      (await collectEngineLogins(config, [engine], { now: NOW, employees: [], env: { ...env(), ...extra }, claudeAccounts: [DEFAULT_ACCOUNT] }))[0]!.signedIn ?? false;
    for (const engine of ["claude", "codex", "opencode", "grok", "hermes"]) expect([engine, await signedIn(engine)]).toEqual([engine, false]);
    expect(await signedIn("grok", { XAI_API_KEY: "k" })).toBe(true);
    fs.mkdirSync(path.join(dir, "codex"), { recursive: true });
    fs.writeFileSync(path.join(dir, "codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: {} }));
    expect(await signedIn("codex")).toBe(true);
    writeClaude(path.join(dir, "claude"), claudePair(90 * DAY));
    expect(await signedIn("claude")).toBe(true);
    noteClaudeAuthFailure(loginOutageScope("hermes"), "401 unauthorized", undefined, NOW);
    expect(await signedIn("hermes")).toBe(true);
  });
});

describe("isLoginRefusal", () => {
  it("matches a dead login", () => {
    expect(isLoginRefusal("Request failed: 401 Unauthorized")).toBe(true);
    expect(isLoginRefusal("stream error: HTTP 401")).toBe(true);
    expect(isLoginRefusal("request failed with status code 401")).toBe(true);
    expect(isLoginRefusal("Not logged in · Please run /login")).toBe(true);
    expect(isLoginRefusal("Your session has expired, please sign in")).toBe(true);
    expect(isLoginRefusal("invalid API key provided")).toBe(true);
  });

  it("does not match a tool's or an account's ordinary failure", () => {
    expect(isLoginRefusal("403 forbidden: model not enabled for this region")).toBe(false);
    expect(isLoginRefusal("tool call failed: ENOENT")).toBe(false);
    expect(isLoginRefusal("the credential file is large")).toBe(false);
    expect(isLoginRefusal("session expired, resuming")).toBe(false);
    expect(isLoginRefusal("tool call returned 401 rows")).toBe(false);
    expect(isLoginRefusal("git push: authentication error")).toBe(false);
    expect(isLoginRefusal("token expired for gh")).toBe(false);
    expect(isLoginRefusal("invalid key 'foo' in config.json")).toBe(false);
    expect(isLoginRefusal(undefined)).toBe(false);
  });
});
