import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  REMOTE_LOGIN_SCRIPT,
  cachedRemoteLoginReader,
  clearRemoteLoginCache,
  readRemoteLogins,
  remoteLoginFactsFromOutput,
  type RemoteLoginsDeps,
} from "../remote-logins.js";
import { codexLoginVerdict, type RemoteLoginRequest } from "../../shared/engine-logins.js";
import type { RemoteFacts } from "../remote-stage.js";

const SECRETS = ["sk-ant-oat01-REMOTEACCESS", "sk-ant-ort01-REMOTEREFRESH", "sk-live-REMOTEKEY", "rt-remote-codex"];
const REQUEST: RemoteLoginRequest = { destination: "dev@buildbox", claudeDirs: ["", "/srv/profiles/b"], codex: true, opencode: true };

let home: string;
beforeEach(() => {
  clearRemoteLoginCache();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "remote-logins-"));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

/** Run the real script under this machine's node with the fixture as the host's home. */
function runScript(request: RemoteLoginRequest): string {
  const res = spawnSync(process.execPath, ["-", JSON.stringify({ claudeDirs: request.claudeDirs, codex: request.codex, opencode: request.opencode, bins: request.bins })], {
    input: REMOTE_LOGIN_SCRIPT, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
    env: { PATH: process.env.PATH ?? "", HOME: home, CODEX_HOME: path.join(home, ".codex"), XDG_DATA_HOME: path.join(home, "data") },
  });
  expect(res.status).toBe(0);
  return res.stdout;
}

describe("the script a host runs", () => {
  it("prints presence and stated expiries, and never a token, key or refresh secret", () => {
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: SECRETS[0], refreshToken: SECRETS[1], expiresAt: 1_800_000_000_000, refreshTokenExpiresAt: 1_900_000_000_000 },
    }));
    fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codex", "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "a", refresh_token: SECRETS[3] } }));
    fs.mkdirSync(path.join(home, "data", "opencode"), { recursive: true });
    fs.writeFileSync(path.join(home, "data", "opencode", "auth.json"), JSON.stringify({ openrouter: { type: "api", key: SECRETS[2] }, github: { type: "oauth", access: "x", refresh: "y", expires: 5 } }));

    const stdout = runScript(REQUEST);
    for (const secret of SECRETS) expect(stdout).not.toContain(secret);
    const facts = remoteLoginFactsFromOutput(stdout, REQUEST)!;
    expect(facts.claude[""]).toEqual({ found: true, hasAccess: true, hasRefresh: true, accessExpiresAt: 1_800_000_000_000, refreshExpiresAt: 1_900_000_000_000 });
    expect(facts.claude["/srv/profiles/b"]).toEqual({ found: false, hasAccess: false, hasRefresh: false });
    expect(facts.codex).toMatchObject({ found: true, mode: "chatgpt", hasTokens: true });
    expect(facts.opencode).toEqual([{ provider: "openrouter", type: "api" }, { provider: "github", type: "oauth", accessExpiresAt: 5 }]);
  });

  it("reads an unset expiry as none, as the local reader does: 0 and negatives are not dates", () => {
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({
      claudeAiOauth: { accessToken: SECRETS[0], refreshToken: SECRETS[1], expiresAt: -5, refreshTokenExpiresAt: 0 },
    }));
    const facts = remoteLoginFactsFromOutput(runScript(REQUEST), REQUEST)!;
    expect(facts.claude[""]).toEqual({ found: true, hasAccess: true, hasRefresh: true });
  });

  it("a Codex auth.json that cannot be parsed reads unknown, as the local reader does, never signed out", () => {
    fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codex", "auth.json"), '{"tokens": {"access_tok');
    const facts = remoteLoginFactsFromOutput(runScript(REQUEST), REQUEST)!;
    expect(facts.codex).toMatchObject({ found: true, mode: "unreadable" });
    expect(codexLoginVerdict(facts.codex!)).toMatchObject({ state: "unknown" });
  });

  it("a host with no logins reports found: false, not an error", () => {
    const facts = remoteLoginFactsFromOutput(runScript(REQUEST), REQUEST)!;
    expect(facts.claude[""].found).toBe(false);
    expect(facts.codex).toMatchObject({ found: false });
    expect(facts.opencode).toEqual([]);
  });

  it("a credentials file with no OAuth login is present-but-empty, so it reads unknown rather than expired", () => {
    fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", ".credentials.json"), JSON.stringify({ other: true }));
    expect(remoteLoginFactsFromOutput(runScript(REQUEST), REQUEST)!.claude[""]).toEqual({ found: true, hasAccess: false, hasRefresh: false });
  });
});

