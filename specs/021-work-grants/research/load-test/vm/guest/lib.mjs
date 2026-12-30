// Shared by the tests that run inside the throwaway machine, as an ordinary user with lingering on.
// They use the real unit names and state folder: never run them on a machine that does anything else.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

export const LT = `${os.homedir()}/lt`;
export const GUEST = `${LT}/guest`;
export const HOME_DIR = `${os.homedir()}/.hundredfold`;
export const STATE = `${os.homedir()}/.local/state/hundredfold/grants`;
export const PORT = 8612;
const requirePkg = createRequire(`${LT}/pkg/package.json`);
const yaml = requirePkg("js-yaml");
const Database = requirePkg("better-sqlite3");

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const log = (text) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${text}\n`);
export const ENV = {
  ...process.env,
  PATH: `${LT}/bin:/usr/local/bin:/usr/bin:/bin`,
  XDG_RUNTIME_DIR: `/run/user/${process.getuid()}`,
};

export async function until(check, ms, what, every = 500) {
  const deadline = Date.now() + ms;
  for (;;) {
    let found = null;
    try {
      found = await check();
    } catch {
      found = null;
    }
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await sleep(every);
  }
}

const cli = (...args) => execFileSync(`${LT}/bin/hundredfold`, args, { env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

// ---- the gateway ----

export function setupGateway() {
  if (!fs.existsSync(`${HOME_DIR}/config.yaml`)) {
    execFileSync(`${LT}/bin/hundredfold`, ["setup"], { env: { ...ENV, HUNDREDFOLD_SETUP_NAME: "Load" }, stdio: ["ignore", "ignore", "inherit"] });
  }
  editConfig((config) => {
    config.gateway = { ...config.gateway, port: PORT, authRequired: false };
    config.portal = { ...config.portal, onboarded: true };
    config.engines.default = "codex";
    config.engines.codex = { ...config.engines.codex, bin: `${LT}/bin/codex` };
  });
  fs.mkdirSync(`${HOME_DIR}/cron`, { recursive: true });
  fs.writeFileSync(`${HOME_DIR}/cron/jobs.json`, JSON.stringify([{ id: "board-walk", name: "Board walk", enabled: false, schedule: "0 * * * *", prompt: "", action: "board-walk" }]));
}

export function editConfig(change) {
  const file = `${HOME_DIR}/config.yaml`;
  const config = yaml.load(fs.readFileSync(file, "utf8"));
  change(config);
  fs.writeFileSync(file, yaml.dump(config));
}

const headers = () => ({ authorization: `Bearer ${JSON.parse(fs.readFileSync(`${HOME_DIR}/gateway.json`, "utf8")).token}`, "content-type": "application/json" });

export async function api(method, route, body, timeoutMs = 60_000) {
  const response = await fetch(`http://127.0.0.1:${PORT}${route}`, { method, headers: headers(), body: body && JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  // A refused or failed request is not an answered one.
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * `inside`: words to start the gateway under, such as a `systemd-run` that puts it in a group of its own.
 * A gateway that ends as it starts is an error, unless `again`: then it is started again, up to three starts, and what
 * is returned says of each that ended which process ids the gateway before it had written down. A start signals
 * those, and after a reset one of them can be a thread of its own (`ownThread`). Any other end is for the caller to judge.
 */
export async function startGateway(inside = [], { again = false } = {}) {
  const answers = () => fetch(`http://127.0.0.1:${PORT}/api/status`).then((response) => response.ok, () => false);
  // One left running by the test before this one will do.
  const ended = [];
  if (await answers()) return ended;
  for (;;) {
    const recorded = recordedPids();
    await launchGateway(inside);
    const pid = Number(fs.readFileSync(`${HOME_DIR}/gateway.pid`, "utf8"));
    const up = await until(async () => ((await answers()) ? "up" : !fs.existsSync(`/proc/${pid}`) && "ended"), 900_000, "the gateway");
    if (up === "up") return ended;
    ended.push({ pid, recorded, ownThread: recorded.some((old) => old > pid && old <= pid + THREADS_OF_A_START) });
    log(`the gateway ended as it started: ${JSON.stringify(ended.at(-1))}`);
    if (!again || ended.length === 3) throw new Error(`the gateway ended as it started: ${JSON.stringify(ended)}`);
  }
}

