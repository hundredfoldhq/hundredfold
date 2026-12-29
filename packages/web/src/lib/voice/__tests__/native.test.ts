import { afterEach, describe, expect, it, vi } from "vitest"
import type { HundredfoldNativeBridge } from "@/platform/native-bridge"
import { NativeVoiceSession, nativeStartMessage, nativeVoiceBridge, type NativeVoiceBridge } from "../native"
import { GAVE_UP_MESSAGE, RECONNECTING_NOTICE, RECONNECTING_UNSENT_NOTICE, voicePhase } from "../state"
import { awaitsClaim, claimHandoff, offerHandoff, type VoiceController } from "../controller"

function bridge(overrides: Partial<NativeVoiceBridge> = {}) {
  let forward: (frame: unknown) => void = () => {}
  const voiceStart = vi.fn(async (_input: unknown, onFrame: (frame: unknown) => void) => { forward = onFrame; return { ok: true } })
  const value = {
    runtime: "tauri", voiceStart, voiceStop: vi.fn(async () => ({ ok: true })), voicePtt: vi.fn(async () => ({ ok: true })),
    ...overrides,
  } as unknown as NativeVoiceBridge
  return { value, voiceStart, send: (frame: unknown) => forward(frame) }
}
const ORIGIN = "https://gw.example.test"
const READY = { type: "ready", protocol: 1, sessionId: "s", input: { encoding: "pcm16", sampleRate: 16000 }, output: { encoding: "pcm16", sampleRate: 24000 }, stt: { provider: "local", partials: true }, tts: { provider: "local", voice: null }, onset: { threshold: 0.02, minSpeechMs: 250 }, backgrounding: "native", limits: { maxUtteranceSeconds: 60 } }

describe("nativeVoiceBridge", () => {
  it("is the bridge only when the shell offers all the voice commands", () => {
    const full = bridge().value
    expect(nativeVoiceBridge(full)).toBe(full)
    expect(nativeVoiceBridge({ runtime: "tauri" } as HundredfoldNativeBridge)).toBeNull()
    expect(nativeVoiceBridge(undefined)).toBeNull()
  })
})

