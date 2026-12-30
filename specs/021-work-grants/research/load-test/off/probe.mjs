// Runs inside the sandbox run.sh makes. Starts a gateway from the checkout at /tmp/off/repo with a
// fake binary for every engine, starts each engine every way the gateway does, stops and deletes the
// sessions, and writes what was executed and what was left in the instance home to /tmp/off/out.json.
//
// usage: probe.mjs <absent|off|on|switched>
//   absent  no workGrants section at all
//   off     a filled-in workGrants section with enabled: false
//   on      enabled, command backend: the control that shows the comparison can see the feature
//   switched  on for one session, then turned off while running; only what follows is reported
import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const mode = process.argv[2];
const ROOT = "/tmp/off";
const REPO = `${ROOT}/repo`;
const PACKAGE = `${REPO}/packages/hundredfold`;
const HOST_HOME = `${ROOT}/host`;
const HOME_DIR = `${HOST_HOME}/.hundredfold-off`;
const WORK = `${ROOT}/work`;
const PORT = 8555;
const URL_BASE = `http://127.0.0.1:${PORT}`;
const here = path.dirname(new URL(import.meta.url).pathname);
const requireRepo = createRequire(`${PACKAGE}/package.json`);
const yaml = requireRepo("js-yaml");
const WebSocket = requireRepo("ws");
const ENGINES = ["claude", "codex", "grok", "hermes", "pi", "opencode", "antigravity", "musecode"];
const BINARIES = ["claude", "codex", "grok", "hermes", "pi", "opencode", "agy", "muse"];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (text) => process.stdout.write(`[probe ${mode}] ${text}\n`);

for (const dir of [`${ROOT}/bin`, `${ROOT}/records`, `${ROOT}/trace`, HOST_HOME, WORK, `${ROOT}/account`, `${ROOT}/remote/work`]) {
  fs.mkdirSync(dir, { recursive: true });
}
for (const name of BINARIES) {
  fs.copyFileSync(`${here}/fake-engine.mjs`, `${ROOT}/bin/${name}`);
  fs.chmodSync(`${ROOT}/bin/${name}`, 0o755);
}
// The copies are run by name, so node has to be told they are modules.
fs.writeFileSync(`${ROOT}/bin/package.json`, '{"type":"module"}\n');
fs.copyFileSync(`${PACKAGE}/src/engines/__tests__/fixtures/fake-ssh.mjs`, `${ROOT}/bin/ssh`);
fs.chmodSync(`${ROOT}/bin/ssh`, 0o755);
// What a remote host must have installed: the same build.
fs.writeFileSync(`${ROOT}/bin/hundredfold`, `#!/bin/sh\nexec '${process.execPath}' '${PACKAGE}/dist/bin/hundredfold.js' "$@"\n`, { mode: 0o755 });

const env = {
  PATH: `${ROOT}/bin:${path.dirname(process.execPath)}:/usr/bin:/bin`,
  HOME: HOST_HOME, USER: "offprobe", LANG: "C.UTF-8", SHELL: "/bin/bash", TERM: "xterm",
};
execFileSync(`${REPO}/scripts/hundredfold-sandbox.sh`, ["create", "off", "--port", String(PORT)], {
  env: { ...env, HUNDREDFOLD_REPO: REPO }, stdio: ["ignore", "inherit", "inherit"],
});

const configFile = `${HOME_DIR}/config.yaml`;
const config = yaml.load(fs.readFileSync(configFile, "utf8"));
config.engines = { ...config.engines, default: "claude" };
for (const [index, engine] of ENGINES.entries()) {
  config.engines[engine] = { ...config.engines[engine], bin: `${ROOT}/bin/${BINARIES[index]}`, model: config.engines[engine]?.model ?? "test-model" };
}
config.engines.pi.model = "test/model";
config.engines.opencode.model = "test/model";
// The "remote" host is this sandbox, reached through a stand-in ssh: the instance home is its own mount.
config.remote = { root: `${ROOT}/remote`, mount: HOME_DIR };
const grants = {
  off: { enabled: false, hosts: { local: { backend: "enforced", grantCpus: 2, grantSize: 1, sessionCpus: 1, sessionsCpus: 1 } }, wrap: true },
  on: { enabled: true, hosts: { local: { backend: "command", command: ["/bin/true"] } }, wrap: true },
}[mode === "switched" ? "on" : mode];
if (grants) config.workGrants = grants;
fs.writeFileSync(configFile, yaml.dump(config));

