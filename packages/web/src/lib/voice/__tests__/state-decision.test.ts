import { describe, expect, it } from "vitest"
import type { VoiceServerFrame } from "@hundredfold/gateway-events"
import { INITIAL_VOICE_STATE, voiceReducer, type VoiceUiState } from "../state"

const READY: VoiceServerFrame = {
  type: "ready", protocol: 1, sessionId: "s", input: { encoding: "pcm16", sampleRate: 16000 }, output: { encoding: "pcm16", sampleRate: 24000 },
  stt: { provider: "local", partials: true }, tts: { provider: "local", voice: null },
  onset: { threshold: 0.02, minSpeechMs: 250 }, backgrounding: "native", limits: { maxUtteranceSeconds: 60 },
}

function after(...frames: VoiceServerFrame[]): VoiceUiState {
  const connecting = voiceReducer(INITIAL_VOICE_STATE, { type: "connecting", mode: "hands-free" })
  return [READY, ...frames].reduce((s, frame) => voiceReducer(s, { type: "frame", frame, now: 1 }), connecting)
}

const ID = "dec_000000000001"
const CHOICE = { option: 2, label: "Everyone at once", text: null }

describe("a decision being answered by voice", () => {
  it("is listening after the read-out, then confirming a choice", () => {
    expect(after({ type: "decision", decisionId: ID, phase: "listening", question: "Which?" }).decision)
      .toEqual({ decisionId: ID, phase: "listening", question: "Which?", choice: null, by: null })
    expect(after(
      { type: "decision", decisionId: ID, phase: "listening", question: "Which?" },
      { type: "decision", decisionId: ID, phase: "confirm", question: "Which?", choice: CHOICE },
    ).decision).toEqual({ decisionId: ID, phase: "confirm", question: "Which?", choice: CHOICE, by: null })
  })

  it("keeps the choice it was sent with, and says who answered", () => {
    const state = after(
      { type: "decision", decisionId: ID, phase: "confirm", question: "Which?", choice: CHOICE },
      { type: "decision", decisionId: ID, phase: "idle", question: "Which?", choice: CHOICE, resolved: "answered", by: "operator" },
    )
    expect(state.decision).toEqual({ decisionId: ID, phase: "answered", question: "Which?", choice: CHOICE, by: "operator" })
  })

  it("shows a decision answered elsewhere as answered by whoever did, and a withdrawn one as withdrawn", () => {
    expect(after(
      { type: "decision", decisionId: ID, phase: "confirm", question: "Which?", choice: CHOICE },
      { type: "decision", decisionId: ID, phase: "idle", question: "Which?", resolved: "answered", by: "Dana" },
    ).decision).toEqual({ decisionId: ID, phase: "answered", question: "Which?", choice: null, by: "Dana" })
    expect(after(
      { type: "decision", decisionId: ID, phase: "listening", question: "Which?" },
      { type: "decision", decisionId: ID, phase: "idle", question: "Which?", resolved: "withdrawn" },
    ).decision).toMatchObject({ phase: "withdrawn" })
  })

  it("is gone after a cancel, which is an idle frame with no resolution", () => {
    expect(after(
      { type: "decision", decisionId: ID, phase: "confirm", question: "Which?", choice: CHOICE },
      { type: "decision", decisionId: ID, phase: "idle", question: "Which?" },
    ).decision).toBeNull()
  })

  it("is not ended by a late idle frame for an earlier decision", () => {
    const state = after(
      { type: "decision", decisionId: "dec_000000000002", phase: "confirm", question: "Next?", choice: CHOICE },
      { type: "decision", decisionId: ID, phase: "idle", question: "Which?", resolved: "answered", by: "operator" },
    )
    expect(state.decision).toMatchObject({ decisionId: "dec_000000000002", phase: "confirm" })
  })

  it("is dropped when the connection is lost, since the gateway tells a client that comes back where it stands", () => {
    const state = after({ type: "decision", decisionId: ID, phase: "confirm", question: "Which?", choice: CHOICE })
    expect(voiceReducer(state, { type: "reconnecting", unsent: false }).decision).toBeNull()
    expect(voiceReducer(state, { type: "stopped" }).decision).toBeNull()
  })

  it("ignores a confirmation that names no choice", () => {
    expect(after({ type: "decision", decisionId: ID, phase: "confirm", question: "Which?" }).decision).toBeNull()
  })
})
