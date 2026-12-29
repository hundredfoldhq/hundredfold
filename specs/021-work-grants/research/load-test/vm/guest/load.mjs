// SC-001 and SC-002: the limits under a full load, always beside the same load without the feature.
//
// The machine has 4 CPUs, divided as the spec divides a bigger one: 2 for grants at 1 each, 1 for all
// sessions together, 1 free. Three sessions fill the session ceiling with heavy work and no grant, and
// four commands that each want the whole machine ask for grants (twice as many as fit); one asks for 2.
// CPU is read from each control group's cpu.stat once a second.
//
//   node load.mjs <result.json>
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { promisify } from "node:util";
import {
  api, ENV, GUEST, log, LT, populated, run, scopesIn, scriptDone, setGrants, setupGateway, sleep, sliceDir, startGateway,
  startSession, stopGateway, stopSession, usageUs, userRoot,
} from "./lib.mjs";

const out = process.argv[2];
const NUMBERS = { grantCpus: 2, grantSize: 1, sessionCpus: 1, sessionsCpus: 1 };
const THREADS = os.cpus().length;
const COMMAND_SECONDS = 90;
const SESSION_SECONDS = 260;
// Times the one-CPU command is run for each figure; its median is taken.
const RESERVE_RUNS = 9;
const node = `${LT}/node`;
const exec = promisify(execFile);
const result = { cpus: THREADS, numbers: NUMBERS, commandSeconds: COMMAND_SECONDS };
const save = () => fs.writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);

const fixed = async (rounds) => Number((await exec(node, [`${GUEST}/fixed.mjs`, String(rounds)], { env: ENV })).stdout);
const times = async (n, make) => {
  const found = [];
  for (let at = 0; at < n; at++) found.push(await make());
  return found;
};

/** A status request from outside every limit, timed. */
async function statusMs() {
  const from = performance.now();
  await api("GET", "/api/status");
  return Math.round(performance.now() - from);
}

/** How long a session that does nothing heavy takes to start a small program. */
async function idleSession() {
  const session = await startSession("idle", `${node} ${GUEST}/small.mjs 10 > "$0.json"`);
  await scriptDone(session, 600_000);
  return JSON.parse(fs.readFileSync(`${session.file}.json`, "utf8"));
}

/** Once a second: CPU time used so far by every group there is. */
function sampler(root) {
  const samples = [];
  const groups = () => {
    const found = { total: "/sys/fs/cgroup" };
    for (const [label, slice] of [["grants", "hundredfold-grants"], ["sessions", "hundredfold-sessions"], ["plain", "without"]]) {
      const dir = sliceDir(root, slice);
      found[label] = dir;
      for (const scope of scopesIn(dir)) if (populated(`${dir}/${scope}`)) found[`${label}/${scope}`] = `${dir}/${scope}`;
    }
    return found;
  };
  const timer = setInterval(() => {
    const used = {};
    for (const [name, dir] of Object.entries(groups())) {
      const value = usageUs(dir);
      if (value !== null) used[name] = value;
    }
    samples.push({ at: performance.now(), wall: Date.now(), used });
  }, 1000);
  return { samples, stop: () => clearInterval(timer) };
}

/** The most CPUs each group used over any window of at least 30 seconds it was there for all of. */
export function windows(samples, seconds = 30) {
  const most = {};
  for (let from = 0; from < samples.length; from++) {
    const to = samples.findIndex((sample) => sample.at - samples[from].at >= seconds * 1000);
    if (to < 0) break;
    const [first, last] = [samples[from], samples[to]];
    for (const [name, value] of Object.entries(last.used)) {
      if (!(name in first.used)) continue;
      const cpus = (value - first.used[name]) / 1000 / (last.at - first.at);
      most[name] = Math.max(most[name] ?? 0, Math.round(cpus * 1000) / 1000);
    }
  }
  return most;
}

