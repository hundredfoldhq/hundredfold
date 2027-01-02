#!/usr/bin/env node
// codename: __CODENAME__ relay: __REVISION__
// Hundredfold hook relay. Invoked by Claude Code hooks as: node hook-relay.mjs <sessionId>
// Reads hook JSON on stdin, POSTs to the gateway's /api/internal/hook.
// Most relay failures exit 0 so Claude is not interrupted; policy hard-blocks exit non-zero.
// A reply carrying `hookOutput` (the board reminder after a compaction) is printed for Claude Code to act on.
//
// The gateway writes this file with __CODENAME__ and __LEGACY_CODENAME__ replaced (shared/host-assets.ts). A session
// started by an older gateway still carries the older name's variables, so both are read.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const CODENAME = "__CODENAME__";
const LEGACY_CODENAME = "__LEGACY_CODENAME__";
const env = (suffix) => process.env[`${CODENAME.toUpperCase()}_${suffix}`] ?? process.env[`${LEGACY_CODENAME.toUpperCase()}_${suffix}`];

const sessionId = process.argv[2];
// `--hold`: this hook is the one a held session's message waits on. Whatever goes wrong, the message is refused (exit 2);
// with any other failure the engine would send it anyway. It gives up by a limit of its own, short of the 30 seconds
// after which the engine stops waiting for the hook.
const HOLD = process.argv[3] === "--hold";
const HOLD_LIMIT_MS = 22_000;
const HOME_DIR = env("HOME") || path.join(os.homedir(), `.${env("INSTANCE") || CODENAME}`);

function logBestEffort(err) {
  // Best-effort diagnostic log. Never throws — silent failure here is OK
  // because we'd rather lose a log line than block the TUI on exit.
  try {
    const line = `${new Date().toISOString()} ${err?.message ?? err}\n`;
    fs.appendFileSync(path.join(HOME_DIR, "hook-relay.log"), line);
  } catch {}
}

// Work grants. A rewritten command is one quoted argument, so a deny or ask rule of the user's would not see what is in
// it, and Claude Code holds a shell command to rules for other tools too, such as Read, for the files it names. Only here,
// beside the engine, can the session's settings be read: with any such rule in any of them, or with one of them there and
// unreadable, the command runs as typed. The exceptions are tools that have nothing to do with a shell command.
// The rewrite also allows the command it gives, so it is for a session that asks about none: with bypassing forbidden by
// a policy, or another mode chosen, it would skip the question. With Claude's sandbox on, what the sandbox leaves out is
// told by the command's name, which the rewrite hides, so there too the command runs as typed.
const MANAGED_DIR = process.platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code";
const MISSING = new Set(["ENOENT", "ENOTDIR"]);

const HARMLESS = /^(?:mcp__[^(]*|WebSearch|Skill|Agent|Task)(?:\(|$)/;

function restricts(source) {
  try {
    const text = source.trimStart().startsWith("{") ? source : fs.readFileSync(source, "utf-8");
    const { permissions, sandbox } = JSON.parse(text);
    if (sandbox?.enabled) return true;
    const { deny, ask } = permissions ?? {};
    return [deny, ask].some((list) => list !== undefined && (!Array.isArray(list) || list.some((rule) => !HARMLESS.test(rule))));
  } catch (err) {
    return !MISSING.has(err?.code);
  }
}

function dropIns(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(".json") && !name.startsWith(".")).map((name) => path.join(dir, name));
  } catch (err) {
    if (MISSING.has(err?.code)) return [];
    throw err;
  }
}

/** The main checkout of a worktree, where Claude Code keeps its local settings. */
function mainCheckout(dir) {
  try {
    const found = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/]/.exec(fs.readFileSync(path.join(dir, ".git"), "utf-8"));
    return found ? [path.resolve(dir, found[1])] : [];
  } catch {
    return [];
  }
}

/** The project's settings files, from `start` up: more than Claude Code reads, never fewer. */
function projectSettings(start) {
  const dirs = [];
  for (let dir = start && path.resolve(start); dir; dir = path.dirname(dir) === dir ? "" : path.dirname(dir)) dirs.push(dir, ...mainCheckout(dir));
  return dirs.flatMap((dir) => ["settings.json", "settings.local.json"].map((name) => path.join(dir, ".claude", name)));
}