fs.mkdirSync(`${HOME_DIR}/org/lab`, { recursive: true });
fs.writeFileSync(`${HOME_DIR}/org/lab/department.yaml`, "name: lab\ndisplayName: Lab\n");
const employee = (name, extra) => fs.writeFileSync(`${HOME_DIR}/org/lab/${name}.yaml`, yaml.dump({
  name, displayName: name, department: "lab", rank: "employee", engine: "claude", model: "opus", persona: "You test.", ...extra,
}));
employee("remote-hand", { remoteHost: "remotebox", remoteCwd: `${ROOT}/remote/work` });

const cliEnv = { ...env, HUNDREDFOLD_HOME: HOME_DIR, HUNDREDFOLD_REPO: REPO, HUNDREDFOLD_NO_OPEN: "1", CLAUDE_CONFIG_DIR: `${HOME_DIR}/.claude-sandbox` };
const gatewayLog = fs.openSync(`${ROOT}/gateway.log`, "w");
const gateway = spawn("strace", [
  "-ff", "-qq", "-tt", "-v", "-s", "200000", "-e", "trace=execve", "-e", "signal=none", "-o", `${ROOT}/trace/t`,
  process.execPath, `${PACKAGE}/dist/bin/hundredfold.js`, "start", "--port", String(PORT),
], { env: cliEnv, cwd: WORK, stdio: ["ignore", gatewayLog, gatewayLog] });

async function until(check, ms, what) {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await check().catch(() => null);
    if (found) return found;
    if (Date.now() > deadline) { log(`gave up waiting for ${what}`); return null; }
    await sleep(250);
  }
}

await until(async () => (await fetch(`${URL_BASE}/api/status`)).ok, 90_000, "the gateway");
const token = JSON.parse(fs.readFileSync(`${HOME_DIR}/gateway.json`, "utf8")).token;
const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const api = async (method, route, body) => {
  const response = await fetch(`${URL_BASE}${route}`, { method, headers, body: body && JSON.stringify(body) });
  const text = await response.text();
  try { return { status: response.status, body: JSON.parse(text) }; } catch { return { status: response.status, body: text }; }
};

const steps = [];
const recordsNow = () => fs.readdirSync(`${ROOT}/records`).sort();

/** Attach to the terminal view as the web page does, give it a size, and leave. */
async function view(id) {
  const socket = new WebSocket(`ws://127.0.0.1:${PORT}/ws/pty/${id}`, { headers: { authorization: `Bearer ${token}`, origin: URL_BASE } });
  const said = [];
  socket.on("message", (data, binary) => { if (!binary) said.push(String(data).slice(0, 300)); });
  socket.on("error", (error) => said.push(`error: ${error.message}`));
  socket.on("open", () => {
    socket.send(JSON.stringify({ type: "resize", cols: 100, rows: 30 }));
    socket.send(JSON.stringify({ type: "viewing", viewing: true }));
  });
  await sleep(5000);
  socket.close();
  return said.filter((line) => line.includes("error")).slice(0, 2);
}

