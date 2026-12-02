import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NativeVoiceSession, type NativeVoiceBridge } from "../native"
import type { VoiceSessionStarter } from "../controller"
import { voicePhase } from "../state"

const ORIGIN = "https://gw.example.test"

/**
 * A stand-in for the mobile shell's voice commands, with the one behaviour that
 * matters here: a run keeps the shell busy until its teardown has finished, and a
 * start in that time is refused with `voice-busy`, as the real shell does.
 *
 * `returnsEarly` models a stop the shell answers before the run has ended (the
 * shell only waits a bounded time for it) or one it did not get from this client.
 */
function shell(teardownMs: number, { returnsEarly = false } = {}) {
  let running = false
  const starts: string[] = []
  const stops: number[] = []
  const attempts: string[] = []
  const voiceStatus = vi.fn(async () => ({ running, state: running ? "running" : "idle" }))
  const value = {
    runtime: "tauri",
    voiceStart: vi.fn(async ({ sessionId }: { sessionId: string }) => {
      attempts.push(sessionId)
      if (running) throw { code: "voice-busy", message: "Voice mode is already running" }
      running = true
      starts.push(sessionId)
      return { ok: true }
    }),
    voiceStop: vi.fn(async () => {
      stops.push(Date.now())
      if (!running) return { ok: true }
      const ended = new Promise<void>((resolve) => setTimeout(() => { running = false; resolve() }, teardownMs))
      if (!returnsEarly) await ended
      return { ok: true }
    }),
    voicePtt: vi.fn(async () => ({ ok: true })),
    voiceStatus,
  } as unknown as NativeVoiceBridge
  return { value, starts, stops, attempts, voiceStatus, isRunning: () => running }
}

const session = (bridge: NativeVoiceBridge, sessionId: string | VoiceSessionStarter) =>
  new NativeVoiceSession(bridge, { sessionId, mode: "hands-free", origin: ORIGIN })

/** Lets the promise chains of a start settle without moving the clock. */
const settle = () => vi.advanceTimersByTimeAsync(0)

