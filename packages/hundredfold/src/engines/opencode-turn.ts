import type { EngineResult, StreamDelta, TurnTokenUsage } from "../shared/types.js";
import { mergeTokenUsage, usageField } from "../shared/turn-usage.js";
import { isBillingFailureMessage } from "../shared/engine-failure.js";
import { isRateLimitMessage } from "../shared/rateLimit.js";
import { extractActivityReceiptId } from "../shared/activity-receipts.js";
import { patchHunks, redactedStart, toolEndParts, toolStartParts } from "../shared/tool-detail.js";
import { extractToolImages } from "../shared/tool-images.js";
import {
  asRecord,
  contextTokensFromStep,
  describeToolCall,
  numberOr,
  opencodeErrorText,
  parseEventLine,
  toolIdentity,
  trimmedString,
  type StepTokens,
  usageFromStepTokens,
} from "./opencode-protocol.js";

/**
 * One opencode turn, accumulated from its event stream.
 *
 * Separate from the engine because it is the half that can be tested without a
 * process: feed it the lines opencode actually prints and ask what the turn
 * became. The engine owns spawning, killing and timing out; this owns what the
 * turn MEANS, and the two meet at `readLine` and `result`.
 *
 * Transport-agnostic by construction — a local run and one carried over ssh
 * produce the same lines, so neither is special-cased here.
 */
/** What a turn that a host's fallback plugin ended says: the plugin is named, and the turn counts as a usage limit. */
export const FALLBACK_PLUGIN_ENDED_TURN =
  "This host's opencode has a model-fallback plugin (see `hundredfold doctor`), which aborts a turn at a usage limit and re-sends the prompt on another model; "
  + "the gateway does not follow that re-send, so this counts as a usage limit and its fallback chain takes over. Remove the plugin.";

export class OpencodeTurn {
  /** The answer: the last non-empty text part wins. */
  private resultText = "";
  private turnError: string | null = null;
  /** The turn's last word was an error: no text came after it. */
  private endedInError = false;
  /** The model said something or ran a tool: the session is alive. */
  private producedOutput = false;
  /** The model produced something: an answer, a tool call or reasoning. Unlike `producedOutput`, reasoning counts, and nothing else reads it: it only tells a turn that reported no usage from one that never reached a model. */
  private modelSpoke = false;
  /** Model round trips. A turn that called tools has more than one. */
  private steps = 0;
  /** Why the last finished step ended: `tool-calls` means another step was due. */
  private lastFinishReason: string | undefined;
  /** Text arrived after the last finished step, i.e. in a step that did not end on a tool call. */
  private textSinceStepFinish = false;
  private cost = 0;
  /** The tokens of the steps that finished, one entry each: the cost's own requests. */
  private stepUsage: TurnTokenUsage[] = [];
  /** The first assistant message this turn's events named: where the turn begins in the session's history. */
  private firstMessageId: string | undefined;
  private contextTokens: number | undefined;
  /** Parts whose words went out as they were written, by part id, so the complete part replaces what the chat built
   *  (text) or adds nothing (reasoning) rather than saying it twice. */
  private readonly streamedText = new Set<string>();
  private readonly streamedReasoning = new Set<string>();
  /** Text parts whose complete text has come: a chunk reported after it is out of order and is not shown. */
  private readonly completedText = new Set<string>();
  /** Calls already announced as a `tool_use`, so a call reported again at its end is not announced twice. */
  private readonly announcedTools = new Set<string>();
  /** opencode assigns this; until it speaks, the id we asked it to resume. */
  private sessionId: string;

  /** @param fallbackPluginOnHost whether the host's opencode carries a model-fallback
   *  plugin (opencode-internal-fallback.ts), read when the turn ends. */
  constructor(resumeSessionId: string, private readonly fallbackPluginOnHost: () => boolean = () => false) {
    this.sessionId = resumeSessionId;
  }

  /** One stdout line of the JSON event stream. */
  readLine(line: string, onStream: ((delta: StreamDelta) => void) | null): void {
    const event = parseEventLine(line);
    if (!event) return;

    const part = asRecord(event.part) ?? {};
    this.noteEvent(event, part);
    if (event.type === "error") this.readError(event);
    else this.readers[String(event.type)]?.(part, onStream);
  }

  /** What each event that has a part reads as. */
  private readonly readers: Record<string, (part: Record<string, unknown>, onStream: ((delta: StreamDelta) => void) | null) => void> = {
    text: (part, onStream) => this.readText(part, onStream),
    tool_use: (part, onStream) => this.readToolUse(part, onStream),
    reasoning: (part, onStream) => this.readReasoning(part, onStream),
    step_finish: (part, onStream) => this.readStepFinish(part, onStream),
    text_chunk: (part, onStream) => this.readChunk("text", part, onStream),
    reasoning_chunk: (part, onStream) => this.readChunk("thinking", part, onStream),
  };

