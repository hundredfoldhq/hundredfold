// Invented sample data for the Work page concepts, set in the existing Hero sample world (Brightline, Sam the operator,
// the agents and Todos from docs/design/hero-theme). Hosts are made up: "atlas-1", "atlas-2", "remote-pool".
// Times are minutes since midnight on the day shown. Busy: Fri 13 Dec, 15:10. Quiet: Sat 14 Dec, 07:50.

export const hm = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
export const fmt = m => { const t = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`; };
export const dur = m => (m >= 60 ? `${Math.floor(m / 60)}h ${String(Math.round(m % 60)).padStart(2, "0")}m` : `${Math.round(m)}m`);

// A tiny seeded generator, so every build draws the same lines.
export function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// ---------------------------------------------------------------- hosts
// kind "enforced": the machine holds the limits and Hundredfold can read its CPU, split four ways: grants, agent sessions,
// containers and everything else. kind "cooperative" (shown as "Asked, not enforced"): agents are asked; an external command runs the work on another machine. Its limit is how many grants run at once.
// Start, end and result are known; that machine's CPU is not.
// atlas-1 is the 64-CPU host of the spec: 32 for grants (8 each, at most four at once), 12 for all agent sessions together,
// 12 for containers, 8 kept free. atlas-2 has no container limit set up.
export const HOSTS = {
  atlas1: { id: "atlas1", name: "atlas-1", kind: "enforced", cpus: 64, setAside: 32, perGrant: 8, places: 4, sessions: 12, containers: { mode: "limited", cpus: 12 }, kept: 8, sleepsAt: null },
  atlas2: { id: "atlas2", name: "atlas-2", kind: "enforced", cpus: 16, setAside: 8, perGrant: 8, places: 1, sessions: 3, containers: { mode: "unlimited" }, kept: 5, sleepsAt: "07:22" },
  pool: { id: "pool", name: "remote-pool", kind: "cooperative", cpus: null, setAside: null, askedLimit: 2, sleepsAt: null },
};
export const HOST_ORDER = ["atlas1", "atlas2", "pool"];

const AG = { kavya: "Kavya", bram: "Bram", lena: "Lena", elio: "Elio", tomas: "Tomas" };
export const agentName = id => AG[id];

// ---------------------------------------------------------------- grants, busy afternoon (now 15:10)
// state: queued | running | finished | failed | cancelled | timed_out
const g = (id, host, cmd, agent, todo, cpus, state, q, s, e, extra = {}) => ({ id, host, cmd, agent, todo, cpus, state, queuedAt: hm(q), startedAt: s ? hm(s) : null, endedAt: e ? hm(e) : null, ...extra });
const FULL1 = "All 4 places are in use (32 of 32 CPUs)";
export const BUSY = {
  now: hm("15:10"),
  day: "Fri 13 Dec",
  load: 1,
  grants: [
    // running (5): four on atlas-1, the fifth on another host
    g("G-4832", "atlas1", "pnpm lint", "kavya", "PLT-221", 8, "running", "14:43", "14:44", null, { cpuTime: 168 }),
    g("G-4821", "atlas1", "pnpm test --filter api", "kavya", "PLT-214", 8, "running", "14:52", "14:58", null, { cpuTime: 85, lines: ["PASS  src/export/stream.test.ts", "PASS  src/export/config.test.ts", "RUN   src/export/retry.test.ts"] }),
    g("G-4823", "atlas1", "cargo build -p api", "bram", "PLT-219", 8, "running", "14:59", "15:01", null, { cpuTime: 62 }),
    g("G-4826", "atlas1", "tsc -b", "lena", "SUP-79", 8, "running", "15:05", "15:06", null, { cpuTime: 29 }),
    g("G-4818", "atlas2", "python bench.py --lanes q3", "elio", "RSH-31", 8, "running", "14:48", "14:49", null, { cpuTime: 152 }),
    // queued (7)
    g("G-4824", "atlas1", "eslint .", "kavya", "PLT-214", 8, "queued", "14:59", null, null, { why: FULL1, ahead: 0 }),
    g("G-4825", "atlas1", "pnpm test --filter web", "bram", "PLT-219", 8, "queued", "15:04", null, null, { why: FULL1, ahead: 1 }),
    g("G-4827", "atlas1", "cargo build -p web", "lena", "SUP-79", 8, "queued", "15:07", null, null, { why: FULL1, ahead: 2 }),
    g("G-4833", "atlas1", "pnpm build", "kavya", "PLT-221", 8, "queued", "15:08", null, null, { why: FULL1, ahead: 3 }),
    g("G-4834", "atlas1", "vitest run", "bram", "PLT-219", 8, "queued", "15:09", null, null, { why: FULL1, ahead: 4 }),
    g("G-4819", "atlas2", "pytest tests/routes", "elio", "RSH-31", 8, "queued", "15:00", null, null, { why: "The one place is in use (8 of 8 CPUs)", ahead: 0 }),
    g("G-4820", "atlas2", "go test ./...", "tomas", "PLT-226", 8, "queued", "15:05", null, null, { why: "The one place is in use (8 of 8 CPUs)", ahead: 1 }),
    // earlier this hour
    g("G-4801", "atlas1", "pnpm test --filter api", "kavya", "PLT-214", 8, "finished", "14:10", "14:12", "14:31", { cpuTime: 118 }),
    g("G-4804", "atlas1", "tsc -b", "bram", "PLT-219", 8, "finished", "14:19", "14:20", "14:26", { cpuTime: 36 }),
    g("G-4807", "atlas1", "pnpm build", "lena", "SUP-79", 8, "failed", "14:32", "14:33", "14:41", { cpuTime: 52, exit: "Exit 1: type error in billing/export.ts" }),
    g("G-4810", "atlas1", "cargo build -p api", "bram", "PLT-219", 8, "finished", "14:34", "14:35", "14:55", { cpuTime: 121 }),
    g("G-4803", "atlas2", "pytest tests/export", "elio", "RSH-31", 8, "finished", "14:09", "14:10", "14:17", { cpuTime: 44 }),
    g("G-4805", "atlas2", "python bench.py --lanes q2", "elio", "RSH-31", 8, "timed_out", "14:17", "14:18", "14:48", { cpuTime: 171, exit: "Stopped at the 30 minute limit" }),
    g("G-4809", "pool", "cargo build", "tomas", "PLT-226", 2, "cancelled", "14:24", "14:25", "14:30", { exit: "Cancelled by Tomas" }),
    g("G-4812", "pool", "cargo test --workspace", "tomas", "PLT-226", 4, "finished", "14:35", "14:36", "14:58", { cpuTime: null }),
  ],
  // CPUs in use now by agent sessions (against their shared limit) and by containers
  sessionsUse: { atlas1: 10.4, atlas2: 2.4 },
  containersUse: { atlas1: 8.8, atlas2: 3.2 },
  uncovered: 3, // running sessions started before work grants were turned on
  walk: { last: "15:00", next: "15:15", started: 3, needsPerson: 1 },
};

// ---------------------------------------------------------------- grants, quiet morning (now 07:50, next day)
export const QUIET = {
  now: hm("07:50"),
  day: "Sat 14 Dec",
  load: 0.25,
  grants: [
    g("G-4871", "atlas1", "eslint .", "kavya", "PLT-221", 8, "running", "07:41", "07:42", null, { cpuTime: 31, lines: ["Linting 1,284 files", "src/carriers/rates.ts  0 problems"] }),
    g("G-4868", "atlas1", "pnpm test --filter api", "kavya", "PLT-221", 8, "finished", "07:03", "07:03", "07:24", { cpuTime: 112 }),
    g("G-4866", "atlas2", "pytest tests/export", "elio", "RSH-31", 8, "finished", "06:34", "06:34", "07:10", { cpuTime: 151 }),
    g("G-4867", "pool", "cargo test --workspace", "tomas", "PLT-226", 4, "finished", "06:12", "06:13", "06:41", { cpuTime: null }),
    g("G-4862", "pool", "cargo build --release", "tomas", "PLT-226", 4, "failed", "05:20", "05:21", "05:33", { cpuTime: null, exit: "Exit 101: the remote command could not reach the pool" }),
  ],
  sessionsUse: { atlas1: 2.6, atlas2: null },
  containersUse: { atlas1: 1.4, atlas2: null },
  uncovered: 0,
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
// Each point splits the host's CPU four ways, in percent of its CPUs: g grants, s agent sessions, c containers, o everything
// else; v is the total. A gap is { v: null }: the host was asleep, or idle so long that measuring stopped. Never 0.
export const RANGES = { "1h": { label: "1 h", span: 60, step: 1 }, "24h": { label: "24 h", span: 1440, step: 5 }, "7d": { label: "7 d", span: 10080, step: 30 } };
export const PARTS = [
  { id: "g", label: "Grants" },
  { id: "s", label: "Agent sessions" },
  { id: "c", label: "Containers" },
  { id: "o", label: "Everything else" },
];

export function cpuParts(host, scene, range) {
  const h = HOSTS[host];
  if (h.kind !== "enforced") return null;
  const R = RANGES[range], rand = rng(host.length * 977 + R.span);
  const out = [];
  const sleepAt = h.sleepsAt && scene === QUIET ? hm(h.sleepsAt) : null;
  const sUse = scene.sessionsUse[host], cUse = scene.containersUse[host];
  for (let t = scene.now - R.span; t <= scene.now; t += R.step) {
    const tod = ((t % 1440) + 1440) % 1440, day = Math.floor(t / 1440);
    if (sleepAt != null && t >= sleepAt) { out.push({ t, v: null }); continue; }
    let g0 = 0;
    for (const x of scene.grants) if (x.host === host && x.startedAt != null && t >= x.startedAt && t < (x.endedAt ?? scene.now + 1)) g0 += x.cpus * (0.84 + rand() * 0.14);
    let g, s, c, o;
    if (t >= scene.now - 100 || R.span <= 60) {
      g = g0; s = Math.min(h.sessions, (sUse ?? 1) * (0.78 + rand() * 0.4)); c = (cUse ?? 1) * (0.7 + rand() * 0.6); if (h.containers.mode === "limited") c = Math.min(h.containers.cpus, c);
      o = 1 + rand() * 2;
      if (R.span <= 60) { const ramp = Math.min(1, 0.55 + 0.45 * ((t - (scene.now - 60)) / 60)); s *= scene === BUSY ? ramp : 1; c *= scene === BUSY ? ramp : 1; }
    } else {
      const weekend = ((day % 7) + 7) % 7 === 1 || ((day % 7) + 7) % 7 === 2;
      const work = tod >= 480 && tod <= 1140 ? 1 : 0.3;
      const bump = Math.sin(tod / 1440 * Math.PI * 2 - 1.9) * 0.5 + 0.5;
      const tot = ((weekend ? 6 : 14 + work * 40 * bump) + rand() * 14) / 100 * h.cpus;
      g = tot * 0.42; s = Math.min(h.sessions, tot * 0.2); c = tot * 0.2; o = tot * 0.18;
    }
    const pg = g / h.cpus * 100, ps = s / h.cpus * 100, pc = c / h.cpus * 100, po = o / h.cpus * 100;
    out.push({ t, g: pg, s: ps, c: pc, o: po, v: Math.max(2, Math.min(99, pg + ps + pc + po)) });
  }
  return out;
}
export const cpuSeries = (host, scene, range) => { const p = cpuParts(host, scene, range); return p && p.map(q => ({ t: q.t, v: q.v })); };

// "Waiting for CPU": the share of the last minute that work was ready to run and had to wait. Enforced hosts only.
export function pressureSeries(host, scene, range) {
  const s = cpuSeries(host, scene, range);
  if (!s) return null;
  return s.map(p => ({ t: p.t, v: p.v == null ? null : Math.max(0, Math.min(60, (p.v - 70) * 1.1)) }));
}

// grants running and waiting over time, on the same axis: counts per minute. `extra` adds earlier grants (running only).
export function countSeries(scene, hostId, range, extra = []) {
  const R = RANGES[range], out = [];
  const pool = [...scene.grants.filter(x => !hostId || x.host === hostId), ...extra.filter(x => !hostId || x.host === hostId)];
  for (let t = scene.now - R.span; t <= scene.now; t += Math.max(R.step, R.span / 240)) {
    let run = 0, wait = 0;
    for (const x of pool) {
      if (x.startedAt != null && t >= x.startedAt && t < (x.endedAt ?? scene.now + 1)) run++;
      if (x.queuedAt != null && t >= x.queuedAt && t < (x.startedAt ?? scene.now + 1)) wait++;
    }
    out.push({ t, run, wait });
  }
  return out;
}

export function hostReading(host, scene) {
  const h = HOSTS[host];
  const run = scene.grants.filter(x => x.host === host && x.state === "running");
  const held = h.kind === "cooperative" ? run.length : run.reduce((a, x) => a + x.cpus, 0);
  const waiting = scene.grants.filter(x => x.host === host && x.state === "queued");
  const asleep = h.sleepsAt && scene === QUIET;
  if (h.kind === "cooperative") return { host: h, run, held, waiting, cpuNow: null, press: null, level: null, asleep: false, limit: h.askedLimit };
  if (asleep) return { host: h, run: [], held: 0, waiting, cpuNow: null, press: null, level: null, asleep: true, since: h.sleepsAt };
  const s = cpuParts(host, scene, "1h"), p = pressureSeries(host, scene, "1h");
  const last = s[s.length - 1], pr = p[p.length - 1].v;
  const level = pr >= 15 ? "High" : pr >= 5 ? "Some" : "Low";
  const sNow = scene.sessionsUse[host], cNow = scene.containersUse[host];
  return { host: h, run, held, waiting, cpuNow: Math.round(last.v), parts: last, press: Math.round(pr), level, asleep: false, sNow, cNow };
}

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
    const n = host === "pool" ? 9 : host === "atlas1" ? 22 : 11;
    for (let i = 0; i < n; i++) {
      const s = scene.now - 1440 + rand() * (1440 - 75);
      const tod = ((s % 1440) + 1440) % 1440, day = tod >= 480 && tod <= 1140;
      if (!day && rand() < 0.75) continue;
      const d = 4 + rand() * 24, r = rand();
      const cpus = host === "pool" ? [2, 4, 4][Math.floor(rand() * 3)] : 8;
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
