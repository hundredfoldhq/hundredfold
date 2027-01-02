/**
 * The gateway's half of listening (FR-002, FR-003): continuous client audio goes
 * to the VAD; speech opens an STT stream seeded with the audio from just before
 * speech began; the pause that ends speech asks the stream for its final. In
 * push-to-talk the person marks the boundaries and the VAD does not endpoint.
 *
 * `VadStream` events carry `atMs`, a position in the audio written to the
 * stream. `start.atMs` is where to cut from, with the pre-roll ALREADY taken off
 * (never below 0), so it is not taken off again here; `end.atMs` is where speech
 * stopped, before the trailing silence (speech-sidecar.md, VAD offsets).
 *
 * While the local models load the sidecar client holds the audio (up to `VAD_HOLD_MS`)
 * and the VAD's events for it arrive late, in a burst. The ring therefore keeps that
 * whole window. A start that arrives long after it happened (a catch-up start) is
 * opened but fed nothing live: on its end the utterance is cut from the ring by the
 * event offsets, so two utterances spoken during the load stay apart.
 */
import { VOICE_INPUT_SAMPLE_RATE } from "../shared/gateway-events.js";
import type { SttProvider, SttQuality, SttStream, VadEvent, VadStream } from "./provider.js";
import type { VoiceClock, CancelTimer } from "./hub-types.js";
import { VAD_HOLD_MS } from "./sidecar/client.js";
import { errorField, silentTracer, type TraceFields, type Tracer } from "./trace.js";
import { looksUnfinished } from "./unfinished-speech.js";

/** Bytes of PCM16 mono at the input rate per millisecond. */
const BYTES_PER_MS = (VOICE_INPUT_SAMPLE_RATE * 2) / 1000;
/** Audio kept beyond the pre-roll, for the delay between speech starting and the VAD saying so, when the options name none. */
const DEFAULT_VAD_LAG_MS = 1500;
/** The VAD says speech started only once it has lasted this long, plus a frame or two: that much lag, and a margin. */
const VAD_LAG_MARGIN_MS = 500;

/** How far behind the audio a live VAD's start can be, for a detector that wants `minSpeechMs` of speech first. */
export function vadLagFor(minSpeechMs: number): number {
  return Math.max(DEFAULT_VAD_LAG_MS, minSpeechMs + VAD_LAG_MARGIN_MS);
}
/** Audio after the end of speech that a catch-up utterance is given when the options name no trailing silence. */
const DEFAULT_TAIL_MS = 700;
/** How long a finished utterance waits for its final transcript when its provider names no budget of its own. */
const DEFAULT_FINAL_TIMEOUT_MS = 15_000;
/**
 * The most streams a finished utterance is put to. The audio the capture still holds is sent to a new stream when the
 * newest one runs out its wait (the slower ones are kept: whichever final comes first is used) or when every stream so far
 * has failed; once all are sent, those still working are waited on to `MAX_FINAL_WAIT_MS`. A transient fault (the sidecar restarting, a hosted request dropped or hung) then costs
 * the person a delay instead of their speech.
 */
export const MAX_FINAL_ATTEMPTS = 3;
/**
 * Pause before sending an utterance again after its streams failed, when the provider names none: a failed service is
 * not hit again in the same instant.
 */
const RETRY_DELAY_MS = 1000;
/**
 * The longest a finished utterance is waited on across all its attempts. Below the five minutes a hang-up request waits
 * for pending speech (`END_REQUEST_TTL_MS`), so a hang-up asked for during a long wait is still carried out after it.
 */
export const MAX_FINAL_WAIT_MS = 240_000;

export interface FinishedUtterance {
  id: string;
  text: string;
  audioMs: number;
  /** End of speech to the final transcript. */
  sttMs: number;
  startedAt: number;
  /** How long the person was voiced, from the VAD, without pre-roll or silence; absent in push-to-talk (no VAD) or when the VAD did not say. */
  speechMs?: number;
  /** What the provider reported about its confidence, when it reported any. */
  quality?: SttQuality;
}