describe("NativeVoiceSession", () => {
  it("starts through voice_start with the target, session and mode, and renders forwarded frames", async () => {
    const { value, voiceStart, send } = bridge()
    const session = new NativeVoiceSession(value, { sessionId: "s1", mode: "hands-free", origin: ORIGIN })
    const started = session.start()
    expect(voiceStart.mock.calls[0][0]).toEqual({ target: { origin: ORIGIN }, sessionId: "s1", mode: "hands-free", token: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/) })
    expect(voicePhase(session.getSnapshot())).toBe("connecting")
    await started
    send(READY)
    expect(voicePhase(session.getSnapshot())).toBe("listening")
    send({ type: "transcript", utteranceId: "u", text: "hello there", final: false })
    expect(session.getSnapshot().partial).toBe("hello there")
    send({ type: "transcript", utteranceId: "u", text: "hello there", final: true })
    send({ type: "turn", state: "working", tool: "Bash" })
    expect(voicePhase(session.getSnapshot())).toBe("working")
  })

  it("calls voice_start synchronously, inside the tap", () => {
    const { value, voiceStart } = bridge()
    void new NativeVoiceSession(value, { sessionId: "s1", mode: "hands-free", origin: ORIGIN }).start()
    expect(voiceStart).toHaveBeenCalledTimes(1)
  })

  it("stops with the token it started with, and each start has its own", async () => {
    const { value, voiceStart } = bridge()
    const session = new NativeVoiceSession(value, { sessionId: "s1", mode: "hands-free", origin: ORIGIN })
    await session.start()
    const first = (voiceStart.mock.calls[0][0] as { token: string }).token
    session.stop()
    expect(value.voiceStop).toHaveBeenLastCalledWith({ token: first })
    await session.start()
    const second = (voiceStart.mock.calls[1][0] as { token: string }).token
    expect(second).not.toBe(first)
    session.stop()
    expect(value.voiceStop).toHaveBeenLastCalledWith({ token: second })
  })

  it("stops through voice_stop and ignores frames that arrive after", async () => {
    const { value, send } = bridge()
    const session = new NativeVoiceSession(value, { sessionId: "s1", mode: "hands-free", origin: ORIGIN })
    await session.start()
    send(READY)
    session.stop()
    expect(value.voiceStop).toHaveBeenCalledTimes(1)
    send({ type: "turn", state: "speaking" })
    expect(voicePhase(session.getSnapshot())).toBe("off")
  })

  it("says clearly when the microphone was refused or the app is not paired", async () => {
    for (const [code, text] of [["permission-denied", /microphone permission/i], ["not-paired", /not paired/i]] as const) {
      const { value } = bridge({ voiceStart: vi.fn(async () => { throw { code } }) } as Partial<NativeVoiceBridge>)
      const session = new NativeVoiceSession(value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
      await session.start()
      expect(session.getSnapshot()).toMatchObject({ status: "off" })
      expect(session.getSnapshot().error).toMatch(text)
    }
    expect(nativeStartMessage("permission-denied")).toMatch(/permission/i)
  })

  it("tells the person to restart the app when the phone's voice audio is stuck", async () => {
    const { value } = bridge({ voiceStart: vi.fn(async () => { throw { code: "voice-audio-stuck" } }) } as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    expect(session.getSnapshot()).toMatchObject({ status: "off" })
    expect(session.getSnapshot().error).toMatch(/close and reopen the app/i)
    // Not a busy shell finishing a stop: no retry.
    expect(value.voiceStart).toHaveBeenCalledTimes(1)
  })

  it.each(["unsupported", "invalid-path", "invalid-request", "transport-failed", "something-new"])("%s gets the generic message", async (code) => {
    const { value } = bridge({ voiceStart: vi.fn(async () => { throw { code } }) } as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    expect(session.getSnapshot().error).toBe("Couldn't start voice mode on this device.")
  })

  it("reads a code given as a bare string or an Error message, and tolerates the underscored spelling", () => {
    expect(nativeStartMessage("permission-denied")).toMatch(/permission/i)
    expect(nativeStartMessage(new Error("not-paired"))).toMatch(/not paired/i)
    expect(nativeStartMessage("PERMISSION_DENIED")).toMatch(/permission/i)
    expect(nativeStartMessage(new Error("boom"))).toBe("Couldn't start voice mode on this device.")
    expect(nativeStartMessage(undefined)).toBe("Couldn't start voice mode on this device.")
    expect(nativeStartMessage("constructor")).toBe("Couldn't start voice mode on this device.")
    expect(nativeStartMessage("__proto__")).toBe("Couldn't start voice mode on this device.")
  })

  it("an ok:false answer is a failure", async () => {
    const { value } = bridge({ voiceStart: vi.fn(async () => ({ ok: false })) } as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    expect(session.getSnapshot().error).toBeTruthy()
  })

  it("offers the decision buttons only where the shell has the command, and a tap goes through it with the id and the word", async () => {
    const tap = vi.fn(async () => ({ ok: true }))
    const withIt = bridge({ voiceDecisionReply: tap } as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(withIt.value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    withIt.send(READY)
    withIt.send({ type: "decision", decisionId: "dec_000000000001", phase: "confirm", question: "Which?", choice: { option: 2, label: "Everyone", text: null } })
    expect(session.getSnapshot().decision).toMatchObject({ decisionId: "dec_000000000001", phase: "confirm" })
    session.decisionReply?.("dec_000000000001", "yes")
    session.decisionReply?.("dec_000000000001", "cancel")
    expect(tap.mock.calls).toEqual([[{ decisionId: "dec_000000000001", reply: "yes" }], [{ decisionId: "dec_000000000001", reply: "cancel" }]])

    // A shell that predates the command: no buttons to draw.
    const without = new NativeVoiceSession(bridge().value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    expect(without.decisionReply).toBeUndefined()
  })

  it("a tap the shell refuses is not an error the person sees", async () => {
    const tap = vi.fn(async () => { throw new Error("invalid-request") })
    const { value } = bridge({ voiceDecisionReply: tap } as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    expect(() => session.decisionReply?.("dec_000000000001", "no")).not.toThrow()
    await Promise.resolve()
    expect(session.getSnapshot().error).toBeNull()
  })

  it("push-to-talk goes through voice_ptt, and hands-free never sends it", async () => {
    const ptt = bridge()
    const talk = new NativeVoiceSession(ptt.value, { sessionId: "s", mode: "push-to-talk", origin: ORIGIN })
    await talk.start()
    ptt.send(READY)
    talk.pttDown()
    talk.pttUp()
    expect(ptt.value.voicePtt).toHaveBeenNthCalledWith(1, { down: true })
    expect(ptt.value.voicePtt).toHaveBeenNthCalledWith(2, { down: false })

    const free = bridge()
    const hands = new NativeVoiceSession(free.value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await hands.start()
    free.send(READY)
    hands.pttDown()
    expect(free.value.voicePtt).not.toHaveBeenCalled()
  })

  it("accepts frames forwarded as parsed objects or as strings, and drops unknown ones", async () => {
    const { value, send } = bridge()
    const session = new NativeVoiceSession(value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    send(JSON.stringify(READY))
    send({ type: "nonsense" })
    expect(voicePhase(session.getSnapshot())).toBe("listening")
  })
})

describe("NativeVoiceSession start while the shell is still releasing the previous session", () => {
  afterEach(() => { vi.useRealTimers() })
  const OPTIONS = { sessionId: "s1", mode: "hands-free", origin: ORIGIN } as const
  const busy = { code: "voice-busy" }

  it("a start tapped right after a stop waits until the shell has answered the stop", async () => {
    let answerStop: () => void = () => {}
    const { value, voiceStart } = bridge({
      voiceStop: vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { answerStop = () => resolve({ ok: true }) })),
    } as Partial<NativeVoiceBridge>)
    const first = new NativeVoiceSession(value, OPTIONS)
    await first.start()
    first.stop()
    // A new control for the same chat: a fresh session object on the same bridge.
    const second = new NativeVoiceSession(value, OPTIONS)
    const started = second.start()
    await Promise.resolve()
    expect(voiceStart).toHaveBeenCalledTimes(1) // only the first run's start: the second is held back until the stop is answered
    expect(voicePhase(second.getSnapshot())).toBe("connecting")
    answerStop()
    await started
    expect(voiceStart).toHaveBeenCalledTimes(2)
    expect(second.getSnapshot().error).toBeNull()
  })

  it("does not delay a start when no stop is outstanding", async () => {
    const { value, voiceStart } = bridge()
    const first = new NativeVoiceSession(value, OPTIONS)
    await first.start()
    first.stop()
    await new Promise<void>((resolve) => setTimeout(resolve, 0)) // the stop is answered
    const second = new NativeVoiceSession(value, OPTIONS)
    void second.start()
    expect(voiceStart).toHaveBeenCalledTimes(2) // synchronous, inside the tap
  })

  it("ends quietly when the shell cancelled the start because the person stopped meanwhile", async () => {
    let refuse: (reason: unknown) => void = () => {}
    const voiceStart = vi.fn(() => new Promise<{ ok: boolean }>((_, reject) => { refuse = reject }))
    const { value } = bridge({ voiceStart } as unknown as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, OPTIONS)
    const started = session.start()
    session.stop()
    refuse({ code: "voice-cancelled" })
    await started
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: null })
  })

  it("a cancel the person did not ask for through this session returns it to idle without an error", async () => {
    // e.g. another control's stop: nothing here was stopped, yet the start did not happen.
    const voiceStart = vi.fn().mockRejectedValue({ code: "voice-cancelled" })
    const { value } = bridge({ voiceStart } as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, OPTIONS)
    await session.start()
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: null })
  })

  it("a cancel nobody asked for here also lets go of the new chat's handoff", async () => {
    const voiceStart = vi.fn().mockRejectedValue({ code: "voice-cancelled" })
    const { value } = bridge({ voiceStart } as Partial<NativeVoiceBridge>)
    const starter = {
      create: vi.fn(async () => "chat-h"),
      bind: vi.fn((id: string, controller: VoiceController) => offerHandoff(id, controller)),
      discard: vi.fn(),
    }
    const session = new NativeVoiceSession(value, { sessionId: starter, mode: "hands-free", origin: ORIGIN })
    await session.start()
    expect(starter.bind).toHaveBeenCalledOnce()
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: null })
    expect(awaitsClaim(session)).toBe(false)
    expect(claimHandoff("chat-h")).toBeUndefined()
  })

  it("a cancelled start from before a restart does not end the newer start", async () => {
    let refuse: (reason: unknown) => void = () => {}
    let calls = 0
    const voiceStart = vi.fn(() => {
      calls += 1
      if (calls === 1) return new Promise<{ ok: boolean }>((_, reject) => { refuse = reject })
      return Promise.resolve({ ok: true })
    })
    const { value } = bridge({ voiceStart } as unknown as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, OPTIONS)
    const first = session.start()
    session.stop()
    const second = session.start()
    refuse({ code: "voice-cancelled" })
    await Promise.all([first, second])
    expect(voicePhase(session.getSnapshot())).toBe("connecting")
    expect(session.getSnapshot().error).toBeNull()
  })

  it("a start the person stopped is not shown as failing when the shell then answers it with an error", async () => {
    // Once the shell has claimed the start, a stop cuts the run short and the start answers transport-failed.
    for (const answer of [(refuse: (reason: unknown) => void) => refuse({ code: "transport-failed" }), null] as const) {
      let refuse: (reason: unknown) => void = () => {}
      let resolve: (value: { ok: boolean }) => void = () => {}
      const voiceStart = vi.fn(() => new Promise<{ ok: boolean }>((res, rej) => { resolve = res; refuse = rej }))
      const { value } = bridge({ voiceStart } as unknown as Partial<NativeVoiceBridge>)
      const session = new NativeVoiceSession(value, OPTIONS)
      const started = session.start()
      session.stop()
      if (answer) answer(refuse)
      else resolve({ ok: false })
      await started
      expect(session.getSnapshot()).toMatchObject({ status: "off", error: null })
    }
  })

  it("a stopped start's late error does not end the newer start", async () => {
    let refuse: (reason: unknown) => void = () => {}
    let calls = 0
    const voiceStart = vi.fn(() => {
      calls += 1
      if (calls === 1) return new Promise<{ ok: boolean }>((_, reject) => { refuse = reject })
      return new Promise<{ ok: boolean }>(() => {}) // still being started by the shell
    })
    const { value } = bridge({ voiceStart } as unknown as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, OPTIONS)
    const first = session.start()
    session.stop()
    void session.start()
    refuse({ code: "transport-failed" })
    await first
    expect(voicePhase(session.getSnapshot())).toBe("connecting")
    expect(session.getSnapshot().error).toBeNull()
  })

  it("a new chat that fails to be created after the person stopped and started again does not end the newer start", async () => {
    const pending: Array<{ resolve: (id: string) => void; reject: (error: unknown) => void }> = []
    const starter = {
      create: vi.fn(() => new Promise<string>((resolve, reject) => { pending.push({ resolve, reject }) })),
      bind: vi.fn(), discard: vi.fn(),
    }
    const { value, voiceStart } = bridge()
    const session = new NativeVoiceSession(value, { sessionId: starter, mode: "hands-free", origin: ORIGIN })
    const first = session.start()
    session.stop()
    const second = session.start()
    pending[0].reject(new Error("no chat"))
    await first
    expect(voicePhase(session.getSnapshot())).toBe("connecting")
    expect(session.getSnapshot().error).toBeNull()
    pending[1].resolve("chat-b")
    await second
    expect(starter.bind).toHaveBeenCalledExactlyOnceWith("chat-b", session)
    expect(voiceStart).toHaveBeenCalledTimes(1)
    expect(voiceStart.mock.calls[0][0]).toMatchObject({ sessionId: "chat-b" })
    expect(session.getSnapshot().error).toBeNull()
  })

  it("a creation that fails after the person stopped shows no error", async () => {
    let reject: (error: unknown) => void = () => {}
    const starter = { create: vi.fn(() => new Promise<string>((_, rej) => { reject = rej })), bind: vi.fn(), discard: vi.fn() }
    const { value } = bridge()
    const session = new NativeVoiceSession(value, { sessionId: starter, mode: "hands-free", origin: ORIGIN })
    const started = session.start()
    session.stop()
    reject(new Error("no chat"))
    await started
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: null })
  })

  it("a new chat still being created when the person stopped and started again is discarded", async () => {
    const resolvers: Array<(id: string) => void> = []
    const starter = { create: vi.fn(() => new Promise<string>((r) => { resolvers.push(r) })), bind: vi.fn(), discard: vi.fn() }
    const { value, voiceStart } = bridge()
    const session = new NativeVoiceSession(value, { sessionId: starter, mode: "hands-free", origin: ORIGIN })
    const first = session.start()
    session.stop()
    const second = session.start()
    resolvers[0]("chat-a")
    resolvers[1]("chat-b")
    await Promise.all([first, second])
    expect(starter.discard).toHaveBeenCalledTimes(1)
    expect(starter.discard).toHaveBeenCalledWith("chat-a")
    expect(voiceStart).toHaveBeenCalledTimes(1)
    expect(voiceStart.mock.calls[0][0]).toMatchObject({ sessionId: "chat-b" })
    expect(session.getSnapshot().error).toBeNull()
  })

  it("still shows a busy refusal to a person who has not stopped", async () => {
    const voiceStart = vi.fn().mockRejectedValue(busy)
    const { value } = bridge({ voiceStart } as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, OPTIONS)
    await session.start()
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: "Couldn't start voice mode on this device." })
  })

  it("a start held back for a stop gives up when the person stopped and started again meanwhile", async () => {
    const answers: Array<() => void> = []
    const { value, voiceStart } = bridge({
      voiceStop: vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { answers.push(() => resolve({ ok: true })) })),
    } as Partial<NativeVoiceBridge>)
    const earlier = new NativeVoiceSession(value, OPTIONS)
    await earlier.start()
    earlier.stop() // its stop is still unanswered
    expect(voiceStart).toHaveBeenCalledTimes(1)
    const session = new NativeVoiceSession(value, OPTIONS)
    const first = session.start() // held back until the stop is answered
    session.stop()
    const second = session.start() // the same control tapped again: this is the run that should start
    answers.forEach((answer) => answer())
    await Promise.all([first, second])
    expect(voiceStart).toHaveBeenCalledTimes(2) // one start for the earlier run, one for the latest run only
    expect(session.getSnapshot().error).toBeNull()
  })

  it("stops the shell again when the person stopped while the shell was still answering the start", async () => {
    let answerStart: (value: { ok: boolean }) => void = () => {}
    const voiceStart = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => { answerStart = resolve }))
    const { value } = bridge({ voiceStart } as unknown as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, OPTIONS)
    const started = session.start()
    session.stop()
    expect(value.voiceStop).toHaveBeenCalledTimes(1) // may have reached the shell before the session existed there
    answerStart({ ok: true })
    await started
    expect(value.voiceStop).toHaveBeenCalledTimes(2)
    expect(session.getSnapshot()).toMatchObject({ status: "off" })
  })

  it("does not ask again for any other failure", async () => {
    vi.useFakeTimers()
    const voiceStart = vi.fn().mockRejectedValue({ code: "permission-denied" })
    const { value } = bridge({ voiceStart } as Partial<NativeVoiceBridge>)
    const session = new NativeVoiceSession(value, OPTIONS)
    const started = session.start()
    await vi.runAllTimersAsync()
    await started
    expect(voiceStart).toHaveBeenCalledTimes(1)
  })
})

