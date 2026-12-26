/**
 * Voice mode wire protocol for `/ws/voice/:sessionId`. JSON text frames carry
 * control; binary frames carry audio only. Contract:
 * specs/009-voice-mode/contracts/voice-socket.md.
 *
 * Up (client → gateway) audio: PCM16LE mono at `ready.input.sampleRate`
 * (16 kHz) in 20 ms frames, continuous while voice mode is on (hands-free) or
 * between `ptt_down` and `ptt_up` (push-to-talk). The gateway owns voice
 * activity detection.
 * Down (gateway → client) audio: a {@link VOICE_AUDIO_HEADER_BYTES}-byte
 * header (`u8 kind = VOICE_AUDIO_KIND`, `u8 reserved`, `u16 seq`,
 * `u32 segmentId`, little-endian) followed by PCM16LE mono at
 * `ready.output.sampleRate` (24 kHz).
 */

export const VOICE_PROTOCOL_VERSION = 1
export const VOICE_AUDIO_KIND = 1
export const VOICE_AUDIO_HEADER_BYTES = 8
export const VOICE_INPUT_SAMPLE_RATE = 16_000
export const VOICE_OUTPUT_SAMPLE_RATE = 24_000
/** The speaking-rate multiplier for spoken replies (`voice.tts.speed`): 1 is the voice's natural pace. */
export const VOICE_SPEED_MIN = 0.5
export const VOICE_SPEED_MAX = 2
export const VOICE_SPEED_DEFAULT = 1
/** The named speeds the settings offer; any value in range is accepted from the config file. */
export const VOICE_SPEED_PRESETS = [
  { label: "Slower", speed: 0.8 },
  { label: "Normal", speed: 1 },
  { label: "Faster", speed: 1.25 },
  { label: "Fastest", speed: 1.5 },
] as const
/** Largest binary frame a client may send. */
export const VOICE_MAX_INPUT_FRAME_BYTES = 4096
/**
 * How often the gateway sends a `keepalive` frame while a client is attached.
 * Browsers cannot see protocol-level ws pings, so a client that wants to notice
 * a half-open connection needs a message it can observe.
 */
export const VOICE_KEEPALIVE_MS = 10_000

/** How long a client waits for any message after a `ping` before it takes the connection for lost. */
export const VOICE_PING_TIMEOUT_MS = 3_000

/**
 * Getting a lost connection back. The wait before each attempt to reconnect, by attempt (the last one repeats),
 * and how long after the loss a client stops trying and ends voice mode. Web and native use the same values
 * (`session.rs` mirrors them); the give-up is well inside the gateway's ten-minute resume window.
 */
export const VOICE_RECONNECT_BACKOFF_MS = [250, 1_000, 2_000, 4_000, 8_000, 10_000] as const
export const VOICE_RECONNECT_GIVE_UP_MS = 120_000
/** How long a reconnect attempt has to get `ready`, counted from the dial; then it counts as failed. */
export const VOICE_READY_TIMEOUT_MS = 10_000

export type VoiceMode = "hands-free" | "push-to-talk"
export type VoiceClientKind = "web" | "native"

/** How the session's engine treats long work when the user talks over a running turn. */
export type VoiceBackgrounding =
  /** Long foreground work moves to the background and keeps running. */
  | "native"
  /** Long work keeps running; the utterance is read at the engine's next step. */
  | "steer"
  /** Long work keeps running; the utterance waits for the turn to end. */
  | "none"

export type VoiceTurnState = "idle" | "thinking" | "working" | "speaking"

// ── client → gateway ─────────────────────────────────────────────────────────

export interface VoiceHelloFrame {
  type: "hello"
  protocol: number
  mode: VoiceMode
  client: VoiceClientKind
}

export interface VoicePttFrame {
  type: "ptt_down" | "ptt_up"
}

/** The client's onset detector fired over playback; playback has already stopped. */
export interface VoiceBargeInFrame {
  type: "barge_in"
  /** The segment that was playing, or null when none was. */
  segmentId: number | null
  /** Milliseconds of that segment actually played. */
  playedMs: number
}

/** A segment finished playing in full. */
export interface VoicePlayedFrame {
  type: "played"
  segmentId: number
}

/**
 * What a client says when audio it was given is not coming out of its output, so the gateway log can say
 * why a reply was not heard. Additive: a gateway that predates it ignores the frame.
 */
