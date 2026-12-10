import { describe, expect, it } from "vitest"
import { ALERT_MS, ALERT_PATTERNS, CUE_PATTERNS, CUE_PEAK, DEFAULT_CUE_SETTINGS, parseCueSettings, renderAlert, renderCueLoop, renderStartCue, START_CUE, START_CUE_MS, VoiceCuePlayer, wantedCue, type CueInputs, type VoiceAlert, type VoiceCue } from "../cues"
import { FakeAudioContext } from "./fakes"

const base: CueInputs = { settings: DEFAULT_CUE_SETTINGS, running: true, turn: "idle", hearing: false, speechAudible: false, toolBackgrounded: false }
const wanted = (over: Partial<CueInputs>) => wantedCue({ ...base, ...over })

describe("which cue is wanted", () => {
  it.each([
    ["idle", null], ["speaking", null], ["thinking", "thinking"], ["working", "tool"],
  ] as const)("a %s turn wants %s", (turn, cue) => {
    expect(wanted({ turn })).toBe(cue)
  })

  it("wants nothing when cues are off, silent, or voice mode is not running", () => {
    expect(wanted({ turn: "thinking", settings: { enabled: false, volume: 0.3 } })).toBeNull()
    expect(wanted({ turn: "thinking", settings: { enabled: true, volume: 0 } })).toBeNull()
    expect(wanted({ turn: "thinking", running: false })).toBeNull()
  })

  it("wants nothing while the user is heard or speech is audible", () => {
    expect(wanted({ turn: "working", hearing: true })).toBeNull()
    expect(wanted({ turn: "thinking", speechAudible: true })).toBeNull()
  })

  it("a backgrounded tool is no longer a tool cue", () => {
    expect(wanted({ turn: "working", toolBackgrounded: true })).toBe("thinking")
  })
})

describe("cue settings", () => {
  it("defaults on at a low volume", () => {
    expect(DEFAULT_CUE_SETTINGS).toEqual({ enabled: true, volume: 0.3 })
  })

  it.each([
    [undefined, { enabled: true, volume: 0.3 }],
    [null, { enabled: true, volume: 0.3 }],
    ["loud", { enabled: true, volume: 0.3 }],
    [[], { enabled: true, volume: 0.3 }],
    [{}, { enabled: true, volume: 0.3 }],
    [{ enabled: "no", volume: "high" }, { enabled: true, volume: 0.3 }],
    [{ enabled: false }, { enabled: false, volume: 0.3 }],
    [{ volume: 5 }, { enabled: true, volume: 1 }],
    [{ volume: -1 }, { enabled: true, volume: 0 }],
    [{ volume: Number.NaN }, { enabled: true, volume: 0.3 }],
    [{ enabled: true, volume: 0.55, extra: 1 }, { enabled: true, volume: 0.55 }],
  ])("reads %j as %j", (raw, expected) => {
    expect(parseCueSettings(raw)).toEqual(expected)
  })
})