describe("starting voice again straight after a stop", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("waits for the shell to finish the stop instead of failing with voice-busy (same chat)", async () => {
    const rig = shell(1_500)
    const first = session(rig.value, "chat-1")
    await first.start()
    expect(rig.isRunning()).toBe(true)

    first.stop()
    await vi.advanceTimersByTimeAsync(600) // a second tap soon after the stop
    const again = session(rig.value, "chat-1")
    const started = again.start()
    expect(again.getSnapshot().status).toBe("connecting")
    // The shell is still ending the first run: the second start has not been sent to it.
    expect(rig.attempts).toEqual(["chat-1"])

    await vi.advanceTimersByTimeAsync(1_000)
    await started
    expect(rig.attempts).toEqual(["chat-1", "chat-1"])
    expect(rig.starts).toEqual(["chat-1", "chat-1"])
    expect(again.getSnapshot().error).toBeNull()
    expect(again.getSnapshot().status).not.toBe("off")
  })

  it("also into a different chat", async () => {
    const rig = shell(1_500)
    const first = session(rig.value, "chat-1")
    await first.start()
    first.stop()
    const other = session(rig.value, "chat-2")
    const started = other.start()
    await vi.advanceTimersByTimeAsync(2_000)
    await started
    expect(rig.starts).toEqual(["chat-1", "chat-2"])
    expect(rig.attempts).toEqual(["chat-1", "chat-2"]) // never refused, so never retried
    expect(other.getSnapshot().error).toBeNull()
  })

  it("also into a new chat that has to be created first", async () => {
    const rig = shell(1_500)
    const first = session(rig.value, "chat-1")
    await first.start()
    first.stop()
    const starter: VoiceSessionStarter = { create: vi.fn(async () => "chat-new"), bind: vi.fn(), discard: vi.fn() }
    const fresh = session(rig.value, starter)
    const started = fresh.start()
    await vi.advanceTimersByTimeAsync(2_000)
    await started
    expect(rig.starts).toEqual(["chat-1", "chat-new"])
    expect(starter.bind).toHaveBeenCalledWith("chat-new", fresh)
    expect(fresh.getSnapshot().error).toBeNull()
  })

  it("starts at once when no stop is running (still inside the tap)", async () => {
    const rig = shell(1_500)
    const only = session(rig.value, "chat-1")
    void only.start()
    expect(rig.value.voiceStart).toHaveBeenCalledTimes(1)
  })

  it("two quick stop/start cycles in a row both start", async () => {
    const rig = shell(1_200)
    let current = session(rig.value, "chat-1")
    await current.start()
    for (const chat of ["chat-2", "chat-1", "chat-2"]) {
      current.stop()
      await vi.advanceTimersByTimeAsync(600)
      current = session(rig.value, chat)
      const started = current.start()
      await vi.advanceTimersByTimeAsync(1_500)
      await started
      expect(current.getSnapshot().error).toBeNull()
    }
    expect(rig.starts).toEqual(["chat-1", "chat-2", "chat-1", "chat-2"])
  })

  it("a stop on the new session while it waits cancels the start", async () => {
    const rig = shell(1_500)
    const first = session(rig.value, "chat-1")
    await first.start()
    first.stop()
    const again = session(rig.value, "chat-1")
    const started = again.start()
    again.stop()
    await vi.advanceTimersByTimeAsync(3_000)
    await started
    expect(rig.starts).toEqual(["chat-1"])
    expect(voicePhase(again.getSnapshot())).toBe("off")
    expect(again.getSnapshot().error).toBeNull()
  })

  it("a shell that answers the stop early and is still tearing down gets one retry once it is idle", async () => {
    const rig = shell(2_000, { returnsEarly: true })
    const first = session(rig.value, "chat-1")
    await first.start()
    first.stop()
    const again = session(rig.value, "chat-1")
    const started = again.start()
    await settle()
    // The stop was answered, so the start went out, and was refused: the run is still ending.
    expect(rig.attempts).toEqual(["chat-1", "chat-1"])
    expect(again.getSnapshot().status).toBe("connecting")
    expect(again.getSnapshot().error).toBeNull()

    await vi.advanceTimersByTimeAsync(2_500)
    await started
    expect(rig.attempts).toEqual(["chat-1", "chat-1", "chat-1"])
    expect(rig.starts).toEqual(["chat-1", "chat-1"])
    expect(again.getSnapshot().error).toBeNull()
  })

  it("gives up with the usual message when the shell never goes idle", async () => {
    const rig = shell(120_000, { returnsEarly: true })
    const first = session(rig.value, "chat-1")
    await first.start()
    first.stop()
    const again = session(rig.value, "chat-1")
    const started = again.start()
    await vi.advanceTimersByTimeAsync(10_000)
    await started
    expect(again.getSnapshot().status).toBe("off")
    expect(again.getSnapshot().error).toBe("Couldn't start voice mode on this device.")
    expect(rig.starts).toEqual(["chat-1"])
  })

  it("does not hold a start back for ever behind a stop the shell never answers", async () => {
    const rig = shell(0)
    rig.value.voiceStop = vi.fn(() => new Promise<{ ok: boolean }>(() => {}))
    const first = session(rig.value, "chat-1")
    await first.start()
    first.stop()
    // The answer to the stop is lost, so the second start is held back, but only for the bound.
    const again = session(rig.value, "chat-2")
    const started = again.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(rig.attempts).toEqual(["chat-1"]) // still waiting for the stop
    await vi.advanceTimersByTimeAsync(20_000)
    await started
    expect(rig.attempts.slice(0, 2)).toEqual(["chat-1", "chat-2"]) // sent after the bound, not never
  })

  it("a stop that comes while the shell is still starting ends the run that comes up", async () => {
    const rig = shell(0)
    let finish!: () => void
    const realStart = rig.value.voiceStart
    rig.value.voiceStart = vi.fn(async (input, onFrame) => {
      await new Promise<void>((resolve) => { finish = resolve })
      return realStart(input, onFrame)
    }) as unknown as NativeVoiceBridge["voiceStart"]
    const only = session(rig.value, "chat-1")
    const started = only.start()
    await settle()
    only.stop() // the shell has no run to stop yet
    expect(rig.value.voiceStop).toHaveBeenCalledTimes(1)
    finish()
    await vi.advanceTimersByTimeAsync(10)
    await started
    // The run came up after the stop; it is ended, not left running behind an idle screen.
    expect(rig.value.voiceStop).toHaveBeenCalledTimes(2)
    expect(rig.isRunning()).toBe(false)
    expect(voicePhase(only.getSnapshot())).toBe("off")
    // Both stops, the repeat included, name the run's own start.
    const token = (vi.mocked(rig.value.voiceStart).mock.calls[0][0] as { token?: string }).token
    expect(token).toBeTruthy()
    expect(vi.mocked(rig.value.voiceStop).mock.calls.map((call) => call[0])).toEqual([{ token }, { token }])
  })

  it("a busy shell with no stop of ours behind it is refused at once, without waiting", async () => {
    const rig = shell(1_500)
    await session(rig.value, "chat-1").start() // another run, never stopped from here
    const other = session(rig.value, "chat-2")
    await other.start()
    expect(rig.attempts).toEqual(["chat-1", "chat-2"])
    expect(rig.voiceStatus).not.toHaveBeenCalled()
    expect(other.getSnapshot().error).toBe("Couldn't start voice mode on this device.")
  })

  it("does not wait on a shell whose stop failed outright", async () => {
    const rig = shell(0)
    rig.value.voiceStop = vi.fn(async () => { throw new Error("ipc down") })
    const first = session(rig.value, "chat-1")
    await first.start()
    first.stop()
    const again = session(rig.value, "chat-1")
    const started = again.start()
    await vi.advanceTimersByTimeAsync(10_000)
    await started
    // The stop failed, the run is still live, and the retry window ends in the usual error.
    expect(again.getSnapshot().error).toBe("Couldn't start voice mode on this device.")
  })
})