  /** What every event says about the turn, whatever its type. */
  private noteEvent(event: Record<string, unknown>, part: Record<string, unknown>): void {
    // Every event carries it, including the `error` one — so a turn that failed
    // before producing anything still reports the session it failed in, and the
    // next turn resumes rather than silently starting a new conversation.
    const sessionId = trimmedString(event.sessionID);
    if (sessionId) this.sessionId = sessionId;
    this.firstMessageId ??= trimmedString(part.messageID) || undefined;
  }

  private readError(event: Record<string, unknown>): void {
    this.turnError = opencodeErrorText(event);
    this.endedInError = true;
  }

  private readText(part: Record<string, unknown>, onStream: ((delta: StreamDelta) => void) | null): void {
    const text = typeof part.text === "string" ? part.text : "";
    if (!text) return;
    // A turn that called tools emits one text part per step, and the answer is
    // the one after the last tool round trip.
    this.resultText = text;
    this.endedInError = false;
    this.producedOutput = true;
    this.modelSpoke = true;
    this.textSinceStepFinish = true;
    if (!onStream) return;
    // Words already shown as they were written: the whole part is the authority, and replaces them.
    const streamed = typeof part.id === "string" && this.streamedText.has(part.id);
    if (typeof part.id === "string") this.completedText.add(part.id);
    onStream({ type: streamed ? "text_snapshot" : "text", content: text });
  }

  /** A chunk of a part still being written. It shows in the chat and changes nothing about the turn: the answer,
   *  its end and its accounting all come from the complete part. Reasoning stays thinking, never answer text. */
  private readChunk(type: "text" | "thinking", part: Record<string, unknown>, onStream: ((delta: StreamDelta) => void) | null): void {
    const chunk = typeof part.text === "string" ? part.text : "";
    const id = typeof part.id === "string" ? part.id : "";
    if (!chunk || !id || !onStream || this.completedText.has(id)) return;
    (type === "text" ? this.streamedText : this.streamedReasoning).add(id);
    onStream({ type, content: chunk });
  }

  /** The model's reasoning, for the chat to show. It is neither an answer nor proof of progress: it
   *  changes nothing about how the turn ends. */
  private readReasoning(part: Record<string, unknown>, onStream: ((delta: StreamDelta) => void) | null): void {
    const text = typeof part.text === "string" ? part.text : "";
    if (text.trim()) this.modelSpoke = true;
    // Reasoning already shown as it was written is not shown again.
    const streamed = typeof part.id === "string" && this.streamedReasoning.has(part.id);
    if (text.trim() && onStream && !streamed) onStream({ type: "thinking", content: text });
  }

  private readToolUse(part: Record<string, unknown>, onStream: ((delta: StreamDelta) => void) | null): void {
    this.producedOutput = true;
    this.modelSpoke = true;
    if (!onStream) return;
    const identity = toolIdentity(part);
    const state = asRecord(part.state) ?? {};
    if (this.firstSighting(identity.toolId ?? trimmedString(part.id))) {
      onStream({
        type: "tool_use",
        content: describeToolCall(identity.toolName, asRecord(state.input)),
        ...identity,
        ...toolStartParts(state.input),
      });
    }
    // `pending` and `running` have no output yet, so only the two terminal states
    // produce a result — verified against opencode's own status union.
    const status = trimmedString(state.status);
    if (status === "completed" || status === "error") onStream(this.toolResult(identity, state, status === "error"));
  }

  /** A call is announced once: a server turn reports it at `running` (its input is assembled by
   *  then) and again at its end, and only the first report is a `tool_use`. */
  private firstSighting(callKey: string | undefined): boolean {
    if (callKey === undefined) return true;
    const announced = this.announcedTools.has(callKey);
    this.announcedTools.add(callKey);
    return !announced;
  }

  private toolResult(identity: { toolName?: string; toolId?: string }, state: Record<string, unknown>, failed: boolean): StreamDelta {
    const output = typeof state.output === "string" ? state.output : "";
    const activityReceiptId = extractActivityReceiptId(output, { isError: failed });
    const detailOutput = failed ? trimmedString(state.error) ?? output : editPatch(state, output) ?? output;
    const toolParts = toolEndParts({ input: state.input, output: detailOutput, isError: failed });
    // A read image file or an MCP screenshot comes back as file parts under `attachments`.
    const toolImages = failed ? [] : extractToolImages(state.attachments);
    return {
      type: "tool_result",
      content: redactedStart(output, 500),
      ...identity,
      ...(toolImages.length > 0 ? { toolImages } : {}),
      ...(activityReceiptId ? { activityReceiptId } : {}),
      ...toolParts,
    };
  }