describe("the two sounds", () => {
  const rms = (a: Float32Array) => Math.sqrt(a.reduce((sum, v) => sum + v * v, 0) / a.length)

  it.each<VoiceCue>(["thinking", "tool"])("%s is a loop of the declared length with a peak of at most 1", (cue) => {
    const loop = renderCueLoop(cue, 24_000)
    expect(loop.length).toBe(Math.round((CUE_PATTERNS[cue].loopMs * 24_000) / 1000))
    const peak = loop.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(peak).toBeGreaterThan(0.5)
    expect(peak).toBeLessThanOrEqual(1)
  })

  it.each<VoiceCue>(["thinking", "tool"])("%s is silent until its first note and mostly silent after", (cue) => {
    const loop = renderCueLoop(cue, 24_000)
    const first = Math.round((CUE_PATTERNS[cue].blips[0].atMs * 24_000) / 1000)
    expect(loop.subarray(0, first).every((v) => v === 0)).toBe(true)
    const active = loop.reduce((n, v) => n + (v !== 0 ? 1 : 0), 0)
    expect(active / loop.length).toBeLessThan(0.15)
  })

  it.each<VoiceCue>(["thinking", "tool"])("%s notes fade in and out from zero, so nothing clicks", (cue) => {
    const loop = renderCueLoop(cue, 24_000)
    expect(loop[0]).toBe(0)
    expect(loop[loop.length - 1]).toBe(0)
    let first = 0
    while (loop[first] === 0) first++
    let last = loop.length - 1
    while (loop[last] === 0) last--
    // The envelope is zero at both ends of a tick, so the first and last audible samples are tiny.
    expect(Math.abs(loop[first])).toBeLessThan(0.01)
    expect(Math.abs(loop[last])).toBeLessThan(0.01)
  })

  it("no note is long enough to be speech, and the notes of a pair are clearly apart", () => {
    for (const cue of ["thinking", "tool"] as const) {
      const { blips } = CUE_PATTERNS[cue]
      for (const blip of blips) expect(blip.durMs).toBeLessThanOrEqual(150)
      for (let i = 1; i < blips.length; i++) expect(blips[i].atMs - (blips[i - 1].atMs + blips[i - 1].durMs)).toBeGreaterThanOrEqual(60)
    }
  })

  it.each<VoiceCue>(["thinking", "tool"])("%s is made of plain sines: each note crosses zero as often as its pitch says, with no overtones", (cue) => {
    const loop = renderCueLoop(cue, 24_000)
    for (const blip of CUE_PATTERNS[cue].blips) {
      const start = Math.round((blip.atMs * 24_000) / 1000)
      const length = Math.round((blip.durMs * 24_000) / 1000)
      let crossings = 0
      for (let i = start + 1; i < start + length; i++) if ((loop[i - 1] < 0) !== (loop[i] < 0)) crossings++
      expect(Math.abs(crossings - 2 * blip.hz * (blip.durMs / 1000))).toBeLessThanOrEqual(2)
    }
  })

  it("every note is warm: a pitch between 300 and 500 Hz, never the thin top of a speaker", () => {
    for (const cue of ["thinking", "tool"] as const) {
      for (const blip of CUE_PATTERNS[cue].blips) {
        expect(blip.hz).toBeGreaterThanOrEqual(300)
        expect(blip.hz).toBeLessThanOrEqual(500)
      }
    }
  })

  it("the loudest allowed cue, played straight into the microphone, stays under the default onset threshold's hold", () => {
    // Worst case with no echo cancelling at all: the speaker level arrives at the microphone unchanged, at volume 1.
    const loop = renderCueLoop("thinking", 16_000)
    const frame = 320
    let held = 0, longest = 0
    for (let i = 0; i + frame <= loop.length; i += frame) {
      const level = CUE_PEAK * rms(loop.subarray(i, i + frame))
      held = level >= 0.02 ? held + 20 : 0
      longest = Math.max(longest, held)
    }
    expect(longest).toBeLessThan(250)
  })

  it("renders the same samples as the native synthesiser (voice-core/src/cues.rs holds the same table)", () => {
    const table: Record<VoiceCue, Array<[number, number]>> = {
      thinking: [[7313, -0.02531], [7900, 0.320016], [8500, 0.957177], [9400, -0.199022], [10300, -0.022183]],
      tool: [[7313, -0.038685], [8100, 0.518108], [9000, 0.382102], [9700, 0.011182], [12150, -0.085925], [12800, -0.865985], [13700, 0.444789], [14500, -0.012206]],
    }
    for (const cue of ["thinking", "tool"] as const) {
      const loop = renderCueLoop(cue, 24_000)
      for (const [index, expected] of table[cue]) expect(Math.abs(loop[index] - expected)).toBeLessThan(1e-5)
    }
  })

  it("the two cues differ in pitch and rhythm: a rising pair against a single note", () => {
    const [low, high] = CUE_PATTERNS.tool.blips
    expect(CUE_PATTERNS.thinking.blips).toHaveLength(1)
    expect(high.hz).toBeGreaterThan(low.hz)
    expect([low.hz, high.hz]).not.toContain(CUE_PATTERNS.thinking.blips[0].hz)
    expect(CUE_PATTERNS.tool.loopMs).not.toBe(CUE_PATTERNS.thinking.loopMs)
  })
})

