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
// Met only where the run without the feature went over the same number: otherwise the row shows nothing.
const verdict = (ok, showsSomething = true) => {
  if (!ok) missed++;
  if (!ok) return "**MISSED**";
  return showsSomething ? "met" : "within, as without";
};
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const each = (windows, prefix) => Object.entries(windows).filter(([name]) => name.startsWith(prefix)).map(([, cpus]) => cpus);
const most = (values) => (values.length ? Math.max(...values) : 0);
const row = (...cells) => console.log(`| ${cells.join(" | ")} |`);

console.log(`### SC-001: most CPUs used over any 30 s window (${result.cpus} CPU machine)\n`);
row("What", "Limit", "Allowed (+5%)", "With", "", "Without", "Without, against the same");
row("---", "---", "---", "---", "---", "---", "---");
// The run without the feature is held to the same number, to show which rows could have failed.
const line = (what, limit, got, base) => row(what, limit, (limit * 1.05).toFixed(2), (got ?? 0).toFixed(3), verdict(got > 0 && got <= limit * 1.05, base > limit * 1.05), base.toFixed(3), base > limit * 1.05 ? "over" : "within too");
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
// full: with the feature, the one-CPU command and the gateway take a little of what the grants could use.
const underLoad = (name, run, isLoad, whole, allowed) => {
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
  const [machine, ...parts] = ["total", ...load].map((group) => series(window, group));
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
  numbers.grantCpus + numbers.sessionsCpus,
);
underLoad(
  "without", without, (name) => /^plain\/(session|command)-/.test(name),
  (load) => load.filter((name) => name.startsWith("plain/session-")).length === 3 && load.filter((name) => name.startsWith("plain/command-")).length === 4,
  result.cpus,
);

// The guest counts CPU time its host never gave it. So while the machine was full without the feature, the host
// has to have given it nearly all of its CPUs.
if (process.argv[4]) {
  const lines = fs.readFileSync(process.argv[4], "utf8").trim().split("\n").map((text) => {
    const [, at, cpus, load] = /^([\d:]+) cpus=([\d.]+) hostload=([\d.]+)$/.exec(text);
    return { at, cpus: Number(cpus), load: Number(load) };
  });
  const clock = (wall) => new Date(wall).toISOString().slice(11, 19);
  // Not across midnight: then nothing matches, and that is a miss as well.
  const between = (from, to) => lines.filter(({ at }) => at > clock(from) && at < clock(to));
  const { taken, samples } = without;
  const wall = (at) => samples[0].wall + at - samples[0].at;
  const all = Object.values(taken ?? {}).flat();
  const full = all.length ? between(wall(Math.min(...all.map(({ from }) => from))), wall(Math.max(...all.map(({ to }) => to)))) : [];
  const given = full.map(({ cpus }) => cpus);
  console.log(`\nCPUs the host gave the machine while it was full without the feature: median ${given.length ? median(given) : 0} of ${result.cpus}, fewest ${given.length ? Math.min(...given) : 0} over 5 s, ${given.length} samples: ${verdict(given.length > 0 && median(given) >= result.cpus * 0.95)}`);
  console.log(`The host's load over the whole run: ${Math.min(...lines.map(({ load }) => load))} to ${Math.max(...lines.map(({ load }) => load))}`);
}

console.log("\n### SC-002: the reserve, the status request, and a session doing nothing heavy\n");
row("What", "Idle", "Loaded, with", "Ratio", "", "Loaded, without", "Without, against the same");
row("---", "---", "---", "---", "---", "---", "---");
// The idle machine is measured twice, with the feature off and on. The faster of the two is the one to
// beat: it gives the larger ratio.
const idleOff = median(result.idle.reserveMs);
const idleOn = median(result.idleOn.reserveMs);
const idleReserve = Math.min(idleOff, idleOn);
const loadedReserve = median(withIt.reserveMs);
const baseRatio = median(without.reserveMs) / idleReserve;
const runs = withIt.reserveMs.length;
row(`one-CPU command in the reserve, ms (median of ${runs}; idle ${idleOff} off, ${idleOn} on)`, idleReserve, loadedReserve, (loadedReserve / idleReserve).toFixed(2), verdict(runs > 0 && loadedReserve / idleReserve <= 1.5, baseRatio > 1.5), median(without.reserveMs), `${baseRatio.toFixed(2)} times: ${baseRatio > 1.5 ? "over" : "within too"}`);
row(`the same, slowest of ${runs}`, most([...result.idle.reserveMs, ...result.idleOn.reserveMs]), most(withIt.reserveMs), (most(withIt.reserveMs) / idleReserve).toFixed(2), "", most(without.reserveMs), "");
const failed = (values) => values.filter((ms) => ms < 0).length;
const answeredInTime = (values) => values.length > 0 && !failed(values) && most(values) < 1000;
row("gateway status, slowest ms (under 1000)", most(result.idle.statusMs), most(withIt.statusMs), `${withIt.statusMs.length} asked, ${failed(withIt.statusMs)} failed`, verdict(answeredInTime(withIt.statusMs), !answeredInTime(without.statusMs)), most(without.statusMs), `${without.statusMs.length} asked, ${failed(without.statusMs)} failed: ${answeredInTime(without.statusMs) ? "within too" : "over"}`);
const start = median(result.idleOn.idleSessionMs);
row("idle session: start a small program, ms (median of 10; measured, no target)", start, median(withIt.idleSessionMs), (median(withIt.idleSessionMs) / start).toFixed(2), "", median(without.idleSessionMs), (median(without.idleSessionMs) / median(result.idle.idleSessionMs)).toFixed(2));