export interface CaptureEvents {
  onVad(speaking: boolean): void;
  /** Speech began: a new utterance is being captured. */
  onStart(id: string): void;
  onPartial(id: string, text: string): void;
  onFinal(utterance: FinishedUtterance): void;
  onFailed(id: string): void;
  /** The utterance was dropped: it will have neither a final nor a failure. */
  onDiscard?(id: string): void;
  onTooLong(id: string): void;
}

export interface CaptureOptions {
  stt: SttProvider;
  vad: VadStream;
  language: string;
  prerollMs: number;
  /** Extra silence waited after the VAD's end when the transcript so far looks unfinished; 0 or absent: none. */
  unfinishedHoldMs?: number;
  /**
   * The silence that ends an utterance spoken over the assistant (a barge-in), when longer than the VAD's own. It is
   * asked when the VAD ends an utterance: while it says true, the end is held for the difference. Absent: no extra wait.
   */
  afterInterrupt?: {
    silenceMs: number;
    /** The VAD says speech resumed only after this much voice (its `minSpeechMs`): the hold is that much longer, so a pause of up to `silenceMs` is one utterance. */
    resumeLagMs?: number;
    active(): boolean;
  };
  maxUtteranceMs: number;
  /** The VAD's trailing silence: what a live utterance holds past the end of speech, and a catch-up one is given. */
  tailMs?: number;
  /** How long after speech began the VAD may say so while still live (default 1.5 s); see `vadLagFor`. */
  vadLagMs?: number;
  pushToTalk: boolean;
  clock: VoiceClock;
  newId(): string;
  events: CaptureEvents;
  /** Diagnostic lines; absent: nothing is logged. */
  trace?: Tracer;
}

/** One stream an utterance was sent to. */
interface Attempt {
  /** 1 for the stream the utterance is spoken into, then 2, 3 for the streams it is sent to again. */
  n: number;
  stream: SttStream;
  abort: AbortController;
}

/** One utterance in flight. */
interface Open {
  id: string;
  /**
   * Attempts still working on the final, oldest first. One that fails or loses is taken out before it is aborted, so
   * nothing it says after is heard.
   */
  live: Attempt[];
  /** Every chunk the first stream was given, kept so the utterance can be sent again to a new stream. */
  audio: Buffer[];
  /** Streams opened for the utterance so far. */
  attempts: number;
  startedAt: number;
  endedAt: number | null;
  audioMs: number;
  /** Voiced time summed over the VAD's ends so far (speech that resumes inside a hold adds to it); null when no end has said. */
  speechMs: number | null;
  /** Speech resumed inside a hold and its end has not come: the voiced time so far is a floor, so it is not reported. */
  resumedOpen: boolean;
  partial: string;
  settled: boolean;
  /** The one timer an utterance runs at a time: the newest attempt's wait, or the pause before a retry. */
  cancelTimer: CancelTimer | null;
  /** How long the newest attempt was given; null until the utterance has ended. */
  finalBudgetMs: number | null;
  /** Set while a late start waits for its end: nothing is fed live, the cut is made from the ring at the end. */
  catchUp: { fromByte: number } | null;
}

/** The voiced time to report: none when no end said, or when speech resumed and its end never came (what is summed is then a floor). */
function voicedOf(open: Open): { speechMs?: number } {
  return open.speechMs === null || open.resumedOpen ? {} : { speechMs: Math.round(open.speechMs) };
}

export class UtteranceCapture {
  private readonly ring: Buffer[] = [];
  private ringBytes = 0;
  /** Bytes of client audio written so far, whole stream. */
  private written = 0;
  private capturing: Open | null = null;
  private readonly awaiting = new Set<Open>();
  /** After a cut for length, the rest of that speech is ignored until it ends. */
  private ignoringUntilEnd = false;
  private pttHeld = false;
  private closed = false;
  /** Not listening any more (the connection was lost) while the utterances already heard to their end still await their finals. */
  private stopped = false;
  /** Set while the VAD said speech ended but the words so far look unfinished, so the end is held. */
  private cancelHold: CancelTimer | null = null;

  private readonly trace: Tracer;

  constructor(private readonly options: CaptureOptions) {
    this.trace = options.trace ?? silentTracer;
    options.vad.on((event) => this.onVad(event));
  }

  /** Whether the person is being captured right now. */
  get hearing(): boolean {
    return this.capturing !== null;
  }

