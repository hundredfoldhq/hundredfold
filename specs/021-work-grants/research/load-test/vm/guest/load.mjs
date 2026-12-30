// SC-001 and SC-002: the limits under a full load, always beside the same load without the feature.
//
// The machine has 4 CPUs, divided as the spec divides a bigger one: 2 for grants at 1 each, 1 for all
// sessions together, 1 free. Three sessions fill the session ceiling with heavy work and no grant, and
// four commands that each want the whole machine ask for grants (twice as many as fit); one asks for 2.
// CPU is read from each control group's cpu.stat once a second.
//
// The load goes on until everything has been measured, with the feature and without: the commands end once a
// file says so, and the sessions once the commands have. When each measurement was taken is kept beside its
// result, and report.mjs refuses one that was not taken under the whole load.
//
// The gateway and the one-CPU command each sit in a scope of their own in the slice where the load without
// the feature goes. That is where they have to hold their own: a login session's scope, outside the user
// manager, is kept its share however many threads run inside it, with the feature or without.
//
//   node load.mjs <result.json>
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { promisify } from "node:util";
import {
  api, ENV, GUEST, HOME_DIR, log, LT, populated, run, scopesIn, scriptDone, setGrants, setupGateway, sleep, sliceDir, startGateway,
  startSession, stopGateway, stopSession, until, usageUs, userRoot,
} from "./lib.mjs";

const out = process.argv[2];
const NUMBERS = { grantCpus: 2, grantSize: 1, sessionCpus: 1, sessionsCpus: 1 };
const THREADS = os.cpus().length;
const COMMAND_SECONDS = 90;
// Times the one-CPU command is run for each figure; its median is taken.
const RESERVE_RUNS = 9;
const node = `${LT}/node`;
const exec = promisify(execFile);
const result = { cpus: THREADS, numbers: NUMBERS, commandSeconds: COMMAND_SECONDS };
const save = () => fs.writeFileSync(out, `${JSON.stringify(result, null, 1)}\n`);

const BESIDE = ["--user", "--scope", "--quiet", "--collect", "--slice=without.slice", "--"];
const fixed = async (rounds) => Number((await exec("systemd-run", [...BESIDE, node, `${GUEST}/fixed.mjs`, String(rounds)], { env: ENV })).stdout);
/** The control group a command started that way finds itself in, and the gateway's. */
const placed = async () => ({
  probe: (await exec("systemd-run", [...BESIDE, "cat", "/proc/self/cgroup"], { env: ENV })).stdout.trim(),
  gateway: fs.readFileSync(`/proc/${JSON.parse(fs.readFileSync(`${HOME_DIR}/gateway.pid`, "utf8"))}/cgroup`, "utf8").trim(),
});
const times = async (n, make) => {
  const found = [];
  for (let at = 0; at < n; at++) found.push(await make());
  return found;
};

/** What `make` gives, and when it was made, on the clock the samples are on. */
async function timed(make) {
  const from = performance.now();
  const value = await make();
  return { value, from, to: performance.now() };
}

/** A status request from outside every limit, timed. */
async function statusMs() {
  const from = performance.now();
  await api("GET", "/api/status");
  return Math.round(performance.now() - from);
}

