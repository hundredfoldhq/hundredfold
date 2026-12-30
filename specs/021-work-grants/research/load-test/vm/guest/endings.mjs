// SC-003: fifty grants and more ended in mixed ways. None may stay held, none may leave work running, and none
// may be missing from the record, the host's and the gateway's.
//
//   node endings.mjs run <ledger.json>            finished, failed, caller killed, agent stopped, gateway restarted,
//                                                 and stopped as it starts
//   node endings.mjs starting <ledger.json>       only the last of those
//   node endings.mjs ready <ledger.json>          none of those: only the gateway, for the resets by themselves
//   node endings.mjs before-reboot <ledger.json>  leaves grants running and waiting: reboot the machine now
//   node endings.mjs before-reset <ledger.json>   the same, but prints `PULL <ledger>` the moment the last request is in
//                                                 the record, and waits for the plug. The ledger goes out that way since
//                                                 a file written here may not outlast the reset
//   node endings.mjs after-restart <ledger.json>
//   node endings.mjs verdict <ledger.json>        waits out the kept places, then checks every one of them
//
// Each request's command carries a tag of its own, which is how it is found in both records. How it has to end is
// written down when it is made, and report.mjs holds it to that.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import {
  api, enginePid, ENV, GUEST, grantList, hostRows, log, LT, populated, PORT, processesWith, run, scopesIn, scriptDone, setGrants,
  setupGateway, sleep, sliceDir, startGateway, startSession, stopSession, until, userRoot,
} from "./lib.mjs";

const [step, ledgerFile] = process.argv.slice(2);
const NUMBERS = { grantCpus: 2, grantSize: 1, sessionCpus: 1, sessionsCpus: 2 };
const node = `${LT}/node`;
const hundredfold = `${LT}/bin/hundredfold`;
const ledger = fs.existsSync(ledgerFile) ? JSON.parse(fs.readFileSync(ledgerFile, "utf8")) : { entries: [], notes: [] };
const save = () => fs.writeFileSync(ledgerFile, `${JSON.stringify(ledger, null, 1)}\n`);
const note = (text) => {
  ledger.notes.push(text);
  log(`NOTE ${text}`);
};

let next = ledger.entries.length;
/** One request: its tag, how it is to end (`expect`: the states that are right), and the words of its work. */
function request(kind, how, { code = 0, seconds = 600, expect = ["cancelled"] } = {}) {
  const tag = `end-${String(++next).padStart(2, "0")}-x`;
  ledger.entries.push({ tag, kind, how, expect, expectExit: expect[0] === "finished" || expect[0] === "failed" ? code : null });
  save();
  watchOf(tag);
  return { tag, words: [node, `${GUEST}/work.mjs`, tag, String(code), String(seconds)], line: `${hundredfold} grant run -- ${node} ${GUEST}/work.mjs ${tag} ${code} ${seconds}` };
}
const entryOf = (tag) => ledger.entries.find((entry) => entry.tag === tag);

/** A person's request, from outside every session. */
function person({ words }) {
  const child = run(hundredfold, ["grant", "run", "--", ...words]);
  const ended = new Promise((resolve) => child.on("exit", (status, signal) => resolve({ status, signal })));
  return { child, ended };
}

const rowOf = (tag) => hostRows().findLast((row) => row.command.includes(`${tag} `));
const inState = (tag, ...states) => until(() => states.includes(rowOf(tag)?.state), 180_000, `${tag} to be ${states.join(" or ")}`);
const GRANTS = sliceDir(userRoot(), "hundredfold-grants");
/** The work itself, not the `grant run` that asked for it. */
const isWork = (tag) => ({ line }) => line.includes(`work.mjs ${tag} `) && !line.includes(" grant run ");
const atWork = (tag) => processesWith(`work.mjs ${tag} `).filter(isWork(tag));
/** The detached process the work leaves behind (work.mjs). */
const leftBy = (tag) => processesWith(`left-by-${tag}`);
/** Everything there is of a request: the `grant run` that asked, the work, and what the work left behind. */
const working = (tag) => processesWith(`work.mjs ${tag} `).concat(leftBy(tag));