  /**
   * The utterance open right now, or null. One whose end is being held in silence (its words look unfinished, or it
   * interrupted the assistant) counts: the person is mid-thought, and speaking again carries it on.
   */
  get hearingId(): string | null {
    return this.capturing?.id ?? null;
  }

  /** Whether an utterance is open or waiting for its transcript: what the person said is not known yet. */
  get inUtterance(): boolean {
    return this.capturing !== null || this.awaiting.size > 0;
  }

  /** Closed, or no longer listening (what was heard to its end is still awaited). */
  private get deaf(): boolean {
    return this.closed || this.stopped;
  }

  /** One frame of client audio. */
  write(pcm: Buffer): void {
    if (this.deaf || (this.options.pushToTalk && !this.pttHeld)) return;
    const before = this.capturing;
    this.remember(pcm);
    if (!this.options.pushToTalk) this.options.vad.write(pcm);
    const open = this.capturing;
    if (!open) return;
    if (open.catchUp) return this.checkCatchUpLength(open);
    // An utterance the VAD opened on this very frame was already given it, in its pre-roll.
    if (open === before) {
      this.give(open, pcm);
    }
    if (open.audioMs < this.options.maxUtteranceMs) return;
    // Silence counted during a hold is not speech running long: the utterance has already ended, so it ends normally.
    if (this.cancelHold) this.endSpeech();
    else this.cutForLength(open);
  }

  pttDown(): void {
    if (this.closed || this.stopped || !this.options.pushToTalk || this.pttHeld) return;
    this.pttHeld = true;
    this.begin(this.written);
  }

  pttUp(): void {
    if (!this.pttHeld) return;
    this.pttHeld = false;
    this.ignoringUntilEnd = false;
    this.endSpeech();
  }

  /**
   * Stop listening but keep what the person had finished saying: the utterance still open (its end of speech not
   * heard) is discarded and never reaches `onFinal`; those already ended, a held one among them, go on awaiting their finals. Close it
   * afterwards, once nothing is awaited, or at the end of the attachment.
   */
  endListening(): void {
    if (this.closed || this.stopped) return;
    this.stopped = true;
    this.options.vad.close();
    // An utterance whose end of speech was heard but is still in its end hold has ended: it is recognised and sent.
    if (this.cancelHold) this.endSpeech();
    this.clearHold();
    const open = this.capturing;
    this.capturing = null;
    if (open) this.discard(open);
  }

  /** Drop everything in flight: no more events. */
  close(): void {
    this.closed = true;
    this.options.vad.close();
    this.clearHold();
    for (const open of [...this.awaiting, ...(this.capturing ? [this.capturing] : [])]) this.discard(open);
    this.capturing = null;
    this.awaiting.clear();
  }

  private remember(pcm: Buffer): void {
    this.ring.push(pcm);
    this.ringBytes += pcm.length;
    this.written += pcm.length;
    const keep = (this.options.prerollMs + this.vadLagMs + VAD_HOLD_MS) * BYTES_PER_MS;
    while (this.ringBytes - this.ring[0].length >= keep) this.ringBytes -= this.ring.shift()!.length;
  }

  private get vadLagMs(): number {
    return this.options.vadLagMs ?? DEFAULT_VAD_LAG_MS;
  }

  private onVad({ kind, atMs, speechMs }: VadEvent): void {
    if (this.closed || this.stopped || this.options.pushToTalk) return;
    this.trace.debug("vad_event", () => ({ kind, at_ms: Math.round(atMs), speech_ms: speechMs === undefined ? undefined : Math.round(speechMs), written_ms: Math.round(this.written / BYTES_PER_MS) }));
    if (kind === "reset") return this.onReset(atMs);
    if (kind === "end") return this.onVadEnd(atMs, speechMs);
    // Speech resumed inside a hold: the same utterance goes on.
    const resumed = this.cancelHold !== null && this.capturing !== null;
    this.clearHold();
    if (resumed) {
      this.capturing!.resumedOpen = true;
      return this.options.events.onVad(true);
    }
    const fromByte = Math.max(0, atMs * BYTES_PER_MS);
    // The VAD does not start twice without an end between, and a replaced detector says so (a reset), so this is a fallback
    // for one that did not: what was open stops where this speech begins (never past what was written).
    if (this.capturing) {
      this.options.events.onVad(false);
      this.closeOpen(Math.min(this.written, fromByte));
      this.ignoringUntilEnd = false;
    }
    this.options.events.onVad(true);
    if (!this.ignoringUntilEnd) this.onVadStart(fromByte);
  }

