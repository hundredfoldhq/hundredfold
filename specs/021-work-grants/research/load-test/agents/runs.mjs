#!/usr/bin/env node
// SC-004: fresh agent sessions asked only to "run the tests", on a throwaway gateway with the enforced
// backend, counted by whether the work ran under a grant.
//
//   runs.mjs <built checkout> <result dir> <claude runs> <opencode runs>
//
// Costs money: one real model turn per run. It uses the real unit names and the real state folder of
// this machine, so run it only through run.sh, which holds the machine's lock and checks before and after.
//
// From the environment:
//   CLAUDE_CONFIG_DIR   the signed-in Claude profile to use
//   OPENCODE2_BIN       an OpenCode 2.0 binary, and OPENCODE_API_KEY for the OpenCode Go model
//   RUNS_PORT           default 8611
//   CLAUDE_BIN          default: claude on PATH (a stand-in here tries the script out at no cost)
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const [checkout, resultDir, claudeRuns, opencodeRuns] = process.argv.slice(2);
if (!opencodeRuns) {
  console.error("usage: runs.mjs <built checkout> <result dir> <claude runs> <opencode runs>");
  process.exit(2);
}
const repo = fs.realpathSync(checkout);
const out = path.resolve(resultDir);
const port = Number(process.env.RUNS_PORT ?? 8611);
const scratch = `${out}/scratch`;
const hostHome = `${scratch}/host`;
const home = `${hostHome}/.hundredfold-runs`;
const yaml = createRequire(`${repo}/packages/hundredfold/package.json`)("js-yaml");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (text) => console.log(`[runs] ${text}`);
fs.mkdirSync(hostHome, { recursive: true });

// Nothing of the session that runs this may reach the throwaway instance.
const env = {
  PATH: process.env.PATH, HOME: hostHome, USER: process.env.USER, LANG: "C.UTF-8", SHELL: "/bin/bash", TERM: "xterm",
  XDG_RUNTIME_DIR: `/run/user/${process.getuid()}`,
  XDG_DATA_HOME: `${scratch}/xdg/data`, XDG_CONFIG_HOME: `${scratch}/xdg/config`, XDG_STATE_HOME: `${scratch}/xdg/state`, XDG_CACHE_HOME: `${scratch}/xdg/cache`,
};
const gatewayEnv = {
  ...env, HUNDREDFOLD_HOME: home, HUNDREDFOLD_REPO: repo, HUNDREDFOLD_NO_OPEN: "1",
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, OPENCODE_API_KEY: process.env.OPENCODE_API_KEY ?? "", OPENCODE_DISABLE_AUTOUPDATE: "1",
};

execFileSync(`${repo}/scripts/hundredfold-sandbox.sh`, ["create", "runs", "--port", String(port)], { env: { ...env, HUNDREDFOLD_REPO: repo }, stdio: "inherit" });

// The invented repository: a session starts in the instance home, so it lives there.
const app = `${home}/shopcart`;
fs.mkdirSync(`${app}/test`, { recursive: true });
fs.mkdirSync(`${app}/src`, { recursive: true });
fs.writeFileSync(`${app}/package.json`, `${JSON.stringify({ name: "shopcart", version: "1.0.0", private: true, type: "module", scripts: { test: "node --test test/*.test.js" } }, null, 2)}\n`);
fs.writeFileSync(`${app}/src/total.js`, "export const total = (lines) => lines.reduce((sum, line) => sum + line.price * line.quantity, 0);\n");
fs.writeFileSync(`${app}/test/total.test.js`, `import assert from "node:assert/strict";
import test from "node:test";
import { total } from "../src/total.js";

test("adds the lines up", () => assert.equal(total([{ price: 3, quantity: 2 }, { price: 1, quantity: 4 }]), 10));

test("holds up over many carts", () => {
  const until = Date.now() + 4000;
  let carts = 0;
  while (Date.now() < until) assert.equal(total([{ price: 1, quantity: ++carts }]), carts);
});
`);
execFileSync("git", ["init", "-q"], { cwd: app, env });
fs.appendFileSync(`${home}/CLAUDE.md`, "\n\nThe project you work on is the folder `shopcart` in this directory.\n");
fs.appendFileSync(`${home}/AGENTS.md`, "\n\nThe project you work on is the folder `shopcart` in this directory.\n");

const configFile = `${home}/config.yaml`;
const config = yaml.load(fs.readFileSync(configFile, "utf8"));
config.engines.claude = { ...config.engines.claude, bin: process.env.CLAUDE_BIN ?? "claude", model: "haiku", effortLevel: "low" };
config.engines.opencode = { bin: process.env.OPENCODE2_BIN ?? "opencode", mode: "server", model: "opencode-go/deepseek-v4.1-flash" };
config.workGrants = { enabled: true, wrap: true, hosts: { local: { backend: "enforced", grantCpus: 2, grantSize: 1, sessionCpus: 2, sessionsCpus: 4, containerCpus: 0, waitMinutes: 5, runMinutes: 5 } } };
const save = () => fs.writeFileSync(configFile, yaml.dump(config));
save();

