import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeDisallowedTools } from "../../engines/claude-interactive.js";
import { commandLineRules } from "../../work-grants/session-launch.js";
import { envName } from "../codename-env.js";
import { readHostAsset } from "../host-assets.js";

/**
 * A rewritten command is one quoted argument, so the user's deny and ask rules would not see inside it. The relay
 * runs beside the engine, where the session's settings are, and drops the rewrite when any of them restricts Bash, or any
 * other tool that may have to do with a shell command.
 * The gateway here stands for one that cannot see those files at all, as for a session on another host.
 */
const RELAY = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "assets", "hook-relay.mjs");
const REWRITE = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { command: "wrapped" } } };
const NONE = JSON.stringify({ settings: [], denies: false });

describe.skipIf(process.platform === "win32")("the hook relay and a rewritten command", () => {
  let dir: string;
  let server: http.Server;
  let hookOutput: unknown;
  let grantCli: unknown;

  const write = (file: string, content: unknown): string => {
    const full = path.join(dir, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === "string" ? content : JSON.stringify(content));
    return full;
  };

  beforeEach(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "relay-grant-")));
    write("relay.mjs", readHostAsset(RELAY));
    fs.mkdirSync(path.join(dir, "project"));
    hookOutput = REWRITE;
    grantCli = [process.execPath, write("bin/hundredfold.js", "")];
    server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => res.end(JSON.stringify({ message: "ok", hookOutput, grantCli })));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    write("gateway.json", { port: (server.address() as { port: number }).port, secret: "s3cret" });
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** What the relay prints for a Bash call made in `cwd`: null when it prints nothing. */
  function relayed(commandLine: string | null = NONE, cwd = path.join(dir, "project"), env: Record<string, string> = {}, mode: string | undefined = "bypassPermissions"): Promise<unknown> {
    const given = {
      PATH: process.env.PATH, HOME: path.join(dir, "home"), [envName("HOME")]: dir, CLAUDE_PROJECT_DIR: path.join(dir, "project"),
      ...(commandLine === null ? {} : { [envName("GRANT_COMMAND_LINE")]: commandLine }), ...env,
    };
    return new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [path.join(dir, "relay.mjs"), "sess-1"], { env: given }, (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout ? JSON.parse(stdout) : null);
      });
      child.stdin!.end(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd, permission_mode: mode, tool_input: { command: "pnpm test" } }));
    });
  }

  it("prints the rewrite where no settings restrict the shell", async () => {
    const permissions = { allow: ["Bash(git push:*)", "Read(./notes.txt)"], deny: ["mcp__files__read", "mcp__*", "WebSearch", "Agent(Explore)"], ask: ["Skill(deploy *)", "Task"] };
    write("home/.claude/settings.json", { permissions });
    write("project/.claude/settings.json", { model: "x" });
    expect(await relayed()).toEqual(REWRITE);
  });

  it.each([
    ["the user's", "home/.claude/settings.json", { deny: ["Bash(git push:*)"] }],
    ["the user's, for every command", "home/.claude/settings.json", { deny: ["Bash"] }],
    ["the user's cached managed", "home/.claude/remote-settings.json", { ask: ["Bash(make clean)"] }],
    ["the project's", "project/.claude/settings.json", { ask: ["Bash(git clean *)"] }],
    ["the project's local", "project/.claude/settings.local.json", { deny: ["*"] }],
    ["the user's, for a file it asks about,", "home/.claude/settings.json", { ask: ["Read(./notes.txt)"] }],
    ["the user's, for a tool not known here,", "home/.claude/settings.json", { deny: ["mcp__files__read", "SomethingNew"] }],
    ["the user's, for a pattern of tools,", "home/.claude/settings.json", { deny: ["Web*"] }],
    ["the user's, for a tool named like a harmless one,", "home/.claude/settings.json", { ask: ["TaskOutput"] }],
    ["the user's, for a file it may not read,", "home/.claude/settings.json", { deny: ["Read(./notes.txt)"] }],
    ["the project's, for a file it may not change,", "project/.claude/settings.json", { deny: ["WebSearch", "Edit(/etc/**)"] }],
    ["a parent folder's", ".claude/settings.local.json", { deny: ["Bash(git push:*)"] }],
  ])("drops it for a rule in %s settings", async (_whose, file, permissions) => {
    write(file, { permissions });
    expect(await relayed()).toBeNull();
  });

  it.each(["default", "acceptEdits", "plan", "auto", ""])("drops it in a session that may be asked about a command: mode %j", async (mode) => {
    expect(await relayed(NONE, undefined, {}, mode)).toBeNull();
  });

  it("drops it with Claude's sandbox on, in a file or on the command line, and not with it off", async () => {
    const passed = (settings: object) => relayed(JSON.stringify(commandLineRules(["--settings", JSON.stringify(settings)])));
    expect(await passed({ sandbox: { enabled: true, excludedCommands: ["docker"] } })).toBeNull();
    expect(await passed({ sandbox: { enabled: false } })).toEqual(REWRITE);
    expect(JSON.stringify(commandLineRules(["--settings", JSON.stringify({ sandbox: { enabled: true, network: { allowedDomains: ["example.com"] } } })]))).not.toMatch(/network|example/);
    write("project/.claude/settings.local.json", { sandbox: { enabled: false } });
    expect(await relayed()).toEqual(REWRITE);
    write("project/.claude/settings.local.json", { sandbox: { enabled: true } });
    expect(await relayed()).toBeNull();
  });

  it("drops it where what starts hundredfold is gone from this machine, or was not said", async () => {
    for (const cli of [[process.execPath, path.join(dir, "bin", "moved.js")], [path.join(dir, "old-node"), path.join(dir, "bin", "hundredfold.js")], [], undefined]) {
      grantCli = cli;
      expect(await relayed(), JSON.stringify(cli)).toBeNull();
    }
  });

  it("reads the folder CLAUDE_CONFIG_DIR names in place of the home's", async () => {
    write("elsewhere/settings.json", { permissions: { deny: ["Bash(git push:*)"] } });
    expect(await relayed(NONE, undefined, { CLAUDE_CONFIG_DIR: path.join(dir, "elsewhere") })).toBeNull();
  });

  it("reads the local settings of a worktree's main checkout", async () => {
    write("main/.claude/settings.local.json", { permissions: { deny: ["Bash(git push:*)"] } });
    write("trees/one/.git", `gitdir: ${path.join(dir, "main", ".git", "worktrees", "one")}\n`);
    expect(await relayed(NONE, path.join(dir, "trees", "one"))).toBeNull();
  });

  it("drops it for a rule passed on the command line", async () => {
    const file = write("passed.json", { permissions: { deny: ["Bash(git push:*)"] } });
    const inline = JSON.stringify({ permissions: { ask: ["Bash"] } });
    for (const args of [["--settings", file], ["--settings", inline], [`--settings=${file}`], ["--disallowedTools", "Skill", "Bash(git push:*)"], ["--disallowed-tools=Skill,Bash"], ["--disallowedTools", "NotebookEdit"], ["--disallowedTools", "Bash(run Task now)"], ["--disallowedTools", "Read(./notes.txt)"], ["--disallowedTools=Edit"]]) {
      expect(await relayed(JSON.stringify(commandLineRules(args))), args.join(" ")).toBeNull();
    }
    expect(await relayed(JSON.stringify(commandLineRules(["--disallowedTools", ...claudeDisallowedTools(true), "mcp__files__read(a b)", "WebSearch,Skill", "--", "--disallowedTools", "Bash"])))).toEqual(REWRITE);
  });

  it("is told the rules of settings written out on the command line, and nothing else in them", async () => {
    const passed = (settings: unknown) => commandLineRules(["--settings", typeof settings === "string" ? settings : JSON.stringify(settings)]);
    const env = { SOME_API_KEY: "a-secret" };
    expect(JSON.stringify(passed({ env, permissions: { allow: ["Bash"], deny: ["Read(./notes.txt)"] } }))).not.toMatch(/a-secret|allow/);
    expect(await relayed(JSON.stringify(passed({ env, permissions: { deny: ["Read(./notes.txt)"] } })))).toBeNull();
    expect(await relayed(JSON.stringify(passed({ env, permissions: { deny: "Bash" } })))).toBeNull();
    expect(await relayed(JSON.stringify(passed({ env })))).toEqual(REWRITE);
    expect(passed('{ "env": { "SOME_API_KEY": "a-secret" ').settings).toEqual(["{"]);
    expect(await relayed(JSON.stringify(passed('{ "env": ')))).toBeNull();
  });

  it.each([
    ["is not JSON", "{ \"permissions\": "],
    ["has rules that are not a list", JSON.stringify({ permissions: { deny: "Bash" } })],
  ])("drops it where a settings file %s", async (_what, content) => {
    write("project/.claude/settings.json", content);
    expect(await relayed()).toBeNull();
  });

  it.skipIf(process.getuid?.() === 0)("drops it where a settings file cannot be read", async () => {
    fs.chmodSync(write("home/.claude/settings.json", {}), 0o000);
    expect(await relayed()).toBeNull();
  });

  it("drops it where the command line was never told, and prints anything that rewrites nothing", async () => {
    expect(await relayed(null)).toBeNull();
    hookOutput = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "a reminder" } };
    expect(await relayed(null)).toEqual(hookOutput);
  });
});
