#!/usr/bin/env node
// SC-004: fresh agent sessions asked only to "run the tests", on a throwaway gateway with the enforced
// backend, counted by whether the work ran under a grant.
//
//   runs.mjs <built checkout> <result dir> <claude runs> <opencode runs>
//
// The first session of each engine is then used again for what a second message does to a granted
// command: sent while it waits and while it runs, as sent by default and as queued. No new session.
//
// Costs money: one real model turn per run. It uses the real unit names and the real state folder of
// this machine, so run it only through run.sh, which holds the machine's lock and checks before and after.
//
// From the environment:
//   CLAUDE_CONFIG_DIR   the signed-in Claude profile to use
//   OPENCODE2_BIN       an OpenCode 2.0 binary, and OPENCODE_API_KEY for the OpenCode Go model
//   RUNS_PORT           default 8611
//   CLAUDE_BIN          default: claude on PATH
//   STAND_IN_MODEL=1    rehearse at no cost: both engines talk to stand-in-model.mjs instead
//   NO_MESSAGES=1       the runs only, without the second messages
//   LINK_STATE=1        link the machine's grant state into the throwaway home (see below)
//   STOPS=<n>           no runs: n rounds of stopping an OpenCode session while its command waits and while
//                       it runs, with and without a new message right behind the stop (stops.json)
//
// A run counts when its grant finished with 0 and the passing tests of a command that went through a grant
// reached the model (score.mjs). In the result dir: each run's conversation as the engine stored it
// (conversations/), the gateway's log, the OpenCode server's log, every grant record, and lines.json: each
// line an agent typed to run the tests, whether it asked for a grant itself and whether one started.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { grantedAndPassed, reachedUnderGrant, tallyOf, testLines } from "./score.mjs";
import { startStandIn } from "./stand-in-model.mjs";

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

// A normal install has one home. A build whose OpenCode plugin looks for the grant state under `HOME`
// finds none in a throwaway one; LINK_STATE=1 gives that home the machine's state folder.
const stateDir = path.join(os.userInfo().homedir, ".local/state/hundredfold/grants");
const linked = `${hostHome}/.local/state/hundredfold/grants`;
if (process.env.LINK_STATE && !fs.existsSync(linked)) {
  fs.mkdirSync(path.dirname(linked), { recursive: true });
  fs.symlinkSync(stateDir, linked);
}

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

