/**
 * A final transcript with words becomes one message to the session (FR-004),
 * delivered the way the barge-in policy says (FR-011 to FR-017) and carrying the
 * voice envelope (FR-019). This is where the hard rule lives: nothing here ends
 * a turn that is running long foreground work by killing it.
 */
import type { Behind } from "../calendar/privacy/session-people.js";
import type { VoiceServerFrame } from "../shared/gateway-events.js";
import { isSoftInterruptibleEngine, isSteerableEngine, type BackgroundedWork, type Engine, type JsonObject } from "../shared/types.js";
import type { BargeInState } from "./barge-in.js";
import { decideBargeIn, foregroundWorkOf, type BargeInDecision, type BargeInInput } from "./barge-in-policy.js";
import type { ForegroundWork } from "../shared/types.js";
import { backgroundedNote, buildVoiceEnvelope, interruptedNote } from "./envelope.js";
import type { VoiceDeliveryMode, VoiceHubDeps } from "./hub-types.js";
import type { ReplyVoice } from "./reply-voice.js";
import type { ResolvedVoiceConfig } from "../shared/voice-config.js";
import { createTracer, errorField, type Tracer } from "./trace.js";
import type { FinishedUtterance } from "./utterance-capture.js";

/** How many times a young tool call is waited out before it is treated as long work regardless. */
const MAX_WAIT_ROUNDS = 3;

export interface DispatchInput {
  utterance: FinishedUtterance;
  words: string;
  interrupted: BargeInState | null;
}

export interface DispatcherOptions {
  sessionId: string;
  config: ResolvedVoiceConfig;
  deps: VoiceHubDeps;
  voice: ReplyVoice;
  sttProvider: string;
  /** The person speaking is the operator. */
  operator: boolean;
  /** Who is behind what is said, asked each time: an attachment can be taken over by a later socket of the same principal (call C85). */
  behind?(): Behind;
  /** The attachment is still there: a message for one that has ended, or been stopped, is dropped, not delivered. */
  live(): boolean;
  send(frame: VoiceServerFrame): void;
  /** Work an engine moved to the background; the attachment announces it. */
  onBackgrounded(tasks: readonly BackgroundedWork[]): void;
  /**
   * The call's pending decision, when it has one. An utterance it takes is never a chat turn: it is the operator
   * answering a decision, not saying something to the session.
   */
  decisions?: { hear(words: string): boolean };
  /** Diagnostic lines; absent: written to the deps log under the session id alone. */
  trace?: Tracer;
}

/** What to do with one utterance, once the policy has spoken. */
interface Plan {
  decision: BargeInDecision;
  engine: Engine;
  engineName: string;
  /** The foreground call running when the decision was made, if any. */
  longWork: ForegroundWork | null;
}

/** How a plan reaches the session. */
interface Delivery {
  mode: VoiceDeliveryMode;
  notes: string[];
  holding: boolean;
  /** The running turn's remaining text is the old thread. */
  suppress: boolean;
}

/** How a decision that does not end the turn softly reaches the session. */
function deliveryFor(kind: BargeInDecision["kind"], notes: string[]): Delivery {
  switch (kind) {
    case "steer": return { mode: "steer", notes, holding: false, suppress: false };
    case "steer_with_holding": return { mode: "steer", notes, holding: true, suppress: false };
    case "queue_with_holding": return { mode: "queue", notes, holding: true, suppress: true };
    case "interrupt_now": return { mode: "interrupt", notes, holding: false, suppress: true };
    default: return { mode: "queue", notes, holding: false, suppress: false };
  }
}

export class Dispatcher {
  /** The full voice prompt has gone on a turn since attach, compaction or engine switch. */
  private promptSent = false;
  private promptEngine: string | null = null;
  /** The style the engine was last told (in the full block or a line); "" when none. */
  private styleSent = "";

  private readonly trace: Tracer;

  constructor(private readonly options: DispatcherOptions) {
    this.trace = options.trace ?? createTracer(options.deps.log, { session: options.sessionId });
  }

  /** A compaction forgot the instructions: the next spoken turn carries them again. */
  promptOwed(): void {
    this.promptSent = false;
  }

  /**
   * Words after an interruption: the cut reply is settled at once (a reply held back before it played waits to be
   * settled with the delivery), and the reply's sentences wait until the delivery is decided, so nothing the running
   * turn writes before it has been ended, steered or queued behind is spoken over the change.
   */
  async dispatch(input: DispatchInput): Promise<void> {
    const { voice, send, deps } = this.options;
    const { interrupted } = input;
    // What was cut off, for the session to be told: null when nothing was, or when that is only known at delivery.
    const cutOff = interrupted && !interrupted.held ? voice.abandonHeld() : null;
    if (interrupted) voice.holdForDelivery();
    try {
      // Before anything is planned or delivered, so what the decision takes never reaches the session. Inside the try, so
      // the hold taken for an interruption is let go of whichever way this ends.
      if (this.takenByDecision(input)) return;
      const plan = await this.plan();
      if (this.options.live()) await this.carryOut(plan, input, cutOff);
    } catch (error) {
      deps.log.warn(`voice: could not deliver a message to ${this.options.sessionId}: ${error instanceof Error ? error.message : String(error)}`);
      this.trace.warn("dispatch_failed", { utterance: input.utterance.id, error: errorField(error) });
      send({ type: "error", code: "dispatch_failed", message: "That could not be sent to the session.", utteranceId: input.utterance.id });
    } finally {
      if (interrupted) voice.endDeliveryHold();
    }
  }