async function exercise(label, body) {
  const before = new Set(recordsNow());
  const created = await api("POST", "/api/sessions", body);
  const id = created.body?.id;
  if (!id) return steps.push({ label, refused: created });
  const session = await until(async () => {
    const { body: found } = await api("GET", `/api/sessions/${id}`);
    return ["idle", "error", "interrupted"].includes(found.status) ? found : null;
  }, 45_000, `${label} to settle`);
  const viewSaid = await view(id);
  let duplicated = null;
  if (session?.engineSessionId) {
    const copy = await api("POST", `/api/sessions/${id}/duplicate`, {});
    duplicated = copy.status;
    if (copy.body?.id) {
      await view(copy.body.id);
      await api("DELETE", `/api/sessions/${copy.body.id}`);
    }
  }
  const skillsSeen = (await api("GET", "/api/skills")).body;
  const stopped = await api("POST", `/api/sessions/${id}/stop`, {});
  const deleted = await api("DELETE", `/api/sessions/${id}`);
  await sleep(1500);
  const started = recordsNow().filter((file) => !before.has(file));
  steps.push({
    label, duplicated, status: session?.status ?? "still running", lastError: session?.lastError ?? null, viewSaid,
    stop: stopped.status, delete: deleted.status, records: started.length,
    skills: Array.isArray(skillsSeen) ? skillsSeen.map((skill) => skill.name).sort() : skillsSeen,
  });
  log(`${label}: ${session?.status ?? "still running"}, ${started.length} engine starts`);
}

const prompt = "Say the word ready.";
// What happened before this moment is left out of the result.
let since = 0;
if (mode === "switched") {
  await exercise("warm-up", { engine: "claude", prompt });
  config.workGrants.enabled = false;
  fs.writeFileSync(configFile, yaml.dump(config));
  await sleep(8000);
  steps.length = 0;
  since = Date.now();
}
for (const engine of ENGINES) await exercise(engine, { engine, prompt });
await exercise("claude-remote", { employee: "remote-hand", prompt });

// OpenCode server mode is one setting for the whole instance, read live, so it gets its own pass.
config.engines.opencode.mode = "server";
fs.writeFileSync(configFile, yaml.dump(config));
await sleep(3000);
await exercise("opencode-server", { engine: "opencode", prompt });

const features = (await api("GET", "/api/features")).body;
const listedSkills = (await api("GET", "/api/skills")).body;
gateway.kill("SIGINT");
try { execFileSync(process.execPath, [`${PACKAGE}/dist/bin/hundredfold.js`, "stop", "--port", String(PORT)], { env: cliEnv, stdio: "ignore", timeout: 20_000 }); } catch { /* already down */ }
await sleep(2000);

/** `strace -tt` starts each line with the local time of day. */
function clockOf(ms) {
  if (!ms) return "";
  const at = new Date(ms);
  return new Date(ms - at.getTimezoneOffset() * 60_000).toISOString().slice(11, 23);
}
const TEXT = /\.(md|ya?ml|json|txt|toml|js|mjs|sh|env)$/;
const SKIP = /(^|\/)(logs|sessions|tmp|run|cache|node_modules)\/|\.db(-wal|-shm)?$|\.log$|gateway\.json$|\.pid$/;
function snapshot(root) {
  const found = {};
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const name = path.relative(root, file);
      if (entry.isSymbolicLink()) found[name] = `link ${fs.readlinkSync(file)}`;
      else if (SKIP.test(entry.isDirectory() ? `${name}/` : name)) continue;
      else if (entry.isDirectory()) walk(file);
      else found[name] = TEXT.test(entry.name) ? fs.readFileSync(file, "utf8") : `sha ${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16)}`;
    }
  };
  walk(root);
  return found;
}

fs.writeFileSync(`${ROOT}/out.json`, JSON.stringify({
  mode, steps, features, listedSkills,
  records: recordsNow().filter((file) => Number(file.split("-")[0]) >= since).map((file) => JSON.parse(fs.readFileSync(`${ROOT}/records/${file}`, "utf8"))),
  traces: fs.readdirSync(`${ROOT}/trace`).flatMap((file) => fs.readFileSync(`${ROOT}/trace/${file}`, "utf8").split("\n").filter((line) => line.includes("execve(") && line >= clockOf(since))),
  homes: { instance: snapshot(HOME_DIR), host: snapshot(HOST_HOME), account: snapshot(`${ROOT}/account`) },
}));
process.exit(0);