/**
 * The shell's start tokens, as the real one applies them: a stop with a token ends the run that carries it and
 * cancels the waiting start that carries it, and touches nothing else. A stop with no token ends everything.
 * Which starts a stop can still cancel is up to the test (`cancellable`): a start that is past its cancel
 * checks runs whatever the stop, which is how a start is answered after its stop.
 */
function tokenShell(cancellable: Set<string>) {
  type Pending = { token?: string; sessionId: string; resolve: (ack: { ok: boolean }) => void; reject: (error: unknown) => void }
  const waiting: Pending[] = []
  const running = new Set<string | undefined>()
  const value = {
    runtime: "tauri",
    voiceStart: vi.fn((input: { sessionId: string; token?: string }) => new Promise<{ ok: boolean }>((resolve, reject) => {
      waiting.push({ token: input.token, sessionId: input.sessionId, resolve, reject })
    })),
    voiceStop: vi.fn(async (input?: { token?: string }) => {
      const token = input?.token
      for (const start of [...waiting]) {
        if (!cancellable.has(start.sessionId) || (token !== undefined && start.token !== token)) continue
        waiting.splice(waiting.indexOf(start), 1)
        start.reject({ code: "voice-cancelled", message: "Voice mode was stopped before it started" })
      }
      for (const run of [...running]) if (token === undefined || run === token) running.delete(run)
      return { ok: true }
    }),
    voicePtt: vi.fn(async () => ({ ok: true })),
    voiceStatus: vi.fn(async () => ({ running: running.size > 0, state: "running" })),
  } as unknown as NativeVoiceBridge
  /** The shell answers the start for `sessionId`: its run is up. */
  const answer = (sessionId: string, nth = 0) => {
    const start = waiting.filter((pending) => pending.sessionId === sessionId)[nth]
    if (!start) throw new Error(`no start waiting for ${sessionId}`)
    waiting.splice(waiting.indexOf(start), 1)
    running.add(start.token)
    start.resolve({ ok: true })
  }
  /** The shell refuses the `nth` start waiting for `sessionId`. */
  const refuse = (sessionId: string, code: string, nth = 0) => {
    const start = waiting.filter((pending) => pending.sessionId === sessionId)[nth]
    if (!start) throw new Error(`no start waiting for ${sessionId}`)
    waiting.splice(waiting.indexOf(start), 1)
    start.reject({ code })
  }
  return { value, answer, refuse, waitingFor: (sessionId: string) => waiting.some((pending) => pending.sessionId === sessionId), running }
}

describe("two controls on one bridge", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("A's repeat stop does not cancel the start B has waiting", async () => {
    const rig = tokenShell(new Set(["chat-b"]))
    const a = session(rig.value, "chat-a")
    const b = session(rig.value, "chat-b")
    const started = a.start()
    await settle()
    a.stop() // A's start is past its cancel checks: it will be answered after this stop
    await settle()
    const bStarted = b.start() // B's start waits in the shell, where a stop could cancel it
    await settle()
    expect(rig.waitingFor("chat-b")).toBe(true)
    rig.answer("chat-a") // answered after its stop: A repeats the stop
    await started
    await settle()
    expect(vi.mocked(rig.value.voiceStop)).toHaveBeenCalledTimes(2)
    const tokenOf = (id: string) => (vi.mocked(rig.value.voiceStart).mock.calls.map((call) => call[0] as { sessionId: string; token: string }).find((input) => input.sessionId === id))!.token
    expect(vi.mocked(rig.value.voiceStop).mock.calls.map((call) => call[0])).toEqual([{ token: tokenOf("chat-a") }, { token: tokenOf("chat-a") }])
    expect(tokenOf("chat-b")).not.toBe(tokenOf("chat-a"))
    // B's start is still there, and goes on to run.
    expect(rig.waitingFor("chat-b")).toBe(true)
    rig.answer("chat-b")
    await bStarted
    expect(rig.running).toEqual(new Set([tokenOf("chat-b")]))
    expect(voicePhase(b.getSnapshot())).toBe("connecting")
    expect(b.getSnapshot().status).not.toBe("off")
  })

  it("a start answered after its stop is stopped by its own token, even when a newer start has begun", async () => {
    const rig = tokenShell(new Set())
    const a = session(rig.value, "chat-a")
    const first = a.start()
    await settle()
    a.stop() // stop and start again: the first start is still in the shell
    await settle()
    const second = a.start()
    await settle()
    const tokens = vi.mocked(rig.value.voiceStart).mock.calls.map((call) => (call[0] as { token: string }).token)
    expect(tokens).toHaveLength(2)
    expect(tokens[1]).not.toBe(tokens[0])
    rig.answer("chat-a", 0) // the first start answers late: its run is up
    await first
    await settle()
    // The stop for the first start is repeated with the first start's token, not left behind.
    expect(vi.mocked(rig.value.voiceStop).mock.calls.map((call) => call[0])).toEqual([{ token: tokens[0] }, { token: tokens[0] }])
    expect(rig.running.size).toBe(0)
    // The second start fails and the person stops: nothing of the first run is left either.
    rig.refuse("chat-a", "transport-failed", 0)
    await second
    await settle()
    a.stop()
    expect(rig.running.size).toBe(0)
  })
})
