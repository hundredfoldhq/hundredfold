/**
 * An attachment's replies, spoken: session events in, speech frames and turn
 * state out. Owns the speech pipeline, the time-to-first-audio of an exchange
 * (FR-007), what each reply's stored message learns about being heard
 * (`meta.voice`), and what to say about replies that finished while the client
 * was suspended (FR-033).
 */
import type { JsonObject } from "../shared/types.js";
import { isTone } from "../shared/tone-tags.js";
import type { VoiceServerFrame, VoiceTurnState } from "../shared/gateway-events.js";
import type { StoredReply, VoiceClock, VoiceHubDeps } from "./hub-types.js";
import { SpeechPipeline, type CutResult, type PipelineOptions, type Segment } from "./speech-pipeline.js";
import { silentTracer, type Tracer } from "./trace.js";

/** One assistant reply as the hub follows it. */
interface Reply {
  id: number;
  startedAt: number;
  /** Raw text fed so far, for snapshot reconciliation and for a reply the client missed. */
  text: string;
  messageId: string | undefined;
  ttfaMs: number | undefined;
  /** What the user heard before cutting this reply off, once known. */
  heard: string | undefined;
  /** For replies the engine wrote on its own: the stored messages this one speaks, in order. */
  rows?: StoredReply[];
  /** A cut of this pass was answered with words: what was heard is recorded, and nothing more is. */
  closed?: boolean;
}

/** How many recent finished replies, and spoken passes of such replies, are remembered for the barge-in that cuts one. */
const RETAINED_PASSES = 8;

/** The exchange whose time to first audio is being measured. */
interface Exchange {
  utteranceId: string;
  sttMs: number;
  finalAt: number;
  /** The turn that will answer it has begun (a steered one is the running turn). */
  turnStarted: boolean;
  metricsSent: boolean;
}

export interface ReplyVoiceOptions {
  sessionId: string;
  pipeline: Pick<PipelineOptions, "tts" | "voice" | "speed" | "language">;
  /** Sends a frame to the client; frames while suspended are dropped by the caller. */
  send(frame: VoiceServerFrame): void;
  sendAudio(frame: Buffer): void;
  deps: Pick<VoiceHubDeps, "mergeMessageMeta" | "findReplyMessageId" | "externalRepliesSince" | "log"> & { clock: VoiceClock };
  /** Diagnostic lines for this conversation; absent: nothing is logged. */
  trace?: Tracer;
}

/** A reply that finished while the client was away. */
export interface MissedReply {
  messageId: string | undefined;
  text: string;
}

/** Replies cut off by a newer one are remembered this long, and this many, in case the client turns out to have been gone. */
const SUPERSEDED_KEEP_MS = 5 * 60_000;
const SUPERSEDED_MAX = 8;

export class ReplyVoice {
  readonly pipeline: SpeechPipeline;
  private reply: Reply | null = null;
  /** The latest replies to have finished being written, oldest first: a cut, or what follows it, may still record one. */
  private readonly finished: Reply[] = [];
  private exchange: Exchange | null = null;
  private engineTurn: "idle" | "thinking" | "working" = "idle";
  private tool: string | undefined;
  /**
   * The calls announced and not yet returned, oldest first, with each one's tool name: the engine is working while
   * there is one, whether calls announced together run in turn or side by side.
   */
  private readonly running = new Map<string | symbol, string | undefined>();
  /** The calls of this turn whose summary has been taken, so each is said at most once. */
  private readonly summarised = new Set<string>();
  /** The newest of those, and whether it has returned: one waiting to be said is stale once later work starts. */
  private summary: { toolId: string | undefined; returned: boolean } | null = null;
  private lastTurnSent = "";
  private suppress = false;
  private suspended = false;
  private readonly missed: MissedReply[] = [];
  /**
   * What a newer reply cut off before it was heard, with when. The cut is meant when the client was there to be told
   * (`stop_playback`); if the connection turns out to have been dead since before it, the client never knew, and this
   * is kept for the resume with the rest of what it missed.
   */
  private superseded: Array<{ at: number; missed: MissedReply }> = [];
  private ttsFailedFor: Exchange | null = null;
  private nextReplyId = 1;
  /** A reply the user cut off, whose stored message is told what was heard once it exists. */
  private pendingMeta: Reply | null = null;
  /** Replies the engine wrote on its own count from when the attachment began; those it has dealt with are remembered. */
  private readonly attachedAt: number;
  private readonly dealtWith = new Set<string>();
  private readonly passes: Reply[] = [];
  /** The last barge-in cut, for the words or silence that follow it. */
  private lastCut: CutResult | null = null;
  /**
   * The person began speaking while a reply was on its way but before any of it played: nothing was cut, and the
   * reply's sentences wait, unspoken, until their words are known (see {@link holdForSpeech}).
   */
  private speechHold = false;
  /**
   * What the person said after interrupting is being delivered: the reply's sentences wait until the running turn has
   * been dealt with, so nothing it writes meanwhile is spoken over the change (see {@link holdForDelivery}).
   */
  private deliveryHold = false;