  /**
   * Whether the words were the open decision's. Then they are not delivered, and the reply they interrupted, which answers
   * what came before them, is dropped unheard: the confirmation the decision just spoke is the last thing said before the
   * operator's yes.
   */
  private takenByDecision(input: DispatchInput): boolean {
    if (!this.options.decisions?.hear(input.words)) return false;
    if (input.interrupted) this.options.voice.settleDelivery(true, input.interrupted.held === true);
    return true;
  }

  /**
   * Words transcribed before the call ended that were still waiting their turn. An open decision takes them as it would
   * have; otherwise they are queued, which never cuts anything, with no envelope: no one is left to speak a reply to.
   */
  async queueAfterCall(input: Pick<DispatchInput, "utterance" | "words"> & { afterRestart: boolean }): Promise<void> {
    const { deps, sessionId, operator, behind, decisions } = this.options;
    try {
      if (decisions?.hear(input.words)) return;
      await deps.deliver({
        sessionId, text: input.words, envelope: "", mode: "queue", operator, behind: behind?.(), meta: this.metaOf(input.utterance),
        ...(input.afterRestart ? { afterRestart: true } : {}),
      });
    } catch (error) {
      deps.log.warn(`voice: could not deliver a message to ${sessionId}: ${error instanceof Error ? error.message : String(error)}`);
      this.trace.warn("dispatch_failed", { utterance: input.utterance.id, error: errorField(error) });
    }
  }

  private metaOf(utterance: FinishedUtterance): JsonObject {
    return { voice: { utteranceId: utterance.id, sttProvider: this.options.sttProvider, audioMs: utterance.audioMs } };
  }

  // ── deciding ───────────────────────────────────────────────────────────────

  private async plan(): Promise<Plan> {
    const { deps, sessionId } = this.options;
    for (let round = 0; ; round += 1) {
      const session = deps.getSession(sessionId);
      const engine = session ? deps.getEngine(session.engine) : undefined;
      if (!session || !engine) throw new Error("the session or its engine is gone");
      const input = this.policyInput(engine, round >= MAX_WAIT_ROUNDS);
      const decision = decideBargeIn(input);
      this.trace.debug("dispatch_decision", () => ({
        round, kind: decision.kind, turn_running: input.turnRunning, long_work: input.longWork?.tool, soft: input.soft, steerable: input.steerable,
        wait_ms: decision.kind === "wait_then_decide" ? decision.waitMs : undefined,
      }));
      if (decision.kind !== "wait_then_decide") {
        this.trace.info("dispatch_plan", { engine: session.engine, kind: decision.kind, turn_running: input.turnRunning, long_work: input.longWork?.tool, waited_rounds: round });
        return { decision, engine, engineName: session.engine, longWork: input.longWork };
      }
      await new Promise<void>((resolve) => deps.clock.setTimeout(resolve, decision.waitMs));
      if (!this.options.live()) return { decision: { kind: "new_turn" }, engine, engineName: session.engine, longWork: null };
    }
  }

  private policyInput(engine: Engine, treatAsLong: boolean): BargeInInput {
    const { deps, sessionId, config } = this.options;
    const turnRunning = deps.turnRunning(sessionId, engine);
    return {
      turnRunning,
      longWork: turnRunning ? foregroundWorkOf(engine, sessionId) : null,
      nowMs: deps.clock.now(),
      thresholdMs: treatAsLong ? 0 : config.autoBackground.afterSeconds * 1000,
      soft: isSoftInterruptibleEngine(engine),
      // A soft interrupt backgrounds work only where it is on and the engine's soft interrupt preserves it (an
      // engine whose does not would abort the call).
      backgrounding: config.autoBackground.enabled && isSoftInterruptibleEngine(engine) && engine.softInterruptPreservesForegroundWork,
      steerable: isSteerableEngine(engine) && engine.canSteer(sessionId),
    };
  }

  // ── delivering ─────────────────────────────────────────────────────────────

