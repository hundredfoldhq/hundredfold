import { voiceLog } from "@/lib/voice-log"
import { INITIAL_VOICE_STATE, voiceReducer, type VoiceAction, type VoiceUiState } from "./state"

/**
 * How a controller on a chat that does not exist yet gets one: the first tap creates the session, and the
 * conversation attaches to it. `create` only makes the session. `bind` is called once the controller knows its run is
 * still live, before the conversation attaches: the pane moves onto the chat then, never earlier. `discard` is for a
 * session that was created after the run had already ended; it was never bound.
 */
export interface VoiceSessionStarter {
  create(): Promise<string>
  bind(sessionId: string, controller: VoiceController): void
  discard(sessionId: string): void
}

/** What the composer control drives. The browser session and the native shell's session both implement it. */
export interface VoiceController {
  getSnapshot(): VoiceUiState
  /** The chat the controller is attached to, or null while it is still being created. Absent: the one it was made for. */
  boundSessionId?(): string | null
  subscribe(listener: () => void): () => void
  /** Start voice mode. Call it synchronously inside the tap handler: iOS only allows the microphone and audio there. */
  start(): Promise<void>
  stop(): void
  pttDown(): void
  pttUp(): void
  /** Resume after the device suspended voice mode; also a tap, for the same reason as `start`. */
  resumeFromTap(): Promise<void>
  dismissNotice(): void
  /**
   * A tap on Yes, No or "Cancel, decide later" while a spoken decision awaits its confirmation: the gateway handles it as
   * the spoken word. Absent where the controller cannot send one (the mobile shell's); the spoken words still work there.
   */
  decisionReply?(decisionId: string, reply: "yes" | "no" | "cancel"): void
  /** Forget the backgrounded-work chip's tasks once it has been shown as finished. */
  clearBackground(): void
  /** The control went away with no call running: let go of anything it holds. A running call is not disposed. */
  dispose(): void
}

/** A tiny store: state changes through the reducer, listeners hear about each one. */
export class VoiceStore {
  private state: VoiceUiState = INITIAL_VOICE_STATE
  private readonly listeners = new Set<() => void>()

  get snapshot(): VoiceUiState {
    return this.state
  }

  dispatch(action: VoiceAction): void {
    const next = voiceReducer(this.state, action)
    if (next === this.state) return
    logStateChange(this.state, next, action)
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

/** Status and turn changes only; a change to anything else (a partial transcript) is not worth a line. */
function logStateChange(from: VoiceUiState, to: VoiceUiState, action: VoiceAction): void {
  if (from.status === to.status && from.turn === to.turn && from.error === to.error) return
  voiceLog.info("ui_state", {
    action: action.type === "frame" ? `frame:${action.frame.type}` : action.type,
    status_from: from.status,
    status_to: to.status,
    turn_from: from.turn,
    turn_to: to.turn,
    error_chars: to.error === from.error ? undefined : to.error?.length ?? null,
    needs_tap: to.needsTap,
  })
}