  private readonly trace: Tracer;

  constructor(private readonly options: ReplyVoiceOptions) {
    this.trace = options.trace ?? silentTracer;
    this.attachedAt = options.deps.clock.now();
    this.pipeline = new SpeechPipeline({
      ...options.pipeline,
      trace: this.trace,
      sink: { json: (frame) => options.send(frame), audio: (frame) => options.sendAudio(frame) },
      onAudio: (segment) => this.onAudio(segment),
      onSynthesisError: (error, segment) => this.onSynthesisError(error, segment),
    });
  }

  private get last(): Reply | null {
    return this.finished[this.finished.length - 1] ?? null;
  }

  // ── what the dispatcher tells it ───────────────────────────────────────────

  /** A final went to the session; measure the first audio of what answers it. */
  expect(exchange: { utteranceId: string; sttMs: number; joinsRunningTurn: boolean }): void {
    this.exchange = {
      utteranceId: exchange.utteranceId, sttMs: exchange.sttMs, finalAt: this.options.deps.clock.now(),
      turnStarted: exchange.joinsRunningTurn, metricsSent: false,
    };
  }

  /** The running turn's remaining text is the old thread: do not speak it. */
  suppressUntilBoundary(): void {
    this.suppress = true;
    this.reply = null;
    this.pipeline.dropSummaries(true);
  }

  speakHolding(line: string): void {
    this.pipeline.speakLine(line);
  }

  // ── barge-in ───────────────────────────────────────────────────────────────

  /** Whether the assistant's voice is being made or heard. */
  speaking(): boolean {
    return this.pipeline.hasUnplayed();
  }

  /** Whether something is on its way to be spoken: a turn is running, or speech is made and not yet played. */
  replyPending(): boolean {
    return this.engineTurn !== "idle" || this.pipeline.hasUnplayed();
  }

  /**
   * The person began speaking before any of the reply on its way was played. Nothing is cut and nothing is stopped
   * at the client; the reply's sentences wait, unspoken, until their words are known: spoken if it was only noise
   * ({@link resumePlayback}), otherwise held on while the words are delivered ({@link holdForDelivery}).
   */
  holdForSpeech(): void {
    this.speechHold = true;
    this.lastCut = null;
    this.trace.info("reply_hold", { reply: this.reply?.id, engine_turn: this.engineTurn, unplayed: this.pipeline.hasUnplayed() });
    this.applyHolds();
  }

  /** The hold for speech is over with no words said: speak on as usual. */
  private releaseSpeechHold(): void {
    this.speechHold = false;
    this.trace.info("reply_hold_released", { unplayed: this.pipeline.hasUnplayed() });
    this.applyHolds();
  }

  /**
   * Words came after an interruption: until they have been delivered (the running turn ended softly, steered or
   * queued behind) the reply's sentences wait. A holding line still goes out. Ended by {@link endDeliveryHold}.
   */
  holdForDelivery(): void {
    // The words may change what is being done: a summary still unsaid no longer counts.
    this.pipeline.dropSummaries(true);
    this.deliveryHold = true;
    this.speechHold = false;
    this.applyHolds();
  }

  /**
   * The delivery is decided. Unless the words were steered into the running turn (which goes on, so what it writes is
   * its answer to them), the reply sentences waiting now, and any unfinished one, are dropped unheard: they answer
   * what came before the words. With `recordUnheard` (the wait began with a hold for speech, so nothing was cut and
   * nothing recorded yet), each reply they belonged to records what of it was spoken. Returns whether anything of a
   * reply was kept back from the person.
   */
  settleDelivery(drop: boolean, recordUnheard: boolean): boolean {
    // With speaking off no reply is waiting to be heard, so none is dropped or marked as unheard.
    if (!drop || this.options.pipeline.tts.off) return false;
    const replies = [this.reply, this.last].filter((reply, i, all): reply is Reply => reply !== null && all.indexOf(reply) === i && this.keptBack(reply));
    const passes = this.passes.filter((pass) => !pass.closed && this.pipeline.hasUnplayedFor(pass.id));
    const discarded = this.pipeline.discardQueuedReplies();
    this.trace.info("reply_hold_settled", { discarded, replies: replies.map((reply) => reply.id).join(",") || undefined, passes: passes.length, record: recordUnheard });
    if (!recordUnheard) return discarded;
    for (const pass of passes) this.recordNothingHeard(pass);
    for (const reply of replies) this.recordHeard(reply, this.spokenOf(reply));
    return discarded || replies.length > 0 || passes.length > 0;
  }

  /** The delivery is done (or failed): the reply's sentences may go out again. */
  endDeliveryHold(): void {
    if (!this.deliveryHold) return;
    this.deliveryHold = false;
    this.applyHolds();
  }

