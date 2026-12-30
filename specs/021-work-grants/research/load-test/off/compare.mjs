#!/usr/bin/env node
// What differs between two probes (run.sh), with everything that differs between any two runs taken out:
// ids, secrets, times, pids and ports. Nothing else is excused: every difference left is printed.
//
//   compare.mjs <a.json> <b.json>     exit 0: no difference; 1: differences, listed
import fs from "node:fs";

const [a, b] = process.argv.slice(2).map((file) => JSON.parse(fs.readFileSync(file, "utf8")));

const RULES = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>"],
  [/\d{4}-\d\d-\d\d[T ]\d\d[:-]\d\d([:-]\d\d)?([.-]\d+)?Z?/g, "<time>"],
  [/\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day,? [^\n"]*\d{4}/g, "<date>"],
  [/\b1[789]\d{11}\b/g, "<ms>"],
  [/\b\d\d:\d\d(:\d\d)?\b/g, "<clock>"],
  [/\b[0-9a-f]{16,}\b/g, "<hex>"],
  // Random ends of the temporary folders the gateway and the sandbox script make (before the secrets:
  // a folder name with a digit and a capital in its end looks like one).
  [/(\/tmp\/hundredfold-[a-z-]+-|\/tmp\/tmp\.)[A-Za-z0-9]+/g, "$1<tmp>"],
  // A secret: long, with both cases and a digit, and no path separator.
  [/(?<![\w-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?=[\w-]*\d)[\w-]{24,}(?![\w-])/g, "<secret>"],
  [/\b\d{4,5}(?=:127\.0\.0\.1:)/g, "<port>"],
  [/(127\.0\.0\.1:|--port[ =]|"port":\s*|port )(?!8555)\d{4,5}/g, "$1<port>"],
  [/(--port",\s*")\d{4,5}/g, "$1<port>"],
  [/\/proc\/\d+/g, "/proc/<pid>"],
  [/(SSH_PID|_PID|"pid":)(=|\s*)\d+/g, "$1$2<pid>"],
];
const clean = (text) => RULES.reduce((out, [pattern, to]) => out.replace(pattern, to), text);

/** Distinct values with how often each came. */
function counted(items) {
  const found = new Map();
  for (const item of items) found.set(item, (found.get(item) ?? 0) + 1);
  return found;
}

let differences = 0;
const report = (title, lines) => {
  if (!lines.length) return;
  differences += lines.length;
  console.log(`\n## ${title}: ${lines.length}`);
  for (const line of lines) console.log(line.length > 1500 ? `${line.slice(0, 1500)}…` : line);
};

/** The part of two long strings around where they part, to read a difference by. */
function around(left, right) {
  let at = 0;
  while (at < left.length && left[at] === right[at]) at++;
  const from = Math.max(0, at - 150);
  return `   a: …${JSON.stringify(left.slice(from, at + 250))}\n   b: …${JSON.stringify(right.slice(from, at + 250))}`;
}

/** Each line that is only on one side, with where it first parts from the closest one on the other side. */
function compareSets(title, left, right) {
  const [l, r] = [counted(left), counted(right)];
  const onlyLeft = [...l.keys()].filter((key) => !r.has(key));
  const onlyRight = [...r.keys()].filter((key) => !l.has(key));
  const shared = (x, y) => { let at = 0; while (at < x.length && x[at] === y[at]) at++; let end = 0; while (end < x.length - at && x[x.length - 1 - end] === y[y.length - 1 - end]) end++; return at + end; };
  const paired = new Set();
  const lines = onlyLeft.map((key) => {
    const nearest = onlyRight.filter((other) => !paired.has(other)).sort((x, y) => shared(key, y) - shared(key, x))[0];
    if (!nearest || shared(key, nearest) < key.length / 2) return `- only in a: ${key}`;
    paired.add(nearest);
    return `~ differs: ${key.slice(0, 160)}\n${around(key, nearest)}`;
  });
  lines.push(...onlyRight.filter((key) => !paired.has(key)).map((key) => `+ only in b: ${key}`));
  report(title, lines);
}

const sorted = (object) => Object.fromEntries(Object.entries(object ?? {}).sort());
/** The same, where how often each came counts too. */
function compareCounts(title, left, right) {
  const [l, r] = [counted(left), counted(right)];
  report(title, [...l.keys()].filter((key) => r.has(key) && r.get(key) !== l.get(key)).map((key) => `~ ${l.get(key)} times in a, ${r.get(key)} in b: ${key.slice(0, 300)}`));
}

// How often the gateway asks a CLI for its models depends on timing, so it is the distinct starts that count.
// Everything else the gateway runs has to be run as often on both sides.
const record = (r) => clean(JSON.stringify({ name: r.name, argv: r.argv, cwd: r.cwd, env: sorted(r.env), stdin: (r.stdin ?? "").replace(/"request_id":"[^"]*"/g, '"request_id":"<id>"'), files: Object.values(r.files ?? {}) }));
compareSets("engine starts (argv, cwd, env, stdin, files read)", a.records.map(record), b.records.map(record));

/** `rm -f` is given what a shell glob found, in the order the folder happened to list it. */
const sortRemoved = (line) => line.replace(/(\["rm", "-r?f", )([^\]]*)\]/, (_all, head, list) => `${head}${list.split(", ").sort().join(", ")}]`);
const exec = (line) => sortRemoved(clean(line.slice(line.indexOf("execve(")).replace(/\) = .*$/, ")").replace(/0x[0-9a-f]+ \/\* \d+ vars \*\//g, "")));
const [ranA, ranB] = [a.traces.map(exec), b.traces.map(exec)];
compareSets("programs executed (path, argv, env)", ranA, ranB);
/** An engine's own stand-in, or what its `env node` line runs to start it. */
const ENGINE = /\/tmp\/off\/bin\/(claude|codex|grok|pi|agy|opencode|hermes)"/;
compareCounts("programs run a different number of times, engine starts aside", ranA.filter((line) => !ENGINE.test(line)), ranB.filter((line) => !ENGINE.test(line)));

const outcome = (step) => clean(JSON.stringify({ ...step, records: undefined }));
compareSets("session outcomes (status, error, stop, delete, skills listed)", a.steps.map(outcome), b.steps.map(outcome));
compareSets("feature flags", [JSON.stringify(a.features)], [JSON.stringify(b.features)]);
compareSets("skills listed", [clean(JSON.stringify(a.listedSkills))], [clean(JSON.stringify(b.listedSkills))]);

for (const where of ["instance", "host", "account"]) {
  const [l, r] = [a.homes[where], b.homes[where]].map((home) => new Map(Object.entries(home).map(([file, text]) => [clean(file), clean(text)])));
  report(`${where} home: files only in a`, [...l.keys()].filter((file) => !r.has(file)).map((file) => `- ${file}`));
  report(`${where} home: files only in b`, [...r.keys()].filter((file) => !l.has(file)).map((file) => `+ ${file}`));
  report(`${where} home: files that differ`, [...l.keys()].filter((file) => r.has(file) && r.get(file) !== l.get(file)).map((file) => `~ ${file}\n${around(l.get(file), r.get(file))}`));
}

console.log(`\n${a.records.length}/${b.records.length} engine starts, ${a.traces.length}/${b.traces.length} executions compared; ${differences} differences`);
process.exit(differences ? 1 : 0);