/**
 * One loop looks at every request from the moment it is made until it has cleared. For each it keeps when a look
 * first found, after the last that found otherwise:
 *   all   none of its processes, the `grant run` that asked for it included
 *   work  neither the work nor what it left behind
 *   free  its CPUs free. The product counts them as held while there is anything in its scope, and while it has
 *         started, has no recorded end and its caller is there. A scope left behind with nothing in it holds none:
 *         those are counted apart, as `emptyScopes`
 * These are stamped after the look, so they are at most one look late and never early. It also keeps whether
 * the process that the work leaves behind, and the scope with something in it, were ever seen: a watch that
 * cannot see them would find everything clear at once.
 */
const watches = new Map();
let looking = false;
function watchOf(tag) {
  if (!watches.has(tag)) watches.set(tag, { all: null, work: null, free: null, leftBehindSeen: false, scopeSeen: false });
  if (!looking) {
    looking = true;
    void (async () => {
      while (watches.size) {
        look();
        await sleep(100);
      }
      looking = false;
    })();
  }
  return watches.get(tag);
}
function look() {
  let rows;
  try {
    rows = hostRows();
  } catch {
    // The record was busy. The next look counts, which makes the time later, not earlier.
    return;
  }
  const holding = new Set(scopesIn(GRANTS).filter((scope) => populated(`${GRANTS}/${scope}`)));
  const processes = processesWith("");
  const now = performance.now();
  for (const [tag, watch] of watches) {
    const left = processes.some(({ line }) => line.includes(`left-by-${tag}`));
    const work = left || processes.some(isWork(tag));
    const all = work || processes.some(({ line }) => line.includes(`work.mjs ${tag} `));
    const row = rows.findLast((found) => found.command.includes(`${tag} `));
    const scope = Boolean(row) && holding.has(`hundredfold-grant-${row.id}.scope`);
    const held = Boolean(row) && (scope
      || (row.started_at !== null && row.ended_at === null && processes.some(({ pid }) => pid === row.caller_pid)));
    if (left) watch.leftBehindSeen = true;
    if (scope) watch.scopeSeen = true;
    for (const [what, there] of [["all", all], ["work", work], ["free", held]]) watch[what] = there ? null : (watch[what] ?? now);
  }
}

/** A moment on the clock all processes share, in seconds or as `process.hrtime.bigint()` gave it, on this one's. */
const onThisClock = (nanoseconds) => performance.now() - Number(process.hrtime.bigint() - nanoseconds) / 1e6;
/** When the work ended by itself, or null. */
function exitedAt(tag) {
  try {
    return onThisClock(BigInt(fs.readFileSync(`${LT}/run/exit-${tag}`, "utf8")));
  } catch {
    return null;
  }
}

/** The watch has to see a process that outlives its parent: here there is one, with no grant to end it. */
async function watchSees() {
  const tag = "control-x";
  const watch = watchOf(tag);
  const child = run(node, [`${GUEST}/work.mjs`, tag, "0", "600"]);
  await until(() => leftBy(tag).length, 60_000, "the control's process to appear", 100);
  look();
  const since = performance.now();
  child.kill("SIGKILL");
  await sleep(4000);
  const killed = performance.now();
  for (const { pid } of leftBy(tag)) process.kill(pid, "SIGKILL");
  await sleep(1000);
  look();
  watches.delete(tag);
  ledger.control = { aliveSeconds: Math.round(killed - since) / 1000, seenSeconds: Math.round((watch.work ?? since) - since) / 1000 };
  log(`control: a process left behind for ${ledger.control.aliveSeconds} s was seen for ${ledger.control.seenSeconds} s`);
  if (!watch.leftBehindSeen || watch.work === null || watch.work < killed) throw new Error("the watch does not see a process that was left behind");
}

/**
 * Within five seconds of an ending nothing the request started is left and its CPUs are free (spec, user
 * story 1). `since` is when it was ended; without one its work ended by itself and wrote down when. `timed` is
 * false where there was no moment to count from, as after a restart of the machine. What took longer than five
 * seconds is in the ledger for report.mjs to judge; what is still there after 15 is a finding here.
 */