  /** Whether some of a reply is waiting unspoken: sentences queued, or text written and not one sentence of it sent. */
  private keptBack(reply: Reply): boolean {
    if (this.pipeline.hasUnplayedFor(reply.id)) return true;
    return reply === this.reply && reply.text.trim() !== "" && this.spokenOf(reply) === "";
  }

  private applyHolds(): void {
    this.pipeline.holdReplies(this.speechHold || this.deliveryHold);
    this.emitTurn();
  }

  /**
   * A tool call's summary is no part of the reply: when summaries are all there is to talk over, they are silenced
   * and nothing counts as interrupted. Null when there is a reply or line to cut (or nothing at all); otherwise
   * whether the client was sent one and has to be told to stop.
   */
  silenceLoneSummary(playing: number | null = null): { stop: boolean } | null {
    if (!this.pipeline.onlySummaries(playing)) return null;
    const stop = this.pipeline.silenceSummaries();
    this.emitTurn();
    return { stop };
  }

  /** The client dropped what it was sent, with barge-in off: nothing is cut, and later summaries do not wait for it. */
  playbackFlushed(): void {
    this.pipeline.playbackFlushed();
  }

  /** Stop speaking and keep what was not heard; returns what was. */
  cutPlayback(segmentId: number | null, playedMs: number): CutResult {
    const result = this.pipeline.cut(segmentId, playedMs);
    this.lastCut = result;
    this.pipeline.hold();
    // The cut holds everything itself, and decides what follows it.
    this.speechHold = false;
    this.applyHolds();
    return result;
  }

  /** Nothing was said: carry on from the first sentence not heard. */
  resumePlayback(unheard: readonly string[]): void {
    if (this.speechHold) return this.releaseSpeechHold();
    const cut = this.lastCut;
    this.lastCut = null;
    const pass = cut?.replyKey === undefined ? undefined : this.passes.find((p) => p.id === cut.replyKey);
    if (cut && pass) {
      // The sentences go on as the stored messages they came from, whatever reply is streaming now.
      this.pipeline.markReply(pass.id);
      this.pipeline.resumeWith(unheard, cut.unheardIds);
      if (this.reply) this.pipeline.markReply(this.reply.id);
      void this.pipeline.whenIdle().then(() => this.applyPassMeta(pass)).catch((error: unknown) => this.logMetaFailure(error));
    } else {
      this.resumeStreamed(cut, unheard);
    }
    this.pipeline.release();
  }

  /** A streamed reply's sentences go on as its own; one that had already finished is told once they are spoken. */
  private resumeStreamed(cut: CutResult | null, unheard: readonly string[]): void {
    if (cut?.replyKey !== undefined) this.pipeline.markReply(cut.replyKey);
    this.pipeline.resumeWith(unheard);
    if (this.reply) this.pipeline.markReply(this.reply.id);
    const finished = cut?.replyKey !== undefined && this.last?.id === cut.replyKey ? this.last : undefined;
    if (finished) void this.pipeline.whenIdle().then(() => this.safeApplyMeta(finished));
  }

  /**
   * Words were said: the new turn brings its own reply. Each reply the cut caught records what was heard of it.
   * Returns what was heard of what was cut off, or null when nothing was: every reply had been heard to its end (the
   * person talked over a holding line, say).
   */
  abandonHeld(): string | null {
    const cut = this.lastCut;
    this.lastCut = null;
    if (!cut) return null;
    // Both asked before the queue is discarded below: it is what says what joined it, or was written, since the cut.
    const cutShort = this.wasCutShort(cut);
    const left = this.leftUnsaid(cut);
    const othersCut = this.dropOtherReplies(cut);
    if (cutShort) this.recordCut(cut);
    for (const reply of left) this.recordHeard(reply, this.spokenOf(reply));
    if (cutShort) return cut.heard;
    if (!othersCut && left.length === 0) return null;
    return [...(cut.others ?? []), ...left].map((part) => part.heard).filter(Boolean).join(" ");
  }

  /** A finished reply was cut off only if some of it was left to hear, or joined it since; one still being written was. */
  private wasCutShort({ unheard, replyKey, unfinishedOf }: CutResult): boolean {
    if (unheard.length > 0) return true;
    if (replyKey === undefined) return false;
    return replyKey === this.reply?.id || replyKey === unfinishedOf || this.pipeline.hasUnplayedFor(replyKey);
  }

  /**
   * The streamed replies, besides those the cut caught, with something written that will now never be said: one written
   * (and perhaps finished) while the cut was held, or one whose only sentence the cut caught half written.
   */
  private leftUnsaid(cut: CutResult): Reply[] {
    const caught = new Set([cut, ...(cut.others ?? [])].map((part) => part.replyKey));
    return this.streamed().filter((reply) => !caught.has(reply.id) && (this.keptBack(reply) || cut.unfinishedOf === reply.id));
  }