  /** One model round trip finished. A turn is several of these, so cost
   *  ACCUMULATES and the context reading is whichever step spoke last. Each reading is also streamed as a
   *  `context` delta, so the chat's context window follows the turn as Claude's does rather than
   *  waiting for it to settle. */
  private readStepFinish(part: Record<string, unknown>, onStream: ((delta: StreamDelta) => void) | null): void {
    this.steps += 1;
    this.lastFinishReason = trimmedString(part.reason);
    this.textSinceStepFinish = false;
    this.cost += numberOr(part.cost, 0);
    const usage = usageFromStepTokens(part.tokens);
    if (usage) this.stepUsage.push(usage);
    const context = contextTokensFromStep(asRecord(part.tokens) as StepTokens | undefined);
    if (context === undefined) return;
    this.contextTokens = context;
    if (onStream) onStream({ type: "context", content: String(context) });
  }

  /** The session opencode ran this turn in, as far as its events named one. */
  get engineSessionId(): string {
    return this.sessionId;
  }

  /** Where this turn begins in its session's history: the first message its events
   *  named. Undefined when the turn produced no events with one. */
  get firstTurnMessageId(): string | undefined {
    return this.firstMessageId;
  }

  /** Replace the event-derived cost with the one opencode recorded for the turn's
   *  messages. OpenCode 2's `run` stream ends a step on a tool call with a `step_finish`
   *  and a step that answers with none, so what the events carried is partial. */
  adoptRecordedCost(recorded: { cost: number; usage?: TurnTokenUsage[] }): void {
    this.cost = recorded.cost;
    // The tokens go with the cost: what the events carried is partial in the same way, and the two must cover the same steps.
    this.stepUsage = recorded.usage ?? [];
  }

  /** The turn's step accounting, as far as it went. */
  private accounting(): Pick<EngineResult, "numTurns" | "cost" | "usage" | "contextTokens"> {
    const usage = mergeTokenUsage(this.stepUsage);
    return {
      ...(this.steps > 0 ? { numTurns: this.steps } : {}),
      ...(this.cost > 0 ? { cost: this.cost } : {}),
      ...usageField(usage),
      ...(this.contextTokens === undefined ? {} : { contextTokens: this.contextTokens }),
    };
  }

  /**
   * What this turn became, once the process is gone.
   *
   * `failure` is a transport that went away mid-turn — the opencode server's
   * event stream closing or erroring, which `OpencodeServerTurn` records —
   * rather than an error the engine reported itself. It settles the turn as a
   * failure even when a step had already spoken: that text is earlier-steps
   * narration, and a lost turn must not pass for an answer, or the session
   * settles `completed` with no error and nothing resumes the work.
   */
  result(outcome: { code: number | null; terminationReason: string | null; stderr: string; failure?: string; noAnswer?: string }): EngineResult {
    const accounting = this.accounting();

    if (outcome.terminationReason) {
      return { sessionId: this.sessionId, result: "", error: outcome.terminationReason, ...accounting };
    }
    // A non-empty answer means the turn succeeded even if an error also
    // appeared — unless the error came after the last text, or the transport
    // carrying the turn failed outright. Then the turn stopped partway: the
    // text was an earlier step's narration ("Let me check X first"), and a
    // provider refusing the next step, or a stream that went away, is the
    // turn's outcome.
    if (this.acceptsAnswer(outcome)) {
      return { sessionId: this.sessionId, result: this.resultText, ...accounting, ...this.silentAnswer() };
    }

    const { error, plugin } = this.failureOf(outcome);
    return {
      sessionId: this.sessionId,
      result: "",
      error,
      ...accounting,
      // A turn that said something or ran a tool before it failed ran in a live
      // session, even if no step finished (an error, or an Esc, mid-step). Zero
      // turns and zero cost is what `isDeadSessionError` reads as a stale resume
      // id, and the next turn would lose the conversation.
      ...(this.producedOutput && this.steps === 0 ? { numTurns: 1 } : {}),
      // Said outright rather than left to be inferred from the text. A usage
      // limit that lands before the first step leaves zero cost and zero turns,
      // which is exactly the shape `isDeadSessionError` reads as a stale resume
      // id — and it is consulted BEFORE `detectRateLimit`, so without this the
      // session id would be wiped and the engine chain never walked.
      ...(plugin || isRateLimitMessage(error) || isBillingFailureMessage(error) ? { rateLimit: { status: "rejected" } } : {}),
    };
  }

