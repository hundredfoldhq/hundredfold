/**
 * What the voice hub needs from the rest of the gateway, as narrow ports, so
 * the hub is exercised with fakes (provider, VAD, engine, clock) and the
 * gateway supplies the real ones in one place (`runtime.ts`).
 */
import type { Reader } from "../calendar/privacy/readable.js";
import { UNKNOWN_BEHIND, type Behind } from "../calendar/privacy/session-people.js";
import type { Engine, JsonObject } from "../shared/types.js";
import type { VoiceDecisionView } from "./decision-voice.js";
import type { SttProvider, TtsProvider, VadStream } from "./provider.js";
import type { ResolvedVoiceConfig } from "../shared/voice-config.js";

/** A running timer's cancel. */
export type CancelTimer = () => void;

export interface VoiceClock {
  now(): number;
  setTimeout(run: () => void, ms: number): CancelTimer;
}

export const systemClock: VoiceClock = {
  now: () => Date.now(),
  setTimeout(run, ms) {
    const timer = setTimeout(run, ms);
    timer.unref?.();
    return () => clearTimeout(timer);
  },
};

/** Who opened an attachment. Another principal never takes one over. */
export type VoicePrincipal =
  /** `reader`: who is behind the socket, under private boards; nobody when it is not said. */
  | { kind: "operator"; reader?: () => Reader; /** Who is behind it, as `session_people` keeps them (call C85); unknown when it is not said. */ behind?: () => Behind }
  | { kind: "member"; userId: string; userSessionId: string };

/** Who a call's decisions are read and answered as, asked again each time: boards and accounts change during a call. */
export function readerOfPrincipal(principal: VoicePrincipal): Reader {
  return (principal.kind === "operator" ? principal.reader?.() : undefined) ?? { kind: "nobody" };
}

/** Who is behind what a principal says: the account of a member, and for the operator's socket whoever its upgrade names. */
export function behindOfPrincipal(principal: VoicePrincipal): Behind {
  if (principal.kind === "member") return [`user:${principal.userId}`];
  return principal.behind?.() ?? UNKNOWN_BEHIND;
}

export function samePrincipal(a: VoicePrincipal, b: VoicePrincipal): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind === "operator" || (b.kind === "member" && a.userId === b.userId);
}

/** The little of a WebSocket the hub uses. */
export interface VoiceSocket {
  readonly readyState: number;
  send(data: string | Buffer): void;
  close(code?: number, reason?: string): void;
  /** A ws protocol ping; absent from stand-ins that cannot send one. */
  ping?(): void;
  /** End the connection at once, without a closing handshake (a dead peer will never answer one). */
  terminate?(): void;
}

export interface VoiceProviderSet {
  stt: SttProvider;
  tts: TtsProvider;
  createVad(): VadStream;
}

/** How one spoken message reaches a session's engine. */
export type VoiceDeliveryMode =
  /** Behind whatever is running; the turn is not cut. */
  | "queue"
  /** Into the running turn at its next step. */
  | "steer"
  /** Cut the running turn (the existing "send now"). Only ever when nothing long runs. */
  | "interrupt";

export interface VoiceDelivery {
  sessionId: string;
  /** What the person said: stored, shown, and queued as the message. */
  text: string;
  /** Engine-only instructions ahead of the text; never stored. May be empty. */
  envelope: string;
  /** Facts stored on the user message under `meta.voice`. */
  meta: JsonObject;
  mode: VoiceDeliveryMode;
  /** The operator sent it themselves (as opposed to a member). */
  operator: boolean;
  /** Who is behind the words, recorded with the chat they go into (call C85). Absent is `unknown`. */
  behind?: Behind;
  /** Accept the message and start no turn for it: its queue row runs after the restart. For a shutdown. */
  afterRestart?: boolean;
}

export interface VoiceDeliveryResult {
  messageId: string;
}

/** An assistant reply the engine wrote on its own, as the hub reads it back from the store. */
export interface StoredReply {
  id: string;
  content: string;
}

export interface VoiceLog {
  info(message: string): void;
  warn(message: string): void;
  /** Per-frame and per-chunk detail; off at the gateway's default level. */
  debug(message: string): void;
  /** Whether `debug` writes anything; absent means it may. */
  debugEnabled?(): boolean;
}

/** What answering one decision by voice came to, as the call needs it. */
export type DecisionAnswerResult =
  | { ok: true }
  | { ok: false; code: string; resolved?: { state: "answered" | "withdrawn"; by?: string } };

/** Answering the decisions the attached session asked, for the operator on the call. */
export interface VoiceDecisionPort {
  /** Record the operator's spoken answer (surface `voice`) exactly as a click is. Never throws. */
  answer(decisionId: string, body: { option: number } | { text: string }, reader: Reader, behind?: Behind): DecisionAnswerResult;
  /** The decision the session already has open, as the call reads it; null when there is none this reader may hear. Never throws. */
  openFor(sessionId: string, reader: Reader): VoiceDecisionView | null;
  /** Whether this reader may hear of the decision now: asked of one that arrives, or that a call holds, each time. */
  readable(decisionId: string, reader: Reader): boolean;
}

export interface VoiceHubDeps {
  /** The live resolved config, or null while voice is off. */
  config(): ResolvedVoiceConfig | null;
  /** The speech providers for a config. Called once per config the hub sees. */
  providers(config: ResolvedVoiceConfig): VoiceProviderSet;
  getSession(sessionId: string): { id: string; engine: string } | undefined;
  /** Whether the operator on a call may read its session, as it stands now: a session can come to carry private content during the call. Absent: they may. */
  mayHear?(sessionId: string, reader: Reader): boolean;
  getEngine(name: string): Engine | undefined;
  /** Whether a turn is running in the session now. */
  turnRunning(sessionId: string, engine: Engine): boolean;
  /** Hand a final transcript to the session as an ordinary user message. */
  deliver(delivery: VoiceDelivery): Promise<VoiceDeliveryResult>;
  /** Whether something said earlier still waits for a turn of its own, so nothing newer may be steered past it. Absent: nothing does. */
  speechWaiting?(sessionId: string): boolean;
  mergeMessageMeta(messageId: string, patch: JsonObject): void;
  /** The stored assistant message a reply written since `sinceMs` became. */
  findReplyMessageId(sessionId: string, sinceMs: number): string | undefined;
  /** Replies the engine wrote on its own (no gateway turn streamed them) stored after `sinceMs`, oldest first. */
  externalRepliesSince(sessionId: string, sinceMs: number): StoredReply[];
  /**
   * A voice conversation ended on a session. A session made for a spoken start
   * that never received a message is deleted here, server-side, so a closed
   * tab leaves nothing behind. Absent: nothing is discarded.
   */
  discardIfEmptySpokenStart?(sessionId: string): void;
  /** Absent: a call does not read or take decisions. */
  decisions?: VoiceDecisionPort;
  clock: VoiceClock;
  log: VoiceLog;
  newId(): string;
  /** Strips any provider key from text that is about to be sent to a client. Absent: text is sent as is. */
  redact?(text: string): string;
}