async function cleared(tag, { since = exitedAt(tag), timed = true } = {}) {
  const entry = entryOf(tag);
  const watch = watchOf(tag);
  const from = performance.now();
  look();
  while ((watch.all === null || watch.free === null) && performance.now() - from < 15_000) await sleep(100);
  watches.delete(tag);
  const [now, left] = [performance.now(), working(tag)];
  if (timed && since === null) note(`${tag} (${entry.how}): there is no moment to count its end from`);
  else if (timed) {
    const after = (at) => Math.max(0, Math.round((at ?? now) - since) / 1000);
    Object.assign(entry, { clearedSeconds: after(watch.all), workGoneSeconds: after(watch.work), freeSeconds: after(watch.free) });
  }
  Object.assign(entry, { leftBehindSeen: watch.leftBehindSeen, scopeSeen: watch.scopeSeen });
  if (watch.all === null) note(`${tag} (${entry.how}): still running 15 s after it was looked for: ${left.map((p) => p.line).join(" | ")}`);
  if (watch.free === null) note(`${tag} (${entry.how}): its CPUs still held 15 s after it was looked for`);
}

/** The record says "running" before the work is there: an ending sent then would end nothing. */
const appeared = (tag) => until(() => atWork(tag).length && leftBy(tag).length, 120_000, "the work to appear", 100)
  .catch(() => note(`${tag}: its work never appeared, so nothing was ended`));
async function underWay(tag) {
  await inState(tag, "running");
  await appeared(tag);
  // From here on there is something to see: a watch that never does is a miss in the report.
  entryOf(tag).ran = true;
}

async function finishedAndFailed() {
  log("finished and failed");
  for (const [kind, code] of [["finished", 0], ["failed", 3]]) {
    for (let at = 0; at < 5; at++) {
      const made = request(kind, "from a session", { code, seconds: 3, expect: [kind] });
      const session = await startSession(made.tag, made.line);
      await inState(made.tag, "finished", "failed");
      await cleared(made.tag);
      await stopSession(session.id);
    }
    for (let at = 0; at < 4; at++) {
      const made = request(kind, "from a person", { code, seconds: 3, expect: [kind] });
      const { status } = await person(made).ended;
      ledger.entries.at(-1).callerStatus = status;
      if (status !== code) note(`${made.tag}: the caller got ${status}, the work exited ${code}`);
      await cleared(made.tag);
    }
    save();
  }
}

async function callerKilled() {
  log("caller killed");
  for (let wave = 0; wave < 3; wave++) {
    const running = [request("caller killed", "running"), request("caller killed", "running")].map((made) => ({ made, ...person(made) }));
    for (const { made } of running) await underWay(made.tag);
    const made = request("caller killed", "waiting", { expect: ["gave-up"] });
    const waiting = { made, ...person(made) };
    await inState(made.tag, "queued");
    await sleep(2000);
    const since = performance.now();
    waiting.child.kill("SIGKILL");
    for (const { child } of running) child.kill("SIGKILL");
    await Promise.all([...running, waiting].map(({ made: killed }) => cleared(killed.tag, { since })));
  }
}

/** Stops each session and times its request from that moment, all watched at once. */
async function stopAndClear(sessions, made) {
  await Promise.all(sessions.map(async ({ id }, at) => {
    const since = performance.now();
    await stopSession(id);
    await cleared(made[at].tag, { since });
  }));
}