describe("the script a host runs: installed engines", () => {
  // The script's common install dirs include real system ones, so the CLI names here are ones no machine has.
  const request: RemoteLoginRequest = { ...REQUEST, bins: { claude: "fixture-claude", musecode: "fixture-muse", pi: "fixture-pi" } };

  it.skipIf(process.platform === "win32")("reports the engines whose CLI the host has, in a login shell's dirs too, and no other", () => {
    const bin = path.join(home, ".local", "bin");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, "fixture-muse"), "#!/bin/sh\n", { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "fixture-pi"), "not executable", { mode: 0o644 });
    expect(remoteLoginFactsFromOutput(runScript(request), request)!.installed).toEqual(["musecode"]);
  });

  it("keeps only names that were asked about, and says nothing when nothing was asked", () => {
    const stdout = JSON.stringify({ claude: {}, installed: ["pi", "rm -rf", 3] });
    expect(remoteLoginFactsFromOutput(stdout, request)!.installed).toEqual(["pi"]);
    expect(remoteLoginFactsFromOutput(stdout, REQUEST)!.installed).toBeUndefined();
  });
});

describe("remoteLoginFactsFromOutput", () => {
  it("keeps only the fields it understands", () => {
    const facts = remoteLoginFactsFromOutput(JSON.stringify({
      claude: { "": { found: true, hasAccess: true, hasRefresh: false, accessToken: SECRETS[0], refreshExpiresAt: "soon" } },
      codex: { found: true, OPENAI_API_KEY: SECRETS[2] },
    }), { ...REQUEST, claudeDirs: [""] })!;
    expect(JSON.stringify(facts)).not.toContain("sk-");
    expect(facts.claude[""]).toEqual({ found: true, hasAccess: true, hasRefresh: false });
  });

  it("rejects output that is not the script's", () => {
    expect(remoteLoginFactsFromOutput("not json", REQUEST)).toBeUndefined();
    expect(remoteLoginFactsFromOutput("null", REQUEST)).toBeUndefined();
  });
});

describe("readRemoteLogins", () => {
  const facts = { nodeBin: "/usr/bin/node" } as RemoteFacts;
  const deps = (overrides: Partial<RemoteLoginsDeps> = {}): RemoteLoginsDeps => ({
    probe: async () => true,
    facts: async () => facts,
    run: async () => ({ code: 0, stdout: JSON.stringify({ claude: { "": { found: true, hasAccess: true, hasRefresh: true } } }), stderr: "" }),
    ...overrides,
  });

  it("does not read, or wake, a host that does not answer", async () => {
    const run = vi.fn();
    expect(await readRemoteLogins(REQUEST, deps({ probe: async () => false, run }))).toBeUndefined();
    expect(run).not.toHaveBeenCalled();
  });

  it("a failing or throwing host is unread, not an error", async () => {
    expect(await readRemoteLogins(REQUEST, deps({ run: async () => ({ code: 255, stdout: "", stderr: "x" }) }))).toBeUndefined();
    expect(await readRemoteLogins(REQUEST, deps({ probe: async () => { throw new Error("host key verification failed"); } }))).toBeUndefined();
  });

  it("passes the request as one quoted argument, never into the script", async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: "{}", stderr: "" }));
    await readRemoteLogins({ ...REQUEST, claudeDirs: ["/x'; touch /tmp/pwned; '"] }, deps({ run }));
    const [, args, opts] = run.mock.calls[0] as unknown as [string, string[], { stdin: string }];
    expect(opts.stdin).toBe(REMOTE_LOGIN_SCRIPT);
    expect(args[0]).toMatch(/^'\/usr\/bin\/node' - '/);
    expect(REMOTE_LOGIN_SCRIPT).not.toContain("pwned");
    // The quote in the directory is escaped, so it cannot end the argument early.
    expect(args[0]).toContain("'\\''");
  });
});

describe("cachedRemoteLoginReader", () => {
  it("serves a fresh reading without asking again, and waits only a budget for a host's first read", async () => {
    const read = vi.fn(async () => ({ claude: {} }));
    const reader = cachedRemoteLoginReader(read, 50);
    await reader(REQUEST);
    await reader(REQUEST);
    expect(read).toHaveBeenCalledTimes(1);

    clearRemoteLoginCache();
    const slow = cachedRemoteLoginReader(() => new Promise(() => {}), 20);
    expect(await slow(REQUEST)).toBe("pending");
  });
});
