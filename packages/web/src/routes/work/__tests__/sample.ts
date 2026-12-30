/**
 * Sample replies in the shapes of `specs/021-work-grants/contracts/`, with invented machines, agents and Todos.
 * A busy afternoon on two machines that hold their limits and one that is only asked. Everything is placed
 * relative to `now`, so the same data serves a test and a screenshot.
 */
import type { CheckItem, CountPoint, Grant, HistoryRange, HostCheck, LoadPoint, WorkGrants, WorkHistory, WorkHost } from "@/lib/api-work-grants"

const MINUTE = 60_000
const SPAN: Record<HistoryRange, { ms: number; step: number }> = {
  "1h": { ms: 60 * MINUTE, step: MINUTE },
  "24h": { ms: 24 * 60 * MINUTE, step: 10 * MINUTE },
  "7d": { ms: 7 * 24 * 60 * MINUTE, step: 60 * MINUTE },
}

type Seed = [id: string, host: string, command: string, employee: string | null, todo: string | null, state: Grant["state"], asked: number, started: number | null, ended: number | null, extra?: Partial<Grant>]

/** Times are minutes before now. */
const SEEDS: Seed[] = [
  ["4832aa01", "atlas-1", "pnpm lint", "kavya", "PLT-221", "running", 27, 26, null],
  ["4821aa02", "atlas-1", "pnpm test --filter api", "kavya", "PLT-214", "running", 18, 12, null],
  ["4823aa03", "atlas-1", "cargo build -p api", "bram", "PLT-219", "running", 11, 9, null],
  ["4826aa04", "atlas-1", "tsc -b", "lena", "SUP-79", "running", 5, 4, null],
  ["4818aa05", "atlas-2", "python bench.py --lanes q3", "elio", "RSH-31", "running", 22, 21, null],
  ["4824aa06", "atlas-1", "eslint .", "kavya", "PLT-214", "queued", 11, null, null, { place: 1 }],
  ["4825aa07", "atlas-1", "pnpm test --filter web", "bram", "PLT-219", "queued", 6, null, null, { place: 2 }],
  ["4827aa08", "atlas-1", "cargo build -p web", "lena", "SUP-79", "queued", 3, null, null, { place: 3, mine: false, session: "other-7", sessionTitle: null }],
  ["4833aa09", "atlas-1", "pnpm build", null, null, "queued", 2, null, null, { place: 4, mine: false, session: null, sessionTitle: null }],
  ["4819aa10", "atlas-2", "pytest tests/routes", "elio", "RSH-31", "queued", 10, null, null, { place: 1 }],
  ["4801aa11", "atlas-1", "pnpm test --filter api", "kavya", "PLT-214", "finished", 60, 58, 39, { exitCode: 0, cpuMs: 118 * MINUTE }],
  ["4807aa12", "atlas-1", "pnpm build", "lena", "SUP-79", "failed", 38, 37, 29, { exitCode: 1, cpuMs: 52 * MINUTE }],
  ["4810aa13", "atlas-1", "cargo build -p api", "bram", "PLT-219", "finished", 36, 35, 15, { exitCode: 0, cpuMs: 121 * MINUTE }],
  ["4805aa14", "atlas-2", "python bench.py --lanes q2", "elio", "RSH-31", "timed-out", 53, 52, 22, { exitCode: 124, cpuMs: 171 * MINUTE, reason: "Stopped at the 30 minute limit" }],
  ["4809aa15", "remote-pool", "cargo build", "tomas", "PLT-226", "cancelled", 46, 45, 40, { reason: "Cancelled by the operator" }],
  ["4812aa16", "remote-pool", "cargo test --workspace", "tomas", "PLT-226", "finished", 35, 34, 12, { exitCode: 0 }],
  // earlier in the day and the week
  ["3701aa17", "atlas-1", "cargo test --workspace", "bram", "PLT-190", "finished", 9 * 60, 9 * 60 - 1, 8 * 60 - 6, { exitCode: 0, cpuMs: 420 * MINUTE, cpus: 8 }],
  ["3702aa18", "atlas-2", "pytest tests", "elio", "RSH-28", "finished", 15 * 60, 15 * 60 - 1, 14 * 60 - 30, { exitCode: 0, cpuMs: 600 * MINUTE }],
  ["2601aa19", "atlas-1", "docker build .", "lena", "SUP-61", "finished", 3 * 24 * 60, 3 * 24 * 60 - 2, 3 * 24 * 60 - 55, { exitCode: 0, cpuMs: 380 * MINUTE }],
]

export function sampleGrants(now: number): Grant[] {
  return SEEDS.map(([id, host, command, employee, todo, state, asked, started, ended, extra]) => ({
    id,
    host,
    mine: true,
    command,
    cwd: "/srv/projects/storefront",
    session: employee ? `session-${id.slice(0, 4)}` : null,
    sessionTitle: employee ? `${todo}: ${command}` : null,
    employee,
    todo,
    cpusAsked: host === "remote-pool" ? 4 : 8,
    cpus: host === "remote-pool" ? 4 : 8,
    backend: host === "remote-pool" ? "command" : "enforced",
    state,
    askedAt: now - asked * MINUTE,
    startedAt: started === null ? null : now - started * MINUTE,
    endedAt: ended === null ? null : now - ended * MINUTE,
    exitCode: null,
    cpuMs: null,
    reason: null,
    place: null,
    ...extra,
  }))
}

const HOST_BASE = { configured: {}, gateways: 1, uncovered: 0, running: [], waiting: [] }