async function agentStopped() {
  log("agent stopped");
  const holders = () => [request("agent stopped", "stopped, foreground"), request("agent stopped", "stopped, foreground")];
  // Stopped with the command in the foreground, and stopped while waiting behind it.
  let made = holders();
  let sessions = [];
  for (const one of made) sessions.push(await startSession(one.tag, one.line));
  for (const one of made) await underWay(one.tag);
  const waiter = request("agent stopped", "stopped while waiting");
  const behind = await startSession(waiter.tag, waiter.line);
  await inState(waiter.tag, "queued");
  await stopAndClear([behind, ...sessions], [waiter, ...made]);
  // One more in the foreground, and one waiting whose holders go on.
  made = holders();
  sessions = [];
  for (const one of made) sessions.push(await startSession(one.tag, one.line));
  for (const one of made) await underWay(one.tag);
  await stopAndClear(sessions, made);
  // In the background of a shell that waits, then the session is stopped.
  for (let at = 0; at < 2; at++) {
    const one = request("agent stopped", "stopped, grant in the background");
    const session = await startSession(one.tag, `nohup ${one.line} >/dev/null 2>&1 &\nsleep 600`);
    await underWay(one.tag);
    await stopAndClear([session], [one]);
  }
  // The engine crashes and leaves its background shell behind.
  for (let at = 0; at < 2; at++) {
    const one = request("agent stopped", "engine killed, grant in the background");
    const session = await startSession(one.tag, `nohup ${one.line} >/dev/null 2>&1 &\nsleep 600`);
    await underWay(one.tag);
    const engine = await enginePid(session);
    const since = performance.now();
    process.kill(engine, "SIGKILL");
    await cleared(one.tag, { since });
    await stopSession(session.id);
  }
}

/** A person's request whose first words from `grant run` are wanted: its grant's id, as soon as it says it started. */
function starting({ words }, asGiven = false) {
  // A process group of its own, as a command at a terminal has: Ctrl-C goes to the whole group.
  const child = run(hundredfold, ["grant", "run", ...(asGiven ? words : ["--", ...words])], { detached: true, stdio: ["ignore", "ignore", "pipe"] });
  const ended = new Promise((resolve) => child.on("exit", (status, signal) => resolve(status ?? signal)));
  const started = new Promise((resolve) => {
    let said = "";
    child.stderr.on("data", (data) => {
      said += data;
      const found = /started with .*\(([0-9a-f]+)\)/.exec(said);
      if (found) resolve(found[1]);
    });
    child.on("exit", () => resolve(null));
  });
  return { child, ended, started };
}

const cancel = (id) => new Promise((resolve) => run(hundredfold, ["grant", "cancel", id]).on("exit", resolve));

/** After a stop sent as the work started: the caller has gone, nothing runs, and the record says cancelled. */
async function stoppedThen(made, { child, ended }, id, since) {
  const entry = entryOf(made.tag);
  const status = await Promise.race([ended, sleep(60_000).then(() => "still there")]);
  entry.callerStatus = status;
  entry.returnedSeconds = Math.round(performance.now() - since) / 1000;
  await cleared(made.tag, { since });
  const state = rowOf(made.tag)?.state;
  if (status !== 130 || state !== "cancelled") {
    note(`${made.tag} (${entry.how}): the caller: ${status}; the record: ${state}`);
    // So that it does not hold the CPU the cases after it need.
    if (id) await cancel(id);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // It has gone.
    }
    await sleep(3000);
  }
  save();
}

/** A request's words as a shell line, which `grant run` hands to a shell of its own. */
const asShell = ({ words }) => ["--shell", words.join(" ")];

/** Milliseconds from `grant run` saying it started to its work appearing, on this machine as it is now. */
async function startTakes(shell) {
  const made = request("stopped as it starts", "how long a start takes", { seconds: 3, expect: ["finished"] });
  const job = starting(shell ? { words: asShell(made) } : made, shell);
  await job.started;
  const from = performance.now();
  await until(() => atWork(made.tag).length, 30_000, "the work to appear", 10);
  const took = Math.round(performance.now() - from);
  await job.ended;
  await cleared(made.tag);
  return took;
}