  /**
   * Words were said, so the sentences of every reply but the cut one are dropped. A report that became a pass of its
   * own while the cut was held has only queued sentences, so it was not heard at all; replies the cut caught
   * mid-speech were not said either: each records only what of it was heard. Returns whether there was any.
   */
  private dropOtherReplies(cut: CutResult): boolean {
    const dropped = this.passes.filter((p) => !p.closed && p.id !== cut.replyKey && this.pipeline.hasUnplayedFor(p.id));
    this.pipeline.discardQueued();
    this.pipeline.release();
    for (const pass of dropped) this.recordNothingHeard(pass);
    for (const other of cut.others ?? []) this.recordCut(other);
    return dropped.length > 0 || (cut.others?.length ?? 0) > 0;
  }

  markPlayed(segmentId: number): void {
    this.pipeline.markPlayed(segmentId);
    this.emitTurn();
  }

  // ── session events ─────────────────────────────────────────────────────────

  /**
   * A turn started. A person's message makes it a new reply that jumps ahead of the old one (see
   * {@link jumpToNewText}). A turn that answers a notification (a child's report, another session's message) does
   * not: what is being said to the person is finished first, and the notification's reply is spoken after it.
   */
  onStarted(turn: { userTurn: boolean } = { userTurn: true }): void {
    this.trace.info("turn_started", {
      suppressed_before: this.suppress, unplayed: this.pipeline.hasUnplayedReply(), held: this.pipeline.isHeld(), suspended: this.suspended,
      user_turn: turn.userTurn,
    });
    if (turn.userTurn) this.jumpToNewText();
    this.suppress = false;
    this.reply = this.newReply();
    // Only a person's message is what an exchange waits for: a notification turn ahead of it is not its answer.
    if (this.exchange && turn.userTurn) this.exchange.turnStarted = true;
    this.running.clear();
    this.engineTurn = "thinking";
    this.tool = undefined;
    this.forgetSummaries();
    this.emitTurn();
  }

  /**
   * A new reply is about to be spoken: whatever is still queued, being made or playing belongs to an older reply, so
   * it stops now and speech starts on the new text. A cut waiting for the words that follow it (a barge-in) and a
   * holding line on its own are left alone.
   */
  private jumpToNewText(): void {
    if (this.suspended || this.pipeline.isHeld()) return;
    if (!this.pipeline.hasUnplayedReply()) {
      // A tool's summary of the older turn stops too. A client that dropped it without a word would otherwise leave it
      // counted as playing, and every later one waiting for it. With a holding line behind it there is no telling the
      // client to stop, so one already started is said to its end: broken off, it would never end for the client.
      if (!this.pipeline.onlySummaries()) this.pipeline.dropSummaries(true);
      else if (this.pipeline.silenceSummaries()) this.options.send({ type: "stop_playback", reason: "new_reply" });
      return;
    }
    const cut = this.pipeline.cut(null, 0);
    this.trace.info("reply_superseded", { heard_chars: cut.heard.length, unheard_sentences: cut.unheard.length, old_reply: cut.replyKey });
    this.options.send({ type: "stop_playback", reason: "new_reply" });
    // Oldest reply first: `others` are the replies older than the one `cut` names.
    for (const part of [...(cut.others ?? []), cut]) {
      // One heard to its end was not cut off by the newer reply.
      if (this.wasCutShort(part)) this.recordCut(part);
      this.rememberSuperseded(part);
    }
  }

  private rememberSuperseded(cut: CutResult): void {
    if (cut.unheard.length === 0) return;
    const now = this.options.deps.clock.now();
    const reply = this.replyOf(cut);
    const messageId = reply ? this.resolveMessage(reply) : cut.unheardIds.find((id) => id !== undefined);
    this.superseded = [...this.superseded.filter((entry) => now - entry.at < SUPERSEDED_KEEP_MS), { at: now, missed: { messageId, text: cut.unheard.join(" ") } }].slice(-SUPERSEDED_MAX);
  }

  /** The streamed reply a cut belongs to, when it is the one still streaming or one that lately finished. */
  private replyOf(cut: CutResult): Reply | undefined {
    return this.streamed().find((r) => r.id === cut.replyKey);
  }

  /** The reply still being written, then those lately finished. */
  private streamed(): Reply[] {
    return this.reply ? [this.reply, ...this.finished] : [...this.finished];
  }

  /** A cut reply's stored message(s) learn what was heard of it. */
  private recordCut(cut: CutResult): void {
    const pass = cut.replyKey === undefined ? undefined : this.passes.find((p) => p.id === cut.replyKey);
    if (pass) return this.recordPassHeard(cut, pass);
    const reply = this.replyOf(cut);
    if (reply) this.recordHeard(reply, cut.heard);
  }