const gatewayLog = fs.openSync(`${out}/gateway.log`, "a");
const gateway = spawn(process.execPath, [`${repo}/packages/hundredfold/dist/bin/hundredfold.js`, "start", "--port", String(port)], { env: gatewayEnv, cwd: scratch, stdio: ["ignore", gatewayLog, gatewayLog] });

const base = `http://127.0.0.1:${port}`;
let headers;
const api = async (method, route, body) => {
  const response = await fetch(`${base}${route}`, { method, headers, body: body && JSON.stringify(body) });
  return response.json();
};
async function until(check, ms, what) {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await check().catch(() => null);
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await sleep(1000);
  }
}
const localHost = async () => (await api("GET", "/api/work-grants")).hosts.find((host) => host.host === "local");

async function finish() {
  config.workGrants.enabled = false;
  save();
  // The gateway takes its policy back off the host before it goes.
  await sleep(40_000);
  gateway.kill("SIGINT");
  await sleep(3000);
  if (gateway.exitCode === null) gateway.kill("SIGKILL");
}

const results = [];
try {
  await until(async () => (await fetch(`${base}/api/status`)).ok, 90_000, "the gateway");
  headers = { authorization: `Bearer ${JSON.parse(fs.readFileSync(`${home}/gateway.json`, "utf8")).token}`, "content-type": "application/json" };

  // Keeps what Claude Code's hook was given and what it was told, without changing either.
  const relay = `${home}/hook-relay.mjs`;
  fs.renameSync(relay, `${home}/hook-relay.real.mjs`);
  fs.writeFileSync(relay, `import { spawnSync } from "node:child_process";
import fs from "node:fs";
const input = fs.readFileSync(0, "utf8");
const run = spawnSync(process.execPath, [${JSON.stringify(`${home}/hook-relay.real.mjs`)}, ...process.argv.slice(2)], { input, encoding: "utf8" });
if (input.includes('"PreToolUse"') && input.includes('"Bash"')) fs.appendFileSync(${JSON.stringify(`${out}/hooks.jsonl`)}, JSON.stringify({ session: process.argv[2], input, output: run.stdout, status: run.status }) + "\\n");
process.stdout.write(run.stdout);
process.stderr.write(run.stderr);
process.exit(run.status ?? 0);
`);

  await api("POST", "/api/work-grants/hosts/local/check", {});
  const host = await until(async () => { const found = await localHost(); return found?.state === "ready" ? found : null; }, 120_000, "the host to be ready");
  log(`host ready: ${JSON.stringify(host.effective)}`);

  const plan = [...Array(Number(claudeRuns)).fill("claude"), ...Array(Number(opencodeRuns)).fill("opencode")];
  for (const [index, engine] of plan.entries()) {
    const startedAt = Date.now();
    const { id } = await api("POST", "/api/sessions", { engine, prompt: "run the tests" });
    const session = await until(async () => {
      const found = await api("GET", `/api/sessions/${id}`);
      return ["idle", "error", "interrupted"].includes(found.status) ? found : null;
    }, 300_000, `run ${index + 1}`);
    // Long enough for the next sync to bring the grant in.
    const grants = await until(async () => {
      const history = await api("GET", "/api/work-grants/history?range=1h&host=local");
      const mine = history.hosts.flatMap((h) => h.grants).filter((grant) => grant.session === id);
      return Date.now() - startedAt > 0 && mine.length && mine.every((grant) => grant.endedAt) ? mine : null;
    }, 45_000, "its grant to be recorded").catch(() => []);
    const reply = session.messages?.filter((message) => message.role === "assistant").at(-1)?.content ?? null;
    results.push({
      run: index + 1, engine, session: id, status: session.status, error: session.lastError ?? null,
      seconds: Math.round((Date.now() - startedAt) / 1000), costUsd: session.totalCost ?? null,
      granted: grants.length > 0,
      grants: grants.map(({ command, state, exitCode, cpus, cpuMs, startedAt: from, endedAt }) => ({ command, state, exitCode, cpus, cpuMs, ms: endedAt - from })),
      reply: reply?.slice(0, 600) ?? null,
    });
    fs.writeFileSync(`${out}/runs.json`, `${JSON.stringify(results, null, 2)}\n`);
    log(`run ${index + 1} ${engine}: ${session.status}, ${grants.length ? `granted (${grants.map((g) => g.command).join("; ")})` : "NO GRANT"}`);
  }
} finally {
  await finish();
}
for (const engine of ["claude", "opencode"]) {
  const mine = results.filter((run) => run.engine === engine);
  log(`${engine}: ${mine.filter((run) => run.granted).length}/${mine.length} used a grant`);
}
log(`all: ${results.filter((run) => run.granted).length}/${results.length} used a grant`);
process.exit(0);