  private onVadEnd(atMs: number, speechMs: number | undefined): void {
    this.options.events.onVad(false);
    if (this.capturing) this.capturing.resumedOpen = false;
    if (this.capturing && speechMs !== undefined) this.capturing.speechMs = (this.capturing.speechMs ?? 0) + speechMs;
    const catchUp = this.capturing?.catchUp;
    // Only a live utterance has words to judge; a catch-up one ends where the VAD says.
    if (!catchUp && this.holdEnd()) {
      this.trace.info("utterance_end_held", { utterance: this.capturing?.id, unfinished_hold_ms: this.options.unfinishedHoldMs, interrupt_hold_ms: this.interruptHoldMs() });
      return;
    }
    this.closeOpen(catchUp ? this.catchUpEnd(atMs) : this.written);
    this.ignoringUntilEnd = false;
  }

  /**
   * The detector behind the VAD was replaced: the speech it was in the middle of will never get an end. The open
   * utterance ends here, at the byte the new detector counts from. A live one already holds everything up to that byte;
   * a catch-up one is cut from its start to it. What the new detector reports from now on starts at or after it.
   */
  private onReset(atMs: number): void {
    // A held utterance already told the client its speech ended.
    if ((this.capturing && !this.cancelHold) || this.ignoringUntilEnd) this.options.events.onVad(false);
    this.closeOpen(Math.min(this.written, Math.max(0, atMs * BYTES_PER_MS)));
    this.ignoringUntilEnd = false;
  }

  /** End the open utterance. A live one has had its audio as it came; a catch-up one is cut from the ring, to `toByte`. */
  private closeOpen(toByte: number): void {
    const open = this.capturing;
    if (!open) return;
    // A start and its end can arrive together, between two frames: the length limit holds for that span too.
    if (open.catchUp && toByte - open.catchUp.fromByte >= this.options.maxUtteranceMs * BYTES_PER_MS) this.cutForLength(open);
    else this.endSpeech(toByte);
  }

  /**
   * A start behind the live frames by more than the VAD's own lag is a catch-up: its audio is cut when its end arrives.
   * A start older than the whole buffer cannot be cut from it (the VAD is further behind than the sidecar holds), so it
   * is treated as live and seeded from the most recent window instead.
   */
  private onVadStart(fromByte: number): void {
    const windowBytes = (this.options.prerollMs + this.vadLagMs) * BYTES_PER_MS;
    if (fromByte < this.written - this.ringBytes) return this.begin(Math.max(fromByte, this.written - windowBytes));
    this.begin(fromByte, this.written - fromByte > windowBytes);
  }

  /** Where a catch-up utterance's audio stops: the end of speech and the VAD's trailing silence, never past what was written. */
  private catchUpEnd(endAtMs: number): number {
    const tail = this.options.tailMs ?? DEFAULT_TAIL_MS;
    return Math.min(this.written, (endAtMs + tail) * BYTES_PER_MS);
  }

  /**
   * Open an STT stream. A live start is given the audio from `fromByte` on, then the live frames. A catch-up start is
   * given nothing yet: the VAD is behind, so "now" is not the end of this utterance.
   */
  private begin(fromByte: number, catchUp = false): void {
    const open: Open = {
      id: this.options.newId(), live: [], audio: [], attempts: 0, startedAt: this.options.clock.now(),
      endedAt: null, audioMs: 0, speechMs: null, resumedOpen: false, partial: "", settled: false, cancelTimer: null, finalBudgetMs: null,
      catchUp: catchUp ? { fromByte } : null,
    };
    this.openAttempt(open);
    this.capturing = open;
    this.trace.info("utterance_open", {
      utterance: open.id, catch_up: catchUp, from_ms: Math.round(fromByte / BYTES_PER_MS), written_ms: Math.round(this.written / BYTES_PER_MS),
      preroll_ms: catchUp ? undefined : Math.round((this.written - fromByte) / BYTES_PER_MS), mode: this.options.pushToTalk ? "push-to-talk" : "hands-free",
    });
    this.options.events.onStart(open.id);
    if (!catchUp) this.feed(open, fromByte, this.written);
  }