export interface VoicePlaybackIssueFrame {
  type: "playback_issue"
  /** `stalled`: queued audio is not playing; `restarted`: the client restarted its output; `failed`: it gave up; `recovered`: playback moved again. */
  kind: "stalled" | "restarted" | "failed" | "recovered"
  /** The segment under the playback head, or null when none was. */
  segmentId: number | null
  /** How long queued audio went without playing. */
  stalledMs: number
  /** Audio queued and not yet played. */
  pendingMs: number
  /** Short `key=value` facts about the output (its state, route, underruns); never reply or transcript text. */
  detail: string
}

/** The client is back after the device suspended it. */
export interface VoiceResumeFrame {
  type: "resume"
  suspendedMs: number
}

export interface VoiceByeFrame {
  type: "bye"
}

/**
 * Is this connection still alive? Sent when the client has a reason to doubt it (the device's network changed)
 * and only to a gateway whose `ready` said `ping: true`. The gateway answers with a `pong` carrying the same `id`
 * at once; a client that hears nothing at all for {@link VOICE_PING_TIMEOUT_MS} takes the connection for lost.
 */
export interface VoicePingFrame {
  type: "ping"
  id: number
}

/**
 * The client's tap on one of the buttons shown while a spoken decision awaits its confirmation. The gateway
 * handles it exactly as the spoken word. A reply for a decision that is not in the `confirm` phase, or is not the
 * pending one, is ignored (a tap can race an answer from elsewhere), and is never an error frame. Additive: a
 * gateway that predates it ignores the frame, so the spoken yes still works.
 */
export interface VoiceDecisionReplyFrame {
  type: "decision_reply"
  decisionId: string
  reply: "yes" | "no" | "cancel"
}

export type VoiceClientFrame =
  | VoiceHelloFrame
  | VoicePttFrame
  | VoiceBargeInFrame
  | VoicePlayedFrame
  | VoicePlaybackIssueFrame
  | VoiceResumeFrame
  | VoiceByeFrame
  | VoicePingFrame
  | VoiceDecisionReplyFrame

// ── gateway → client ─────────────────────────────────────────────────────────

/** Parameters of the client's playback-stopping onset detector. */
export interface VoiceOnsetSettings {
  /** RMS threshold, 0..1. */
  threshold: number
  /** How long the level must hold before playback stops. */
  minSpeechMs: number
}

/** Soft sound cues while the assistant thinks or runs a tool (`voice.cues`). */
export interface VoiceCueSettings {
  enabled: boolean
  /** 0..1. */
  volume: number
}

export interface VoiceReadyFrame {
  type: "ready"
  protocol: number
  sessionId: string
  input: { encoding: "pcm16"; sampleRate: number }
  output: { encoding: "pcm16"; sampleRate: number }
  stt: { provider: string; partials: boolean }
  /** `off`: nothing will be spoken in this call, and why. Replies stay as text. */
  tts: { provider: string; voice: string | null; off?: string }
  onset: VoiceOnsetSettings
  /** Absent from a gateway that predates cues: the client then uses its own defaults. */
  cues?: VoiceCueSettings
  backgrounding: VoiceBackgrounding
  limits: { maxUtteranceSeconds: number }
  /**
   * The gateway sends a `keepalive` frame this often. A client may treat the
   * connection as lost when nothing at all has arrived for a few intervals.
   * Absent from gateways that predate keepalives: no watchdog then.
   */
  keepaliveMs?: number
  /** The gateway answers a `ping` frame with a `pong`. Absent from gateways that predate it: never send them one. */
  ping?: boolean
}

/** The answer to a client's `ping`, sent at once. */
export interface VoicePongFrame {
  type: "pong"
  id: number
}

/** Sent every `ready.keepaliveMs` so a client can tell a quiet connection from a dead one. Carries no state. */
export interface VoiceKeepaliveFrame {
  type: "keepalive"
}

/** The gateway's voice activity state, for the UI. */
export interface VoiceVadFrame {
  type: "vad"
  speaking: boolean
}

export interface VoiceTranscriptFrame {
  type: "transcript"
  utteranceId: string
  text: string
  final: boolean
}

/**
 * Stop playing now and drop what is buffered. `speech`: the gateway heard speech over playback before the client's
 * onset detector did. `new_reply`: a newer reply is about to be spoken, so the older one, or a tool call's description
 * still playing, is abandoned.
 */
