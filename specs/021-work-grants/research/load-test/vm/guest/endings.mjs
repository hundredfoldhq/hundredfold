// SC-003: fifty grants ended in mixed ways. None may stay held, none may leave work running, and none
// may be missing from the record, the host's and the gateway's.
//
//   node endings.mjs run <ledger.json>            finished, failed, caller killed, agent stopped, gateway restarted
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
const working = (tag) => processesWith(`work.mjs ${tag} `).concat(processesWith(`left-by-${tag}`));

/** Within five seconds of an ending nothing it started is left; how long it took, or what stayed. */
async function cleared(tag) {
  const from = Date.now();
  while (working(tag).length && Date.now() - from < 15_000) await sleep(250);
  const took = (Date.now() - from) / 1000;
  const entry = ledger.entries.find((found) => found.tag === tag);
  entry.clearedSeconds = took;
  if (working(tag).length) note(`${tag} (${entry.how}): still running after ${took} s: ${working(tag).map((p) => p.line).join(" | ")}`);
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
    for (const { made } of running) await inState(made.tag, "running");
    const made = request("caller killed", "waiting");
    const waiting = { made, ...person(made) };
    await inState(made.tag, "queued");
    await sleep(2000);
    waiting.child.kill("SIGKILL");
    for (const { child } of running) child.kill("SIGKILL");
    for (const { made: killed } of running) await cleared(killed.tag);
    await cleared(made.tag);
  }
}

async function agentStopped() {
  log("agent stopped");
  const holders = () => [request("agent stopped", "stopped, foreground"), request("agent stopped", "stopped, foreground")];
  // Stopped with the command in the foreground, and stopped while waiting behind it.
  let made = holders();
  let sessions = [];
  for (const one of made) sessions.push(await startSession(one.tag, one.line));
  for (const one of made) await inState(one.tag, "running");
  const waiter = request("agent stopped", "stopped while waiting");
  const behind = await startSession(waiter.tag, waiter.line);
  await inState(waiter.tag, "queued");
  await stopSession(behind.id);
  for (const { id } of sessions) await stopSession(id);
  for (const one of [...made, waiter]) await cleared(one.tag);
  // One more in the foreground, and one waiting whose holders go on.
  made = holders();
  sessions = [];
  for (const one of made) sessions.push(await startSession(one.tag, one.line));
  for (const one of made) await inState(one.tag, "running");
  for (const { id } of sessions) await stopSession(id);
  for (const one of made) await cleared(one.tag);
  // In the background of a shell that waits, then the session is stopped.
  for (let at = 0; at < 2; at++) {
    const one = request("agent stopped", "stopped, grant in the background");
    const session = await startSession(one.tag, `nohup ${one.line} >/dev/null 2>&1 &\nsleep 600`);
    await inState(one.tag, "running");
    await stopSession(session.id);
    await cleared(one.tag);
  }
  // The engine crashes and leaves its background shell behind.
  for (let at = 0; at < 2; at++) {
    const one = request("agent stopped", "engine killed, grant in the background");
    const session = await startSession(one.tag, `nohup ${one.line} >/dev/null 2>&1 &\nsleep 600`);
    await inState(one.tag, "running");
    process.kill(await enginePid(session), "SIGKILL");
    await cleared(one.tag);
    await stopSession(session.id);
  }
}

async function gatewayRestarted() {
  log("gateway restarted");
  for (const [round, how] of ["stop and start", "killed and started"].entries()) {
    const sessions = [];
    const make = async (label, wrapLine) => {
      const one = request("gateway restarted", `${how}: ${label}`, { seconds: 45 });
      sessions.push(await startSession(one.tag, wrapLine(one.line)));
      return one;
    };
    const running = await make("session, running", (line) => line);
    await inState(running.tag, "running");
    const own = request("gateway restarted", `${how}: a person's, running`, { seconds: 45 });
    person(own);
    await inState(own.tag, "running");
    const waiting = await make("session, waiting", (line) => line);
    await inState(waiting.tag, "queued");
    const ownWaiting = request("gateway restarted", `${how}: a person's, waiting`, { seconds: 5 });
    person(ownWaiting);
    await inState(ownWaiting.tag, "queued");
    if (round === 0) stopGateway();
    else process.kill(Number(fs.readFileSync(`${process.env.HOME}/.hundredfold/gateway.pid`, "utf8")), "SIGKILL");
    await sleep(5000);
    ledger.entries.find((e) => e.tag === running.tag).whileDown = rowOf(running.tag)?.state;
    ledger.entries.find((e) => e.tag === waiting.tag).whileDown = rowOf(waiting.tag)?.state;
    await startGateway();
    for (const one of [running, own, waiting, ownWaiting]) {
      await until(() => ["finished", "failed", "cancelled", "lost", "timed-out", "gave-up"].includes(rowOf(one.tag)?.state), 400_000, `${one.tag} to end`)
        .catch(() => note(`${one.tag}: not ended 400 s after the gateway restarted: ${rowOf(one.tag)?.state}`));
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
  await inState(first.tag, "running");
  const second = request("machine restarted", `${label}: a person's, running`);
  run("systemd-run", ["--user", "--quiet", "--collect", "--", hundredfold, "grant", "run", "--", ...second.words]);
  await inState(second.tag, "running");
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
  await finishedAndFailed();
  await callerKilled();
  await agentStopped();
  await gatewayRestarted();
} else if (step === "before-restart") {
  await beforeRestart();
} else if (step === "after-restart") {
  // Before the gateway is back, so that whatever is found running came through the restart.
  const restarted = ledger.entries.filter((e) => e.kind === "machine restarted" && !e.afterRestart);
  for (const entry of restarted) await cleared(entry.tag);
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