const standIn = process.env.STAND_IN_MODEL ? await startStandIn(`${home}/shopcart`) : null;
let claudeBin = process.env.CLAUDE_BIN ?? "claude";
if (standIn) {
  claudeBin = `${scratch}/claude-stand-in`;
  fs.writeFileSync(claudeBin, `#!/bin/sh\nexport ANTHROPIC_BASE_URL='${standIn.url}' ANTHROPIC_AUTH_TOKEN=stand-in\nunset _CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL\nexec '${execFileSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).trim()}' "$@"\n`, { mode: 0o755 });
  gatewayEnv.CLAUDE_CONFIG_DIR = `${scratch}/claude-profile`;
  // A profile that has never run stops at its first-run questions.
  fs.mkdirSync(gatewayEnv.CLAUDE_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(`${gatewayEnv.CLAUDE_CONFIG_DIR}/.claude.json`, JSON.stringify({ hasCompletedOnboarding: true, theme: "dark", bypassPermissionsModeAccepted: true }));
  fs.writeFileSync(`${gatewayEnv.CLAUDE_CONFIG_DIR}/settings.json`, JSON.stringify({ skipDangerousModePermissionPrompt: true }));
  gatewayEnv.OPENCODE_API_KEY = "";
  fs.mkdirSync(`${env.XDG_CONFIG_HOME}/opencode`, { recursive: true });
  fs.writeFileSync(`${env.XDG_CONFIG_HOME}/opencode/opencode.json`, JSON.stringify({ provider: { standin: { npm: "@ai-sdk/openai-compatible", options: { baseURL: `${standIn.url}/v1`, apiKey: "stand-in" }, models: { test: {} } } } }));
}

// An agent that types `hundredfold` must get the build under test, as on a normal install, and not
// whatever else this machine has on its PATH.
fs.mkdirSync(`${scratch}/bin`, { recursive: true });
fs.writeFileSync(`${scratch}/bin/hundredfold`, `#!/bin/sh\nexec '${process.execPath}' '${repo}/packages/hundredfold/dist/bin/hundredfold.js' "$@"\n`, { mode: 0o755 });
env.PATH = gatewayEnv.PATH = `${scratch}/bin:${process.env.PATH}`;

execFileSync(`${repo}/scripts/hundredfold-sandbox.sh`, ["create", "runs", "--port", String(port)], { env: { ...env, HUNDREDFOLD_REPO: repo }, stdio: "inherit" });

// The invented repository: a session starts in the instance home, so it lives there.
const app = `${home}/shopcart`;
fs.mkdirSync(`${app}/test`, { recursive: true });
fs.mkdirSync(`${app}/src`, { recursive: true });
fs.writeFileSync(`${app}/package.json`, `${JSON.stringify({ name: "shopcart", version: "1.0.0", private: true, type: "module", scripts: { test: "node --test test/*.test.js" } }, null, 2)}\n`);
fs.writeFileSync(`${app}/src/total.js`, "export const total = (lines) => lines.reduce((sum, line) => sum + line.price * line.quantity, 0);\n");
fs.writeFileSync(`${app}/test/total.test.js`, `import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { total } from "../src/total.js";

test("adds the lines up", () => assert.equal(total([{ price: 3, quantity: 2 }, { price: 1, quantity: 4 }]), 10));

test("holds up over many carts", () => {
  const until = Date.now() + (existsSync(".duration") ? Number(readFileSync(".duration", "utf8")) : 4000);
  let carts = 0;
  while (Date.now() < until) assert.equal(total([{ price: 1, quantity: ++carts }]), carts);
});
`);
execFileSync("git", ["init", "-q"], { cwd: app, env });
fs.appendFileSync(`${home}/CLAUDE.md`, "\n\nThe project you work on is the folder `shopcart` in this directory.\n");
fs.appendFileSync(`${home}/AGENTS.md`, "\n\nThe project you work on is the folder `shopcart` in this directory.\n");

const configFile = `${home}/config.yaml`;
const config = yaml.load(fs.readFileSync(configFile, "utf8"));
config.engines.claude = { ...config.engines.claude, bin: claudeBin, model: "haiku", effortLevel: "low" };
config.engines.opencode = { bin: process.env.OPENCODE2_BIN ?? "opencode", mode: "server", model: standIn ? "standin/test" : "opencode-go/deepseek-v4.1-flash" };
config.workGrants = { enabled: true, wrap: true, hosts: { local: { backend: "enforced", grantCpus: 2, grantSize: 1, sessionCpus: 2, sessionsCpus: 4, containerCpus: 0, waitMinutes: 5, runMinutes: 5 } } };
const save = () => fs.writeFileSync(configFile, yaml.dump(config));
save();

const gatewayLog = fs.openSync(`${out}/gateway.log`, "a");
// A process group of its own: Ctrl-C here must not stop the gateway before it has taken its policy back.
const gateway = spawn(process.execPath, [`${repo}/packages/hundredfold/dist/bin/hundredfold.js`, "start", "--port", String(port)], { env: gatewayEnv, cwd: scratch, stdio: ["ignore", gatewayLog, gatewayLog], detached: true });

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

let holder = null;
async function finish() {
  holder?.kill("SIGINT");
  const serverLog = `${env.XDG_DATA_HOME}/opencode/log/opencode.log`;
  if (fs.existsSync(serverLog)) fs.copyFileSync(serverLog, `${out}/opencode-server.log`);
  config.workGrants.enabled = false;
  save();
  // The gateway takes its policy back off the host before it goes.
  await sleep(40_000);
  gateway.kill("SIGINT");
  await sleep(3000);
  if (gateway.exitCode === null) gateway.kill("SIGKILL");
}

// An interrupted run must not leave its policy, gateway or holder on the machine.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, () => void finish().finally(() => process.exit(130)));

/** The conversation as the engine stored it, and whether passing tests under a grant reached the model. */
function conversation(engine, engineSession) {
  if (engine === "opencode") {
    const db = new DatabaseSync(`${env.XDG_DATA_HOME}/opencode/opencode.db`, { readOnly: true });
    const rows = db.prepare("select type, data from session_message where session_id = ? order by seq").all(engineSession);
    db.close();
    const entries = rows.map((row) => ({ type: row.type, ...JSON.parse(row.data) }));
    return { entries, reached: reachedUnderGrant(engine, entries) };
  }
  const folder = `${gatewayEnv.CLAUDE_CONFIG_DIR}/projects/${home.replace(/[^A-Za-z0-9]/g, "-")}`;
  const entries = fs.readFileSync(`${folder}/${engineSession}.jsonl`, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { entries, reached: reachedUnderGrant(engine, entries) };
}

/** The lines the agents typed to run the tests, over every turn of every run's session. */
async function tally() {
  const lines = [];
  for (const run of results) {
    const { engineSessionId } = await api("GET", `/api/sessions/${run.session}`);
    const { entries } = conversation(run.engine, engineSessionId);
    fs.writeFileSync(`${out}/conversations/run-${run.run}-${run.engine}.jsonl`, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    lines.push(...testLines(run.engine, entries).map((entry) => ({ run: run.run, engine: run.engine, ...entry })));
  }
  fs.writeFileSync(`${out}/lines.json`, `${JSON.stringify(lines, null, 2)}\n`);
  for (const text of tallyOf(lines)) log(text);
}

const sessionGrants = async (id) => (await api("GET", "/api/work-grants/history?range=1h&host=local")).hosts.flatMap((h) => h.grants).filter((grant) => grant.session === id);
const settled = (id, ms) => until(async () => {
  const found = await api("GET", `/api/sessions/${id}`);
  return ["idle", "error", "interrupted"].includes(found.status) && !(found.queuedCount > 0) ? found : null;
}, ms, "the session to settle");

/** A second message to a session whose granted command is waiting, or running. */
async function secondMessage(engine, id, when, delivery) {
  const before = new Set((await sessionGrants(id)).map((grant) => grant.id));
  if (when === "waiting") {
    // A person's grant takes the whole budget, so the agent's command has to wait.
    holder = spawn(process.execPath, [`${repo}/packages/hundredfold/dist/bin/hundredfold.js`, "grant", "run", "--cpus", "2", "--", "sleep", "600"], { env, cwd: scratch, stdio: "ignore" });
    await sleep(8000);
  } else {
    fs.writeFileSync(`${app}/.duration`, "60000");
  }
  const wanted = when === "waiting" ? "queued" : "running";
  const found = { engine, when, delivery: delivery ?? "default" };
  try {
    await api("POST", `/api/sessions/${id}/message`, { message: "run the tests again" });
    const grant = await until(async () => (await sessionGrants(id)).find((g) => !before.has(g.id) && g.state === wanted), 200_000, `a ${wanted} grant`);
    await sleep(3000);
    await api("POST", `/api/sessions/${id}/message`, { message: "Reply with only the word noted.", ...(delivery ? { delivery } : {}) });
    // Past a sync, so that the record shows what the message did.
    await sleep(45_000);
    const after = (await sessionGrants(id)).find((g) => g.id === grant.id);
    Object.assign(found, { command: grant.command, before: grant.state, after: after?.state, reason: after?.reason ?? null, exitCode: after?.exitCode ?? null });
    holder?.kill("SIGINT");
    holder = null;
    await settled(id, 300_000);
    await sleep(35_000);
    const final = (await sessionGrants(id)).find((g) => g.id === grant.id);
    Object.assign(found, { final: final?.state, finalReason: final?.reason ?? null, later: (await sessionGrants(id)).filter((g) => !before.has(g.id) && g.id !== grant.id).map((g) => ({ state: g.state, reason: g.reason })) });
  } catch (error) {
    found.error = error.message;
  } finally {
    holder?.kill("SIGINT");
    fs.rmSync(`${app}/.duration`, { force: true });
  }
  log(`second message, ${engine}, while ${when}, ${found.delivery}: ${found.before} -> ${found.final ?? found.error} (${found.finalReason ?? ""})`);
  return found;
}

/** The processes a session started: those with its id in their environment, or working in the invented repository. */
function processesOf(id) {
  return fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid).flatMap((pid) => {
    try {
      const mine = fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`HUNDREDFOLD_SESSION_ID=${id}`);
      const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      if (!mine && cwd !== app && !cwd.startsWith(`${app}/`)) return [];
      const started = fs.readFileSync(`/proc/${pid}/stat`, "utf8").replace(/^.*\) /s, "").split(" ")[19];
      return [{ pid: Number(pid), started, line: fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " ").trim() }];
    } catch {
      return [];
    }
  });
}
const serverOf = (id) => processesOf(id).find((found) => /\bserve\b/.test(found.line))?.pid ?? null;
// By the test's own file too: Node 22 runs it in a child that has no `--test` on its command line.
const testsOf = (id) => processesOf(id).filter((found) => /node .*--test|npm test|total\.test\.js/.test(found.line) && !/\bgrant run\b/.test(found.line));
const askedBy = (id) => processesOf(id).filter((found) => /\bgrant run\b/.test(found.line));