  private async carryOut(plan: Plan, input: DispatchInput, cutOff: string | null): Promise<void> {
    const { voice, deps, config, sessionId } = this.options;
    const delivery = await this.prepare(plan, cutOff);
    // The soft interrupt can take seconds; the person may have left, or the session been stopped, in that time.
    if (!this.options.live()) return;
    this.settleInterruption(input, delivery);
    voice.expect({ utteranceId: input.utterance.id, sttMs: input.utterance.sttMs, joinsRunningTurn: delivery.mode === "steer" });
    if (delivery.holding) voice.speakHolding(config.holdingLine);
    if (delivery.suppress) voice.suppressUntilBoundary();
    const before = { sent: this.promptSent, engine: this.promptEngine, style: this.styleSent };
    const envelope = this.envelope(input.words, plan.engineName, delivery.notes);
    const deliveredAt = deps.clock.now();
    this.trace.info("dispatch_deliver", {
      utterance: input.utterance.id, mode: delivery.mode, holding: delivery.holding, suppress_old_reply: delivery.suppress,
      chars: input.words.length, envelope_chars: envelope.length, after_interrupt: input.interrupted !== null, notes: delivery.notes.length,
    });
    try {
      const result = await deps.deliver({
        sessionId, text: input.words, envelope, mode: delivery.mode, operator: this.options.operator, behind: this.options.behind?.(),
        meta: this.metaOf(input.utterance),
      });
      this.trace.info("dispatch_delivered", { utterance: input.utterance.id, message: result.messageId, deliver_ms: deps.clock.now() - deliveredAt });
    } catch (error) {
      this.promptSent = before.sent;
      this.promptEngine = before.engine;
      this.styleSent = before.style;
      throw error;
    }
  }

  /**
   * What the running turn wrote while the words were being delivered is dropped unheard, unless they were steered into
   * it: a turn that goes on is answering them. A reply held back before it played is told so only when something of
   * it was in fact kept back; one that had not yet said anything interrupted nothing.
   */
  private settleInterruption(input: DispatchInput, delivery: Delivery): void {
    const { interrupted } = input;
    if (!interrupted) return;
    const held = interrupted.held === true;
    const keptBack = this.options.voice.settleDelivery(delivery.mode !== "steer", held);
    if (held && keptBack) delivery.notes.unshift(interruptedNote(interrupted.heard));
  }

  /** The mode, notes and spoken extras for the decision; a soft interrupt happens here. */
  private async prepare(plan: Plan, cutOff: string | null): Promise<Delivery> {
    const notes = cutOff === null ? [] : [interruptedNote(cutOff)];
    const delivery = plan.decision.kind === "soft_then_turn" ? await this.soft(plan, notes) : deliveryFor(plan.decision.kind, notes);
    // Words said earlier still wait for a turn of their own: these wait behind them, and the running turn's answer is
    // to neither.
    if (delivery.mode !== "steer" || !this.options.deps.speechWaiting?.(this.options.sessionId)) return delivery;
    return { ...delivery, mode: "queue", suppress: true };
  }

  /**
   * End the running turn softly, never aborting what it is running: a Bash moves to the background, and the
   * turn ends. It can take several seconds, so with long work running the holding line is spoken before it.
   * When the engine cannot (`unsupported`: no acknowledgement came, so the call is still running) the decision is
   * run again as if the engine had no soft interrupt: steer or queue, never a kill.
   */
  private async soft(plan: Plan, notes: string[]): Promise<Delivery> {
    const { engine } = plan;
    if (!isSoftInterruptibleEngine(engine)) return deliveryFor("queue_with_holding", notes);
    const waiting = plan.longWork !== null;
    if (waiting) this.options.voice.speakHolding(this.options.config.holdingLine);
    const started = this.options.deps.clock.now();
    const outcome = await engine.softInterrupt(this.options.sessionId, "voice barge-in");
    this.trace.info("soft_interrupt", {
      ended: outcome.ended, reason: outcome.ended ? undefined : outcome.reason, backgrounded: outcome.ended ? outcome.backgrounded.length : undefined,
      ms: this.options.deps.clock.now() - started, waited_with_holding: waiting,
    });
    if (outcome.ended) {
      if (outcome.backgrounded.length > 0) {
        this.options.onBackgrounded(outcome.backgrounded);
        notes.push(backgroundedNote(outcome.backgrounded));
      }
      return { mode: "queue", notes, holding: false, suppress: true };
    }
    // Nothing was running to end: the message waits its turn.
    if (outcome.reason === "no_turn") return { mode: "queue", notes, holding: false, suppress: false };
    const again = decideBargeIn({ ...this.policyInput(engine, true), soft: false });
    const delivery = deliveryFor(again.kind, notes);
    return waiting ? { ...delivery, holding: false } : delivery;
  }

  /** The envelope for this message: the full prompt first (or after a compaction or engine switch), a reminder after. */
  private envelope(text: string, engineName: string, notes: readonly string[]): string {
    const full = !this.promptSent || this.promptEngine !== engineName;
    // The style is read from the live config each turn, so an edit reaches a conversation already open. The
    // snapshot is only a fallback for a moment with no live voice config; the attachment detaches on that reload.
    const style = (this.options.deps.config() ?? this.options.config).stylePrompt;
    // Set before and empty now: the earlier directions sit in the engine's history and must be told to go.
    const styleCleared = !full && style === "" && this.styleSent !== "";
    const tones = this.options.config.tts.provider === "ming";
    const envelope = buildVoiceEnvelope({ text, prompt: this.options.config.prompt, style, styleCleared, full, notes, tones });
    if (envelope) {
      this.promptSent = true;
      this.promptEngine = engineName;
      this.styleSent = style;
    }
    return envelope;
  }
}
