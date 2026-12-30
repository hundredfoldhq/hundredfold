#!/usr/bin/env node
// The load test's numbers against SC-001 and SC-002, each beside the run without the feature, and
// the mixed endings against SC-003.
//
//   report.mjs <load.json> [ledger.json]     prints Markdown tables; exit 1 when a target is missed
import fs from "node:fs";

const result = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const { numbers, without, with: withIt } = result;
let missed = 0;
const verdict = (ok) => {
  if (!ok) missed++;
  return ok ? "met" : "**MISSED**";
};
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const each = (windows, prefix) => Object.entries(windows).filter(([name]) => name.startsWith(prefix)).map(([, cpus]) => cpus);
const most = (values) => (values.length ? Math.max(...values) : 0);
const row = (...cells) => console.log(`| ${cells.join(" | ")} |`);

console.log(`### SC-001: most CPUs used over any 30 s window (${result.cpus} CPU machine)\n`);
row("What", "Limit", "Allowed (+5%)", "With", "", "Without", "Without, against the same");
row("---", "---", "---", "---", "---", "---", "---");
// The run without the feature is held to the same number, to show which rows could have failed.
const line = (what, limit, got, base) => row(what, limit, (limit * 1.05).toFixed(2), got.toFixed(3), verdict(got <= limit * 1.05), base.toFixed(3), base > limit * 1.05 ? "over" : "within too");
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
if (result.big) line("a grant of 2 CPUs alone", 2, result.big.with.most, result.big.without.most);
if (result.oneSession) line(`one session alone (all sessions may use ${result.loose.sessionsCpus})`, result.loose.sessionCpus, result.oneSession.with.most, result.oneSession.without.most);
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
if (result.big) reached("with: a grant of 2 CPUs alone", result.big.with.samples, result.big.with.group, 2);
if (result.oneSession) reached("with: one session alone", result.oneSession.with.samples, result.oneSession.with.group, result.loose.sessionCpus);
reached("without: the whole machine", without.samples, "total", result.cpus);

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
row(`one-CPU command in the reserve, ms (median of ${runs}; idle ${idleOff} off, ${idleOn} on)`, idleReserve, loadedReserve, (loadedReserve / idleReserve).toFixed(2), verdict(runs > 0 && loadedReserve / idleReserve <= 1.5), median(without.reserveMs), `${baseRatio.toFixed(2)} times: ${baseRatio > 1.5 ? "over" : "within too"}`);
row(`the same, slowest of ${runs}`, most([...result.idle.reserveMs, ...result.idleOn.reserveMs]), most(withIt.reserveMs), (most(withIt.reserveMs) / idleReserve).toFixed(2), "", most(without.reserveMs), "");
const failed = (values) => values.filter((ms) => ms < 0).length;
const answeredInTime = (values) => values.length > 0 && !failed(values) && most(values) < 1000;
row("gateway status, slowest ms (under 1000)", most(result.idle.statusMs), most(withIt.statusMs), `${withIt.statusMs.length} asked, ${failed(withIt.statusMs)} failed`, verdict(answeredInTime(withIt.statusMs)), most(without.statusMs), `${without.statusMs.length} asked, ${failed(without.statusMs)} failed: ${answeredInTime(without.statusMs) ? "within too" : "over"}`);
const start = median(result.idleOn.idleSessionMs);
row("idle session: start a small program, ms (median of 10; measured, no target)", start, median(withIt.idleSessionMs), (median(withIt.idleSessionMs) / start).toFixed(2), "", median(without.idleSessionMs), (median(without.idleSessionMs) / median(result.idle.idleSessionMs)).toFixed(2));

console.log("\nWhere the gateway and the one-CPU command ran:");
for (const [name, run] of [["with", withIt], ["without", without]]) console.log(`- ${name}: gateway ${run.placed?.gateway}; command ${run.placed?.probe}`);

console.log("\nThe four commands, seconds from asking to ending (exit code):");
console.log(`- with: ${withIt.commands.map((c) => `${c.seconds} (${c.code})`).join(", ")}`);
console.log(`- without: ${without.commands.map((c) => `${c.seconds} (${c.code})`).join(", ")}`);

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
}
process.exit(missed ? 1 : 0);
