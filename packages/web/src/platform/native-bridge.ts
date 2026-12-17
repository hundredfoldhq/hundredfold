export interface NativeGatewayTarget { origin: string }
export interface NativeHeader { name: string; value: string }
export interface NativeRequestInput {
  target: NativeGatewayTarget
  method: string
  path: string
  headers: NativeHeader[]
  bodyBase64?: string
}
export interface NativeResponsePayload {
  status: number
  headers: NativeHeader[]
  bodyBase64: string
}
export type NativeStreamInput =
  | { action: "open"; target: NativeGatewayTarget; path: string }
  | { action: "send"; streamId: string; text?: string; bytesBase64?: string }
  | { action: "close"; streamId: string }
export type NativeStreamEvent =
  | { event: "opened"; streamId: string }
  | { event: "message"; streamId: string; text?: string; bytesBase64?: string }
  | { event: "closed"; streamId: string; code?: number; reason: string }
  | { event: "failed"; streamId: string; code: string; message: string }

/** Why `voice_start` refused. The shell answers with one of these codes, as a string or `{ code }`. */
export type NativeVoiceErrorCode = "permission-denied" | "not-paired" | "unsupported" | "voice-busy" | "invalid-path" | "invalid-request" | "transport-failed" | "voice-cancelled" | "voice-audio-stuck"
/**
 * The one shell-only object on the native voice channel, besides the gateway's
 * forwarded frames: the native session's own state. A gateway never sends it,
 * so it lives here and not in the voice wire protocol.
 */
export interface NativeStateEvent {
  type: "native_state"
  state: "connecting" | "running" | "paused" | "stopped"
  /** With `connecting`, `reconnecting`: the shell lost the connection and is getting it back. */
  reason?: "user" | "notification" | "interruption" | "error" | "socket_closed" | "reconnecting"
  /** The WebSocket close code, present only with `reason: "socket_closed"`. */
  code?: number
  /**
   * With `connecting`, `reconnecting`: the user was being heard when the connection was lost (voice activity,
   * a live partial transcript, push-to-talk held), so what they were saying was not sent. Absent otherwise.
   */
  unsent?: boolean
}
export interface NativeVoiceStartInput {
  target: NativeGatewayTarget
  sessionId: string
  mode: "hands-free" | "push-to-talk"
  /**
   * Identifies this run. The `voice_stop` that carries the same token cancels this start (or ends this run)
   * and no other, so one chat's control cannot cancel another's. Optional: a shell that predates it ignores
   * it, and a start without one is cancelled by any token-less stop.
   */
  token?: string
}
export interface NativeVoiceStopInput {
  /** The `token` of the run being stopped. Without one the shell stops whatever runs, as it always did. */
  token?: string
}

/** The main window's state as the shell reads it from the OS, never inferred from a click. */
export interface NativeWindowState { maximized: boolean; fullscreen: boolean }
/**
 * The desktop shell's window controls, for the page that draws its own title bar (the shell removes the OS one, or
 * on macOS draws it under the page). `onState` calls back each time the window resizes, which is every time its
 * maximised or fullscreen state changes, and resolves to the function that stops listening.
 */
export interface NativeWindowControls {
  minimize(): Promise<void>
  toggleMaximize(): Promise<void>
  close(): Promise<void>
  state(): Promise<NativeWindowState>
  onState(onChange: () => void): Promise<() => void>
}

export interface HundredfoldNativeBridge {
  readonly runtime: "tauri"
  /** The OS the shell runs on, as the shell knows it. Absent on a shell that predates it (the page then reads the browser's own signals). */
  readonly platform?: "macos" | "windows" | "linux" | "ios" | "android"
  pair(input: { target: NativeGatewayTarget; code: string }): Promise<{ origin: string; device: { id: string; name: string } }>
  request(input: NativeRequestInput): Promise<NativeResponsePayload>
  stream(input: NativeStreamInput, onEvent: (event: NativeStreamEvent) => void): Promise<{ streamId: string }>
  forget(input: { target: NativeGatewayTarget }): Promise<{ localRemoved: boolean; remoteRevoked: boolean }>
  /**
   * Whether a pairing outlives the app. `persistent: false` means the shell holds credentials in memory only
   * (a Linux system with no Secret Service keyring), so the person pairs again after a restart.
   * Absent on a shell that predates it.
   */
  credentialStoreStatus?(): Promise<{ persistent: boolean }>
  /**
   * The paired-workspace record, kept in a file the shell syncs to disk. The page's
   * own `localStorage` is written behind the page by the WebView, so a selection made
   * just before the OS ends the app can be lost; this copy has reached the disk when
   * the write resolves. Absent on a shell that predates it.
   */
  readWorkspaceState?(): Promise<string | null>
  writeWorkspaceState?(input: { document: string }): Promise<void>
  /**
   * Native voice mode (the mobile shell only; absent elsewhere, where the web
   * client handles audio itself). Capture and playback run in native code, so
   * audio never passes through JavaScript; the gateway's JSON frames come back
   * to `onFrame` as they were sent. Contract: contracts/native-voice.md.
   */
  voiceStart?(input: NativeVoiceStartInput, onFrame: (frame: unknown) => void): Promise<{ ok: boolean }>
  voiceStop?(input?: NativeVoiceStopInput): Promise<{ ok: boolean }>
  voicePtt?(input: { down: boolean }): Promise<{ ok: boolean }>
  /**
   * A tap on the decision confirmation's Yes, No or Cancel, sent to the gateway as a `decision_reply` frame (absent on
   * a shell that predates it: the panel then shows the words to say instead of buttons).
   */
  voiceDecisionReply?(input: { decisionId: string; reply: "yes" | "no" | "cancel" }): Promise<{ ok: boolean }>
  /** Pause / resume voice mode as a headset press does (absent on a shell that predates them). */
  voicePause?(): Promise<{ ok: boolean }>
  voiceResume?(): Promise<{ ok: boolean }>
  voiceStatus?(): Promise<{ running: boolean; state: string }>
  /** The desktop shell's window controls (absent on mobile, and on a shell that predates them, which keeps the OS title bar). */
  readonly windowControls?: NativeWindowControls
}

declare global {
  interface Window { __HUNDREDFOLD_NATIVE__?: HundredfoldNativeBridge }
}

/**
 * The most a native `request` returns: the shell reads the whole response into memory as base64 and refuses one
 * larger. It is `MAX_RESPONSE_BYTES` in the shell's `commands.rs` (a test keeps the two equal). A read of a gateway
 * file past this fails in the shell, so a viewer must not try one.
 */
export const NATIVE_MAX_RESPONSE_BYTES = 32 * 1024 * 1024

/**
 * The largest file the desktop and mobile app can upload. The shell reads a request body into memory as base64 in one
 * message and refuses one larger, so a bigger attachment would only fail to send with no reason shown. It is
 * `MAX_UPLOAD_BYTES` in the shell's `commands.rs` (a test keeps the two equal). The gateway itself takes 50 MB, so a
 * browser has no limit of its own here; only a native shell is held to this.
 */
export const NATIVE_MAX_UPLOAD_BYTES = 8 * 1024 * 1024

export function nativeBridge(): HundredfoldNativeBridge | undefined {
  return typeof window === "undefined" ? undefined : window.__HUNDREDFOLD_NATIVE__
}