describe("NativeVoiceSession native_state events", () => {
  async function running() {
    const rig = bridge()
    const session = new NativeVoiceSession(rig.value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    rig.send(READY)
    return { ...rig, session }
  }

  it("a stop from the lock screen or notification returns the control to idle, quietly", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "stopped", reason: "notification" })
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: null, notice: null })
    expect(voicePhase(session.getSnapshot())).toBe("off")
  })

  it("a stop the user asked for in the app is idle too", async () => {
    const { session, send } = await running()
    send(JSON.stringify({ type: "native_state", state: "stopped", reason: "user" }))
    expect(voicePhase(session.getSnapshot())).toBe("off")
  })

  it("a lost connection the shell is getting back shows Reconnecting, and that what the user was saying was not sent", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "connecting", reason: "reconnecting", unsent: true })
    expect(voicePhase(session.getSnapshot())).toBe("connecting")
    expect(session.getSnapshot().notice).toBe(RECONNECTING_UNSENT_NOTICE)
    send({ type: "native_state", state: "stopped", reason: "socket_closed" })
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: GAVE_UP_MESSAGE })
  })

  it("an unsent flag that is not true is ignored", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "connecting", reason: "reconnecting", unsent: "yes" })
    expect(session.getSnapshot().notice).toBe(RECONNECTING_NOTICE)
  })

  it("a phone call or Siri pauses it, with a notice, and it comes back when the shell says running", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "paused", reason: "interruption" })
    expect(voicePhase(session.getSnapshot())).toBe("paused")
    expect(session.getSnapshot().notice).toMatch(/paused by a call/)
    send({ type: "native_state", state: "running" })
    expect(voicePhase(session.getSnapshot())).toBe("listening")
    expect(session.getSnapshot().notice).toBeNull()
  })

  it("a pause the listener made shows the user-paused control with no call notice, and running brings it back", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "paused", reason: "user" })
    expect(voicePhase(session.getSnapshot())).toBe("user-paused")
    expect(session.getSnapshot()).toMatchObject({ status: "user-paused", notice: null, needsTap: false, vadSpeaking: false, partial: "" })
    send({ type: "native_state", state: "running" })
    expect(voicePhase(session.getSnapshot())).toBe("listening")
  })

  it("a call on top of a user pause shows the call, and the pause comes back when the call ends", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "paused", reason: "user" })
    send({ type: "native_state", state: "paused", reason: "interruption" })
    expect(voicePhase(session.getSnapshot())).toBe("paused")
    send({ type: "native_state", state: "paused", reason: "user" })
    expect(voicePhase(session.getSnapshot())).toBe("user-paused")
  })

  it("a user pause that ran out ends voice mode quietly", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "paused", reason: "user" })
    send({ type: "native_state", state: "stopped", reason: "user" })
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: null })
  })

  it("a user pause after the session was stopped changes nothing", async () => {
    const { session, send } = await running()
    session.stop()
    send({ type: "native_state", state: "paused", reason: "user" })
    expect(voicePhase(session.getSnapshot())).toBe("off")
  })

  it("tap to resume while user-paused calls voice_resume, and the state waits for the shell", async () => {
    const voiceResume = vi.fn(async () => ({ ok: true }))
    const { session, send } = await runningWith({ voiceResume })
    send({ type: "native_state", state: "paused", reason: "user" })
    await session.resumeFromTap()
    expect(voiceResume).toHaveBeenCalledTimes(1)
    expect(voicePhase(session.getSnapshot())).toBe("user-paused")
    send({ type: "native_state", state: "running" })
    expect(voicePhase(session.getSnapshot())).toBe("listening")
  })

  it("a tap that is not on a user pause does not call voice_resume (a call's pause resumes itself)", async () => {
    const voiceResume = vi.fn(async () => ({ ok: true }))
    const { session, send } = await runningWith({ voiceResume })
    await session.resumeFromTap()
    send({ type: "native_state", state: "paused", reason: "interruption" })
    await session.resumeFromTap()
    expect(voiceResume).not.toHaveBeenCalled()
  })

  it("a failed or missing voice_resume is not an error to show", async () => {
    const failing = await runningWith({ voiceResume: vi.fn(async () => { throw new Error("boom") }) })
    failing.send({ type: "native_state", state: "paused", reason: "user" })
    await expect(failing.session.resumeFromTap()).resolves.toBeUndefined()
    expect(failing.session.getSnapshot().error).toBeNull()
    const older = await running()
    older.send({ type: "native_state", state: "paused", reason: "user" })
    await expect(older.session.resumeFromTap()).resolves.toBeUndefined()
  })

  async function runningWith(overrides: Partial<NativeVoiceBridge>) {
    const rig = bridge(overrides)
    const session = new NativeVoiceSession(rig.value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    rig.send(READY)
    return { ...rig, session }
  }

  it.each([
    [4409, /in use on this chat by someone else/],
    [4429, /Too many voice sessions on this gateway/],
    [4401, /no longer have access to this chat/],
    [4404, /This chat no longer exists/],
  ])("socket_closed with close code %i says why", async (code, text) => {
    const { session, send } = await running()
    send({ type: "native_state", state: "stopped", reason: "socket_closed", code })
    expect(session.getSnapshot()).toMatchObject({ status: "off" })
    expect(session.getSnapshot().error).toMatch(text)
  })

  it("socket_closed with no code, an unknown code, or a code that is not a number shows the generic error", async () => {
    for (const extra of [{}, { code: 1006 }, { code: "4409" }]) {
      const { session, send } = await running()
      send({ type: "native_state", state: "stopped", reason: "socket_closed", ...extra })
      expect(session.getSnapshot().error).toBe("Voice connection lost.")
    }
  })

  it("a code with any other reason is ignored", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "stopped", reason: "notification", code: 4409 })
    expect(session.getSnapshot().error).toBeNull()
  })

  it("a stop with reason error or socket_closed says so", async () => {
    const a = await running()
    a.send({ type: "native_state", state: "stopped", reason: "error" })
    expect(a.session.getSnapshot().error).toMatch(/stopped on this device/)
    const b = await running()
    b.send({ type: "native_state", state: "stopped", reason: "socket_closed" })
    expect(b.session.getSnapshot().error).toBe("Voice connection lost.")
  })

  it("running and connecting before the gateway is ready do not skip ahead of ready", async () => {
    const rig = bridge()
    const session = new NativeVoiceSession(rig.value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    rig.send({ type: "native_state", state: "connecting" })
    rig.send({ type: "native_state", state: "running" })
    expect(voicePhase(session.getSnapshot())).toBe("connecting")
    rig.send(READY)
    expect(voicePhase(session.getSnapshot())).toBe("listening")
  })

  it("paused then running before the gateway was ready goes back to connecting, not on", async () => {
    const rig = bridge()
    const session = new NativeVoiceSession(rig.value, { sessionId: "s", mode: "hands-free", origin: ORIGIN })
    await session.start()
    rig.send({ type: "native_state", state: "paused", reason: "interruption" })
    rig.send({ type: "native_state", state: "running" })
    expect(voicePhase(session.getSnapshot())).toBe("connecting")
    rig.send(READY)
    expect(voicePhase(session.getSnapshot())).toBe("listening")
  })

  it("push-to-talk release is sent once, and only after a press", async () => {
    const rig = bridge()
    const session = new NativeVoiceSession(rig.value, { sessionId: "s", mode: "push-to-talk", origin: ORIGIN })
    await session.start()
    rig.send(READY)
    session.pttUp()
    session.pttDown()
    session.pttDown()
    session.pttUp()
    session.pttUp()
    expect(rig.value.voicePtt).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["a shell stop", { type: "native_state", state: "stopped", reason: "notification" }],
    ["a gateway detach", { type: "detached", reason: "taken_over" }],
  ])("%s while the button is held does not swallow the next run's first press", async (_name, ending) => {
    const rig = bridge()
    const session = new NativeVoiceSession(rig.value, { sessionId: "s", mode: "push-to-talk", origin: ORIGIN })
    await session.start()
    rig.send(READY)
    session.pttDown()
    rig.send(ending)
    expect(voicePhase(session.getSnapshot())).toBe("off")
    ;(rig.value.voicePtt as ReturnType<typeof vi.fn>).mockClear()
    await session.start()
    rig.send(READY)
    session.pttDown()
    expect(rig.value.voicePtt).toHaveBeenCalledWith({ down: true })
    session.pttUp()
    expect(rig.value.voicePtt).toHaveBeenLastCalledWith({ down: false })
  })

  it("is not a gateway frame: an unknown native_state value is ignored", async () => {
    const { session, send } = await running()
    send({ type: "native_state", state: "exploded" })
    expect(voicePhase(session.getSnapshot())).toBe("listening")
  })

  it("a tap on a paused control stops voice mode through the shell", async () => {
    const { session, send, value } = await running()
    send({ type: "native_state", state: "paused", reason: "interruption" })
    session.stop()
    expect(value.voiceStop).toHaveBeenCalledTimes(1)
    expect(voicePhase(session.getSnapshot())).toBe("off")
  })
})

