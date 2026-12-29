#!/usr/bin/env node
// Stands in for the codex CLI as a session's engine: runs the script its prompt names, as an agent's
// shell tool would (bash, in a process group of its own), and ends the turn when it ends.
import { spawn } from "node:child_process";
import fs from "node:fs";

const args = process.argv.slice(2);
const script = /RUN-SCRIPT:(\S+)/.exec(args.join("\n"))?.[1];
if (args[0] !== "exec" || !script) process.exit(0);
const say = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
say({ type: "thread.started", thread_id: `load-${process.pid}` });
// A gateway that restarts resumes the turn it cut off. The script has run: running it again would ask
// for a new grant, which would then look like work the old one left behind.
if (fs.existsSync(`${script}.pid`)) {
  say({ type: "item.completed", item: { type: "agent_message", text: "resumed; nothing to run" } });
  say({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
  process.exit(0);
}
fs.writeFileSync(`${script}.pid`, String(process.pid));
const out = fs.openSync(`${script}.out`, "a");
const shell = spawn("bash", [script], { stdio: ["ignore", out, out], detached: true });
shell.on("exit", (code) => {
  fs.writeFileSync(`${script}.done`, String(code));
  say({ type: "item.completed", item: { type: "agent_message", text: `exit ${code}` } });
  say({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
  process.exit(0);
});