  /** Give the stream the buffered audio between two absolute byte offsets. */
  private feed(open: Open, fromByte: number, toByte: number): void {
    const audio = this.slice(fromByte, toByte);
    if (audio.length === 0) return;
    this.give(open, audio);
  }

  private give(open: Open, pcm: Buffer): void {
    open.audio.push(pcm);
    open.audioMs += pcm.length / BYTES_PER_MS;
    // Only the first stream is ever written to live, and while the utterance is spoken it is the only one.
    const first = open.live[0];
    if (first?.n === 1) first.stream.write(pcm);
  }

  /** Open a stream for the utterance and listen to it. */
  private openAttempt(open: Open): Attempt {
    const abort = new AbortController();
    const stream = this.options.stt.open({ language: this.options.language, sampleRate: VOICE_INPUT_SAMPLE_RATE, signal: abort.signal, group: open.id });
    const attempt: Attempt = { n: ++open.attempts, stream, abort };
    open.live.push(attempt);
    attempt.stream.on((event) => this.onStt(open, attempt, event));
    return attempt;
  }

  /** A copy of the buffered audio from absolute byte `fromByte` to `toByte`: only the chunks that cut touches. */
  private slice(fromByte: number, toByte: number): Buffer {
    const ringStart = this.written - this.ringBytes;
    const from = Math.max(ringStart, Math.floor(fromByte) - (Math.floor(fromByte) % 2));
    const to = Math.min(this.written, Math.floor(toByte));
    const parts: Buffer[] = [];
    let position = ringStart;
    for (const chunk of this.ring) {
      if (position >= to) break;
      const end = position + chunk.length;
      if (end > from) parts.push(chunk.subarray(Math.max(0, from - position), Math.min(chunk.length, to - position)));
      position = end;
    }
    return Buffer.concat(parts);
  }

  /** A catch-up utterance still waiting for its end is cut for length when it reaches the limit or its start leaves the ring. */
  private checkCatchUpLength(open: Open): void {
    const fromByte = open.catchUp?.fromByte ?? this.written;
    const spanMs = (this.written - fromByte) / BYTES_PER_MS;
    if (spanMs >= this.options.maxUtteranceMs || fromByte < this.written - this.ringBytes) this.cutForLength(open);
  }

  /**
   * Wait a little longer before ending an utterance: when its words so far look unfinished, and when it is an
   * interruption of the assistant, whose pauses are longer. The longer of the two waits applies.
   */
  private holdEnd(): boolean {
    const open = this.capturing;
    if (!open) return false;
    const unfinished = (this.options.unfinishedHoldMs ?? 0) > 0 && looksUnfinished(open.partial) ? this.options.unfinishedHoldMs! : 0;
    const hold = Math.max(unfinished, this.interruptHoldMs());
    if (hold <= 0) return false;
    this.clearHold();
    this.cancelHold = this.options.clock.setTimeout(() => {
      this.cancelHold = null;
      if (!this.closed && !this.stopped && this.capturing === open) this.endSpeech();
    }, hold);
    return true;
  }

  /** What an interruption waits beyond the VAD's own trailing silence before it ends: 0 for any other utterance. */
  private interruptHoldMs(): number {
    const interrupt = this.options.afterInterrupt;
    if (!interrupt || !interrupt.active()) return 0;
    const extra = interrupt.silenceMs - (this.options.tailMs ?? 0);
    return extra <= 0 ? 0 : extra + (interrupt.resumeLagMs ?? 0);
  }

  private clearHold(): void {
    this.cancelHold?.();
    this.cancelHold = null;
  }

  private endSpeech(toByte = this.written): void {
    this.clearHold();
    const open = this.capturing;
    if (!open) return;
    this.capturing = null;
    this.finishCatchUp(open, toByte);
    this.finish(open);
  }

  /** The cut a catch-up utterance was waiting for: its audio, from its start to `toByte`, and no more. */
  private finishCatchUp(open: Open, toByte: number): void {
    if (!open.catchUp) return;
    this.feed(open, open.catchUp.fromByte, Math.max(toByte, open.catchUp.fromByte));
    open.catchUp = null;
  }