  /** A streamed reply was cut off: its stored message is told what was heard of it. */
  private recordHeard(reply: Reply, heard: string): void {
    reply.heard = heard;
    // A reply still being written has no stored message of its own yet: it is told when its turn ends.
    if (reply === this.reply) this.pendingMeta = reply;
    else this.safeApplyMeta(reply);
  }

  /** A text delta, or a snapshot that reconciles the reply so far. */
  onText(content: string, snapshot: boolean): void {
    if (this.suppress) {
      if (content) this.trace.debug("reply_text_suppressed", () => ({ chars: content.length, snapshot }));
      return;
    }
    if (!content) return;
    const reply = this.reply ?? (this.reply = this.newReply());
    const fresh = snapshot ? snapshotRemainder(reply.text, content) : content;
    if (snapshot && !fresh) this.traceIgnoredSnapshot(reply, content);
    if (!fresh) return;
    // The reply has moved on: a summary still waiting its turn would be said after what followed it.
    this.pipeline.dropSummaries();
    reply.text += fresh;
    this.trace.debug("reply_text", () => ({ reply: reply.id, chars: fresh.length, total_chars: reply.text.length, snapshot, spoken_live: !this.suspended }));
    if (!this.suspended) this.pipeline.feed(fresh);
  }

  /** How the sentence that comes next in the reply is to be spoken. */
  onTone(tone: string): void {
    if (!this.suppress && !this.suspended && isTone(tone)) this.pipeline.tone(tone);
  }

  /**
   * A snapshot that does not extend what was streamed adds nothing, so a reply the engine settled differently is spoken
   * as it streamed: the mismatch is the thing to look for when speech and text disagree. A snapshot that is the tail of
   * what streamed is not a mismatch: an engine that settles a turn on its last text block (text, tool, text) or trims
   * the trailing whitespace off it says so on every ordinary turn.
   */
  private traceIgnoredSnapshot(reply: Reply, snapshot: string): void {
    if (isTailOf(reply.text, snapshot)) return;
    this.trace.warn("reply_snapshot_ignored", { reply: reply.id, fed_chars: reply.text.length, snapshot_chars: snapshot.length, common_prefix: commonPrefix(reply.text, snapshot) });
  }

  onToolUse(name: string | undefined, toolId?: string, summary?: string): void {
    if (this.suppress) return;
    // A tool call ends the text block before it: its last sentence is spoken now, not held until the text after
    // the call (or the turn's end) shows where it stops, and the text after is a sentence of its own.
    if (!this.suspended) this.pipeline.endReply();
    this.work(toolId ?? Symbol(), name);
    this.dropReturnedSummary(toolId);
    this.sayToolSummary(toolId, summary);
    this.emitTurn();
  }

  /** A call already announced, now with its input (Claude): its summary is only known here. */
  onToolInput(toolId: string | undefined, name: string | undefined, summary: string | undefined): void {
    if (this.suppress || this.engineTurn === "idle") return;
    // Calls announced together start one by one, and this is where the later ones do.
    if (toolId !== undefined) this.work(toolId, name);
    this.dropReturnedSummary(toolId);
    this.sayToolSummary(toolId, summary);
    this.emitTurn();
  }

  /**
   * The model began a new message, which it does only once every call of the last has been answered. One the engine
   * never reported a result for (it was refused before it ran) is not still running.
   */
  onModelMessage(): void {
    this.running.clear();
  }

  private work(call: string | symbol, name: string | undefined): void {
    this.running.set(call, name);
    this.engineTurn = "working";
    this.tool = name;
  }

  /** A call starts: the summary of one that has returned, still unsaid, is no longer what is being done. */
  private dropReturnedSummary(starting: string | undefined): void {
    if (this.summary?.returned && (starting === undefined || starting !== this.summary.toolId)) this.pipeline.dropSummaries();
  }

  private sayToolSummary(toolId: string | undefined, summary: string | undefined): void {
    if (!summary || this.suspended || (toolId !== undefined && this.summarised.has(toolId))) return;
    if (toolId !== undefined) this.summarised.add(toolId);
    this.summary = { toolId, returned: false };
    this.pipeline.speakSummary(summary);
  }

  private forgetSummaries(): void {
    this.pipeline.dropSummaries(true);
    this.summarised.clear();
    this.summary = null;
  }

  onToolResult(toolId?: string): void {
    if (this.suppress) return;
    if (this.summary && this.summary.toolId === toolId) this.summary.returned = true;
    // A result that names no call ends the oldest; one naming a call never announced here (a sub-agent's) ends none.
    const call = toolId ?? this.running.keys().next().value;
    if (call !== undefined) this.running.delete(call);
    this.engineTurn = this.running.size > 0 ? "working" : "thinking";
    this.tool = this.running.values().next().value;
    this.emitTurn();
  }

