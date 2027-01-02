/**
 * Gateway-facing view of the neutral wire protocol.
 *
 * The CLI build replaces this module's generated declaration with the complete
 * neutral declaration so the published package remains self-contained while
 * source builds still compile against the single workspace contract.
 */
export type {
  ChatChangedEvent,
  ChatChangeAction,
  ChatDeltaEvent,
  ChatDeltaType,
  ChatStateWire,
  CompanyChangedEvent,
  GatewayEmit,
  GatewayEvent,
  GatewayEventMap,
  GatewayEventName,
} from "@hundredfold/gateway-events";

// The frames a board member's socket is sent of their own chats: the gateway builds them from these, and the browser's guard accepts these fields only.
export { CHAT_CHANGE_ACTIONS, CHAT_DELTA_TYPES } from "@hundredfold/gateway-events";

// The comment token rules (`@` and `~` tags): one implementation the page shares.
export { parseSessionTags, SESSION_TAG_LENGTH, withoutCode } from "@hundredfold/gateway-events";

// Voice mode wire protocol (specs/009-voice-mode/contracts/voice-socket.md). The
// constants are runtime values: in the published build this module is replaced by
// the embedded protocol runtime, which exports them too.
export {
  VOICE_AUDIO_HEADER_BYTES,
  VOICE_AUDIO_KIND,
  VOICE_CLOSE,
  VOICE_INPUT_SAMPLE_RATE,
  VOICE_KEEPALIVE_MS,
  VOICE_MAX_INPUT_FRAME_BYTES,
  VOICE_OUTPUT_SAMPLE_RATE,
  VOICE_PROTOCOL_VERSION,
  VOICE_SPEED_DEFAULT,
  VOICE_SPEED_MAX,
  VOICE_SPEED_MIN,
} from "@hundredfold/gateway-events";
export type {
  VoiceBackgrounding,
  VoiceBackgroundFrame,
  VoiceClientFrame,
  VoiceDecisionChoice,
  VoiceDecisionFrame,
  VoiceDecisionPhase,
  VoiceDecisionReplyFrame,
  VoiceDetachReason,
  VoiceDetachedFrame,
  VoiceErrorCode,
  VoiceErrorFrame,
  VoiceHoldingFrame,
  VoiceKeepaliveFrame,
  VoiceMessageMeta,
  VoiceMetricsFrame,
  VoiceMissedFrame,
  VoiceMode,
  VoicePlaybackIssueFrame,
  VoiceReadyFrame,
  VoiceSegmentEndFrame,
  VoiceSegmentStartFrame,
  VoiceServerFrame,
  VoiceStopPlaybackFrame,
  VoiceTranscriptFrame,
  VoiceTurnFrame,
  VoiceTurnState,
  VoiceVadFrame,
} from "@hundredfold/gateway-events";

// A person's note's live connection (specs/025-notes-canvas): the frames, the notices and the close codes, which the
// gateway and the page both build on.
export {
  NOTE_CLOSE,
  NOTE_FRAME,
  NOTE_MAX_UPDATE_BYTES,
  NOTE_PROTOCOL_VERSION,
  NOTE_QUERY,
  NOTE_SILENCE_MS,
  noteFrame,
  noticeFrame,
  readNoteFrame,
} from "@hundredfold/gateway-events";
export type { NoteNotice, NotePresence, NoteUnplaced } from "@hundredfold/gateway-events";

// A custom app in a person's note (specs/025-notes-canvas, plan.md P12): one judge of what is plain, which the apps' own id
// rule, the gateway's check of a note and the page all ask.
export { APP_BLOCK, APP_ID_PATTERN, appLine, appPlace, isAppId, isAppPart, isAppPath, isAppSize, readAppLine } from "@hundredfold/gateway-events";
export type { AppPart, AppPlace } from "@hundredfold/gateway-events";