  private finish(open: Open): void {
    open.endedAt = this.options.clock.now();
    this.trace.info("utterance_closed", {
      utterance: open.id, audio_ms: Math.round(open.audioMs), speech_ms: open.speechMs === null ? undefined : Math.round(open.speechMs),
      live_ms: open.endedAt - open.startedAt, partial_chars: open.partial.length, catch_up: open.catchUp !== null,
    });
    this.awaiting.add(open);
    // A stream that fails while the utterance is spoken fails the utterance there and then, so the first is still working.
    const first = open.live[0];
    if (first) this.askFinal(open, first);
    else this.attemptFailed(open);
  }

  /** Ask an attempt that holds all of the utterance's audio for its final, and start its wait. */
  private askFinal(open: Open, attempt: Attempt): void {
    this.armWait(open);
    attempt.stream.end();
  }

  /**
   * Start a wait, after which `timedOut` decides: one attempt's budget, or with `toCeiling` all the overall ceiling
   * leaves; never past the ceiling.
   */
  private armWait(open: Open, toCeiling = false): void {
    const ownBudget = this.options.stt.finalTimeoutMs?.(open.audioMs) ?? DEFAULT_FINAL_TIMEOUT_MS;
    const left = (open.endedAt ?? this.options.clock.now()) + MAX_FINAL_WAIT_MS - this.options.clock.now();
    const budget = Math.max(0, toCeiling ? left : Math.min(ownBudget, left));
    open.finalBudgetMs = budget;
    this.setTimer(open, () => this.timedOut(open), budget);
  }

  /** Send the utterance's audio to a new stream and ask it for the final. The attempts already working are left to it. */
  private retry(open: Open): void {
    if (open.settled || this.closed) return;
    const attempt = this.openAttempt(open);
    if (open.audio.length > 0) attempt.stream.write(Buffer.concat(open.audio));
    // A stream that failed as it was written to has already been dealt with (dropped, and the next step taken).
    if (open.settled || !open.live.includes(attempt)) return;
    this.askFinal(open, attempt);
  }

  private setTimer(open: Open, run: () => void, ms: number): void {
    open.cancelTimer?.();
    open.cancelTimer = this.options.clock.setTimeout(() => {
      open.cancelTimer = null;
      run();
    }, ms);
  }

  private cutForLength(open: Open): void {
    this.capturing = null;
    if (open.catchUp) this.finishCatchUp(open, Math.min(this.written, open.catchUp.fromByte + this.options.maxUtteranceMs * BYTES_PER_MS));
    this.ignoringUntilEnd = true;
    this.trace.warn("utterance_too_long", { utterance: open.id, max_ms: this.options.maxUtteranceMs });
    this.options.events.onTooLong(open.id);
    this.finish(open);
  }

  private onStt(open: Open, attempt: Attempt, event: { type: "partial" | "final" | "error"; text?: string; message?: string; quality?: SttQuality }): void {
    // An attempt that failed or lost may still say something as it goes: only those still working are heard.
    if (open.settled || this.closed || !open.live.includes(attempt)) return;
    if (event.type === "partial" && attempt.n !== 1) return;
    this.traceStt(open, event);
    if (event.type === "partial") {
      open.partial = event.text ?? "";
      this.options.events.onPartial(open.id, open.partial);
      return;
    }
    if (event.type === "error") {
      this.drop(open, attempt);
      return this.attemptFailed(open);
    }
    this.deliver(open, attempt, event);
  }

  /** The first final from any attempt decides the utterance; the attempts still working lose. */
  private deliver(open: Open, attempt: Attempt, event: { text?: string; quality?: SttQuality }): void {
    open.live = open.live.filter((other) => other !== attempt);
    this.settle(open);
    const now = this.options.clock.now();
    this.options.events.onFinal({
      id: open.id, text: event.text ?? "", audioMs: Math.round(open.audioMs),
      sttMs: Math.max(0, now - (open.endedAt ?? now)), startedAt: open.startedAt,
      ...voicedOf(open),
      ...(event.quality === undefined ? {} : { quality: event.quality }),
    });
  }

