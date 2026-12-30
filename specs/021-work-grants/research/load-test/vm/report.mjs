#!/usr/bin/env node
// The load test's numbers against SC-001 and SC-002, each beside the run without the feature, and
// the mixed endings against SC-003.
//
//   report.mjs <load.json> [ledger.json] [host.txt]     prints Markdown tables; exit 1 when a target is missed
//
// With host.txt (vm/host-sample.sh) it also checks that the host gave the machine its CPUs.
import fs from "node:fs";

const result = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { numbers, without, with: withIt } = result;
let missed = 0;
// Met only where the run without the feature went over the same number, and the limit was reached: otherwise the
// row shows nothing.
const verdict = (ok, over = true, pressed = true) => {
  if (!ok) missed++;
  if (!ok) return "**MISSED**";
  if (!over) return "within, as without";
  return pressed ? "met" : "within, never reached";
};
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  return Math.round(middle * 1000) / 1000;
};
const each = (windows, prefix) => Object.entries(windows).filter(([name]) => name.startsWith(prefix)).map(([, cpus]) => cpus);
const most = (values) => (values.length ? Math.max(...values) : 0);
const row = (...cells) => console.log(`| ${cells.join(" | ")} |`);

console.log(`### SC-001: most CPUs used over any 30 s window (${result.cpus} CPU machine)\n`);
row("What", "Limit", "Allowed (+5%)", "With", "", "Without", "Without, against the same");
row("---", "---", "---", "---", "---", "---", "---");
// The run without the feature is held to the same number, to show which rows could have failed.
const line = (what, limit, got, base) => row(what, limit, (limit * 1.05).toFixed(2), (got ?? 0).toFixed(3), verdict(got > 0 && got <= limit * 1.05, base > limit * 1.05, got >= limit * 0.95), base.toFixed(3), base > limit * 1.05 ? "over" : "within too");
// The most a set of groups used together over one window, not the sum of each one's own best.
const together = (samples, prefix, seconds = 30) => {
  let best = 0;
  for (let from = 0; from < samples.length; from++) {
    const to = samples.findIndex((sample) => sample.at - samples[from].at >= seconds * 1000);
    if (to < 0) break;
    const [first, last] = [samples[from], samples[to]];
    const used = Object.keys(last.used).filter((name) => name.startsWith(prefix) && name in first.used).reduce((sum, name) => sum + last.used[name] - first.used[name], 0);
    best = Math.max(best, used / 1000 / (last.at - first.at));
  }
  return best;
};
// Each grant is held to the size it was given, which it says as it starts. The one request for 2 CPUs gets
// at most 2; every other grant has the size of 1.
const grants = withIt.said.map((said) => {
  const [, size, id] = /started with (\d+) CPUs \(([0-9a-f]+)\)/.exec(said);
  return { size: Number(size), group: `grants/hundredfold-grant-${id}.scope` };
});
line("one command alone", numbers.grantSize, result.soloWith, result.soloWithout);
grants.forEach(({ size, group }, at) => line(`grant of command ${at + 1}`, size, withIt.windows[group], most(Object.entries(without.windows).filter(([name]) => name.startsWith(`plain/command-${at}-`)).map(([, cpus]) => cpus))));
line("a grant of 2 CPUs alone", 2, result.big.with.most, result.big.without.most);
line(`one session alone (all sessions may use ${result.loose.sessionsCpus})`, result.loose.sessionCpus, result.oneSession.with.most, result.oneSession.without.most);
line("all grants", numbers.grantCpus, withIt.windows.grants, together(without.samples, "plain/command-"));
line("each session", numbers.sessionCpus, most(each(withIt.windows, "sessions/")), most(each(without.windows, "plain/session")));
line("all sessions", numbers.sessionsCpus, withIt.windows.sessions, together(without.samples, "plain/session-"));

