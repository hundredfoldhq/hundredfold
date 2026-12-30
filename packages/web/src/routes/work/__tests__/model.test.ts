import { describe, expect, it } from "vitest"
import { averageLoad, coverage, duration, heaviest, packBars, splitText, ticks, waitReason } from "../model"
import { sampleGrants, sampleHistory, sampleHosts } from "./sample"

const NOW = new Date(2027, 4, 14, 15, 10).getTime()
const MINUTE = 60_000
const at = (minute: number) => ({ at: minute * MINUTE })

describe("coverage", () => {
  const span = { from: 0, to: 20 * MINUTE }

  it("splits the line where a sample is missing and reports the stretch as a gap", () => {
    const { runs, gaps } = coverage([1, 2, 3, 7, 8, 19, 20].map(at), span, MINUTE)
    expect(runs.map((run) => run.length)).toEqual([3, 2, 2])
    expect(gaps).toEqual([{ from: 3 * MINUTE, to: 6 * MINUTE }, { from: 8 * MINUTE, to: 18 * MINUTE }])
  })

  it("marks a host that stopped answering up to now, and one never read for the whole span", () => {
    expect(coverage([1, 2].map(at), span, MINUTE).gaps).toEqual([{ from: 2 * MINUTE, to: 20 * MINUTE }])
    expect(coverage([], span, MINUTE)).toEqual({ runs: [], gaps: [span] })
  })

  it("forgives a sample that is a little late", () => {
    expect(coverage([1, 2.6, 4].map(at), { from: 0, to: 6 * MINUTE }, MINUTE).gaps).toEqual([])
  })
})

describe("the figures", () => {
  it("averages only what was measured", () => {
    expect(averageLoad([])).toBeNull()
    expect(averageLoad([{ at: 1, grants: 8, sessions: 2, containers: null, other: 0 }, { at: 2, grants: 0, sessions: 2, containers: 4, other: 0 }])).toBe(8)
  })

  it("stacks overlapping grants in their own lanes and reuses a freed one", () => {
    const grants = sampleGrants(NOW).filter((grant) => grant.host === "atlas-1")
    const { bars, lanes } = packBars(grants, { from: NOW - 60 * MINUTE, to: NOW })
    expect(lanes).toBeLessThan(bars.length)
    for (const bar of bars) {
      for (const other of bars) {
        if (other === bar || other.lane !== bar.lane) continue
        const [first, second] = [bar, other].map((entry) => ({ from: (entry.wait ?? entry.run)!.from, to: (entry.run ?? entry.wait)!.to })).sort((a, b) => a.from - b.from)
        expect(second!.from).toBeGreaterThanOrEqual(first!.to)
      }
    }
    expect(bars.find((bar) => bar.grant.state === "queued")!.run).toBeNull()
  })

  it("ranks what held the most CPU time inside the range, and leaves out work that never ran", () => {
    const grants = sampleGrants(NOW).filter((grant) => grant.host === "atlas-1")
    const rows = heaviest(grants, { from: NOW - 24 * 60 * MINUTE, to: NOW }, 3)
    expect(rows[0]!.grant.command).toBe("cargo test --workspace")
    expect(rows).toHaveLength(3)
    expect(rows.every((row) => row.grant.startedAt !== null)).toBe(true)
  })

  it("says durations in the largest two units", () => {
    expect([20_000, 12 * MINUTE, 65 * MINUTE, 26 * 60 * MINUTE].map(duration)).toEqual(["under a minute", "12m", "1h 05m", "1d 2h"])
  })

  it("puts axis labels on round times", () => {
    const hour = ticks("1h", { from: NOW - 60 * MINUTE, to: NOW })
    expect(hour.map((tick) => new Date(tick.at).getMinutes() % 10)).toEqual(hour.map(() => 0))
    const day = ticks("24h", { from: NOW - 24 * 60 * MINUTE, to: NOW })
    expect(day.length).toBeGreaterThanOrEqual(7)
    expect(day.every((tick) => new Date(tick.at).getHours() % 3 === 0)).toBe(true)
  })

  it("says why the first in line waits", () => {
    const [atlas, , pool] = sampleHosts(NOW)
    expect(waitReason(atlas!, atlas!.waiting[0]!)).toBe("32 of 32 grant CPUs are held")
    expect(waitReason({ ...atlas!, running: [] }, atlas!.waiting[0]!)).toBe("Waiting for its turn")
    expect(waitReason({ ...pool!, running: sampleGrants(NOW).slice(0, 2) }, atlas!.waiting[0]!)).toBe("All 2 places are in use")
    expect(waitReason({ ...atlas!, state: "not-working", reason: "Lingering is off" }, atlas!.waiting[0]!)).toBe("Lingering is off")
  })

  it("says what a host's CPUs are set aside for, and when containers are not limited", () => {
    const [atlas, small, pool] = sampleHosts(NOW)
    expect(splitText(atlas!)).toBe("64 CPUs: 32 for grants (8 each), 12 for agent sessions, 12 for containers")
    expect(splitText(small!)).toContain("containers not limited")
    expect(splitText(pool!)).toContain("not enforced")
  })

  it("draws the sample history with gaps where nothing was read", () => {
    const history = sampleHistory("1h", NOW)
    const load = history.hosts[0]!.load
    expect(coverage(load, { from: history.from, to: history.to }, history.stepMs).gaps).toHaveLength(1)
  })
})
