/**
 * What happens between a person starting to speak over the assistant and the
 * words (or the lack of them) that follow (FR-009, FR-010). Playback stops at
 * once and the heard part is kept; the next final then decides: words go to the
 * session as the next message, no words resume speaking from the first sentence
 * not heard.
 *
 * Speech that begins while a reply is on its way but before any of it plays (the
 * person paused, their words went to the session, and they carried on) is the
 * same interruption one step earlier: nothing is cut, the reply is held back
 * unspoken, and the final decides the same way.
 */
import type { VoiceClock, CancelTimer } from "./hub-types.js";
import type { ReplyVoice } from "./reply-voice.js";
import { silentTracer, type Tracer } from "./trace.js";

/** How long a stopped reply waits for an utterance to follow before it carries on: a cough the VAD never heard. */
export const BARGE_IN_GRACE_MS = 1500;

/** How long a client that stopped its own playback goes on dropping what it is sent (the native client's interruption guard). */
export const CLIENT_GUARD_MS = 400;

export interface BargeInState {
  /** What the person heard of the reply before talking over it. */
  heard: string;
  /** The sentences to speak again from if nothing was said. */
  unheard: string[];
  /** The utterance that belongs to this interruption, once there is one. */
  utteranceId: string | null;
  /** Nothing was playing: the reply on its way was held back before any of it was heard, not cut. */
  held?: boolean;
}

export interface BargeInOptions {
  voice: ReplyVoice;
  clock: VoiceClock;
  enabled: boolean;
  trace?: Tracer;
}

export class BargeIn {
  private state: BargeInState | null = null;
  private cancelGrace: CancelTimer | null = null;
  private cancelFlush: CancelTimer | null = null;
  private readonly trace: Tracer;
  /** Diagnostics only: what started the interruption in progress, and when. */
  private origin: { by: "client" | "gateway"; at: number } | null = null;

  constructor(private readonly options: BargeInOptions) {
    this.trace = options.trace ?? silentTracer;
  }

  get active(): boolean {
    return this.state !== null;
  }

  /** The client's onset detector fired and playback there has stopped. */
  fromClient(segmentId: number | null, playedMs: number): void {
    if (!this.options.enabled || this.state) {
      this.trace.info("barge_in_ignored", { by: "client", reason: !this.options.enabled ? "disabled" : "already_active", segment: segmentId });
      if (!this.options.enabled) this.clientFlushed();
      return;
    }
    // Over a tool call's summary alone nothing is cut: a reply still on its way is held for the words, as before any of it plays.
    if (this.options.voice.silenceLoneSummary(segmentId)) {
      if (!this.options.voice.replyPending()) return;
      this.hold();
      this.startGrace();
      return;
    }
    if (segmentId === null && !this.options.voice.speaking()) {
      this.trace.info("barge_in_ignored", { by: "client", reason: "nothing_playing", segment: segmentId });
      return;
    }
    this.begin(segmentId, playedMs, "client");
  }

  /**
   * Speech began. Over playback that is a barge-in the gateway heard first; with a reply on its way and nothing
   * playing yet, that reply is held back until the words are known. Either way it claims the interruption.
   */
  utteranceStarted(id: string, speakingNow: boolean, replyPending = false): void {
    if (!this.options.enabled) return;
    if (!this.state && speakingNow) this.begin(null, 0, "gateway");
    else if (!this.state && replyPending) this.hold();
    if (this.state && this.state.utteranceId === null) {
      this.state.utteranceId = id;
      this.trace.info("barge_in_claimed", { utterance: id, since_begin_ms: this.sinceBegin() });
      this.stopGrace();
    }
  }

  /**
   * A reply began (a turn started) while the person is already speaking: it is held back for that utterance, as if
   * they had started speaking with it on its way.
   */
  replyStartedDuring(id: string): void {
    if (!this.options.enabled || this.state) return;
    this.hold();
    this.state!.utteranceId = id;
    this.trace.info("barge_in_claimed", { utterance: id, since_begin_ms: this.sinceBegin() });
  }

  /** The utterance had no words, or failed: carry on speaking. */
  emptyFinal(id: string): void {
    if (this.state?.utteranceId === id) this.resume();
  }

  utteranceFailed(id: string): void {
    this.emptyFinal(id);
  }

  /** Words came: the interruption is what they answer. */
  takeForWords(): BargeInState | null {
    const state = this.state;
    if (state) {
      this.trace.info("barge_in_words", {
        utterance: state.utteranceId, heard_chars: state.heard.length, unheard_sentences: state.unheard.length, held: state.held === true,
        since_begin_ms: this.sinceBegin(), outcome: "new_message",
      });
    }
    this.state = null;
    this.origin = null;
    this.stopGrace();
    return state;
  }

  clear(): void {
    if (this.state) this.trace.info("barge_in_cleared", { since_begin_ms: this.sinceBegin() });
    this.state = null;
    this.origin = null;
    this.stopGrace();
    this.cancelFlush?.();
    this.cancelFlush = null;
  }

  /**
   * With barge-in off a client may stop its playback all the same. Everything it was sent is lost to it, and so is what
   * starts while its guard is open, so that is settled once the guard is over: what waits until then is heard.
   */
  private clientFlushed(): void {
    this.cancelFlush?.();
    this.cancelFlush = this.options.clock.setTimeout(() => {
      this.cancelFlush = null;
      this.options.voice.playbackFlushed();
    }, CLIENT_GUARD_MS);
  }

  private sinceBegin(): number | undefined {
    return this.origin ? this.options.clock.now() - this.origin.at : undefined;
  }

  private begin(segmentId: number | null, playedMs: number, by: "client" | "gateway"): void {
    const cut = this.options.voice.cutPlayback(segmentId, playedMs);
    this.state = { heard: cut.heard, unheard: cut.unheard, utteranceId: null };
    this.origin = { by, at: this.options.clock.now() };
    this.trace.info("barge_in_begin", { by, segment: segmentId, played_ms: Math.round(playedMs), heard_chars: cut.heard.length, unheard_sentences: cut.unheard.length, grace_ms: BARGE_IN_GRACE_MS });
    this.startGrace();
  }

  private startGrace(): void {
    this.cancelGrace = this.options.clock.setTimeout(() => this.noUtteranceFollowed(), BARGE_IN_GRACE_MS);
  }

  /** Hold back the reply on its way: nothing is playing, so nothing is cut and the client is not told to stop. */
  private hold(): void {
    this.options.voice.holdForSpeech();
    this.state = { heard: "", unheard: [], utteranceId: null, held: true };
    this.origin = { by: "gateway", at: this.options.clock.now() };
    this.trace.info("barge_in_begin", { by: "gateway", held: true, segment: null, played_ms: 0, heard_chars: 0, unheard_sentences: 0 });
  }

  private noUtteranceFollowed(): void {
    this.cancelGrace = null;
    if (this.state && this.state.utteranceId === null) {
      this.trace.info("barge_in_grace_expired", { by: this.origin?.by, waited_ms: this.sinceBegin() });
      this.resume();
    }
  }

  private resume(): void {
    const state = this.state;
    if (state) this.trace.info("barge_in_resume", { by: this.origin?.by, utterance: state.utteranceId, replay_sentences: state.unheard.length, held: state.held === true, since_begin_ms: this.sinceBegin(), outcome: "resume_speaking" });
    this.state = null;
    this.origin = null;
    this.stopGrace();
    if (state) this.options.voice.resumePlayback(state.unheard);
  }

  private stopGrace(): void {
    this.cancelGrace?.();
    this.cancelGrace = null;
  }
}