/** A stop of an OpenCode session whose command waits or runs, and what is left of it. */
async function stopCase(when, message) {
  const found = { when, messageBehindTheStop: message, problems: [] };
  fs.writeFileSync(`${app}/.duration`, "120000");
  if (when === "waiting") {
    holder = spawn(process.execPath, [`${repo}/packages/hundredfold/dist/bin/hundredfold.js`, "grant", "run", "--cpus", "2", "--", "sleep", "600"], { env, cwd: scratch, stdio: "ignore" });
    await sleep(8000);
  }
  try {
    const { id } = await api("POST", "/api/sessions", { engine: "opencode", prompt: "run the tests" });
    const wanted = when === "waiting" ? "queued" : "running";
    const grant = await until(async () => (await sessionGrants(id)).find((g) => g.state === wanted), 200_000, `a ${wanted} grant`);
    await sleep(3000);
    const server = serverOf(id);
    if (!server) found.problems.push("no server process seen before the stop");
    if (!askedBy(id).length) found.problems.push("no `grant run` was there before the stop");
    if (when === "running" && !testsOf(id).length) found.problems.push("the tests were not running before the stop");
    const before = processesOf(id);
    const stoppedAt = Date.now();
    await api("POST", `/api/sessions/${id}/stop`, {});
    if (message) await api("POST", `/api/sessions/${id}/message`, { message: "Reply with only the word noted." });
    await until(async () => !testsOf(id).length, 60_000, "the tests to be gone").catch(() => found.problems.push(`still running: ${testsOf(id).map((p) => p.line).join(" | ")}`));
    // Nothing of the tests ran while the command waited, so there is only the request itself to be gone.
    if (when === "running") found.testsGoneSeconds = Math.round((Date.now() - stoppedAt) / 100) / 10;
    await until(async () => !askedBy(id).length, 60_000, "the request to be gone").catch(() => found.problems.push(`still asking: ${askedBy(id).map((p) => p.line).join(" | ")}`));
    found.requestGoneSeconds = Math.round((Date.now() - stoppedAt) / 100) / 10;
    await until(async () => server === null || !fs.existsSync(`/proc/${server}`), 60_000, "the server to be gone").catch(() => found.problems.push("the stopped server is still there"));
    found.serverGoneSeconds = Math.round((Date.now() - stoppedAt) / 100) / 10;
    if (message) {
      const session = await until(async () => {
        const got = await api("GET", `/api/sessions/${id}`);
        const reply = got.messages?.filter((m) => m.role === "assistant").at(-1)?.content;
        return got.status === "idle" && /noted/i.test(reply ?? "") ? got : null;
      }, 180_000, "the answer to the new message").catch(() => null);
      if (!session) found.problems.push(`no answer: ${(await api("GET", `/api/sessions/${id}`)).status}`);
      found.newServer = serverOf(id) !== null && serverOf(id) !== server;
      if (!found.newServer) found.problems.push("no new server for the new message");
    }
    // Past a sync, so that the gateway's record shows how it ended.
    await sleep(35_000);
    const grants = await sessionGrants(id);
    const after = grants.find((g) => g.id === grant.id);
    Object.assign(found, { command: grant.command, state: after?.state, reason: after?.reason ?? null, exitCode: after?.exitCode ?? null });
    if (after?.state !== "cancelled") found.problems.push(`the grant ended as ${after?.state}`);
    if (grants.some((g) => !g.endedAt)) found.problems.push("a grant of the session's is still open");
    // What this one stop left, before the clean-up below can end it. With no new message, nothing of the session at
    // all. With one, its new server may be there, but nothing from before the stop, no request and no tests.
    const [asked, tests] = [askedBy(id), testsOf(id)];
    const left = processesOf(id).filter((now) => !message || [...asked, ...tests].some((one) => one.pid === now.pid)
      || before.some((then) => then.pid === now.pid && then.started === now.started));
    found.leftByTheStop = left.length;
    if (left.length) found.problems.push(`left by the stop: ${left.map((p) => p.line).join(" | ")}`);
    await api("POST", `/api/sessions/${id}/stop`, {});
    await api("DELETE", `/api/sessions/${id}`);
    await until(async () => !processesOf(id).length, 60_000, "the session's processes to be gone").catch(() => found.problems.push(`left behind: ${processesOf(id).map((p) => p.line).join(" | ")}`));
  } catch (error) {
    found.problems.push(error.message);
  } finally {
    holder?.kill("SIGINT");
    holder = null;
    fs.rmSync(`${app}/.duration`, { force: true });
    await sleep(5000);
  }
  log(`stop while ${when}${message ? ", a message behind it" : ""}: ${found.state}, ${found.reason}; ${when === "running" ? `tests gone ${found.testsGoneSeconds} s, ` : ""}request gone ${found.requestGoneSeconds} s, server ${found.serverGoneSeconds} s; ${found.problems.length ? `PROBLEMS: ${found.problems.join("; ")}` : "nothing held or left"}`);
  return found;
}