  /**
   * The turn ended, completed or cut off. `result` is the reply as the engine settled it: a turn that streamed
   * nothing (an engine that answers all at once) is spoken from it, and one that streamed it already adds nothing,
   * as for a snapshot.
   */
  onTurnEnded(flush: boolean, result: string): void {
    this.trace.info("turn_ended", {
      flush, result_chars: result.length, reply: this.reply?.id, fed_chars: this.reply?.text.length, suppressed: this.suppress, suspended: this.suspended,
      unplayed: this.pipeline.hasUnplayed(),
    });
    this.onText(result, true);
    const cutOff = this.pendingMeta;
    this.pendingMeta = null;
    if (cutOff && cutOff !== this.reply) this.safeApplyMeta(cutOff);
    if (this.suppress) {
      this.suppress = false;
      this.reply = null;
      return;
    }
    const reply = this.reply;
    this.reply = null;
    this.running.clear();
    this.engineTurn = "idle";
    this.tool = undefined;
    // The work is done: nothing still unsaid about it is worth hearing.
    this.forgetSummaries();
    if (reply) this.finishReply(reply, flush);
    this.emitTurn();
    // The exchange is over once what it will say has gone out, not when the model finishes: an engine that answers
    // all at once ends its turn before the first sentence has been made.
    const exchange = this.exchange;
    if (this.suspended) return;
    void this.pipeline.whenIdle().then(() => this.closeExchange(exchange));
  }