  /**
   * Said of a turn that ended normally, with an answer, and reported no tokens and no cost. Only such a turn: one a person or the
   * gateway stopped, that timed out, lost its stream or failed ended partway, and opencode never finished the step that would have
   * reported its usage, so its silence says nothing about what the backend reports.
   */
  private silentAnswer(): Pick<EngineResult, "producedWithoutUsage"> {
    return this.modelSpoke && !mergeTokenUsage(this.stepUsage) && !(this.cost > 0) ? { producedWithoutUsage: true } : {};
  }

  /** Whether the last text is the turn's answer. Not when the transport failed or an error
   *  came after it, and not when it was a tool step's narration ("Let me read the file")
   *  and a host's fallback plugin then aborted the next step: that abort carries no error. */
  private acceptsAnswer(outcome: { code: number | null; failure?: string }): boolean {
    if (outcome.failure || !this.resultText.trim() || this.endedInError) return false;
    return !(this.answerIsNarration && this.endedByFallbackPlugin(outcome));
  }

  /** The error of a turn with no accepted answer, and whether a host's fallback plugin ended it. */
  private failureOf(outcome: { code: number | null; stderr: string; failure?: string; noAnswer?: string }): { error: string; plugin: boolean } {
    const error = outcome.failure || this.outcomeError(outcome);
    const plugin = this.endedByFallbackPlugin(outcome);
    return { error: plugin ? `${error}. ${FALLBACK_PLUGIN_ENDED_TURN}` : error, plugin };
  }

  /** A turn that ended with nothing, on a host whose opencode has a model-fallback
   *  plugin: the plugin aborts a turn at a usage limit and re-sends the prompt, which
   *  ends it with no answer and no error of its own. The abort is the evidence: it lands
   *  while a step was still due (see {@link stoppedBetweenSteps}), so a blank answer from a
   *  last step that ended on its own is the model's and not this. Not for a failure of the
   *  transport, or an error that is not a usage limit. */
  private endedByFallbackPlugin(outcome: { code: number | null; failure?: string }): boolean {
    if (outcome.failure || outcome.code !== 0 || !this.stoppedBetweenSteps || !this.fallbackPluginOnHost()) return false;
    return !this.turnError || isRateLimitMessage(this.turnError);
  }

  /** Whether the turn stopped while another model step was still due: none had
   *  finished, or the last one finished on a tool call. opencode only stops there when
   *  something aborts it; a turn the model ended itself closes on a `stop` step. */
  get stoppedBetweenSteps(): boolean {
    return this.steps === 0 || this.lastFinishReason === "tool-calls";
  }

  /** Whether the turn's text came only from a step that ended on a tool call, with no
   *  step after it: narration before a tool, not an answer, if the turn stops there. */
  get answerIsNarration(): boolean {
    return this.steps > 0 && this.lastFinishReason === "tool-calls" && !this.textSinceStepFinish;
  }

  /** Why a turn that produced no accepted answer failed: whatever opencode
   *  reported, or — having reported nothing — why ending without one is still a
   *  failure. A transport `failure` is passed in separately; it is not
   *  something opencode reported. `noAnswer` names the end of a turn that no
   *  process exit ended (a server turn). */
  private outcomeError(outcome: { code: number | null; stderr: string; noAnswer?: string }): string {
    return this.turnError
      || (outcome.code === 0
        ? outcome.noAnswer ?? "opencode exited successfully without a final assistant response"
        : `opencode exited with code ${outcome.code}: ${outcome.stderr.slice(0, 500)}`);
  }
}

/**
 * An edit's change as numbered hunks, from the diff its metadata carries, when its output is no
 * more than a one-line acknowledgement ("Edit applied successfully."). Output with more to say,
 * such as diagnostics, is kept as it is. 1.x reports the diff as `metadata.diff`; a 2.x run
 * reports each file's patch under `metadata.metadata.files`, and only a single file's is used.
 */
function editPatch(state: Record<string, unknown>, output: string): string | undefined {
  if (output.trim().includes("\n")) return undefined;
  const metadata = objectOf(state.metadata);
  return patchHunks(metadata?.diff) ?? patchHunks(singleFilePatch(objectOf(metadata?.metadata)?.files));
}

function singleFilePatch(files: unknown): unknown {
  return Array.isArray(files) && files.length === 1 ? objectOf(files[0])?.patch : undefined;
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