/** Ctrl-C typed at a real terminal, at moments from well before the work appears to just after. */
async function typedAsItStarts() {
  for (const shell of [false, true]) {
    const takes = await startTakes(shell);
    ledger.startTakesMs = { ...ledger.startTakesMs, [shell ? "shell" : "words"]: takes };
    log(`a start takes ${takes} ms (${shell ? "--shell" : "words"})`);
    for (let delay = Math.max(0, takes - 600); delay <= takes + 150; delay += 25) {
      const made = request("stopped as it starts", `Ctrl-C at a terminal, ${shell ? "--shell, " : ""}${delay} ms after it said it started`);
      const entry = ledger.entries.at(-1);
      const args = [`${GUEST}/term.py`, String(delay), hundredfold, "grant", "run", ...(shell ? asShell(made) : ["--", ...made.words])];
      entry.callerStatus = await new Promise((resolve) => {
        let said = "";
        const child = run("python3", args, { stdio: ["ignore", "pipe", "inherit"] });
        child.stdout.on("data", (data) => { said += data; });
        child.on("close", () => resolve(said.trim()));
      });
      // From the Ctrl-C itself, which was typed before the command ended.
      const [, status, pressed] = /^(-?\d+|still there) (\d+)$/.exec(entry.callerStatus) ?? [];
      entry.callerStatus = status ?? entry.callerStatus;
      await cleared(made.tag, { since: pressed ? onThisClock(BigInt(pressed)) : null });
      const state = rowOf(made.tag)?.state;
      if (entry.callerStatus !== "130" || state !== "cancelled") {
        note(`${made.tag} (${entry.how}): the caller: ${entry.callerStatus}; the record: ${state}`);
        const id = rowOf(made.tag)?.id;
        if (id && ["queued", "running"].includes(state)) await cancel(id);
        await sleep(3000);
      }
      save();
    }
  }
}

async function stoppedAsItStarts() {
  log("stopped as it starts");
  await typedAsItStarts();
  for (const how of ["Ctrl-C", "cancel"]) {
    for (const delay of [0, 10, 30, 60, 100, 200, 400, 800]) {
      const made = request("stopped as it starts", `${how} ${delay} ms after it said it started`);
      const job = starting(made);
      const id = await job.started;
      await sleep(delay);
      const since = performance.now();
      // `grant cancel` is a program of its own, so it lands later than the delay by the time that takes to start.
      if (how === "cancel") await cancel(id);
      else {
        try {
          process.kill(-job.child.pid, "SIGINT");
        } catch {
          note(`${made.tag}: gone before Ctrl-C could be sent`);
        }
      }
      await stoppedThen(made, job, id, since);
    }
  }
  // A waiting request cancelled just as the grants in its way end, so that the cancel and its turn meet.
  for (let at = 0; at < 4; at++) {
    const holders = [request("stopped as it starts", "a holder, killed", { seconds: 600 }), request("stopped as it starts", "a holder, killed", { seconds: 600 })].map((made) => ({ made, ...person(made) }));
    for (const { made } of holders) await underWay(made.tag);
    const made = request("stopped as it starts", "cancel of a waiting request as its turn comes");
    const job = starting(made);
    await inState(made.tag, "queued");
    const since = performance.now();
    const cancelled = cancel(rowOf(made.tag).id);
    await sleep(at * 250);
    const killedAt = performance.now();
    for (const { child } of holders) child.kill("SIGKILL");
    await cancelled;
    await stoppedThen(made, job, rowOf(made.tag).id, since);
    for (const holder of holders) await cleared(holder.made.tag, { since: killedAt });
  }
}

/** What is right 5 s after the gateway went, by how it went: a normal stop ends its own sessions, and a session's
 * grant ends with it (user story 1, scenario 6). A person's goes on, and so does everything when it is killed. */
const GOES_ON = { "stop and start": { session: false, person: true }, "killed and started": { session: true, person: true } };