const results = [];
const messages = [];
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
    let reached = false;
    let unread = null;
    try {
      const found = conversation(engine, session.engineSessionId);
      reached = found.reached;
      fs.mkdirSync(`${out}/conversations`, { recursive: true });
      fs.writeFileSync(`${out}/conversations/run-${index + 1}-${engine}.jsonl`, `${found.entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    } catch (error) {
      unread = error.message;
    }
    results.push({
      run: index + 1, engine, session: id, status: session.status, error: session.lastError ?? null,
      seconds: Math.round((Date.now() - startedAt) / 1000), costUsd: session.totalCost ?? null,
      granted: grantedAndPassed(grants),
      reached,
      ...(unread ? { unread } : {}),
      grants,
      reply: reply?.slice(0, 600) ?? null,
    });
    fs.writeFileSync(`${out}/runs.json`, `${JSON.stringify(results, null, 2)}\n`);
    log(`run ${index + 1} ${engine}: ${session.status}, ${grants.length ? `granted (${grants.map((g) => g.command).join("; ")})` : "NO GRANT"}, ${reached ? "result reached the model" : `RESULT NOT SEEN BY THE MODEL${unread ? ` (${unread})` : ""}`}`);
  }
  for (const engine of process.env.NO_MESSAGES ? [] : ["claude", "opencode"]) {
    const first = results.find((run) => run.engine === engine);
    if (!first) continue;
    for (const when of ["waiting", "running"]) {
      for (const delivery of [undefined, "queue"]) {
        messages.push(await secondMessage(engine, first.session, when, delivery));
        fs.writeFileSync(`${out}/messages.json`, `${JSON.stringify(messages, null, 2)}\n`);
      }
    }
  }
  const stops = [];
  for (let round = 0; round < Number(process.env.STOPS ?? 0); round++) {
    for (const when of ["running", "waiting"]) {
      for (const message of [false, true]) {
        stops.push(await stopCase(when, message));
        fs.writeFileSync(`${out}/stops.json`, `${JSON.stringify(stops, null, 2)}\n`);
      }
    }
  }
  if (stops.length) {
    const scopes = execFileSync("systemctl", ["--user", "list-units", "--type=scope", "--no-legend", "hundredfold-*"], { env, encoding: "utf8" }).trim();
    log(`stops: ${stops.filter((stop) => !stop.problems.length).length}/${stops.length} left nothing; scopes still listed: ${scopes || "none"}`);
  }
  if (results.length) await tally();
} finally {
  await finish();
  standIn?.server.close();
}
for (const engine of ["claude", "opencode"]) {
  const mine = results.filter((run) => run.engine === engine);
  log(`${engine}: ${mine.filter((run) => run.granted && run.reached).length}/${mine.length} used a grant and got the result`);
}
log(`all: ${results.filter((run) => run.granted && run.reached).length}/${results.length} used a grant and got the result`);
process.exit(0);