/** A policy a device manager put where this does not read it. */
function managedElsewhere() {
  if (process.platform !== "darwin") return false;
  const preferences = "/Library/Managed Preferences";
  return ["", os.userInfo().username].some((user) => fs.existsSync(path.join(preferences, user, "com.anthropic.claudecode.plist")));
}

/** Whether what starts `hundredfold` in a rewritten command is still on this machine: an upgrade may have moved it. */
function starts(cli) {
  return Array.isArray(cli) && cli.length > 0 && cli.every((word) => typeof word === "string" && fs.existsSync(word));
}

function userRulesHold(payload) {
  try {
    if (payload.permission_mode !== "bypassPermissions") return true;
    // Windows keeps a policy in its registry, which is not read here.
    if (process.platform === "win32" || managedElsewhere()) return true;
    // What the engine's command line says, from the start that made this session. Unsaid, it cannot be read.
    const commandLine = JSON.parse(env("GRANT_COMMAND_LINE"));
    if (commandLine.denies) return true;
    const userDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
    return [
      path.join(MANAGED_DIR, "managed-settings.json"),
      ...dropIns(path.join(MANAGED_DIR, "managed-settings.d")),
      path.join(userDir, "settings.json"),
      path.join(userDir, "remote-settings.json"),
      ...projectSettings(process.env.CLAUDE_PROJECT_DIR),
      ...projectSettings(payload.cwd),
      ...commandLine.settings,
    ].some(restricts);
  } catch (err) {
    logBestEffort(err);
    return true;
  }
}

/** The tools whose calls the gateway's policy judges before they run (gateway/hook-endpoint.ts). */
const JUDGED_TOOLS = new Set(["Bash", "Write", "Edit", "MultiEdit"]);

function refuse(reason) {
  process.stderr.write(`Held: the message was not sent (${reason}).`);
  process.exitCode = 2;
}

// A session on another host has no proxy the gateway could read the model's words from, so the hook of a tool call
// carries what was written just ahead of it. Claude Code has that in the transcript by then, or puts it there shortly.
const SAID_WAIT_MS = 1_500;
const SAID_CHUNK_BYTES = 256 * 1024;
const SAID_MAX_BYTES = 32 * 1024 * 1024;
const SAID_MAX_LINES = 100;
const SAID_MAX_CHARS = 20_000;

/** The file's lines, last first, read only as far back as asked. A call's line holds its whole input, so it may be long. */
function* linesFromEnd(file) {
  const fd = fs.openSync(file, "r");
  try {
    let at = fs.fstatSync(fd).size;
    const stop = Math.max(0, at - SAID_MAX_BYTES);
    let rest = [];
    while (at > stop) {
      const chunk = Buffer.alloc(Math.min(at - stop, SAID_CHUNK_BYTES));
      at -= chunk.length;
      fs.readSync(fd, chunk, 0, chunk.length, at);
      let end = chunk.length;
      for (let i = chunk.length - 1; i >= 0; i--) {
        if (chunk[i] !== 10) continue;
        yield Buffer.concat([chunk.subarray(i + 1, end), ...rest]).toString("utf-8");
        rest = [];
        end = i;
      }
      rest.unshift(chunk.subarray(0, end));
    }
    if (at === 0) yield Buffer.concat(rest).toString("utf-8");
  } finally {
    fs.closeSync(fd);
  }
}

/** A text block's words, or those of a note written as a `thinking` block, which its signature marks
 *  (engines/claude-progress-notes.ts). */
function wordsOf(block) {
  if (block?.type === "text") return { words: String(block.text ?? ""), note: false };
  const note = block?.type === "thinking" && Buffer.from(String(block.signature ?? "").slice(0, 128), "base64").includes("narration");
  return { words: note ? String(block.thinking ?? "").trim() : "", note };
}

/** As the gateway joins them for a session it streams: a note is a paragraph of its own, and text blocks run on. */
function joined(said) {
  const apart = (i) => said[i].note || said[i - 1].note;
  return said.map(({ words }, i) => (i > 0 && apart(i) ? `\n\n${words}` : words)).join("").trim();
}

function assistantEntry(line) {
  try {
    const entry = JSON.parse(line);
    return entry?.type === "assistant" && !entry.isSidechain && Array.isArray(entry.message?.content) ? entry : null;
  } catch {
    return null;
  }
}