/** One command alone on the idle machine: a limit that works shows here, where nothing else holds it back. */
async function solo(granted, root) {
  const words = [node, `${GUEST}/burn.mjs`, String(THREADS), "45", "solo"];
  const sampling = sampler(root);
  const child = granted
    ? run(`${LT}/bin/hundredfold`, ["grant", "run", "--", ...words])
    : run("systemd-run", ["--user", "--scope", "--quiet", "--collect", "--slice=without.slice", "--", ...words]);
  await new Promise((resolve) => child.on("exit", resolve));
  sampling.stop();
  const most = windows(sampling.samples);
  return Math.max(0, ...Object.entries(most).filter(([name]) => name.startsWith(`${granted ? "grants" : "plain"}/`)).map(([, cpus]) => cpus));
}

/** The whole load, with grants or without, and what is measured while it runs. */
async function loaded(granted, root, rounds) {
  const burn = (seconds, tag) => `${node} ${GUEST}/burn.mjs ${THREADS} ${seconds} ${tag}`;
  // Without the feature each piece still gets a group of its own, with no limit, so it can be measured.
  const inGroup = (unit, words) => `systemd-run --user --scope --quiet --collect --slice=without.slice --unit=${unit} -- ${words}`;
  const stamp = Date.now().toString(36);
  const sampling = sampler(root);
  const sessions = [];
  for (let at = 0; at < 3; at++) {
    const work = burn(SESSION_SECONDS, `session-${at}`);
    sessions.push(await startSession(`busy-${at}`, granted ? work : inGroup(`session-${at}-${stamp}`, work)));
  }
  await sleep(15_000);
  const began = performance.now();
  const commands = [0, 1, 2, 3].map((at) => {
    const words = [node, `${GUEST}/burn.mjs`, String(THREADS), String(COMMAND_SECONDS), `command-${at}`];
    const child = granted
      ? run(`${LT}/bin/hundredfold`, ["grant", "run", ...(at === 2 ? ["--cpus", "2"] : []), "--", ...words], { stdio: ["ignore", "ignore", fs.openSync(`${LT}/run/command-${at}.err`, "w")] })
      : run("systemd-run", ["--user", "--scope", "--quiet", "--collect", "--slice=without.slice", `--unit=command-${at}-${stamp}`, "--", ...words]);
    return new Promise((resolve) => child.on("exit", (code) => resolve({ code, seconds: Math.round((performance.now() - began) / 1000) })));
  });
  await sleep(20_000);
  log("under load: the reserve, the status request, the idle session");
  const status = [];
  const polling = setInterval(() => statusMs().then((ms) => status.push(ms), () => status.push(-1)), 2000);
  const reserve = await times(RESERVE_RUNS, () => fixed(rounds));
  const idle = await idleSession();
  const ended = await Promise.all(commands);
  clearInterval(polling);
  sampling.stop();
  for (const { id } of sessions) await stopSession(id);
  await sleep(10_000);
  return {
    windows: windows(sampling.samples), reserveMs: reserve, statusMs: status, idleSessionMs: idle, commands: ended,
    said: granted ? [0, 1, 2, 3].map((at) => fs.readFileSync(`${LT}/run/command-${at}.err`, "utf8").trim()) : undefined,
    samples: sampling.samples,
  };
}

fs.mkdirSync(`${LT}/run`, { recursive: true });
setupGateway();
await startGateway();
const root = userRoot();

log("off: the idle machine");
await setGrants(null);
// About six seconds of one CPU here.
const probe = await fixed(200);
const rounds = Math.max(50, Math.round((200 * 6000) / probe));
result.rounds = rounds;
result.idle = { reserveMs: await times(RESERVE_RUNS, () => fixed(rounds)), statusMs: await times(10, statusMs), idleSessionMs: await idleSession() };
save();

log("off: one command alone");
result.soloWithout = await solo(false, root);
log("off: the whole load");
result.without = await loaded(false, root, rounds);
save();

log("on");
result.effective = (await setGrants(NUMBERS)).effective;
result.idleOn = { reserveMs: await times(RESERVE_RUNS, () => fixed(rounds)), idleSessionMs: await idleSession() };
log("on: one command alone");
result.soloWith = await solo(true, root);
save();
log("on: the whole load");
result.with = await loaded(true, root, rounds);
save();
await setGrants(null);
stopGateway();
log("done");
process.exit(0);