describe("NativeVoiceSession on a chat that does not exist yet", () => {
  it("creates the chat once, then starts the shell on it", async () => {
    const { value, voiceStart } = bridge()
    const starter = { create: vi.fn(async () => "new-1"), bind: vi.fn(), discard: vi.fn() }
    const session = new NativeVoiceSession(value, { sessionId: starter, mode: "hands-free", origin: ORIGIN })
    await session.start()
    expect(starter.create).toHaveBeenCalledTimes(1)
    expect(voiceStart.mock.calls[0][0]).toEqual({ target: { origin: ORIGIN }, sessionId: "new-1", mode: "hands-free", token: expect.any(String) })
    expect(session.boundSessionId()).toBe("new-1")
    expect(starter.bind).toHaveBeenCalledExactlyOnceWith("new-1", session)
    expect(starter.bind.mock.invocationCallOrder[0]).toBeLessThan(voiceStart.mock.invocationCallOrder[0])
  })

  it("a creation that fails is reported and the shell is never started", async () => {
    const { value, voiceStart } = bridge()
    const starter = { create: vi.fn(async () => { throw new Error("no chat") }), bind: vi.fn(), discard: vi.fn() }
    const session = new NativeVoiceSession(value, { sessionId: starter, mode: "hands-free", origin: ORIGIN })
    await session.start()
    expect(voiceStart).not.toHaveBeenCalled()
    expect(session.getSnapshot()).toMatchObject({ status: "off", error: "no chat" })
  })

  it("a stop before the chat exists discards it and never starts the shell", async () => {
    const { value, voiceStart } = bridge()
    let resolve!: (id: string) => void
    const starter = { create: vi.fn(() => new Promise<string>((r) => { resolve = r })), bind: vi.fn(), discard: vi.fn() }
    const session = new NativeVoiceSession(value, { sessionId: starter, mode: "hands-free", origin: ORIGIN })
    const run = session.start()
    session.stop()
    resolve("new-1")
    await run
    expect(starter.discard).toHaveBeenCalledWith("new-1")
    expect(starter.bind).not.toHaveBeenCalled()
    expect(session.boundSessionId()).toBeNull()
    expect(voiceStart).not.toHaveBeenCalled()
  })
})