/** A process's threads are numbered on from its own id. Node has made fewer than this many when the signal is sent. */
const THREADS_OF_A_START = 16;
function recordedPids() {
  try {
    const { pid, ptyPids } = JSON.parse(fs.readFileSync(`${HOME_DIR}/gateway.json`, "utf8"));
    return [pid, ...(ptyPids ?? [])].filter(Number.isSafeInteger);
  } catch {
    return [];
  }
}

async function launchGateway(inside) {
  const [command, ...args] = [...inside, `${LT}/bin/hundredfold`, "start", "--daemon", "--no-wait", "--port", String(PORT)];
  const status = await new Promise((resolve) => run(command, args).on("exit", resolve));
  if (status !== 0) throw new Error(`the gateway's start ended with ${status}`);
}

export const stopGateway = () => cli("stop", "--port", String(PORT));

/** Turns grants on with these numbers, or off with null, and waits until the host has taken it. */
export async function setGrants(numbers) {
  editConfig((config) => {
    config.workGrants = numbers
      ? { enabled: true, wrap: true, hosts: { local: { backend: "enforced", containerCpus: 0, waitMinutes: 25, runMinutes: 60, ...numbers } } }
      : { enabled: false };
  });
  const policies = () => (fs.existsSync(`${STATE}/policies`) ? fs.readdirSync(`${STATE}/policies`).filter((name) => name.endsWith(".json")) : []);
  if (!numbers) return until(() => policies().length === 0, 600_000, "the policy to be taken back");
  return until(async () => {
    const host = (await api("GET", "/api/work-grants")).hosts.find((found) => found.host === "local");
    return host?.state === "ready" && host.effective?.grantCpus === numbers.grantCpus && host.effective?.sessionsCpus === numbers.sessionsCpus ? host : null;
  }, 600_000, "the host to be ready", 2000);
}

// ---- sessions (a stand-in engine that runs one script, see fake-codex.mjs) ----

let scripts = 0;
export async function startSession(name, script) {
  const file = `${LT}/run/${name}-${process.pid}-${++scripts}.sh`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${script}\n`);
  const { id } = await api("POST", "/api/sessions", { engine: "codex", prompt: `RUN-SCRIPT:${file}` });
  return { id, file };
}
export const stopSession = (id) => api("POST", `/api/sessions/${id}/stop`, {});
/** The stand-in engine of a session, which wrote down its pid. */
export const enginePid = (session) => until(() => Number(fs.readFileSync(`${session.file}.pid`, "utf8")), 120_000, "the engine to start");
export const scriptDone = (session, ms) => until(() => fs.existsSync(`${session.file}.done`), ms, `${session.file} to finish`);

// ---- processes, cgroups and the host's own record ----

export const run = (command, args, options = {}) => spawn(command, args, { env: ENV, stdio: "ignore", ...options });

export function userRoot() {
  const group = execFileSync("systemctl", ["--user", "show", "-p", "ControlGroup", "--value", "--", "-.slice"], { env: ENV, encoding: "utf8" }).trim();
  return `/sys/fs/cgroup${group}`;
}
/** Where a slice of the user manager is: every dash in its name is a level. */
export function sliceDir(root, name) {
  const parts = name.split("-");
  return path.join(root, ...parts.map((_part, at) => `${parts.slice(0, at + 1).join("-")}.slice`));
}
export function usageUs(dir) {
  try {
    return Number(/^usage_usec (\d+)$/m.exec(fs.readFileSync(`${dir}/cpu.stat`, "utf8"))[1]);
  } catch {
    return null;
  }
}
export function scopesIn(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith(".scope"));
  } catch {
    return [];
  }
}
/** As the product has it: one that is gone holds nothing, and one that cannot be read counts as held. */
export const populated = (dir) => {
  try {
    return /^populated 1$/m.test(fs.readFileSync(`${dir}/cgroup.events`, "utf8"));
  } catch (error) {
    return error.code !== "ENOENT";
  }
};

/** Processes whose command line holds `text`, this one apart. */
export function processesWith(text) {
  return fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((name) => {
    try {
      const line = fs.readFileSync(`/proc/${name}/cmdline`, "utf8").replaceAll("\0", " ");
      return line.includes(text) && Number(name) !== process.pid ? [{ pid: Number(name), line }] : [];
    } catch {
      return [];
    }
  });
}

export function hostRows() {
  if (!fs.existsSync(`${STATE}/grants.db`)) return [];
  const database = new Database(`${STATE}/grants.db`, { readonly: true });
  try {
    return database.prepare("SELECT * FROM grants ORDER BY seq").all();
  } finally {
    database.close();
  }
}

export function grantList() {
  return JSON.parse(cli("grant", "list", "--json"));
}