async function gatewayRestarted() {
  log("gateway restarted");
  for (const [how, goesOn] of Object.entries(GOES_ON)) {
    const sessions = [];
    const made = [];
    // Long enough to be still at work when the gateway has gone and come back.
    const ask = async (whose, waiting, seconds) => {
      const one = request("gateway restarted", `${how}: a ${whose}'s, ${waiting ? "waiting" : "running"}`, { seconds, expect: [goesOn[whose] ? "finished" : "cancelled"] });
      made.push({ ...one, waiting, goesOn: goesOn[whose] });
      if (whose === "session") sessions.push(await startSession(one.tag, one.line));
      else person(one);
      await (waiting ? inState(one.tag, "queued") : underWay(one.tag));
    };
    await ask("session", false, 240);
    await ask("person", false, 240);
    await ask("session", true, 45);
    await ask("person", true, 5);
    const since = performance.now();
    if (how === "killed and started") process.kill(Number(fs.readFileSync(`${process.env.HOME}/.hundredfold/gateway.pid`, "utf8")), "SIGKILL");
    else {
      // Not waited for in a way that would stop the watch.
      const status = await new Promise((resolve) => run(hundredfold, ["stop", "--port", String(PORT)]).on("exit", resolve));
      ledger.gatewayStopSeconds = Math.round(performance.now() - since) / 1000;
      if (status !== 0) note(`the gateway's stop ended with ${status}`);
    }
    await sleep(5000);
    for (const one of made) {
      const entry = entryOf(one.tag);
      const [state, left, busy] = [rowOf(one.tag)?.state, working(one.tag).length > 0, atWork(one.tag).length > 0];
      Object.assign(entry, { whileDown: state, workedWhileDown: busy });
      // One that waited may have had its turn, or even be done, by now: the stop freed a CPU.
      const right = !one.goesOn ? state === "cancelled" && !left
        : one.waiting ? (["queued", "running"].includes(state) && left) || state === "finished"
          : state === "running" && busy;
      if (!right) note(`${one.tag} (${entry.how}): while the gateway was down the record said ${state}, its work was ${busy ? "" : "not "}running and ${left ? "something" : "nothing"} of it was there`);
      if (!one.goesOn) await cleared(one.tag, { since });
    }
    await gatewayUp();
    for (const one of made.filter((found) => found.goesOn)) {
      await until(() => rowOf(one.tag)?.ended_at, 900_000, `${one.tag} to end`)
        .catch(() => note(`${one.tag}: not ended 900 s after the gateway restarted: ${rowOf(one.tag)?.state}`));
      await cleared(one.tag);
    }
    for (const { id } of sessions) await stopSession(id);
  }
}

const RESTARTS = ["machine rebooted", "machine reset"];

async function beforeRestart(kind) {
  log(`${kind}: leaving two running and one waiting`);
  const label = `${kind} ${ledger.entries.filter((e) => e.kind === kind).length / 3 + 1}`;
  // A clean reboot tells them to end; after a reset there is nobody left to say how they ended.
  const reset = kind === "machine reset";
  const expect = reset ? ["lost"] : ["cancelled", "lost"];
  const first = request(kind, `${label}: session, running`, { expect });
  await startSession(first.tag, first.line);
  await underWay(first.tag);
  const second = request(kind, `${label}: a person's, running`, { expect });
  run("systemd-run", ["--user", "--quiet", "--collect", "--", hundredfold, "grant", "run", "--", ...second.words]);
  await underWay(second.tag);
  const third = request(kind, `${label}: waiting`, { expect: reset ? ["gave-up"] : ["cancelled", "gave-up"] });
  run("systemd-run", ["--user", "--quiet", "--collect", "--", hundredfold, "grant", "run", "--", ...third.words]);
  if (!reset) {
    await inState(third.tag, "queued");
    // Let the gateway hear of them.
    await sleep(40_000);
    return;
  }
  // Straight away, and with nothing flushed from here: that could take the record to the disk along with it.
  await until(() => rowOf(third.tag)?.state === "queued", 180_000, `${third.tag} to be queued`, 20);
  for (const { tag } of [first, second, third]) entryOf(tag).askedBeforeSeconds = Math.round(Date.now() - rowOf(tag).asked_at) / 1000;
  process.stdout.write(`PULL ${JSON.stringify(ledger)}\n`);
  await sleep(120_000);
  throw new Error("the plug was not pulled");
}

async function verdict() {
  log("waiting out the ten minutes a waiting request keeps its place");
  await sleep(11 * 60_000);
  // A session makes the gateway look at the host again.
  const session = await startSession("look", "true");
  await sleep(60_000);
  await stopSession(session.id);
  const root = userRoot();
  const grantsDir = sliceDir(root, "hundredfold-grants");
  const history = await api("GET", "/api/work-grants/history?range=24h&host=local");
  const recorded = history.hosts.flatMap((host) => host.grants);
  const rows = hostRows();
  for (const entry of ledger.entries) {
    const row = rows.find((found) => found.command.includes(`${entry.tag} `));
    const seen = row && recorded.find((grant) => grant.id === row.id);
    Object.assign(entry, { state: row?.state ?? null, reason: row?.reason ?? null, exitCode: row?.exit_code ?? null, gatewayState: seen?.state ?? null });
    if (!row) note(`${entry.tag} (${entry.how}): not in the host's record`);
    else if (!row.ended_at) note(`${entry.tag} (${entry.how}): never ended: ${row.state}`);
    if (row && !seen) note(`${entry.tag} (${entry.how}): not in the gateway's record`);
    else if (seen && seen.state !== row.state) note(`${entry.tag} (${entry.how}): host says ${row.state}, gateway says ${seen.state}`);
    if (working(entry.tag).length) note(`${entry.tag} (${entry.how}): work still running at the end`);
  }
  ledger.end = {
    requests: ledger.entries.length,
    heldScopes: scopesIn(grantsDir).filter((scope) => populated(`${grantsDir}/${scope}`)),
    listed: grantList(),
    gatewayOpen: recorded.filter((grant) => ["queued", "running"].includes(grant.state)).map((grant) => grant.command),
  };
}