export function sampleHosts(now: number): WorkHost[] {
  const grants = sampleGrants(now)
  const of = (host: string, state: Grant["state"]) => grants.filter((grant) => grant.host === host && grant.state === state)
  const at = now - 20_000
  return [
    {
      ...HOST_BASE,
      host: "atlas-1",
      label: "atlas-1",
      backend: "enforced",
      state: "ready",
      reason: null,
      cpus: 64,
      effective: { backend: "enforced", grantCpus: 32, grantSize: 8, sessionCpus: 4, sessionsCpus: 12, containerCpus: 12, waitMinutes: 25, runMinutes: 60, atOnce: null, command: null },
      containersLimited: true,
      uncovered: 3,
      sampledAt: at,
      now: { at, grants: 30.1, sessions: 10.4, containers: 8.8, other: 1.6, waiting: 1.2 },
      running: of("atlas-1", "running"),
      waiting: of("atlas-1", "queued"),
    },
    {
      ...HOST_BASE,
      host: "atlas-2",
      label: "atlas-2",
      backend: "enforced",
      state: "ready",
      reason: null,
      cpus: 16,
      effective: { backend: "enforced", grantCpus: 8, grantSize: 8, sessionCpus: 2, sessionsCpus: 3, containerCpus: 3, waitMinutes: 25, runMinutes: 30, atOnce: null, command: null },
      configured: { grantSize: 8, sessionCpus: 2, runMinutes: 30 },
      containersLimited: false,
      sampledAt: at,
      now: { at, grants: 7.6, sessions: 2.4, containers: 3.2, other: 1.8, waiting: 26 },
      running: of("atlas-2", "running"),
      waiting: of("atlas-2", "queued"),
    },
    {
      ...HOST_BASE,
      host: "remote-pool",
      label: "remote-pool",
      backend: "command",
      state: "ready",
      reason: null,
      cpus: null,
      effective: { backend: "command", atOnce: 2, waitMinutes: 25, runMinutes: 60, command: ["remote-run", "--pool", "build"] },
      configured: { atOnce: 2, command: ["remote-run", "--pool", "build"] },
      containersLimited: null,
      sampledAt: at,
      now: null,
    },
  ]
}

export function sampleWorkGrants(now: number): WorkGrants {
  return {
    enabled: true,
    wrap: true,
    heavy: {
      defaults: [{ match: "pnpm test" }, { match: "pnpm build" }, { match: "cargo build" }, { match: "cargo test" }, { match: "pytest" }, { match: "docker build" }],
      add: [],
      remove: [],
    },
    wrapsOn: ["claude", "opencode"],
    hosts: sampleHosts(now),
  }
}

/** The same wobble every time, so a picture taken twice is the same picture. */
const wobble = (seed: number) => (Math.sin(seed * 12.9898) * 43758.5453) % 1

/** atlas-1 climbs through the afternoon; atlas-2 stays full; nothing is read for two stretches of the week. */
function loadOf(host: string, at: number, now: number, grants: Grant[]): LoadPoint | null {
  const ago = (now - at) / MINUTE
  // atlas-2 slept until seven hours ago; atlas-1 was idle long enough, a while back, that measuring stopped.
  if (host === "atlas-2" && ago > 7 * 60 && ago < 13 * 60) return null
  if (host === "atlas-1" && ago > 36 && ago < 44) return null
  const cpus = host === "atlas-1" ? 64 : 16
  const held = grants
    .filter((grant) => grant.host === host && grant.startedAt !== null && at >= grant.startedAt && at < (grant.endedAt ?? now + 1))
    .reduce((sum, grant) => sum + (grant.cpus ?? 0), 0)
  const noise = Math.abs(wobble(at / MINUTE + cpus))
  return {
    at,
    grants: Math.min(cpus / 2, held * (0.86 + 0.12 * noise)),
    sessions: cpus * (0.08 + 0.08 * noise),
    containers: cpus * (0.06 + 0.07 * Math.abs(wobble(at / MINUTE + 7))),
    other: cpus * (0.02 + 0.02 * noise),
  }
}

export function sampleHistory(range: HistoryRange, now: number): WorkHistory {
  const { ms, step } = SPAN[range]
  const from = now - ms
  const grants = sampleGrants(now)
  const hosts = ["atlas-1", "atlas-2", "remote-pool"].map((host) => {
    const mine = grants.filter((grant) => grant.host === host && (grant.endedAt ?? now) >= from)
    const load: LoadPoint[] = []
    const counts: CountPoint[] = []
    for (let at = from + step; at <= now; at += step) {
      const point = host === "remote-pool" ? null : loadOf(host, at, now, grants)
      if (point) load.push(point)
      if (!point && host !== "remote-pool") continue
      counts.push({
        at,
        running: mine.filter((grant) => grant.startedAt !== null && at >= grant.startedAt && at < (grant.endedAt ?? now + 1)).length,
        waiting: mine.filter((grant) => at >= grant.askedAt && at < (grant.startedAt ?? now + 1)).length,
      })
    }
    return { host, load, counts, grants: mine }
  })
  return { from, to: now, stepMs: step, hosts }
}

const item = (id: string, detail: string, ok = true, fix: CheckItem["fix"] = null): CheckItem => ({ id, ok, detail, fix })

export function sampleCheck(host: string): HostCheck {
  return {
    ok: true,
    backend: "enforced",
    cpus: host === "atlas-1" ? 64 : 16,
    items: [
      item("linux-systemd", "systemd 255 with a user manager"),
      item("limits-hold", "A test unit kept to its limit"),
      item("lingering", "Lingering is on"),
      item("containers-limited", "Containers have no CPU limit", false, {
        admin: true,
        commands: ["sudo <create the containers group>", "sudo <make it Docker's default parent>", "sudo systemctl restart docker"],
        note: "Undo it by removing the two settings and restarting Docker again.",
      }),
    ],
  }
}