describe("the cue player", () => {
  it("loops a cue at the scaled volume, and the same cue again changes nothing but the volume", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.set("thinking", 0.5)
    expect(ctx.sources).toHaveLength(1)
    expect(ctx.sources[0]).toMatchObject({ loop: true, startedAt: 0 })
    expect(ctx.gains[0].gain.value).toBeCloseTo(CUE_PEAK * 0.5)
    player.set("thinking", 0.25)
    expect(ctx.sources).toHaveLength(1)
    expect(ctx.gains[0].gain.value).toBeCloseTo(CUE_PEAK * 0.25)
  })

  it("switching fades the old cue out and starts the new one", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.set("thinking", 0.3)
    ctx.currentTime = 2
    player.set("tool", 0.3)
    expect(ctx.sources).toHaveLength(2)
    expect(ctx.sources[0].stoppedAt).toBeGreaterThan(2)
    expect(ctx.sources[0].stoppedAt).toBeLessThan(2.1)
    expect(ctx.gains[0].calls.at(-1)).toMatch(/^ramp 0 @2\.0/)
    expect(ctx.sources[1]).toMatchObject({ loop: true, startedAt: 2 })
  })

  it("null stops it, and stopping when nothing plays does nothing", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.set(null, 0.3)
    expect(ctx.sources).toHaveLength(0)
    player.set("tool", 0.3)
    player.set(null, 0.3)
    expect(ctx.sources[0].stoppedAt).toBeGreaterThan(0)
    ctx.sources[0].finish()
    expect(ctx.sources[0].disconnected).toBe(true)
    expect(ctx.gains[0].disconnected).toBe(true)
    player.dispose()
  })

  it("renders each cue once", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.set("thinking", 0.3)
    player.set(null, 0.3)
    player.set("thinking", 0.3)
    expect(ctx.sources[0].buffer).toBe(ctx.sources[1].buffer)
  })
})

describe("the start cue: three quick high beeps", () => {
  const runs = (a: Float32Array) => {
    const out: Array<[number, number]> = []
    let from = -1
    for (let i = 0; i <= a.length; i++) {
      const on = i < a.length && a[i] !== 0
      if (on && from < 0) from = i
      if (!on && from >= 0) { out.push([from, i]); from = -1 }
    }
    return out
  }

  it("is exactly three beeps, each short, with a clear gap between", () => {
    const cue = renderStartCue(24_000)
    expect(START_CUE.blips).toHaveLength(3)
    const notes = runs(cue)
    expect(notes).toHaveLength(3)
    for (const [from, to] of notes) expect(((to - from) * 1000) / 24_000).toBeLessThanOrEqual(61)
    for (let i = 1; i < notes.length; i++) expect(((notes[i][0] - notes[i - 1][1]) * 1000) / 24_000).toBeGreaterThanOrEqual(50)
  })

  it("is high-pitched: above both loop cues, and each note oscillates at about 1760 Hz", () => {
    const cue = renderStartCue(24_000)
    const highest = Math.max(...Object.values(CUE_PATTERNS).flatMap((p) => p.blips.map((b) => b.hz)))
    for (const blip of START_CUE.blips) expect(blip.hz).toBeGreaterThan(highest * 3)
    const [from, to] = runs(cue)[0]
    let crossings = 0
    for (let i = from + 1; i < to; i++) if (cue[i - 1] < 0 !== cue[i] < 0) crossings++
    const hz = (crossings / 2) / ((to - from) / 24_000)
    expect(hz).toBeGreaterThan(1500)
    expect(hz).toBeLessThan(2000)
  })

  it("is over in a third of a second, and each beep fades in and out so nothing clicks", () => {
    const cue = renderStartCue(24_000)
    expect(cue.length).toBe(Math.round((START_CUE_MS * 24_000) / 1000))
    expect(cue[0]).toBe(0)
    expect(Math.abs(cue[cue.length - 1])).toBeLessThan(1e-5)
    const peak = cue.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(peak).toBeGreaterThan(0.5)
    expect(peak).toBeLessThanOrEqual(1)
    for (const [from, to] of runs(cue)) expect(Math.abs(cue[from]) + Math.abs(cue[to - 1])).toBeLessThan(0.05)
  })

  it("renders the same samples as the native synthesiser (cues.rs holds the same table)", () => {
    const table: Array<[number, number]> = [
      [1100, 0.236211], [1250, 0.752128], [1500, -0.571293], [2300, 0.023956], [4000, -0.300306],
      [4300, -0.99263], [4600, -0.75655], [7000, -0.150611], [7400, -0.637569], [7900, -0.032303],
    ]
    const cue = renderStartCue(24_000)
    expect(cue.length).toBe(8160)
    for (const [index, expected] of table) expect(Math.abs(cue[index] - expected)).toBeLessThan(1e-5)
  })

  it("is played once, not looped, at the scaled volume, beside a running loop", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.set("thinking", 0.3)
    expect(player.playStart(0.5)).toBe(START_CUE_MS)
    expect(ctx.sources).toHaveLength(2)
    expect(ctx.sources[1]).toMatchObject({ loop: false, startedAt: 0 })
    expect(ctx.gains[1].gain.value).toBeCloseTo(CUE_PEAK * 0.5)
    expect(ctx.sources[0].stoppedAt).toBeNull()
    ctx.sources[1].finish()
    expect(ctx.sources[1].disconnected).toBe(true)
    expect(ctx.gains[1].disconnected).toBe(true)
  })

  it("is cut off when the player is disposed", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.playStart(0.3)
    player.dispose()
    expect(ctx.sources[0].stoppedAt).not.toBeNull()
  })
})