// A limit that was never reached looks like one that holds. So: how many windows came up to the budget with
// the feature on, and how many had the whole machine in use without it. Times are slow here, and a machine
// short of CPU on its host would show as few or none.
const series = (samples, name, seconds = 30) => {
  const found = [];
  for (let from = 0; from < samples.length; from++) {
    const to = samples.findIndex((sample) => sample.at - samples[from].at >= seconds * 1000);
    if (to < 0) break;
    const [first, last] = [samples[from], samples[to]];
    if (!(name in first.used) || !(name in last.used)) continue;
    found.push((last.used[name] - first.used[name]) / 1000 / (last.at - first.at));
  }
  return found;
};
const reached = (title, samples, name, budget, required = true) => {
  const all = series(samples, name);
  const counted = all.filter((cpus) => cpus >= budget * 0.95);
  row(title, budget, `${counted.length} of ${all.length}`, counted.length ? median(counted).toFixed(3) : "-", counted.length ? Math.max(...counted).toFixed(3) : "-", counted.length ? "pressed" : "never pressed");
  if (!counted.length && required) missed++;
};
console.log("\nWindows in which the limit was really pressed (at least 95% of it used):\n");
row("What", "CPUs", "Windows", "Median of those", "Most of those", "");
row("---", "---", "---", "---", "---", "---");
reached("with: all grants", withIt.samples, "grants", numbers.grantCpus);
grants.forEach(({ size, group }, at) => reached(`with: grant of command ${at + 1}`, withIt.samples, group, size, false));
reached("with: all sessions", withIt.samples, "sessions", numbers.sessionsCpus);
reached("with: a grant of 2 CPUs alone", result.big.with.samples, result.big.with.group, 2);
reached("with: one session alone", result.oneSession.with.samples, result.oneSession.with.group, result.loose.sessionCpus);
reached("without: the whole machine", without.samples, "total", result.cpus);

// Every measurement has to have been taken with the whole load at work. The load is what ran just before the
// first of them: with the feature, grants for the whole budget and three sessions; without, all four commands
// and three sessions. Every sample from before a measurement to after it must have all of those. And over every
// 30 seconds of the whole time either the load used at least 90% of what it is allowed, or the machine was that
// full: with the feature, the one-CPU command and the gateway take a little of what the grants could use. The idle
// session's part of the session limit counts there as used, since the limit is full whoever fills it.
const underLoad = (name, run, isLoad, whole, allowed, usedBy) => {
  const { taken, samples } = run;
  const all = taken ? Object.values(taken).flat() : [];
  const before = (at) => samples.findLastIndex((sample) => sample.at <= at);
  const after = (at) => samples.findIndex((sample) => sample.at >= at);
  const start = all.length ? before(Math.min(...all.map(({ from }) => from))) : -1;
  const load = start < 0 ? [] : Object.keys(samples[start].used).filter(isLoad);
  const complete = whole(load);
  const during = ({ from, to }) => {
    const [first, last] = [before(from), after(to)];
    return complete && first >= 0 && last >= 0 && samples.slice(first, last + 1).every(({ used }) => load.every((group) => group in used));
  };
  const counts = Object.entries(taken ?? {}).map(([what, spans]) => `${what} ${spans.filter(during).length} of ${spans.length}`);
  const end = all.length ? after(Math.max(...all.map(({ to }) => to))) : -1;
  const window = start < 0 || end < 0 ? [] : samples.slice(start, end + 1);
  const [machine, ...parts] = ["total", ...(usedBy ?? load)].map((group) => series(window, group));
  const load30 = machine.map((_total, at) => parts.reduce((sum, part) => sum + part[at], 0));
  const lowest = (values) => (values.length ? Math.min(...values) : 0);
  const fullest = machine.map((total, at) => Math.max(total / result.cpus, load30[at] / allowed));
  const ok = all.length > 0 && all.every(during) && lowest(fullest) >= 0.9;
  row(name, load.length, counts.join(", ") || "not recorded", window.length ? Math.round((window.at(-1).at - window[0].at) / 1000) : 0, Number.isNaN(lowest(load30)) ? "not all of it was there" : `${lowest(load30).toFixed(3)} of ${allowed}`, `${lowest(machine).toFixed(3)} of ${result.cpus}`, verdict(ok));
};
console.log("\nWas the whole load at work during every measurement of SC-002?\n");
row("Run", "Groups in the load", "Measurements wholly under it", "Seconds, first to last", "Fewest CPUs the load used over any 30 s", "Fewest the machine used", "");
row("---", "---", "---", "---", "---", "---", "---");
const isSession = (name) => /^sessions\/./.test(name);
underLoad(
  "with", withIt, (name) => isSession(name) || /^grants\/./.test(name),
  (load) => load.filter(isSession).length === 3 && load.reduce((sum, name) => sum + (grants.find(({ group }) => group === name)?.size ?? 0), 0) === numbers.grantCpus,
  numbers.grantCpus + numbers.sessionsCpus, ["grants", "sessions"],
);
underLoad(
  "without", without, (name) => /^plain\/(session|command)-/.test(name),
  (load) => load.filter((name) => name.startsWith("plain/session-")).length === 3 && load.filter((name) => name.startsWith("plain/command-")).length === 4,
  result.cpus,
);