/** How long a session that does nothing heavy takes to start a small program. */
async function idleSession(wrap = (words) => words) {
  const session = await startSession("idle", `${wrap(`${node} ${GUEST}/small.mjs 10`)} > "$0.json"`);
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

const spans = (measurements) => measurements.map(({ from, to }) => ({ from, to }));

/** The one-CPU command on the idle machine, and when, by the clock on the wall: the host's side is checked for it. */
async function idleReserve(rounds) {
  const from = Date.now();
  const reserveMs = await times(RESERVE_RUNS, () => fixed(rounds));
  return { reserveMs, taken: { from, to: Date.now() } };
}

/** The whole load, with grants or without, and what is measured while it runs. */
async function loaded(granted, root, rounds) {
  // Without the feature each piece still gets a group of its own, with no limit, so it can be measured.
  const inGroup = (unit, words) => `systemd-run --user --scope --quiet --collect --slice=without.slice --unit=${unit} -- ${words}`;
  const stamp = Date.now().toString(36);
  const [measured, over] = [`${LT}/run/measured-${stamp}`, `${LT}/run/over-${stamp}`];
  try {
    return await underLoad(granted, root, rounds, { inGroup, stamp, measured, over });
  } finally {
    // Whatever went wrong, nothing here goes on for good.
    for (const file of [measured, over]) fs.writeFileSync(file, "");
  }
}

async function underLoad(granted, root, rounds, { inGroup, stamp, measured, over }) {
  const sampling = sampler(root);
  const sessions = [];
  for (let at = 0; at < 3; at++) {
    const work = `${node} ${GUEST}/burn.mjs ${THREADS} 0 session-${at} ${over}`;
    sessions.push(await startSession(`busy-${at}`, granted ? work : inGroup(`session-${at}-${stamp}`, work)));
  }
  await sleep(15_000);
  const busy = (slice, start) => scopesIn(sliceDir(root, slice)).filter((scope) => scope.startsWith(start) && populated(`${sliceDir(root, slice)}/${scope}`)).length;
  const command = (at) => {
    const began = performance.now();
    const words = [node, `${GUEST}/burn.mjs`, String(THREADS), String(COMMAND_SECONDS), `command-${at}`, measured];
    const child = granted
      ? run(`${LT}/bin/hundredfold`, ["grant", "run", ...(at === 2 ? ["--cpus", "2"] : []), "--", ...words], { stdio: ["ignore", "ignore", fs.openSync(`${LT}/run/command-${at}.err`, "w")] })
      : run("systemd-run", ["--user", "--scope", "--quiet", "--collect", "--slice=without.slice", `--unit=command-${at}-${stamp}`, "--", ...words]);
    return new Promise((resolve) => child.on("exit", (code) => resolve({ code, seconds: Math.round((performance.now() - began) / 1000) })));
  };
  // The first two fill the grants, 1 CPU each, before the other two ask and wait. Without the feature all four run.
  const commands = [command(0), command(1)];
  await until(() => (granted ? busy("hundredfold-grants", "") : busy("without", "command-")) === 2, 120_000, "the first two commands to run");
  commands.push(command(2), command(3));
  await until(() => (granted
    ? busy("hundredfold-sessions", "") >= 3 && busy("hundredfold-grants", "") === 2
    : busy("without", "session-") === 3 && busy("without", "command-") === 4), 120_000, "the whole load to run");
  await sleep(20_000);
  log("under load: the reserve, the status request, the idle session");
  const asked = [];
  const polling = setInterval(() => asked.push(timed(() => statusMs().catch(() => -1))), 2000);
  const reserve = await times(RESERVE_RUNS, () => timed(() => fixed(rounds)));
  const where = await placed();
  const idle = await timed(() => idleSession(granted ? undefined : (words) => inGroup(`idle-${stamp}`, words)));
  clearInterval(polling);
  // Those still waiting for an answer count too: theirs are the slow ones.
  const status = await Promise.all(asked);
  // A sample or two more with everything still at work, so that the last measurement has one on each side.
  await sleep(3000);
  fs.writeFileSync(measured, "");
  log("measured: the commands may end");
  const ended = await Promise.all(commands);
  fs.writeFileSync(over, "");
  sampling.stop();
  for (const { id } of sessions) await stopSession(id);
  await sleep(10_000);
  return {
    windows: windows(sampling.samples), reserveMs: reserve.map(({ value }) => value), statusMs: status.map(({ value }) => value), idleSessionMs: idle.value,
    taken: { reserve: spans(reserve), status: spans(status), idleSession: spans([idle]) }, commands: ended, placed: where,
    said: granted ? [0, 1, 2, 3].map((at) => fs.readFileSync(`${LT}/run/command-${at}.err`, "utf8").trim()) : undefined,
    samples: sampling.samples,
  };
}

// Two limits the load does not press: a grant of 2 CPUs with the machine to itself, and one session
// with more allowed to all sessions together than to it.
const ALONE_SECONDS = 45;
const loose = { grantCpus: 2, grantSize: 1, sessionCpus: 1, sessionsCpus: 2 };
const wants = (tag) => [node, `${GUEST}/burn.mjs`, String(THREADS), String(ALONE_SECONDS), tag];

/** Runs one thing alone and keeps what the group it ran in used. */
async function alone(root, prefix, start) {
  const sampling = sampler(root);
  await start();
  sampling.stop();
  const [group, most] = Object.entries(windows(sampling.samples)).filter(([name]) => name.startsWith(prefix)).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return { group, most, samples: sampling.samples };
}
const exited = (child) => new Promise((resolve) => child.on("exit", resolve));
const bigGrant = (granted, root) => alone(root, granted ? "grants/" : "plain/big-", () => exited(granted
  ? run(`${LT}/bin/hundredfold`, ["grant", "run", "--cpus", "2", "--", ...wants("big")])
  : run("systemd-run", [...BESIDE.slice(0, -1), `--unit=big-${Date.now().toString(36)}`, "--", ...wants("big")])));
const oneSession = (granted, root) => alone(root, granted ? "sessions/" : "plain/onesession-", async () => {
  const work = wants("one-session").join(" ");
  const session = await startSession("alone", granted ? work : `systemd-run ${BESIDE.slice(0, -1).join(" ")} --unit=onesession-${Date.now().toString(36)} -- ${work}`);
  await scriptDone(session, 600_000);
  await stopSession(session.id);
});

fs.mkdirSync(`${LT}/run`, { recursive: true });
setupGateway();
await startGateway(["systemd-run", ...BESIDE]);
const root = userRoot();

log("off: the idle machine");
await setGrants(null);
// About six seconds of one CPU here.
const probe = await fixed(200);
const rounds = Math.max(50, Math.round((200 * 6000) / probe));
result.rounds = rounds;
result.idle = { ...(await idleReserve(rounds)), statusMs: await times(10, statusMs), idleSessionMs: await idleSession() };
save();

log("off: one command alone");
result.soloWithout = await solo(false, root);
log("off: the whole load");
result.without = await loaded(false, root, rounds);
save();
log("off: the two limits the load does not press");
result.big = { without: await bigGrant(false, root) };
result.oneSession = { without: await oneSession(false, root) };
save();

log("on");
result.effective = (await setGrants(NUMBERS)).effective;
result.idleOn = { ...(await idleReserve(rounds)), idleSessionMs: await idleSession() };
log("on: one command alone");
result.soloWith = await solo(true, root);
save();
log("on: the whole load");
result.with = await loaded(true, root, rounds);
save();
log("on: the idle machine again");
result.idleAfter = await idleReserve(rounds);
save();
log("on: the two limits the load does not press");
result.big.with = await bigGrant(true, root);
save();
await setGrants(loose);
result.loose = loose;
result.oneSession.with = await oneSession(true, root);
save();
await setGrants(null);
stopGateway();
log("done");
process.exit(0);