console.log("\nWhere the gateway and the one-CPU command ran:");
for (const [name, run] of [["with", withIt], ["without", without]]) console.log(`- ${name}: gateway ${run.placed?.gateway}; command ${run.placed?.probe}`);

console.log("\nThe four commands, seconds from asking to ending (exit code):");
console.log(`- with: ${withIt.commands.map((c) => `${c.seconds} (${c.code})`).join(", ")}`);
console.log(`- without: ${without.commands.map((c) => `${c.seconds} (${c.code})`).join(", ")}`);
const ended = [...withIt.commands, ...without.commands];
console.log(`- all eight ended with 0: ${verdict(ended.length === 8 && ended.every(({ code }) => code === 0))}`);

if (process.argv[3]) {
  const ledger = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
  const { end, entries, notes } = ledger;
  console.log(`\n### SC-003: ${entries.length} requests ended in mixed ways\n`);
  row("How it was to end", "Requests", "Ended as (host record)", "Same in the gateway", "Slowest to clear, s");
  row("---", "---", "---", "---", "---");
  for (const kind of [...new Set(entries.map((e) => e.kind))]) {
    const of = entries.filter((e) => e.kind === kind);
    const states = [...new Set(of.map((e) => e.state))].map((state) => `${of.filter((e) => e.state === state).length} ${state ?? "unrecorded"}`);
    const cleared = of.map((e) => e.clearedSeconds).filter((value) => value !== undefined);
    row(kind, of.length, states.join(", "), `${of.filter((e) => e.state && e.state === e.gatewayState).length}/${of.length}`, cleared.length ? most(cleared) : "not timed");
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
  const { aliveSeconds = 0, seenSeconds = 0 } = ledger.control ?? {};
  console.log(`\nControl: a process left behind for ${aliveSeconds} s was seen for ${seenSeconds} s: ${verdict(aliveSeconds > 0 && seenSeconds >= aliveSeconds - 0.5)}`);
  // The five seconds of user story 1, apart from the above: a request can end late and still end.
  const times = entries.filter((e) => e.clearedSeconds !== undefined);
  const slow = times.filter((e) => e.clearedSeconds > 5);
  console.log(`\nCleared within 5 s: ${times.length - slow.length} of ${times.length}: ${verdict(times.length > 0 && !slow.length)}`);
  const ways = [["`grant cancel`", /^cancel/], ["Ctrl-C to the process group", /^Ctrl-C \d/], ["Ctrl-C at a terminal", /^Ctrl-C at a terminal/]];
  for (const [way, pattern] of ways) {
    const of = times.filter((e) => pattern.test(e.how));
    if (!of.length) continue;
    const sorted = (key) => of.map((e) => e[key]).filter((value) => value !== undefined).sort((a, b) => a - b);
    const spread = (values) => (values.length ? `median ${median(values)}, ${values[0]} to ${values.at(-1)} s` : "not timed");
    console.log(`- ${way}, ${of.length} times: all of it gone ${spread(sorted("clearedSeconds"))}, ${of.filter((e) => e.clearedSeconds > 5).length} over 5 s; the work and what it left ${spread(sorted("workGoneSeconds"))}; the caller back ${spread(sorted("returnedSeconds"))}; left-behind process seen in ${of.filter((e) => e.leftBehindSeen).length}`);
  }
  // A cancel lands seconds after the work started, so what the work leaves behind was there to be seen.
  const blind = entries.filter((e) => /^cancel \d/.test(e.how) && !e.leftBehindSeen);
  console.log(`\nStops by \`grant cancel\` of running work in which the left-behind process was never seen: ${blind.length}: ${verdict(!blind.length)}`);
  for (const e of slow) console.log(`- ${e.tag} (${e.how}): ${e.clearedSeconds} s, the work ${e.workGoneSeconds ?? "-"} s`);
}
process.exit(missed ? 1 : 0);