// The guest counts CPU time its host never gave it. So while the machine was full without the feature, the host
// has to have given it nearly all of its CPUs, and while the one-CPU command was timed on the idle machine one: a slow
// idle machine would make the loaded one look good. A single five seconds may be a little less, between two runs.
if (!process.argv[4]) console.log(`\nWhat the host gave the machine: not checked (no host.txt): ${verdict(false)}`);
else {
  const lines = fs.readFileSync(process.argv[4], "utf8").trim().split("\n").map((text) => {
    const [, at, cpus, load] = /^([\d:]+) cpus=(-?[\d.]+) hostload=([\d.]+)$/.exec(text);
    return { at, cpus: Number(cpus), load: Number(load) };
  });
  const clock = (wall) => new Date(wall).toISOString().slice(11, 19);
  // Each line is about the five seconds before it. Not across midnight: then nothing matches, a miss as well.
  const between = (from, to) => lines.filter(({ at }) => at > clock(from + 6000) && at < clock(to - 1000));
  const { taken, samples } = without;
  const wall = (at) => samples[0].wall + at - samples[0].at;
  const all = Object.values(taken ?? {}).flat();
  const full = all.length ? between(wall(Math.min(...all.map(({ from }) => from))), wall(Math.max(...all.map(({ to }) => to)))) : [];
  const given = full.map(({ cpus }) => cpus);
  console.log(`\nCPUs the host gave the machine while it was full without the feature: median ${given.length ? median(given) : 0} of ${result.cpus}, fewest ${given.length ? Math.min(...given) : 0} over 5 s, ${given.length} samples: ${verdict(given.length > 0 && median(given) >= result.cpus * 0.95)}`);
  for (const [name, { taken: idle }] of [["off", result.idle], ["on", result.idleOn], ["after", result.idleAfter ?? {}]]) {
    const cpus = idle ? between(idle.from, idle.to).map((line) => line.cpus) : [];
    console.log(`The same while the one-CPU command was timed on the idle machine (${name}): median ${cpus.length ? median(cpus) : 0}, fewest ${cpus.length ? Math.min(...cpus) : 0} over 5 s, ${cpus.length} samples: ${verdict(cpus.length > 0 && median(cpus) >= 1 && Math.min(...cpus) >= 0.9)}`);
  }
  console.log(`The host's load over the whole run: ${Math.min(...lines.map(({ load }) => load))} to ${Math.max(...lines.map(({ load }) => load))}`);
}

console.log("\n### SC-002: the reserve, the status request, and a session doing nothing heavy\n");
row("What", "Idle", "Loaded, with", "Ratio", "", "Loaded, without", "Without, against the same");
row("---", "---", "---", "---", "---", "---", "---");
// The idle machine is measured three times: before any load with the feature off, between the two loads with it
// on, and after the last. The fastest is the one to beat: it gives the largest ratio.
const idleOff = median(result.idle.reserveMs);
const idleOn = median(result.idleOn.reserveMs);
const idleAfter = median(result.idleAfter?.reserveMs ?? [Number.NaN]);
const idles = [idleOff, idleOn, idleAfter];
const idleReserve = Math.min(...idles);
const loadedReserve = median(withIt.reserveMs);
const baseRatio = median(without.reserveMs) / idleReserve;
const runs = withIt.reserveMs.length;
const apart = (Math.max(...idles) - idleReserve) / idleReserve;
row(`one-CPU command in the reserve, ms (median of ${runs}; idle ${idleOff} off, ${idleOn} on, ${idleAfter} after)`, idleReserve, loadedReserve, (loadedReserve / idleReserve).toFixed(2), verdict(runs > 0 && loadedReserve / idleReserve <= 1.5, baseRatio > 1.5), median(without.reserveMs), `${baseRatio.toFixed(2)} times: ${baseRatio > 1.5 ? "over" : "within too"}`);
row(`the same, slowest of ${runs}`, most([...result.idle.reserveMs, ...result.idleOn.reserveMs, ...(result.idleAfter?.reserveMs ?? [])]), most(withIt.reserveMs), (most(withIt.reserveMs) / idleReserve).toFixed(2), "", most(without.reserveMs), "");
const failed = (values) => values.filter((ms) => ms < 0).length;
const answeredInTime = (values) => values.length > 0 && !failed(values) && most(values) < 1000;
row("gateway status, slowest ms (under 1000)", most(result.idle.statusMs), most(withIt.statusMs), `${withIt.statusMs.length} asked, ${failed(withIt.statusMs)} failed`, verdict(answeredInTime(withIt.statusMs), !answeredInTime(without.statusMs)), most(without.statusMs), `${without.statusMs.length} asked, ${failed(without.statusMs)} failed: ${answeredInTime(without.statusMs) ? "within too" : "over"}`);
const start = median(result.idleOn.idleSessionMs);
row("idle session: start a small program, ms (median of 10; measured, no target)", start, median(withIt.idleSessionMs), (median(withIt.idleSessionMs) / start).toFixed(2), "", median(without.idleSessionMs), (median(without.idleSessionMs) / median(result.idle.idleSessionMs)).toFixed(2));