describe("the connection alerts", () => {
  const RATE = 24_000
  const zeroCrossings = (a: Float32Array, from: number, to: number) => {
    let crossings = 0
    for (let j = from + 1; j < to; j++) if (a[j] !== 0 && a[j - 1] !== 0 && Math.sign(a[j]) !== Math.sign(a[j - 1])) crossings++
    return crossings
  }
  /** Where each sounding run of samples starts and ends, in ms, and its pitch. */
  const notes = (a: Float32Array) => {
    const out: Array<{ at: number; ms: number; hz: number }> = []
    let from = -1
    for (let i = 0; i <= a.length; i++) {
      const on = i < a.length && a[i] !== 0
      if (on && from < 0) from = i
      if (!on && from >= 0) {
        out.push({ at: Math.round((from * 1000) / RATE), ms: Math.round(((i - from) * 1000) / RATE), hz: zeroCrossings(a, from, i) / 2 / ((i - from) / RATE) })
        from = -1
      }
    }
    return out
  }
  const near = (hz: number, want: number) => Math.abs(hz - want) / want < 0.04

  it("lost: two falling notes, 988 Hz at 30 ms for 140 ms then 659 Hz at 210 ms for 180 ms, 390 ms in all", () => {
    const cue = renderAlert("lost", RATE)
    expect(cue.length).toBe(Math.round(0.39 * RATE))
    const [first, second, ...more] = notes(cue)
    expect(more).toHaveLength(0)
    expect([first.at, first.ms, second.at, second.ms]).toEqual([30, 140, 210, 180])
    expect(near(first.hz, 988)).toBe(true)
    expect(near(second.hz, 659)).toBe(true)
  })

  it("reconnected: three rising notes, 659 Hz at 30 ms and 880 Hz at 140 ms (80 ms each), 1319 Hz at 250 ms for 110 ms, 360 ms in all", () => {
    const cue = renderAlert("reconnected", RATE)
    expect(cue.length).toBe(Math.round(0.36 * RATE))
    const found = notes(cue)
    expect(found.map((n) => [n.at, n.ms])).toEqual([[30, 80], [140, 80], [250, 110]])
    expect([659, 880, 1319].map((hz, i) => near(found[i].hz, hz))).toEqual([true, true, true])
  })

  it("gave_up: two low, long falling notes, 440 Hz at 30 ms for 200 ms then 330 Hz at 290 ms for 320 ms, 610 ms in all", () => {
    const cue = renderAlert("gave_up", RATE)
    expect(cue.length).toBe(Math.round(0.61 * RATE))
    const found = notes(cue)
    expect(found.map((n) => [n.at, n.ms])).toEqual([[30, 200], [290, 320]])
    expect([440, 330].map((hz, i) => near(found[i].hz, hz))).toEqual([true, true])
  })

  it("ALERT_MS is where each pattern's last note ends", () => {
    for (const alert of ["lost", "reconnected", "gave_up"] as const) {
      const last = ALERT_PATTERNS[alert].blips.at(-1)!
      expect(last.atMs + last.durMs).toBe(ALERT_MS[alert])
      expect(ALERT_PATTERNS[alert].loopMs).toBe(ALERT_MS[alert])
    }
  })

  it("none of them is the start cue's three equal 1760 Hz beeps", () => {
    for (const alert of ["lost", "reconnected", "gave_up"] as const) {
      expect(ALERT_PATTERNS[alert].blips.some((b) => b.hz === 1760)).toBe(false)
      expect(renderAlert(alert, RATE)).not.toEqual(renderStartCue(RATE))
    }
  })

  it("peaks at most 1 and starts and ends each note at zero (no click)", () => {
    for (const alert of ["lost", "reconnected", "gave_up"] as const) {
      const cue = renderAlert(alert, RATE)
      expect(Math.max(...cue.map(Math.abs))).toBeLessThanOrEqual(1)
      const first = ALERT_PATTERNS[alert].blips[0]
      expect(cue[Math.round((first.atMs * RATE) / 1000)]).toBe(0)
    }
  })

  it("renders the table of samples the native synthesiser must match (cues.rs holds the same recipes)", () => {
    const tables: Record<VoiceAlert, [number, Array<[number, number]>]> = {
      lost: [9360, [[800, 0.014892], [1500, 0.560287], [3500, 0.049737], [4200, 0], [5000, 0], [8000, 0.415471]]],
      reconnected: [8640, [[800, 0.04424], [1500, 0.467823], [2000, 0.368503], [3800, 0.645524], [4500, -0.594304], [6200, -0.007812]]],
      gave_up: [14640, [[800, 0.001579], [1500, 0.537597], [3000, -0.811778], [7500, 0.058803], [9000, 0.299114], [12000, 0.462191]]],
    }
    for (const alert of Object.keys(tables) as VoiceAlert[]) {
      const cue = renderAlert(alert, RATE)
      expect(cue.length).toBe(tables[alert][0])
      for (const [index, expected] of tables[alert][1]) expect(Math.abs(cue[index] - expected)).toBeLessThan(1e-5)
    }
  })

  it("is played once, not looped, beside a running loop, and returns how long it sounds", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.set("thinking", 0.3)
    expect(player.playAlert("lost", 0.5)).toBe(ALERT_MS.lost)
    expect(ctx.sources).toHaveLength(2)
    expect(ctx.sources[1]).toMatchObject({ loop: false, startedAt: 0 })
    expect(ctx.gains[1].gain.value).toBeCloseTo(CUE_PEAK * 0.5)
    expect(ctx.sources[0].stoppedAt).toBeNull()
    ctx.sources[1].finish()
    expect(ctx.sources[1].disconnected).toBe(true)
    expect(ctx.gains[1].disconnected).toBe(true)
  })

  it.each([["lost", 390], ["reconnected", 360], ["gave_up", 610]] as const)("%s reports %i ms", (alert, ms) => {
    expect(new VoiceCuePlayer(new FakeAudioContext()).playAlert(alert, 0.3)).toBe(ms)
  })

  it("plays at no less than the default volume: a quieter or silent setting is lifted to it", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.playAlert("lost", 0)
    player.playAlert("reconnected", 0.1)
    player.playAlert("gave_up", 0.8)
    expect(ctx.gains.map((g) => g.gain.value)).toEqual([CUE_PEAK * DEFAULT_CUE_SETTINGS.volume, CUE_PEAK * DEFAULT_CUE_SETTINGS.volume, CUE_PEAK * 0.8])
  })

  it("is cut off when the player is disposed", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.playAlert("gave_up", 0.3)
    player.dispose()
    expect(ctx.sources[0].stoppedAt).not.toBeNull()
  })

  it("an alert asked for while another sounds starts when that one ends, whole and in order, and reports the wait", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    expect(player.playAlert("lost", 0.3)).toBe(390)
    ctx.currentTime = 0.25 // the first retry is 250 ms after the loss
    expect(player.playAlert("reconnected", 0.3)).toBe(390 - 250 + 360)
    expect(ctx.sources.map((s) => s.startedAt)).toEqual([0, 0.39])
    expect(ctx.sources.every((s) => s.stoppedAt === null)).toBe(true)
  })

  it("a third alert queues behind both", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.playAlert("lost", 0.3)
    player.playAlert("reconnected", 0.3)
    ctx.currentTime = 0.1
    expect(player.playAlert("gave_up", 0.3)).toBe(Math.round((0.39 + 0.36 + 0.61 - 0.1) * 1000))
    expect(ctx.sources.map((s) => s.startedAt)).toEqual([0, 0.39, 0.75])
  })

  it("an alert asked for after the earlier one finished starts at once", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.playAlert("lost", 0.3)
    ctx.currentTime = 5
    expect(player.playAlert("reconnected", 0.3)).toBe(360)
    expect(ctx.sources[1].startedAt).toBe(5)
  })

  it("a queued alert is cut with the player when it is disposed", () => {
    const ctx = new FakeAudioContext()
    const player = new VoiceCuePlayer(ctx)
    player.playAlert("lost", 0.3)
    player.playAlert("reconnected", 0.3)
    player.dispose()
    expect(ctx.sources.map((s) => s.stoppedAt !== null)).toEqual([true, true])
  })

  it("the start cue is unchanged: three equal 1760 Hz beeps, 340 ms", () => {
    expect(START_CUE.blips.map((b) => b.hz)).toEqual([1760, 1760, 1760])
    expect(START_CUE_MS).toBe(340)
  })
})