/** What the call's message said after its previous call and before this one. Undefined while the call is not written. */
function saidBefore(lines, toolId) {
  const said = [];
  let messageId;
  let seen = 0;
  for (const line of lines) {
    if (messageId === undefined && seen++ >= SAID_MAX_LINES) break;
    const entry = assistantEntry(line);
    if (!entry) continue;
    let blocks = entry.message.content;
    if (messageId === undefined) {
      const at = blocks.findIndex((block) => block?.type === "tool_use" && block.id === toolId);
      if (at < 0) continue;
      messageId = entry.message.id;
      blocks = blocks.slice(0, at);
    } else if (entry.message.id !== messageId) {
      break;
    }
    const call = blocks.findLastIndex((block) => block?.type === "tool_use");
    said.unshift(...blocks.slice(call + 1).map(wordsOf).filter(({ words }) => words.trim()));
    if (call >= 0) break;
  }
  return messageId === undefined ? undefined : joined(said);
}

async function addPrecedingText(payload) {
  const { hook_event_name: event, agent_id: agent, tool_use_id: toolId, transcript_path: transcript } = payload;
  if (!env("RELAY_SAID") || event !== "PreToolUse" || agent || !toolId || !transcript) return;
  const until = Date.now() + SAID_WAIT_MS;
  try {
    let said = saidBefore(linesFromEnd(transcript), toolId);
    while (said === undefined && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      said = saidBefore(linesFromEnd(transcript), toolId);
    }
    if (said) payload.preceding_text = said.slice(0, SAID_MAX_CHARS);
  } catch (err) {
    logBestEffort(err);
  }
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let payload;
  try { payload = JSON.parse(raw); } catch (err) { logBestEffort(err); if (HOLD) refuse("unreadable hook"); return; }

  let info;
  try { info = JSON.parse(fs.readFileSync(path.join(HOME_DIR, "gateway.json"), "utf-8")); } catch (err) { logBestEffort(err); if (HOLD) refuse("the gateway cannot be reached"); return; }

  await addPrecedingText(payload);
  const body = JSON.stringify({ [`${CODENAME}SessionId`]: sessionId, hook: payload, ...(env("HELD_PROCESS") ? { heldProcess: env("HELD_PROCESS") } : {}) });
  const response = await fetch(`http://127.0.0.1:${info.port}/api/internal/hook`, {
    method: "POST",
    headers: { "content-type": "application/json", [`x-${CODENAME}-hook-secret`]: info.secret },
    body,
    ...(HOLD ? { signal: AbortSignal.timeout(HOLD_LIMIT_MS) } : {}),
  }).catch((err) => { logBestEffort(err); return null; });
  if (HOLD && !(response && response.ok)) {
    if (response && response.status === 451) {
      process.stderr.write(await response.text().catch(() => "") || "Held: the message was not sent.");
      process.exitCode = 2;
    } else {
      refuse(response ? `the gateway answered ${response.status}` : "the gateway did not answer in time");
    }
    return;
  }
  // The gateway answers a SessionStart that follows a compaction with context to print;
  // Claude Code adds what a SessionStart hook prints to the conversation.
  if (response && response.ok) {
    const reply = await response.json().catch(() => undefined);
    const output = reply && typeof reply.hookOutput === "object" ? reply.hookOutput : null;
    const rewrites = Boolean(output?.hookSpecificOutput?.updatedInput);
    if (output && !(rewrites && (!starts(reply.grantCli) || userRulesHold(payload)))) process.stdout.write(JSON.stringify(output));
  }
  // A command or write too large for the gateway to take was judged by nothing, so it does not run.
  if (response && response.status === 413 && payload.hook_event_name === "PreToolUse" && JUDGED_TOOLS.has(payload.tool_name)) {
    process.stderr.write(`${payload.tool_name === "Bash" ? "Command" : "Write"} blocked by Hundredfold security policy: it is too large to be judged`);
    process.exitCode = 2;
  }
  if (response && response.status === 451) {
    const text = await response.text().catch(() => "Command blocked by Hundredfold security policy");
    process.stderr.write(text || "Command blocked by Hundredfold security policy");
    process.exitCode = 2;
  }
}

main().catch((err) => { logBestEffort(err); process.exitCode = process.exitCode || (HOLD ? 2 : 0); });