async function gatewayUp() {
  ledger.gatewayEndedAsItStarted ??= [];
  for (const ended of await startGateway([], { again: true })) {
    ledger.gatewayEndedAsItStarted.push({ step, requests: ledger.entries.length, ...ended });
    if (!ended.ownThread) note(`the gateway ${ended.pid} ended as it started (${step}), and none of the process ids it signals (${ended.recorded.join(", ") || "none"}) could be a thread of its own`);
  }
}

/** Units with nothing in them, looked at before a restart of the machine takes them: every request has long ended. */
async function countEmptyScopes() {
  await sleep(5000);
  ledger.emptyScopes = scopesIn(GRANTS).filter((scope) => !populated(`${GRANTS}/${scope}`) && fs.existsSync(`${GRANTS}/${scope}`));
  log(`grant scopes left with nothing in them: ${ledger.emptyScopes.length}`);
}

// Tags start again at 1 with every ledger, and the record keeps its rows for days: an old row could pass for a new one.
if (["run", "starting", "ready"].includes(step) && hostRows().some(({ command }) => /\bend-\d+-x /.test(command))) {
  throw new Error("this machine's record already has endings from an earlier run: use a fresh one");
}
fs.mkdirSync(`${LT}/run`, { recursive: true });
if (step === "run") {
  setupGateway();
  await gatewayUp();
  await setGrants(NUMBERS);
  await watchSees();
  await finishedAndFailed();
  await callerKilled();
  await agentStopped();
  await gatewayRestarted();
  await stoppedAsItStarts();
  await countEmptyScopes();
} else if (step === "starting") {
  setupGateway();
  await gatewayUp();
  await setGrants(NUMBERS);
  await watchSees();
  await stoppedAsItStarts();
  await countEmptyScopes();
} else if (step === "ready") {
  setupGateway();
  await gatewayUp();
  await setGrants(NUMBERS);
  // The first session makes the gateway's session key. On a machine this new a pulled plug would take that along, and
  // no session would run again: so it is flushed here, before any request is made.
  const session = await startSession("first", "true");
  await scriptDone(session, 120_000);
  await stopSession(session.id);
  execFileSync("sync");
} else if (step === "before-reboot") {
  await beforeRestart("machine rebooted");
} else if (step === "before-reset") {
  await beforeRestart("machine reset");
} else if (step === "after-restart") {
  // Before the gateway is back, so that whatever is found running came through the restart.
  const restarted = ledger.entries.filter((e) => RESTARTS.includes(e.kind) && !e.afterRestart);
  for (const entry of restarted) await cleared(entry.tag, { timed: false });
  await gatewayUp();
  await sleep(45_000);
  for (const entry of restarted) {
    entry.afterRestart = rowOf(entry.tag)?.state ?? "missing";
    // A request that was waiting keeps its place for ten minutes; the verdict sees it end.
    if (entry.afterRestart === "running") note(`${entry.tag} (${entry.how}): still running after the restart`);
  }
  log(`after the restart: ${grantList().length} listed; in the record: ${restarted.map((entry) => `${entry.tag} ${entry.afterRestart}`).join(", ")}`);
} else if (step === "verdict") {
  await verdict();
}
save();
log(`${step} done: ${ledger.entries.length} requests, ${ledger.notes.length} notes`);
process.exit(0);