  /**
   * The transcript sync stored something. Replies the engine wrote on its own (the CLI reporting finished
   * background work is not a gateway turn, so no delta ever streamed it) are spoken here, from the store. Only the
   * sync's own rows count, so a gateway turn's replies are never spoken twice, and a sync that only upgrades rows
   * (or stored nothing new) says nothing.
   */
  onExternalTurn(): void {
    // With speaking off the rows are in the chat: nothing is to be spoken, or announced as missed.
    if (this.options.pipeline.tts.off) return;
    const { deps, sessionId } = this.options;
    try {
      this.speakExternal(deps.externalRepliesSince(sessionId, this.attachedAt));
    } catch (error) {
      deps.log.warn(`voice: could not read the engine's own reply for ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // ── suspension ─────────────────────────────────────────────────────────────

  /**
   * The client is gone: collect replies instead of speaking them. One still streaming is collected whole when it
   * finishes. With `keepUnheard` (the connection was lost, not paused) a reply that had finished but was still being
   * spoken never reached the client, so what it did not hear is collected too; a pause is the user choosing to stop
   * listening, and what they stopped is not played again.
   */
  suspend(keepUnheard = false, lastHeardAt = Infinity): void {
    this.suspended = true;
    // The suspension holds speech itself, and the barge-in that asked for a hold for speech is cleared with it.
    this.speechHold = false;
    this.pipeline.holdReplies(this.deliveryHold);
    const cut = this.pipeline.cut(null, 0);
    if (keepUnheard) {
      // Replies cut off after the client was last known to be there: it was never told, so they are kept, oldest first.
      // Hearing from the client after the cut proves it was alive then, not that it got the stop (it may be answering an earlier ping),
      // so for about one round trip a cut reply the client never heard of is dropped here. Negligible on a working link.
      for (const entry of this.superseded) {
        if (entry.at <= lastHeardAt) continue;
        this.trace.info("reply_missed", { chars: entry.missed.text.length, superseded: true });
        this.missed.push(entry.missed);
      }
      for (const part of [cut, ...(cut.others ?? [])]) this.keepUnheard(part);
    }
    this.superseded = [];
    this.pipeline.hold();
  }

  private keepUnheard(cut: CutResult): void {
    if (cut.unheard.length === 0 || (this.reply !== null && cut.replyKey === this.reply.id)) return;
    const reply = this.last !== null && cut.replyKey === this.last.id ? this.last : undefined;
    const messageId = reply ? this.resolveMessage(reply) : cut.unheardIds.find((id) => id !== undefined);
    this.trace.info("reply_missed", { reply: cut.replyKey, unheard_sentences: cut.unheard.length, cut_off: true });
    this.missed.push({ messageId, text: cut.unheard.join(" ") });
  }

  /** The client reconnected: replies are spoken live again. */
  unsuspend(): void {
    this.suspended = false;
    this.lastTurnSent = "";
    this.pipeline.release();
  }

  /** What finished while the client was away, to announce and speak. */
  takeMissed(): MissedReply[] {
    return this.missed.splice(0);
  }

  close(): void {
    this.pipeline.close();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private newReply(): Reply {
    const reply: Reply = { id: this.nextReplyId++, startedAt: this.options.deps.clock.now(), text: "", messageId: undefined, ttfaMs: undefined, heard: undefined };
    this.trace.info("reply_start", { reply: reply.id, exchange: this.exchange?.utteranceId });
    this.pipeline.markReply(reply.id);
    return reply;
  }

  private finishReply(reply: Reply, flush: boolean): void {
    // With speaking off there is nothing to play on return: the reply is in the chat.
    if (this.suspended && this.options.pipeline.tts.off) return;
    if (this.suspended) {
      this.trace.info("reply_missed", { reply: reply.id, chars: reply.text.length });
      this.missed.push({ messageId: this.resolveMessage(reply), text: reply.text });
      return;
    }
    if (flush) this.pipeline.endReply();
    this.finished.push(reply);
    if (this.finished.length > RETAINED_PASSES) this.finished.shift();
    this.trace.info("reply_finished", { reply: reply.id, chars: reply.text.length, flush, duration_ms: this.options.deps.clock.now() - reply.startedAt });
    // Pin the stored message now, while it is the newest: a later reply must not be taken for it.
    this.resolveMessage(reply);
    void this.pipeline.whenIdle().then(() => this.applyMeta(reply)).catch((error: unknown) => this.logMetaFailure(error));
  }

  private resolveMessage(reply: Reply): string | undefined {
    if (reply.messageId === undefined) reply.messageId = this.options.deps.findReplyMessageId(this.options.sessionId, reply.startedAt);
    return reply.messageId;
  }

  /**
   * Speak replies the engine wrote on its own, as one reply of their own: cut, resumed and recorded like the rest,
   * whatever gateway reply is streaming meanwhile. While the client is away they are collected as missed.
   */
  private speakExternal(rows: StoredReply[]): void {
    const fresh = rows.filter((row) => !this.dealtWith.has(row.id));
    for (const row of fresh) this.dealtWith.add(row.id);
    const speakable = fresh.filter((row) => row.content.trim());
    this.trace.info("external_reply", { rows: rows.length, fresh: fresh.length, speakable: speakable.length, chars: speakable.reduce((n, row) => n + row.content.length, 0), suspended: this.suspended });
    if (speakable.length === 0) return;
    if (this.suspended) {
      for (const row of speakable) this.missed.push({ messageId: row.id, text: row.content });
      return;
    }
    // The engine's own report is a new reply too, unless a pass is still being spoken (a burst of reports is one reply)
    // or a gateway reply is mid-stream (the two interleave by design).
    if (!this.reply && !this.livePass()) this.jumpToNewText();
    const pass = this.passToSpeakIn();
    pass.rows = [...(pass.rows ?? []), ...speakable];
    for (const row of speakable) this.pipeline.speakText(row.content, row.id);
    // A gateway reply still streaming keeps its own sentences.
    if (this.reply) this.pipeline.markReply(this.reply.id);
    void this.pipeline.whenIdle().then(() => this.applyPassMeta(pass)).catch((error: unknown) => this.logMetaFailure(error));
  }

  /** The pass a report is spoken in, marked as the reply the pipeline's next sentences belong to: the live one, else a new one. */
  private passToSpeakIn(): Reply {
    const live = this.livePass();
    if (live) {
      this.pipeline.markReply(live.id);
      return live;
    }
    const pass = this.newReply();
    this.passes.push(pass);
    if (this.passes.length > RETAINED_PASSES) this.passes.shift();
    return pass;
  }

  /**
   * The pass being spoken, or stopped by a barge-in that has not yet been answered: a report arriving then is part of
   * it, one reply for the person talking over it, rather than a reply of its own that the same cut would drop unspoken.
   */
  private livePass(): Reply | undefined {
    const pass = this.passes[this.passes.length - 1];
    if (!pass || pass.closed) return undefined;
    const stopped = this.lastCut?.replyKey === pass.id && this.pipeline.isHeld();
    return stopped || this.pipeline.hasUnplayedFor(pass.id) ? pass : undefined;
  }

  /** Each stored message of a spoken pass learns what of it went out. */
  private applyPassMeta(pass: Reply): void {
    if (pass.closed) return;
    for (const row of pass.rows ?? []) {
      const spoken = this.pipeline.spokenFor(pass.id, row.id);
      if (spoken) this.options.deps.mergeMessageMeta(row.id, { voice: { spokenText: spoken } });
    }
  }

  /**
   * A cut pass: the message the cut fell in keeps what was heard, the ones before it were heard whole, the ones after
   * not at all, nor any that joined the pass after the cut.
   */
  private recordPassHeard(cut: CutResult, pass: Reply): void {
    pass.closed = true;
    try {
      const recorded = new Set<string>();
      for (const part of cut.heardBy) {
        if (!part.messageId) continue;
        recorded.add(part.messageId);
        this.options.deps.mergeMessageMeta(part.messageId, { voice: { spokenText: part.text || null, interrupted: part.complete ? null : true } });
      }
      for (const row of pass.rows ?? []) {
        if (!recorded.has(row.id)) this.options.deps.mergeMessageMeta(row.id, { voice: { spokenText: null, interrupted: true } });
      }
    } catch (error) {
      this.logMetaFailure(error);
    }
  }

  /** A pass whose sentences were dropped before any was said: each of its stored messages records that nothing was heard. */
  private recordNothingHeard(pass: Reply): void {
    pass.closed = true;
    try {
      for (const row of pass.rows ?? []) this.options.deps.mergeMessageMeta(row.id, { voice: { spokenText: null, interrupted: true } });
    } catch (error) {
      this.logMetaFailure(error);
    }
  }

  private safeApplyMeta(reply: Reply): void {
    try {
      this.applyMeta(reply);
    } catch (error) {
      this.logMetaFailure(error);
    }
  }

  private logMetaFailure(error: unknown): void {
    this.options.deps.log.warn(`voice: could not record what was heard for ${this.options.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
  }

  /** What the stored message learns: all of it spoken, or what was heard when cut off. */
  private applyMeta(reply: Reply): void {
    const id = this.resolveMessage(reply);
    this.trace.info("reply_spoken", {
      reply: reply.id, message: id, fed_chars: reply.text.length, spoken_chars: this.spokenOf(reply).length, interrupted: reply.heard !== undefined,
      heard_chars: reply.heard?.length, ttfa_ms: reply.ttfaMs,
    });
    if (!id) return;
    const voice: JsonObject = {};
    // A cut-off reply keeps exactly what was heard, including nothing: the turn-end merge may already have stored every sentence sent.
    if (reply.heard !== undefined) {
      voice.spokenText = reply.heard;
      voice.interrupted = true;
    } else {
      const spoken = this.spokenOf(reply);
      if (spoken) voice.spokenText = spoken;
    }
    if (reply.ttfaMs !== undefined) voice.ttfaMs = reply.ttfaMs;
    if (Object.keys(voice).length > 0) this.options.deps.mergeMessageMeta(id, { voice });
  }

  private spokenOf(reply: Reply): string {
    return this.pipeline.spokenFor(reply.id);
  }

  private onAudio(segment: Segment): void {
    const exchange = this.exchange;
    // A stored message read aloud (the engine's own report, a missed reply) is not what the exchange was waiting for.
    if (!exchange || exchange.metricsSent || segment.holding || segment.messageId !== undefined || !exchange.turnStarted) {
      this.emitTurn();
      return;
    }
    exchange.metricsSent = true;
    const ttfaMs = Math.max(0, this.options.deps.clock.now() - exchange.finalAt);
    const reply = this.reply ?? this.last;
    if (reply) reply.ttfaMs = ttfaMs;
    this.options.send({ type: "metrics", utteranceId: exchange.utteranceId, sttMs: exchange.sttMs, ttfaMs });
    this.emitTurn();
  }

  /** An exchange whose turn ended with nothing spoken still reports its stt time. */
  private closeExchange(exchange: Exchange | null): void {
    if (!exchange || !exchange.turnStarted || exchange.metricsSent) return;
    exchange.metricsSent = true;
    this.options.send({ type: "metrics", utteranceId: exchange.utteranceId, sttMs: exchange.sttMs, ttfaMs: null });
  }

  private onSynthesisError(error: unknown, segment: Segment): void {
    this.options.deps.log.warn(`voice: synthesis failed for ${this.options.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
    // A summary that cannot be made leaves the beep; the reply's speech has not failed.
    if (segment.summary) return;
    if (this.ttsFailedFor === this.exchange && this.exchange) return;
    this.ttsFailedFor = this.exchange;
    this.options.send({ type: "error", code: "tts_failed", message: "Speech failed for this reply; it is still shown as text." });
  }

  private emitTurn(): void {
    // A holding line spoken while long work runs leaves the turn `working`: it is not the reply.
    // A reply held back while the person speaks is not being spoken.
    const state: VoiceTurnState = this.pipeline.hasUnplayedReply() && !this.speechHold && !this.deliveryHold ? "speaking" : this.engineTurn;
    const key = `${state}:${state === "working" ? (this.tool ?? "") : ""}`;
    if (key === this.lastTurnSent || this.suspended) return;
    this.lastTurnSent = key;
    this.options.send({ type: "turn", state, ...(state === "working" && this.tool ? { tool: this.tool } : {}) });
  }
}

function commonPrefix(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let at = 0;
  while (at < limit && a.charCodeAt(at) === b.charCodeAt(at)) at += 1;
  return at;
}

/** Whether `snapshot`, whitespace trimmed, is how `fed` ends: the whole of it, or its last block. */
export function isTailOf(fed: string, snapshot: string): boolean {
  return fed.trimEnd().endsWith(snapshot.trim());
}

/** The part of a snapshot not already fed, or "" when the snapshot only repeats what was. */
export function snapshotRemainder(fed: string, snapshot: string): string {
  return snapshot.length > fed.length && snapshot.startsWith(fed) ? snapshot.slice(fed.length) : "";
}
