// Invented sample data for the Work page concepts, set in the existing Hero sample world (Brightline, Sam the operator,
// the agents and Todos from docs/design/hero-theme). Hosts are made up: "atlas-1", "atlas-2", "remote-pool".
// Times are minutes since midnight on the day shown. Busy: Fri 13 Dec, 15:10. Quiet: Sat 14 Dec, 07:50.

export const hm = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
export const fmt = m => { const t = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
export const dur = m => (m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m` : `${Math.round(m)}m`);

// A tiny seeded generator, so every build draws the same lines.
export function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// ---------------------------------------------------------------- hosts
// kind "enforced": the machine holds the limit and Hundredfold can read its CPU.
// kind "cooperative": agents are asked; an external command runs the work on another machine. Start, end and result
// are known; that machine's CPU is not. `cpus` and `setAside` are then "not known" and `asked` is the setting.
export const HOSTS = {
  atlas1: { id: "atlas1", name: "atlas-1", kind: "enforced", cpus: 16, setAside: 12, base: 9, sleepsAt: null },
  atlas2: { id: "atlas2", name: "atlas-2", kind: "enforced", cpus: 8, setAside: 6, base: 6, sleepsAt: "07:22" },
  pool: { id: "pool", name: "remote-pool", kind: "cooperative", cpus: null, setAside: null, askedLimit: 4, base: 0, sleepsAt: null },
};
export const HOST_ORDER = ["atlas1", "atlas2", "pool"];

const AG = { kavya: "Kavya", bram: "Bram", lena: "Lena", elio: "Elio", tomas: "Tomas" };
export const agentName = id => AG[id];

// ---------------------------------------------------------------- grants, busy afternoon (now 15:10)
// state: queued | running | finished | failed | cancelled | timed_out
const g = (id, host, cmd, agent, todo, cpus, state, q, s, e, extra = {}) => ({ id, host, cmd, agent, todo, cpus, state, queuedAt: hm(q), startedAt: s ? hm(s) : null, endedAt: e ? hm(e) : null, ...extra });

export const BUSY = {
  now: hm("15:10"),
  day: "Fri 13 Dec",
  grants: [
    // running (5)
    g("G-4821", "atlas1", "pnpm test --filter api", "kavya", "PLT-214", 6, "running", "14:52", "14:58", null, { cpuTime: 41, lines: ["PASS  src/export/stream.test.ts", "PASS  src/export/config.test.ts", "RUN   src/export/retry.test.ts"] }),
    g("G-4823", "atlas1", "docker build -t api .", "bram", "PLT-219", 4, "running", "14:59", "15:01", null, { cpuTime: 17 }),
    g("G-4826", "atlas1", "tsc -b", "lena", "SUP-79", 2, "running", "15:05", "15:06", null, { cpuTime: 5 }),
    g("G-4818", "atlas2", "python bench.py --lanes q3", "elio", "RSH-31", 4, "running", "14:48", "14:49", null, { cpuTime: 71 }),
    g("G-4822", "pool", "cargo test --workspace", "tomas", "PLT-226", 4, "running", "14:58", "15:03", null, { cpuTime: null }),
    // queued (7)
    g("G-4824", "atlas1", "eslint .", "kavya", "PLT-214", 2, "queued", "14:59", null, null, { why: "All 12 CPUs set aside are in use", ahead: 0 }),
    g("G-4825", "atlas1", "pnpm test --filter web", "bram", "PLT-219", 4, "queued", "15:04", null, null, { why: "All 12 CPUs set aside are in use", ahead: 1 }),
    g("G-4827", "atlas1", "docker build -t web .", "lena", "SUP-79", 4, "queued", "15:07", null, null, { why: "All 12 CPUs set aside are in use", ahead: 2 }),
    g("G-4819", "atlas2", "pytest tests/routes", "elio", "RSH-31", 4, "queued", "15:00", null, null, { why: "Needs 4 CPUs, 2 are free", ahead: 0 }),
    g("G-4820", "atlas2", "go test ./...", "tomas", "PLT-226", 2, "queued", "15:05", null, null, { why: "Waits behind the grant above", ahead: 1 }),
    g("G-4828", "pool", "cargo clippy --all", "tomas", "PLT-226", 2, "queued", "15:02", null, null, { why: "The 4-CPU limit is used up", ahead: 0 }),
    g("G-4829", "pool", "cargo build --release", "tomas", "PLT-226", 4, "queued", "15:06", null, null, { why: "The 4-CPU limit is used up", ahead: 1 }),
    // earlier this hour and before
    g("G-4801", "atlas1", "pnpm test --filter api", "kavya", "PLT-214", 4, "finished", "14:10", "14:12", "14:31", { cpuTime: 66 }),
    g("G-4804", "atlas1", "tsc -b", "bram", "PLT-219", 2, "finished", "14:19", "14:20", "14:26", { cpuTime: 11 }),
    g("G-4807", "atlas1", "pnpm build", "lena", "SUP-79", 4, "failed", "14:32", "14:33", "14:41", { cpuTime: 27, exit: "Exit 1: type error in billing/export.ts" }),
    g("G-4810", "atlas1", "docker build -t api .", "bram", "PLT-219", 4, "finished", "14:34", "14:35", "14:55", { cpuTime: 58 }),
    g("G-4803", "atlas2", "pytest tests/export", "elio", "RSH-31", 4, "finished", "14:09", "14:10", "14:44", { cpuTime: 118 }),
    g("G-4805", "atlas2", "python bench.py --lanes q2", "elio", "RSH-31", 2, "timed_out", "14:17", "14:18", "14:48", { cpuTime: 52, exit: "Stopped at the 30 minute limit" }),
    g("G-4809", "pool", "cargo build", "tomas", "PLT-226", 2, "cancelled", "14:24", "14:25", "14:30", { exit: "Cancelled by Tomas" }),
    g("G-4812", "pool", "cargo test", "tomas", "PLT-226", 4, "finished", "14:35", "14:36", "14:58", { cpuTime: null }),
  ],
  // heavy work seen running with no grant, per host (null: cannot be seen)
  ungranted: { atlas1: 2, atlas2: 0, pool: null },
  walk: { last: "15:00", next: "15:15", started: 3, needsPerson: 1 },
};

// ---------------------------------------------------------------- grants, quiet morning (now 07:50, next day)
export const QUIET = {
  now: hm("07:50"),
  day: "Sat 14 Dec",
  grants: [
    g("G-4871", "atlas1", "eslint .", "kavya", "PLT-221", 2, "running", "07:41", "07:42", null, { cpuTime: 12, lines: ["Linting 1,284 files", "src/carriers/rates.ts  0 problems"] }),
    g("G-4868", "atlas1", "pnpm test --filter api", "kavya", "PLT-221", 4, "finished", "07:03", "07:03", "07:24", { cpuTime: 71 }),
    g("G-4866", "atlas2", "pytest tests/export", "elio", "RSH-31", 4, "finished", "06:34", "06:34", "07:10", { cpuTime: 126 }),
    g("G-4867", "pool", "cargo test --workspace", "tomas", "PLT-226", 4, "finished", "06:12", "06:13", "06:41", { cpuTime: null }),
    g("G-4862", "pool", "cargo build --release", "tomas", "PLT-226", 4, "failed", "05:20", "05:21", "05:33", { cpuTime: null, exit: "Exit 101: the remote command could not reach the pool" }),
  ],
  ungranted: { atlas1: 0, atlas2: null, pool: null },
  walk: { last: "07:45", next: "08:00", started: 1, needsPerson: 0 },
};

export const STATE = {
  queued: { label: "Waiting", icon: "dashed", tone: "default" },
  running: { label: "Running", icon: "progress", tone: "accent" },
  finished: { label: "Finished", icon: "done", tone: "success" },
  failed: { label: "Failed", icon: "failed", tone: "danger" },
  cancelled: { label: "Cancelled", icon: "skipped", tone: "default" },
  timed_out: { label: "Timed out", icon: "alert", tone: "warning" },
};
export const STATE_ORDER = ["running", "queued", "finished", "failed", "timed_out", "cancelled"];

// ---------------------------------------------------------------- CPU series (enforced hosts only)
// returns [{ t, v }] with v in percent of the host's CPUs, or null for a gap (asleep). Never 0 for asleep.
export const RANGES = { "1h": { label: "1 h", span: 60, step: 1 }, "24h": { label: "24 h", span: 1440, step: 5 }, "7d": { label: "7 d", span: 10080, step: 30 } };

export function cpuSeries(host, scene, range) {
  const h = HOSTS[host];
  if (h.kind !== "enforced") return null;
  const R = RANGES[range], rand = rng(host.length * 977 + R.span);
  const out = [];
  const sleepAt = h.sleepsAt && scene === QUIET ? hm(h.sleepsAt) : null; // minutes since midnight today
  for (let t = scene.now - R.span; t <= scene.now; t += R.step) {
    const abs = t; // may be negative: previous day(s)
    const tod = ((abs % 1440) + 1440) % 1440, day = Math.floor(abs / 1440);
    if (sleepAt != null && abs >= sleepAt) { out.push({ t, v: null }); continue; }
    // granted work running at minute t (today only; earlier it is a daily pattern)
    let granted = 0;
    for (const x of scene.grants) if (x.host === host && x.startedAt != null && abs >= x.startedAt && abs < (x.endedAt ?? scene.now + 1)) granted += x.cpus * (0.82 + rand() * 0.16);
    let v;
    if (abs >= scene.now - 100 || (R.span <= 60)) {
      const ug = (scene.ungranted[host] || 0) * 1.5;
      v = ((granted + ug + h.base * 0.03 + rand() * 0.9) / h.cpus) * 100;
    } else {
      const wk = ((day % 7) + 7) % 7; // 5, 6 are the weekend in this fixed calendar
      const weekend = wk === 1 || wk === 2;
      const work = tod >= 480 && tod <= 1140 ? 1 : 0.3;
      const bump = Math.sin(tod / 1440 * Math.PI * 2 - 1.9) * 0.5 + 0.5;
      v = (weekend ? 6 : 14 + work * 42 * bump) + rand() * 14;
    }
    out.push({ t, v: Math.max(2, Math.min(99, v)) });
  }
  // yesterday for the 24 h view is drawn from the same pattern; the quiet scene reads "last night was busy until 02:00"
  return out;
}

// "Waiting for CPU": the share of the last minute that work was ready to run and had to wait. Enforced hosts only.
export function pressureSeries(host, scene, range) {
  const s = cpuSeries(host, scene, range);
  if (!s) return null;
  return s.map(p => ({ t: p.t, v: p.v == null ? null : Math.max(0, Math.min(60, (p.v - 78) * 1.15)) }));
}

export function hostReading(host, scene) {
  const h = HOSTS[host];
  const run = scene.grants.filter(x => x.host === host && x.state === "running");
  const held = run.reduce((a, x) => a + x.cpus, 0);
  const waiting = scene.grants.filter(x => x.host === host && x.state === "queued");
  const asleep = h.sleepsAt && scene === QUIET;
  if (h.kind === "cooperative") return { host: h, run, held, waiting, cpuNow: null, press: null, level: null, asleep: false, limit: h.askedLimit };
  if (asleep) return { host: h, run: [], held: 0, waiting, cpuNow: null, press: null, level: null, asleep: true, since: h.sleepsAt };
  const s = cpuSeries(host, scene, "1h"), p = pressureSeries(host, scene, "1h");
  const last = s[s.length - 1].v, pr = p[p.length - 1].v;
  const level = pr >= 15 ? "High" : pr >= 5 ? "Some" : "Low";
  return { host: h, run, held, waiting, cpuNow: Math.round(last), press: Math.round(pr), level, asleep: false };
}

export const SPARKS = { atlas1: "24 h peak 97%, usually 38%", atlas2: "24 h peak 91%, usually 31%" };

// ---------------------------------------------------------------- Capacity (concept B): model allowance and the board walk
export const ALLOWANCE = {
  name: "Claude · primary", window: "5-hour window", used: 71, resets: "resets in 2h 05m", weekly: 48,
  // percent used, every 15 minutes from 10:10 to 15:10 (a rising line that resets at 10:15 earlier in the day)
  points: [4, 7, 11, 14, 19, 22, 24, 29, 33, 35, 40, 43, 47, 49, 54, 57, 60, 62, 64, 66, 69, 71],
};
export const TICKS = [
  { at: "11:00", started: 2 }, { at: "11:15", started: 1 }, { at: "11:30", started: 0 }, { at: "11:45", started: 2 },
  { at: "12:00", started: 1 }, { at: "12:15", started: 0 }, { at: "12:30", started: 3 }, { at: "12:45", started: 0 },
  { at: "13:00", started: 1 }, { at: "13:15", started: 2 }, { at: "13:30", started: 0 }, { at: "13:45", started: 1 },
  { at: "14:00", started: 2 }, { at: "14:15", started: 1 }, { at: "14:30", started: 0 }, { at: "14:45", started: 2 },
  { at: "15:00", started: 3 },
];

// ---------------------------------------------------------------- concept B only: the day before now, for the one timeline
// Earlier grants (finished unless noted) and board-walk ticks, generated from a seed so every build draws the same page.
export function earlier(scene) {
  const rand = rng(scene.now * 7 + 13), out = [];
  for (const host of HOST_ORDER) {
    const n = host === "pool" ? 9 : host === "atlas1" ? 22 : 13;
    for (let i = 0; i < n; i++) {
      const s = scene.now - 1440 + rand() * (1440 - 75);
      const tod = ((s % 1440) + 1440) % 1440, day = tod >= 480 && tod <= 1140;
      if (!day && rand() < 0.75) continue;
      const d = 4 + rand() * 24, r = rand();
      const cpus = [2, 4, 4, 6][Math.floor(rand() * 4)];
      out.push({ host, startedAt: s, endedAt: Math.min(s + d, scene.now - 70), cpus, state: r > 0.92 ? "failed" : r > 0.88 ? "timed_out" : "finished" });
    }
  }
  return out;
}
export function walkTicks(scene) {
  const rand = rng(scene.now * 3 + 5), out = [];
  for (let t = Math.ceil((scene.now - 1440) / 15) * 15; t <= scene.now; t += 15) {
    const tod = ((t % 1440) + 1440) % 1440;
    if (tod < 480 || tod > 1140) continue;
    out.push({ t, started: rand() < 0.45 ? 0 : 1 + Math.floor(rand() * 3) });
  }
  return out;
}
// Percent of the 5-hour allowance used. Windows open on the first message after the last one closed.
export function allowanceSeries(scene) {
  const wins = scene === BUSY
    ? [[-540, -240, 64], [-120, 180, 22], [410, 710, 83], [735, 1035, 71]]
    : [[-1260, -960, 58], [-720, -420, 71], [-270, 30, 16], [300, 600, 12]];
  const rand = rng(scene.now + 99), out = [];
  for (const [a, b, end] of wins) {
    const pts = []; for (let t = a; t <= b; t += 15) pts.push(t);
    const upto = scene === BUSY && a === 735 ? scene.now : b;
    const last = pts.filter(t => t <= upto);
    last.forEach((t, i) => { const f = last.length === 1 ? 1 : i / (last.length - 1); out.push({ t, v: Math.min(99, Math.max(1, 3 + (end - 3) * Math.pow(f, 0.9) + (rand() - 0.5) * 3)) }); });
    out.push({ t: last[last.length - 1] + 1, v: null });
  }
  return out;
}

export const ALLOWANCE_QUIET = { name: "Claude · primary", window: "5-hour window", used: 12, resets: "resets in 4h 40m", weekly: 49, pace: "At this pace it reaches about 20% before it resets." };
ALLOWANCE.pace = "At this pace it reaches about 94% before it resets.";
export const allowanceFor = scene => (scene === QUIET ? ALLOWANCE_QUIET : ALLOWANCE);