console.log(`\nThe three idle medians of the one-CPU command are at most ${(apart * 100).toFixed(1)}% apart (at most 5%): ${verdict(apart <= 0.05)}`);

// Both have to be where the load without the feature goes: anywhere else they would be kept their share anyway.
console.log("\nWhere the gateway and the one-CPU command ran:");
for (const [name, run] of [["with", withIt], ["without", without]]) {
  const beside = [run.placed?.gateway, run.placed?.probe].every((group) => /\/user@\d+\.service\/without\.slice\/[^/]+\.scope$/.test(group ?? ""));
  console.log(`- ${name}: gateway ${run.placed?.gateway}; command ${run.placed?.probe}: ${verdict(beside)}`);
}

console.log("\nThe four commands, seconds from asking to ending (exit code):");
console.log(`- with: ${withIt.commands.map((c) => `${c.seconds} (${c.code})`).join(", ")}`);
console.log(`- without: ${without.commands.map((c) => `${c.seconds} (${c.code})`).join(", ")}`);
const ended = [...withIt.commands, ...without.commands];
console.log(`- all eight ended with 0: ${verdict(ended.length === 8 && ended.every(({ code }) => code === 0))}`);

// How many requests of each kind the endings make, at the least.
const KINDS = { finished: 9, failed: 9, "caller killed": 9, "agent stopped": 9, "gateway restarted": 8, "stopped as it starts": 80, "machine rebooted": 3, "machine reset": 9 };
if (!process.argv[3]) console.log(`\n### SC-003\n\nNot checked (no ledger.json): ${verdict(false)}`);
else {
  const ledger = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
  const { end, entries, notes } = ledger;
  console.log(`\n### SC-003: ${entries.length} requests ended in mixed ways\n`);
  row("How it was to end", "Requests", "Ended as (host record)", "Same in the gateway", "Slowest until nothing was left, s", "Slowest until its CPUs were free, s", "As it should");
  row("---", "---", "---", "---", "---", "---", "---");
  const right = (e) => e.expect?.includes(e.state) && e.state === e.gatewayState && (e.expectExit === null || e.exitCode === e.expectExit);
  for (const kind of new Set([...Object.keys(KINDS), ...entries.map((e) => e.kind)])) {
    const of = entries.filter((e) => e.kind === kind);
    const states = [...new Set(of.map((e) => e.state))].map((state) => `${of.filter((e) => e.state === state).length} ${state ?? "unrecorded"}`);
    const slowest = (key) => {
      const values = of.map((e) => e[key]).filter((value) => value !== undefined);
      return values.length ? `${most(values)}${values.length < of.length ? ` (${of.length - values.length} not timed)` : ""}` : "not timed";
    };
    row(kind, of.length, states.join(", "), `${of.filter((e) => e.state && e.state === e.gatewayState).length}/${of.length}`, slowest("clearedSeconds"), slowest("freeSeconds"), verdict(of.length >= (KINDS[kind] ?? 1) && of.every(right)));
  }
  if (!end) {
    console.log("\nNo verdict step was run: **MISSED**");
    missed++;
  } else {
    const clean = end.requests >= 50 && !end.heldScopes.length && !end.listed.length && !end.gatewayOpen.length && !notes.length;
    console.log(`\nAt the end: ${end.heldScopes.length} scopes still held, ${end.gatewayOpen.length} grants open in the gateway's record, ${end.listed.length} listed, ${notes.length} findings: ${verdict(clean)}`);
    console.log(`\n\`grant list\`: ${JSON.stringify(end.listed)}`);
    for (const text of notes) console.log(`- ${text}`);
  }
  // Counted apart, since they hold no CPUs: the product and the times above go by what is in a scope.
  const empty = ledger.emptyScopes;
  console.log(`\nScopes left behind with nothing in them: ${empty?.length ?? "not looked for"}: ${verdict(empty?.length === 0)}`);
  const deaths = ledger.gatewayEndedAsItStarted;
  console.log(`\nTimes the gateway ended as it started and was started again: ${deaths?.length ?? "not recorded"}; for a reason other than signalling a thread of its own: ${deaths?.filter((e) => e.ownThread !== true).length ?? "?"}: ${verdict(Array.isArray(deaths) && deaths.every((e) => e.ownThread === true))}`);
  for (const { step, pid, recorded } of deaths ?? []) console.log(`- ${step}: gateway ${pid}, the one before had written down ${recorded.join(", ")}`);
  // A reset long after a request was made finds it on the disk whether it was flushed there or not, and shows nothing.
  // Its age is in two parts: the guest's, until it asked for the plug, and the host's, until the plug was out.
  const newest = entries.filter((e) => e.kind === "machine reset" && e.how.endsWith("waiting")).map((e) => e.askedBeforeSeconds ?? NaN);
  const pulls = ledger.pullSeconds ?? [];
  const prompt = (seconds, at) => seconds >= 0 && pulls[at] >= 0 && seconds + pulls[at] <= 5;
  console.log(`\nThe plug was pulled ${pulls.length} times, this long after the newest request was made, the pulling included: ${newest.map((seconds, at) => `${seconds} + ${pulls[at] ?? "?"}`).join(", ")} s (at most 5): ${verdict(newest.length >= 3 && pulls.length === newest.length && newest.every(prompt))}`);
  const { aliveSeconds = 0, seenSeconds = 0 } = ledger.control ?? {};
  console.log(`\nControl: a process left behind for ${aliveSeconds} s was seen for ${seenSeconds} s: ${verdict(aliveSeconds > 0 && seenSeconds >= aliveSeconds - 0.5)}`);
  // The five seconds of user story 1, apart from the above: a request can end late and still end.
  const times = entries.filter((e) => e.clearedSeconds !== undefined);
  const late = (e) => !(e.clearedSeconds <= 5 && e.freeSeconds <= 5);
  const slow = times.filter(late);
  // Only a restart of the machine leaves no moment to count from.
  const untimed = entries.filter((e) => e.clearedSeconds === undefined && !["machine rebooted", "machine reset"].includes(e.kind));
  console.log(`\nNot timed, though they should be: ${untimed.length}: ${verdict(!untimed.length)}`);
  console.log(`\nNothing left and its CPUs free within 5 s: ${times.length - slow.length} of ${times.length}: ${verdict(times.length > 0 && !slow.length)}`);
  const ways = [["`grant cancel`", /^cancel/], ["Ctrl-C to the process group", /^Ctrl-C \d/], ["Ctrl-C at a terminal", /^Ctrl-C at a terminal/]];
  for (const [way, pattern] of ways) {
    const of = times.filter((e) => pattern.test(e.how));
    if (!of.length) continue;
    const sorted = (key) => of.map((e) => e[key]).filter((value) => value !== undefined).sort((a, b) => a - b);
    const spread = (values) => (values.length ? `median ${median(values)}, ${values[0]} to ${values.at(-1)} s` : "not timed");
    console.log(`- ${way}, ${of.length} times: ${of.filter(late).length} over 5 s; all of it gone ${spread(sorted("clearedSeconds"))}; its CPUs free ${spread(sorted("freeSeconds"))}; the work and what it left ${spread(sorted("workGoneSeconds"))}; the caller back ${spread(sorted("returnedSeconds"))}; left-behind process seen in ${of.filter((e) => e.leftBehindSeen).length}`);
  }
  // Work that was under way, that ended by itself, or that a cancel reached seconds later was there to be seen, with
  // what it leaves behind and its scope. A watch that never saw them says nothing about when they went.
  const toSee = times.filter((e) => e.ran || ["finished", "failed"].includes(e.expect?.[0]) || /^cancel \d/.test(e.how));
  const blind = toSee.filter((e) => !e.leftBehindSeen || !e.scopeSeen);
  console.log(`\nOf the ${toSee.length} whose work was there to be seen, its scope or what it left behind never seen: ${blind.length}: ${verdict(toSee.length > 0 && !blind.length)}`);
  if (ledger.gatewayStopSeconds !== undefined) console.log(`\nThe gateway's stop command took ${ledger.gatewayStopSeconds} s; what it ended is timed from before that command began`);
  for (const e of slow) console.log(`- ${e.tag} (${e.how}): ${e.clearedSeconds} s, the work ${e.workGoneSeconds ?? "-"} s, its CPUs ${e.freeSeconds ?? "-"} s`);
}
process.exit(missed ? 1 : 0);