export interface VoiceStopPlaybackFrame {
  type: "stop_playback"
  reason: "speech" | "new_reply"
}

export interface VoiceTurnFrame {
  type: "turn"
  state: VoiceTurnState
  /** The tool running, when `state` is `working`. */
  tool?: string
}

export interface VoiceSegmentStartFrame {
  type: "segment_start"
  segmentId: number
  /** The assistant message the sentence belongs to, when known. */
  messageId: string | null
  /** The speakable text of the sentence. */
  text: string
}

export interface VoiceSegmentEndFrame {
  type: "segment_end"
  segmentId: number
}

/** A holding line is being spoken, with no model turn behind it. */
export interface VoiceHoldingFrame {
  type: "holding"
  text: string
}

export interface VoiceBackgroundFrame {
  type: "background"
  taskId: string
  description: string | null
}

/** Replies that finished while the client was suspended; their speech follows. */
export interface VoiceMissedFrame {
  type: "missed"
  messageIds: string[]
}

export interface VoiceMetricsFrame {
  type: "metrics"
  utteranceId: string
  /** End of speech to final transcript. */
  sttMs: number
  /** Final transcript to the first audio byte sent for the reply. */
  ttfaMs: number | null
}

export type VoiceErrorCode =
  | "bad_frame"
  | "utterance_too_long"
  | "stt_failed"
  | "tts_failed"
  | "dispatch_failed"
  | "speech_unavailable"
  | "internal"

export interface VoiceErrorFrame {
  type: "error"
  code: VoiceErrorCode
  message: string
  utteranceId?: string
}

/** `ended`: the assistant hung up at the user's request (the `end_voice_call` tool), after saying goodbye. */
export type VoiceDetachReason = "taken_over" | "session_gone" | "disabled" | "access_lost" | "shutdown" | "ended"

export interface VoiceDetachedFrame {
  type: "detached"
  reason: VoiceDetachReason
}

/** What a spoken decision is waiting for. */
export type VoiceDecisionPhase = "listening" | "confirm" | "idle"

/** The choice a confirmation asks about: an option (number and label), or the operator's own words. */
export interface VoiceDecisionChoice {
  option: number | null
  label: string | null
  text: string | null
}

/**
 * A decision asked by the attached session is being answered by voice (`specs/012-decision-prompts/contracts/voice.md`).
 * `listening`: the options were read out and the next utterance is taken as the answer. `confirm`: `choice` awaits a
 * yes, a no or a cancel, spoken or tapped. `idle`: nothing is pending (it was sent, cancelled, answered elsewhere or
 * withdrawn; `resolved` and `by` say which when the decision was resolved). Additive: a client that does not know
 * the frame ignores it and the spoken words still work.
 */
export interface VoiceDecisionFrame {
  type: "decision"
  decisionId: string
  phase: VoiceDecisionPhase
  question: string
  choice?: VoiceDecisionChoice
  resolved?: "answered" | "withdrawn"
  /** Who answered, when `resolved` is `answered`: `operator`, or a member's name. */
  by?: string
}

export type VoiceServerFrame =
  | VoiceReadyFrame
  | VoiceVadFrame
  | VoiceTranscriptFrame
  | VoiceStopPlaybackFrame
  | VoiceTurnFrame
  | VoiceSegmentStartFrame
  | VoiceSegmentEndFrame
  | VoiceHoldingFrame
  | VoiceBackgroundFrame
  | VoiceMissedFrame
  | VoiceMetricsFrame
  | VoiceErrorFrame
  | VoiceDetachedFrame
  | VoiceKeepaliveFrame
  | VoicePongFrame
  | VoiceDecisionFrame

/** WebSocket close codes the gateway uses on `/ws/voice`. */
export const VOICE_CLOSE = {
  protocolError: 4400,
  accessLost: 4401,
  sessionGone: 4404,
  inUse: 4409,
  limit: 4429,
} as const

/** Voice facts stored under `meta.voice` on a message. */
export interface VoiceMessageMeta {
  /** User message: the utterance, STT provider id and captured audio length. */
  utteranceId?: string
  sttProvider?: string
  audioMs?: number
  /** Assistant message: what was actually heard, whether the user cut it off, time to first audio. */
  spokenText?: string
  interrupted?: boolean
  ttfaMs?: number
}
