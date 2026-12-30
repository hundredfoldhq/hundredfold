// SC-003: fifty grants and more ended in mixed ways. None may stay held, none may leave work running, and none
// may be missing from the record, the host's and the gateway's.
//
//   node endings.mjs run <ledger.json>            finished, failed, caller killed, agent stopped, gateway restarted,
//                                                 and stopped as it starts
//   node endings.mjs starting <ledger.json>       only the last of those
//   node endings.mjs before-restart <ledger.json> leaves grants running and waiting: restart the machine now
//   node endings.mjs after-restart <ledger.json>
//   node endings.mjs verdict <ledger.json>        waits out the kept places, then checks every one of them
//
// Each request's command carries a tag of its own, which is how it is found in both records.
import fs from "node:fs";
import {
  api, enginePid, ENV, GUEST, grantList, hostRows, log, LT, populated, processesWith, run, scopesIn, setGrants,
  setupGateway, sleep, sliceDir, startGateway, startSession, stopGateway, stopSession, until, userRoot,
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
/** One request: its tag, how it is to end, and the words of its work. */
function request(kind, how, { code = 0, seconds = 600 } = {}) {
  const tag = `end-${String(++next).padStart(2, "0")}-x`;
  ledger.entries.push({ tag, kind, how });
  save();
  return { tag, words: [node, `${GUEST}/work.mjs`, tag, String(code), String(seconds)], line: `${hundredfold} grant run -- ${node} ${GUEST}/work.mjs ${tag} ${code} ${seconds}` };
}

/** A person's request, from outside every session. */
function person({ words }) {
  const child = run(hundredfold, ["grant", "run", "--", ...words]);
  const ended = new Promise((resolve) => child.on("exit", (status, signal) => resolve({ status, signal })));
  return { child, ended };
}

const rowOf = (tag) => hostRows().find((row) => row.command.includes(`${tag} `));
const inState = (tag, ...states) => until(() => states.includes(rowOf(tag)?.state), 180_000, `${tag} to be ${states.join(" or ")}`);
/** The detached process the work leaves behind (work.mjs). */
const leftBy = (tag) => processesWith(`left-by-${tag}`);
/** Everything there is of a request: the `grant run` that asked, the work, and what the work left behind. */
const working = (tag) => processesWith(`work.mjs ${tag} `).concat(leftBy(tag));

/**
 * Watches for everything there is of the request from now on. The answer is when a look first found none of it
 * (`all`), when one first found neither the work nor what it left behind (`work`), each after the last that did,
 * and whether what the work leaves behind was there at all. A look takes a while here, so these are at most
 * one look late and never early. For endings asked for by a command, whose own start and exit are not part of
 * the time the work took to go.
 */
function watching(tag) {
  const seen = { all: null, work: null, leftBehind: false };
  const look = () => {
    const left = leftBy(tag).length > 0;
    const work = left || atWork(tag).length > 0;
    const all = work || working(tag).length > 0;
    if (left) seen.leftBehind = true;
    seen.work = work ? null : (seen.work ?? performance.now());
    seen.all = all ? null : (seen.all ?? performance.now());
  };
  let on = true;
  const loop = (async () => {
    while (on) {
      look();
      await sleep(50);
    }
  })();
  return async () => {
    on = false;
    await loop;
    look();
    // Still there: the time so far.
    return { ...seen, all: seen.all ?? performance.now(), work: seen.work ?? performance.now() };
  };
}

/** The watch has to see a process that outlives its parent: here there is one, with no grant to end it. */
async function watchSees() {
  const tag = "control-x";
  const child = run(node, [`${GUEST}/work.mjs`, tag, "0", "600"]);
  await until(() => leftBy(tag).length, 60_000, "the control's process to appear", 100);
  const since = performance.now();
  const watch = watching(tag);
  child.kill("SIGKILL");
  await sleep(4000);
  for (const { pid } of leftBy(tag)) process.kill(pid, "SIGKILL");
  await sleep(1000);
  const seen = await watch();
  ledger.control = { aliveSeconds: 4, seenSeconds: Math.round(seen.work - since) / 1000 };
  log(`control: a process left behind for 4 s was seen for ${ledger.control.seenSeconds} s`);
  if (!seen.leftBehind || seen.work - since < 3500) throw new Error("the watch does not see a process that was left behind");
}

/**
 * Within five seconds of an ending nothing the request started is left (spec, user story 1). `since` is when
 * the ending was asked for, or, for a command that ended by itself, when the record showed it. `timed` is
 * false where there was no such moment to count from, as after a restart of the machine.
 * With a watch, the time runs to when none of it was there any more, not to when this got round to looking. What took
 * longer than five seconds is in the ledger for report.mjs to judge; what is still there after 15 is a finding.
 */
async function cleared(tag, since = performance.now(), timed = true, watch = null) {
  while (working(tag).length && performance.now() - since < 15_000) await sleep(250);
  const seen = watch && (await watch());
  const took = Math.round((seen ? seen.all : performance.now()) - since) / 1000;
  const entry = ledger.entries.find((found) => found.tag === tag);
  if (seen) Object.assign(entry, { workGoneSeconds: Math.round(seen.work - since) / 1000, leftBehindSeen: seen.leftBehind });
  if (timed) entry.clearedSeconds = took;
  if (working(tag).length) note(`${tag} (${entry.how}): still running after ${took} s: ${working(tag).map((p) => p.line).join(" | ")}`);
}

/** The record says "running" before the work is there: an ending sent then would end nothing. */
const appeared = (tag) => until(() => atWork(tag).length && leftBy(tag).length, 120_000, "the work to appear", 100)
  .catch(() => note(`${tag}: its work never appeared, so nothing was ended`));
async function underWay(tag) {
  await inState(tag, "running");
  await appeared(tag);
}

async function finishedAndFailed() {
  log("finished and failed");
  for (const [kind, code] of [["finished", 0], ["failed", 3]]) {
    for (let at = 0; at < 5; at++) {
      const made = request(kind, "from a session", { code, seconds: 3 });
      const session = await startSession(made.tag, made.line);
      await inState(made.tag, "finished", "failed");
      await cleared(made.tag);
      await stopSession(session.id);
    }
    for (let at = 0; at < 4; at++) {
      const made = request(kind, "from a person", { code, seconds: 2 });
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
    const made = request("caller killed", "waiting");
    const waiting = { made, ...person(made) };
    await inState(made.tag, "queued");
    await sleep(2000);
    const since = performance.now();
    waiting.child.kill("SIGKILL");
    for (const { child } of running) child.kill("SIGKILL");
    await Promise.all([...running, waiting].map(({ made: killed }) => cleared(killed.tag, since)));
  }
}

/** Stops each session and times its request from that moment, all watched at once. */
async function stopAndClear(sessions, made) {
  await Promise.all(sessions.map(async ({ id }, at) => {
    const since = performance.now();
    await stopSession(id);
    await cleared(made[at].tag, since);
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
    await cleared(one.tag, since);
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
async function stoppedThen(made, { child, ended }, id, since, watch) {
  const entry = ledger.entries.find((found) => found.tag === made.tag);
  const status = await Promise.race([ended, sleep(60_000).then(() => "still there")]);
  entry.callerStatus = status;
  entry.returnedSeconds = Math.round(performance.now() - since) / 1000;
  await cleared(made.tag, since, true, watch);
  const row = rowOf(made.tag);
  if (row?.ended_at) entry.recordedEndedSeconds = Math.round(row.ended_at - (performance.timeOrigin + since)) / 1000;
  const state = row?.state;
  if (status === "still there" || state !== "cancelled") {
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

/** The work itself, not the `grant run` that asked for it. */
const atWork = (tag) => processesWith(`work.mjs ${tag} `).filter(({ line }) => !line.includes(" grant run "));

/** Milliseconds from `grant run` saying it started to its work appearing, on this machine as it is now. */
async function startTakes(shell) {
  const made = request("stopped as it starts", "how long a start takes", { seconds: 2 });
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
      const [, status, ago] = /^(-?\d+) ([\d.e-]+)$/.exec(entry.callerStatus) ?? [];
      entry.callerStatus = status ?? entry.callerStatus;
      await cleared(made.tag, performance.now() - Number(ago ?? 0) * 1000);
      const state = rowOf(made.tag)?.state;
      if (entry.callerStatus === "still there" || state !== "cancelled") {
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
      const watch = watching(made.tag);
      // `grant cancel` is a program of its own, so it lands later than the delay by the time that takes to start.
      if (how === "cancel") await cancel(id);
      else {
        try {
          process.kill(-job.child.pid, "SIGINT");
        } catch {
          note(`${made.tag}: gone before Ctrl-C could be sent`);
        }
      }
      await stoppedThen(made, job, id, since, watch);
    }
  }
  // A waiting request cancelled just as the grants in its way end, so that the cancel and its turn meet.
  for (let at = 0; at < 4; at++) {
    const holders = [request("stopped as it starts", "a holder, killed", { seconds: 600 }), request("stopped as it starts", "a holder, killed", { seconds: 600 })].map((made) => ({ made, ...person(made) }));
    for (const { made } of holders) await inState(made.tag, "running");
    const made = request("stopped as it starts", "cancel of a waiting request as its turn comes");
    const job = starting(made);
    await inState(made.tag, "queued");
    const since = performance.now();
    const watch = watching(made.tag);
    const cancelled = cancel(rowOf(made.tag).id);
    await sleep(at * 250);
    for (const { child } of holders) child.kill("SIGKILL");
    await cancelled;
    await stoppedThen(made, job, rowOf(made.tag).id, since, watch);
    for (const holder of holders) await cleared(holder.made.tag);
  }
}

async function gatewayRestarted() {
  log("gateway restarted");
  for (const [round, how] of ["stop and start", "killed and started"].entries()) {
    const sessions = [];
    const make = async (label, wrapLine) => {
      // Long enough to be still at work when the gateway has gone and come back.
      const one = request("gateway restarted", `${how}: ${label}`, { seconds: label === "session, waiting" ? 45 : 240 });
      sessions.push(await startSession(one.tag, wrapLine(one.line)));
      return one;
    };
    const running = await make("session, running", (line) => line);
    await underWay(running.tag);
    const own = request("gateway restarted", `${how}: a person's, running`, { seconds: 240 });
    person(own);
    await underWay(own.tag);
    const waiting = await make("session, waiting", (line) => line);
    await inState(waiting.tag, "queued");
    const ownWaiting = request("gateway restarted", `${how}: a person's, waiting`, { seconds: 5 });
    person(ownWaiting);
    await inState(ownWaiting.tag, "queued");
    if (round === 0) stopGateway();
    else process.kill(Number(fs.readFileSync(`${process.env.HOME}/.hundredfold/gateway.pid`, "utf8")), "SIGKILL");
    await sleep(5000);
    for (const one of [running, own, waiting, ownWaiting]) ledger.entries.find((e) => e.tag === one.tag).whileDown = rowOf(one.tag)?.state;
    // A normal stop ends the gateway's own sessions, and a session's grant ends with it (user story 1, scenario 6).
    // A person's goes on, and so does everything when the gateway is killed.
    for (const [one, goesOn] of [[running, round === 1], [own, true]]) {
      const entry = ledger.entries.find((e) => e.tag === one.tag);
      entry.workedWhileDown = atWork(one.tag).length > 0;
      const left = working(one.tag).length > 0;
      if (goesOn !== entry.workedWhileDown || goesOn !== left || entry.whileDown !== (goesOn ? "running" : "cancelled")) {
        note(`${one.tag} (${entry.how}): while the gateway was down its work was ${entry.workedWhileDown ? "" : "not "}running, ${left ? "something" : "nothing"} of it was there and the record said ${entry.whileDown}`);
      }
    }
    await startGateway();
    for (const one of [running, own, waiting, ownWaiting]) {
      await until(() => ["finished", "failed", "cancelled", "lost", "timed-out", "gave-up"].includes(rowOf(one.tag)?.state), 900_000, `${one.tag} to end`)
        .catch(() => note(`${one.tag}: not ended 900 s after the gateway restarted: ${rowOf(one.tag)?.state}`));
      await cleared(one.tag);
    }
    for (const { id } of sessions) await stopSession(id);
  }
}

async function beforeRestart() {
  log("machine restart: leaving two running and one waiting");
  const label = `before restart ${ledger.entries.filter((e) => e.kind === "machine restarted").length / 3 + 1}`;
  const first = request("machine restarted", `${label}: session, running`);
  await startSession(first.tag, first.line);
  await underWay(first.tag);
  const second = request("machine restarted", `${label}: a person's, running`);
  run("systemd-run", ["--user", "--quiet", "--collect", "--", hundredfold, "grant", "run", "--", ...second.words]);
  await underWay(second.tag);
  const third = request("machine restarted", `${label}: waiting`);
  run("systemd-run", ["--user", "--quiet", "--collect", "--", hundredfold, "grant", "run", "--", ...third.words]);
  await inState(third.tag, "queued");
  // Let the gateway hear of them.
  await sleep(40_000);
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

if (step === "run") {
  setupGateway();
  await startGateway();
  await setGrants(NUMBERS);
  await watchSees();
  await finishedAndFailed();
  await callerKilled();
  await agentStopped();
  await gatewayRestarted();
  await stoppedAsItStarts();
} else if (step === "starting") {
  setupGateway();
  await startGateway();
  await setGrants(NUMBERS);
  await watchSees();
  await stoppedAsItStarts();
} else if (step === "before-restart") {
  await beforeRestart();
} else if (step === "after-restart") {
  // Before the gateway is back, so that whatever is found running came through the restart.
  const restarted = ledger.entries.filter((e) => e.kind === "machine restarted" && !e.afterRestart);
  for (const entry of restarted) await cleared(entry.tag, performance.now(), false);
  await startGateway();
  await sleep(45_000);
  for (const entry of restarted) {
    entry.afterRestart = rowOf(entry.tag)?.state ?? "missing";
    // A request that was waiting keeps its place for ten minutes; the verdict sees it end.
    if (entry.afterRestart === "running") note(`${entry.tag} (${entry.how}): still running after the restart`);
  }
  log(`after the restart: ${grantList().length} listed`);
} else if (step === "verdict") {
  await verdict();
}
save();
log(`${step} done: ${ledger.entries.length} requests, ${ledger.notes.length} notes`);
process.exit(0);
