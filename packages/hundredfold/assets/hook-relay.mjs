#!/usr/bin/env node
// codename: __CODENAME__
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

function refuse(reason) {
  process.stderr.write(`Held: the message was not sent (${reason}).`);
  process.exitCode = 2;
}

async function main() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let payload;
  try { payload = JSON.parse(raw); } catch (err) { logBestEffort(err); if (HOLD) refuse("unreadable hook"); return; }

  let info;
  try { info = JSON.parse(fs.readFileSync(path.join(HOME_DIR, "gateway.json"), "utf-8")); } catch (err) { logBestEffort(err); if (HOLD) refuse("the gateway cannot be reached"); return; }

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
    if (reply && typeof reply.hookOutput === "object" && reply.hookOutput) process.stdout.write(JSON.stringify(reply.hookOutput));
  }
  if (response && response.status === 451) {
    const text = await response.text().catch(() => "Command blocked by Hundredfold security policy");
    process.stderr.write(text || "Command blocked by Hundredfold security policy");
    process.exitCode = 2;
  }
}

main().catch((err) => { logBestEffort(err); process.exitCode = process.exitCode || (HOLD ? 2 : 0); });