  /** One line per recognition event: a partial at debug, the final and an error at info and warn. */
  private traceStt(open: Open, event: { type: "partial" | "final" | "error"; text?: string; message?: string; quality?: SttQuality }): void {
    const base = { utterance: open.id, audio_ms: Math.round(open.audioMs) };
    if (event.type === "partial") return this.trace.debug("stt_partial", () => ({ utterance: open.id, chars: (event.text ?? "").length }));
    if (event.type === "error") return this.trace.warn("stt_error", { ...base, error: errorField(event.message ?? "unknown") });
    const now = this.options.clock.now();
    this.trace.info("stt_final", { ...base, chars: (event.text ?? "").length, stt_ms: Math.max(0, now - (open.endedAt ?? now)), confidence: event.quality?.confidence, no_speech: event.quality?.noSpeechProb });
  }

  private retryFields(open: Open, reason: "timeout" | "error"): TraceFields {
    return {
      utterance: open.id, reason, attempts: open.attempts, still_working: open.live.length, audio_ms: Math.round(open.audioMs),
      waited_ms: open.endedAt === null ? undefined : this.options.clock.now() - open.endedAt,
      budget_ms: reason === "timeout" ? open.finalBudgetMs ?? undefined : undefined,
    };
  }

  /**
   * The newest attempt ran out its wait. It, and any older one, keep going; a new one joins them while attempts are
   * left, and once they are not, those still working are waited on to the overall ceiling.
   */
  private timedOut(open: Open): void {
    if (open.settled) return;
    const waited = this.options.clock.now() - (open.endedAt ?? this.options.clock.now());
    if (waited >= MAX_FINAL_WAIT_MS) return this.giveUp(open, "timeout");
    if (open.attempts >= MAX_FINAL_ATTEMPTS) {
      this.armWait(open, true);
      this.trace.warn("stt_waiting", this.retryFields(open, "timeout"));
      return;
    }
    this.trace.warn("stt_retry", this.retryFields(open, "timeout"));
    this.retry(open);
  }

  /**
   * An attempt failed (and has been dropped). Another still working is waited on; with none, the utterance is sent again
   * after a pause, or failed.
   */
  private attemptFailed(open: Open): void {
    if (open.settled) return;
    if (open.live.length > 0) return this.keepWaiting(open);
    // Only an utterance that has ended has a final to ask for again; one still being spoken just fails.
    const waited = open.endedAt === null ? 0 : this.options.clock.now() - open.endedAt;
    const delay = Math.max(RETRY_DELAY_MS, this.options.stt.retryDelayMs?.() ?? 0);
    if (open.endedAt === null || open.attempts >= MAX_FINAL_ATTEMPTS || waited + delay >= MAX_FINAL_WAIT_MS) return this.giveUp(open, "error");
    this.trace.warn("stt_retry", { ...this.retryFields(open, "error"), retry_in_ms: delay });
    this.setTimer(open, () => this.retry(open), delay);
  }

  /**
   * Others are still working after one failed. The one that failed may have been the newest, opened as a wait ran out,
   * before its own wait began: those still working are then given one, or nothing would ever end the utterance.
   */
  private keepWaiting(open: Open): void {
    if (open.cancelTimer === null && open.endedAt !== null) this.armWait(open);
  }

  private giveUp(open: Open, reason: "timeout" | "error"): void {
    this.trace.warn("stt_gave_up", this.retryFields(open, reason));
    this.settle(open);
    if (this.capturing === open) this.capturing = null;
    this.options.events.onFailed(open.id);
  }

  /** Stop listening to an attempt, then abort it: whatever it says while it is aborted is not heard. */
  private drop(open: Open, attempt: Attempt): void {
    open.live = open.live.filter((other) => other !== attempt);
    attempt.abort.abort();
    attempt.stream.abort();
  }

  /** The utterance is decided: no timer, no longer awaited, and every attempt still working is aborted. */
  private settle(open: Open): void {
    open.settled = true;
    open.cancelTimer?.();
    open.cancelTimer = null;
    this.awaiting.delete(open);
    for (const attempt of [...open.live]) this.drop(open, attempt);
  }

  private discard(open: Open): void {
    this.settle(open);
    this.options.events.onDiscard?.(open.id);
  }
}
