/**
 * Answering a decision by voice (specs/012-decision-prompts/contracts/voice.md): the deterministic matcher and the
 * call's decision state.
 *
 * A call holds at most one decision at a time, the latest one its session asked. The server owns the whole exchange:
 * the client only shows the `decision` frame's buttons and sends back a `decision_reply`, which is handled exactly as
 * the spoken word is. Nothing is answered without an explicit yes, spoken or tapped, for the exact choice the
 * confirmation named: the choice is fixed when the confirm phase starts and no later utterance can change it.
 *
 * Nothing here calls a model, and nothing here touches the speech pipeline or the socket directly: it speaks and
 * sends through the ports it is given, so the exchange is tested without either.
 */
import type { VoiceDecisionChoice, VoiceDecisionFrame, VoiceDecisionPhase } from "../shared/gateway-events.js";
import { voiceReadOut } from "../decisions/text.js";
import type { DecisionAnswerResult } from "./hub-types.js";
import { silentTracer, type Tracer } from "./trace.js";

/** The part of a decision the call needs: what is read out, matched and confirmed. */
export interface VoiceDecisionView {
  id: string;
  question: string;
  options: ReadonlyArray<{ n: number; label: string }>;
  recommended: number | null;
  allowOther: boolean;
}

// ── matching ─────────────────────────────────────────────────────────────────────

/** What one utterance means to the pending decision. */
export type SpokenMatch =
  | { kind: "option"; n: number }
  | { kind: "text"; text: string }
  | { kind: "cancel" }
  | { kind: "reread" }
  /** A bare yes or no before anything is chosen: it names no option and is not an answer. */
  | { kind: "control" }
  /** The person is leaving the call, not answering: the words are ordinary conversation. */
  | { kind: "hangup" }
  | { kind: "none" };

/** Lower case, accents and punctuation gone, spaces collapsed: "Option TWO!" and "option two" are one string. */
export function fold(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, won: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4,
  first: 1, second: 2, third: 3, fourth: 4,
};
const DIGITS = /^(\d{1,2})(?:st|nd|rd|th)?$/;

/** What may come before an option ("I'll go with the") or after it ("one", "please"). */
const LEAD = /^(?:(?:i will|ill|i would|id|lets|let us|please)\s+)*(?:(?:go with|take|pick|choose|select|do|want)\s+)?(?:the\s+)?/;
const TAIL = /\s+(?:one|option|please)$/;
const NUMBER_FRAME = /^(?:(?:option|number|choice|answer)\s+)?(\S+)$/;

function numberOf(word: string): number | null {
  const digits = DIGITS.exec(word);
  if (digits) return Number(digits[1]);
  return NUMBER_WORDS[word] ?? null;
}

/**
 * What an utterance may be once the words around an option are taken off: as said, without what leads it ("I'll go with
 * the"), and then without what trails it ("one", "please"), a word at a time. Each stage is read, since the trailing
 * "one" of "the second one" is also the number in "option one".
 */
function readings(spoken: string): string[] {
  const led = spoken.replace(LEAD, "");
  const stages = [spoken, led];
  for (let rest = led; TAIL.test(rest); ) {
    rest = rest.replace(TAIL, "");
    stages.push(rest);
  }
  return stages;
}

/** An option named by its number or ordinal: "two", "2", "number two", "option two", "the second one", "second". */
function matchNumber(spoken: string, view: VoiceDecisionView): number | null {
  for (const reading of readings(spoken)) {
    const named = NUMBER_FRAME.exec(reading);
    const n = named ? numberOf(named[1]) : null;
    if (n !== null && view.options.some((option) => option.n === n)) return n;
  }
  return null;
}

/** An option named by its label: the whole label, case-folded and without punctuation, or "the <label> one". */
function matchLabel(spoken: string, view: VoiceDecisionView): number | null {
  const names = readings(spoken);
  const hits = view.options.filter((option) => {
    const label = fold(option.label);
    return label !== "" && names.includes(label);
  });
  // Two options that fold to one string cannot be told apart by their name.
  return hits.length === 1 ? hits[0].n : null;
}

const CANCEL = /^(?:(?:ok|okay|please)\s+)?(?:cancel(?:\s+(?:that|it|this))?(?:\s+decide(?:\s+it)?\s+later)?|(?:i ?ll\s+)?decide(?:\s+it)?\s+later|ask me later|later|not now|never ?mind|skip(?:\s+it)?)$/;
const REREAD = /^(?:(?:ok|okay|please)\s+)?(?:read(?:\s+(?:me|out))?\s+(?:the\s+)?(?:options|choices|decision|question)(?:\s+again)?|read\s+(?:it|them|that)(?:\s+again)?|(?:say|read|repeat)\s+(?:that|it|the\s+options)\s+again|repeat(?:\s+(?:that|it|the\s+options|the\s+question))?|what\s+are\s+the\s+(?:options|choices))$/;
const YES = /^(?:yes(?:\s+please|\s+send\s+it)?|yeah|yep|yup|send\s+it|please\s+send\s+it|send|confirm(?:ed)?)$/;
const NO = /^(?:no(?:\s+thanks|\s+thank\s+you)?|nope|nah|wrong|not\s+that\s+one)$/;

const HANGUP_CORE = "(?:good ?bye|bye(?: bye)?|hang up(?: the (?:call|phone))?|end (?:the |this )?(?:call|conversation))";
const HANGUP = new RegExp(`^(?:(?:ok|okay|please|thanks|thank you|now)\\s+)*${HANGUP_CORE}(?:\\s+(?:${HANGUP_CORE}|ok|okay|please|thanks|thank you|now|for now))*$`);

/**
 * Whether the words are the person leaving the call. These are never an answer to a decision, whatever it allows: they go
 * to the session as ordinary conversation, as they do with no decision, and the call ends as it always does.
 */
export function isHangup(words: string): boolean {
  return HANGUP.test(fold(words));
}

/** Whether the words are a request to leave the decision open and carry on talking. */
export function isCancel(words: string): boolean {
  return CANCEL.test(fold(words));
}

/**
 * What the next utterance after a read-out means, in the contract's order: a number or ordinal, a label, then (not
 * for an answer) the control phrases, then the operator's own words when Other is allowed, else no match.
 */
export function matchUtterance(words: string, view: VoiceDecisionView): SpokenMatch {
  const spoken = fold(words);
  if (spoken === "") return { kind: "none" };
  const n = matchNumber(spoken, view) ?? matchLabel(spoken, view);
  if (n !== null) return { kind: "option", n };
  if (CANCEL.test(spoken)) return { kind: "cancel" };
  if (REREAD.test(spoken)) return { kind: "reread" };
  // Control words and hang-up phrases are never the operator's own answer, even where Other is allowed.
  if (HANGUP.test(spoken)) return { kind: "hangup" };
  if (YES.test(spoken) || NO.test(spoken)) return { kind: "control" };
  return view.allowOther ? { kind: "text", text: words.trim() } : { kind: "none" };
}

/** What an utterance means at the confirmation: only these whole phrases count, anything else is not an answer. */
export function matchConfirm(words: string): "yes" | "no" | "cancel" | null {
  const spoken = fold(words);
  if (YES.test(spoken)) return "yes";
  if (NO.test(spoken)) return "no";
  if (CANCEL.test(spoken)) return "cancel";
  return null;
}

// ── what the call says ───────────────────────────────────────────────────────────

export const NO_MATCH_LINE = "That didn't match an option.";
export const CANCELLED_LINE = "OK, it's still open.";
export const SENT_LINE = "Sent.";
export const CONFIRM_AGAIN_LINE = "Say yes to send it, no to hear the options again, or cancel.";
export const GONE_LINE = "That session is gone, so it couldn't be sent. The decision is still open.";
export const FAILED_LINE = "That couldn't be sent. The decision is still open.";

/** The short prompt for a bare yes or no before any option is chosen: "Say 1, 2 or 3 to choose, say something else, or cancel." */
export function chooseLine(view: Pick<VoiceDecisionView, "options" | "allowOther">): string {
  const numbers = view.options.map((option) => String(option.n));
  const list = numbers.length > 1 ? `${numbers.slice(0, -1).join(", ")} or ${numbers[numbers.length - 1]}` : numbers.join("");
  return `Say ${list} to choose${view.allowOther ? ", say something else," : ""} or cancel.`;
}

export function confirmLine(choice: VoiceDecisionChoice): string {
  if (choice.option !== null) return `Send: option ${choice.option}, ${choice.label ?? ""}?`;
  return `Send as your answer: '${choice.text ?? ""}'?`;
}

/** How the answerer is named to the person on the call: they are the operator, so their own answer is "you". */
function whoSpoken(by: string | undefined): string {
  return !by || by === "operator" ? "you" : by;
}

export function resolvedLine(resolved: "answered" | "withdrawn", by: string | undefined): string {
  return resolved === "withdrawn" ? "That decision was withdrawn." : `That was answered by ${whoSpoken(by)}.`;
}

// ── the call's decision state ────────────────────────────────────────────────────

export interface DecisionCallPorts {
  /** Speak one prompt through the call's speech path. */
  say(text: string): void;
  send(frame: VoiceDecisionFrame): void;
  /** Record the answer with surface `voice`. Never throws. */
  answer(decisionId: string, body: { option: number } | { text: string }): DecisionAnswerResult;
  /** Whether the person on the call may hear of the decision now. */
  readable(decisionId: string): boolean;
  trace?: Tracer;
}

/**
 * `due`: asked, its read-out not spoken yet (a turn is still running, or the client is away), so utterances are not
 * taken. `listening` and `confirm` are the contract's phases. `dormant`: cancelled, still open in the chat; only a
 * request to read it again brings it back, and everything else is ordinary conversation.
 */
type Stage = "due" | "listening" | "confirm" | "dormant";

interface Pending {
  view: VoiceDecisionView;
  stage: Stage;
  /** Fixed when the confirm phase starts. */
  choice?: VoiceDecisionChoice;
}

export class DecisionCall {
  private pending: Pending | null = null;
  private readonly trace: Tracer;

  constructor(private readonly ports: DecisionCallPorts) {
    this.trace = ports.trace ?? silentTracer;
  }

  /** The decision the call holds, for tests and the log; never an answer. */
  get current(): { id: string; phase: VoiceDecisionPhase | "due" | "dormant" } | null {
    return this.pending ? { id: this.pending.view.id, phase: this.pending.stage } : null;
  }

  /** A decision is waiting to be read out. */
  get readOutDue(): boolean {
    return this.pending?.stage === "due";
  }

  /** A decision the session asked: it replaces any other the call held, and its read-out is now due. */
  asked(view: VoiceDecisionView): void {
    if (this.pending?.view.id === view.id || !this.ports.readable(view.id)) return;
    this.drop("replaced");
    this.pending = { view, stage: "due" };
    this.trace.info("decision_asked", { decision: view.id, options: view.options.length, other: view.allowOther });
  }

  /** The decision the call holds. One whose Todo or chat has since closed to the person on the call is let go of, unsaid. */
  private held(): Pending | null {
    if (this.pending && !this.ports.readable(this.pending.view.id)) this.drop("unreadable");
    return this.pending;
  }

  /** Speak the read-out and listen for the answer. Does nothing when no decision is due. */
  readOut(): void {
    const pending = this.held();
    if (!pending || (pending.stage !== "due" && pending.stage !== "dormant")) return;
    this.listen(pending);
  }

  private listen(pending: Pending): void {
    pending.stage = "listening";
    delete pending.choice;
    this.ports.say(voiceReadOut(pending.view));
    this.frame(pending, "listening");
  }

  /**
   * The decision was resolved somewhere else (or withdrawn). A call that was waiting on it says so, once, and drops any
   * pending choice; one that had it cancelled or not yet read out just forgets it.
   */
  resolvedElsewhere(decisionId: string, resolved: "answered" | "withdrawn", by?: string): void {
    const pending = this.held();
    if (!pending || pending.view.id !== decisionId) return;
    this.pending = null;
    this.trace.info("decision_resolved_elsewhere", { decision: decisionId, resolved, stage: pending.stage });
    if (pending.stage === "listening" || pending.stage === "confirm") {
      this.ports.say(resolvedLine(resolved, by));
      this.ports.send({ type: "decision", decisionId, phase: "idle", question: pending.view.question, resolved, ...(by ? { by } : {}) });
    }
  }

  /** The call ends or the decision is replaced: nothing is said. */
  private drop(reason: string): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.trace.info("decision_dropped", { decision: pending.view.id, reason, stage: pending.stage });
    if (pending.stage === "listening" || pending.stage === "confirm") this.frame(pending, "idle");
  }

  /** The client is back after being away: its buttons are told where the decision stands. */
  clientBack(): void {
    const pending = this.held();
    if (!pending || (pending.stage !== "listening" && pending.stage !== "confirm")) return;
    this.frame(pending, pending.stage);
  }

  // ── what the person says ─────────────────────────────────────────────────────

  /**
   * One utterance with words. True when the decision took it: it is then never a chat turn. False when it is ordinary
   * conversation (no decision is waiting for an answer, or the person cancelled it).
   */
  hear(words: string): boolean {
    const pending = this.held();
    if (!pending) return false;
    switch (pending.stage) {
      case "due": return false;
      case "dormant": return this.hearDormant(pending, words);
      case "listening": return this.hearListening(pending, words);
      case "confirm": return this.hearConfirm(pending, words);
    }
  }

  /** A cancelled decision comes back only on request. */
  private hearDormant(pending: Pending, words: string): boolean {
    if (matchUtterance(words, { ...pending.view, allowOther: false }).kind !== "reread") return false;
    this.listen(pending);
    return true;
  }

  private hearListening(pending: Pending, words: string): boolean {
    const match = matchUtterance(words, pending.view);
    this.trace.debug("decision_heard", () => ({ decision: pending.view.id, kind: match.kind, option: match.kind === "option" ? match.n : undefined }));
    switch (match.kind) {
      case "option": return this.confirm(pending, { option: match.n, label: pending.view.options.find((o) => o.n === match.n)?.label ?? null, text: null });
      case "text": return this.confirm(pending, { option: null, label: null, text: match.text });
      case "cancel": return this.cancel(pending);
      case "reread": return this.reread(pending);
      // Leaving the call is conversation, not an answer: the session hears it and the decision stays as it is.
      case "hangup": return false;
      // A bare yes or no names nothing to send: ask again, shortly, and stay listening.
      case "control":
        this.ports.say(chooseLine(pending.view));
        return true;
      case "none":
        this.ports.say(NO_MATCH_LINE);
        this.listen(pending);
        return true;
    }
  }

  private hearConfirm(pending: Pending, words: string): boolean {
    if (isHangup(words)) return false;
    const reply = matchConfirm(words);
    if (reply) this.act(pending, reply);
    // Not an answer to the question: the choice stays what it was, and nothing is sent.
    else this.ports.say(CONFIRM_AGAIN_LINE);
    return true;
  }

  /**
   * A tap on Yes, No or Cancel: the same act as the word. A reply that is not for the pending decision's confirmation
   * is ignored, and is not an error: a tap can race an answer from elsewhere.
   */
  reply(decisionId: string, reply: "yes" | "no" | "cancel"): void {
    const pending = this.held();
    if (!pending || pending.view.id !== decisionId || pending.stage !== "confirm") {
      this.trace.info("decision_reply_ignored", { reply, stage: pending ? (pending.view.id === decisionId ? pending.stage : "other_decision") : "none" });
      return;
    }
    this.act(pending, reply);
  }

  private act(pending: Pending, reply: "yes" | "no" | "cancel"): void {
    if (reply === "yes" && pending.choice) this.send(pending, pending.choice);
    else if (reply === "no") this.listen(pending);
    else this.cancel(pending);
  }

  private confirm(pending: Pending, choice: VoiceDecisionChoice): true {
    pending.stage = "confirm";
    pending.choice = choice;
    this.ports.say(confirmLine(choice));
    this.frame(pending, "confirm");
    return true;
  }

  /** "Read the options": read again, and the next utterance is taken as the answer. */
  private reread(pending: Pending): true {
    this.listen(pending);
    return true;
  }

  private cancel(pending: Pending): true {
    pending.stage = "dormant";
    delete pending.choice;
    this.ports.say(CANCELLED_LINE);
    this.frame(pending, "idle");
    return true;
  }

  /** The one place an answer leaves the call, and only for a choice a yes was said for. */
  private send(pending: Pending, choice: VoiceDecisionChoice): void {
    const view = pending.view;
    // Cleared before the service is asked: the card's own patch comes back through the session's events as the answer
    // is written, and must find nothing pending, or the call would announce its own answer as "answered elsewhere".
    this.pending = null;
    const result = this.ports.answer(view.id, choice.option !== null ? { option: choice.option } : { text: choice.text ?? "" });
    if (result.ok) {
      this.trace.info("decision_sent", { decision: view.id, option: choice.option ?? undefined });
      this.ports.say(SENT_LINE);
      this.ports.send({ type: "decision", decisionId: view.id, phase: "idle", question: view.question, choice, resolved: "answered", by: "operator" });
      return;
    }
    this.trace.warn("decision_send_refused", { decision: view.id, code: result.code });
    if (result.resolved) {
      this.ports.say(resolvedLine(result.resolved.state, result.resolved.by));
      this.ports.send({ type: "decision", decisionId: view.id, phase: "idle", question: view.question, resolved: result.resolved.state, ...(result.resolved.by ? { by: result.resolved.by } : {}) });
      return;
    }
    this.ports.say(result.code === "decision_asker_gone" ? GONE_LINE : FAILED_LINE);
    // Still open: it can be read again on request.
    pending.stage = "dormant";
    delete pending.choice;
    this.pending = pending;
    this.frame(pending, "idle");
  }

  private frame(pending: Pending, phase: VoiceDecisionPhase): void {
    this.ports.send({
      type: "decision", decisionId: pending.view.id, phase, question: pending.view.question,
      ...(phase === "confirm" && pending.choice ? { choice: pending.choice } : {}),
    });
  }
}

// ── reading a decision card ──────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** A `decision` block's wire payload as the call reads it; null when it is not one this call can read out. */
export function viewOfCard(payload: unknown): VoiceDecisionView | null {
  if (!isRecord(payload) || typeof payload.id !== "string" || typeof payload.question !== "string" || !Array.isArray(payload.options)) return null;
  const options = payload.options.flatMap((o): Array<{ n: number; label: string }> => (isRecord(o) && typeof o.n === "number" && typeof o.label === "string" ? [{ n: o.n, label: o.label }] : []));
  if (options.length < 2) return null;
  return {
    id: payload.id, question: payload.question, options,
    recommended: typeof payload.recommended === "number" ? payload.recommended : null,
    allowOther: payload.allowOther === true,
  };
}

/** What a card says happened to its decision, when it has stopped being open. */
export function resolutionOfCard(payload: unknown): { state: "answered" | "withdrawn"; by?: string } | null {
  if (!isRecord(payload) || (payload.state !== "answered" && payload.state !== "withdrawn")) return null;
  if (payload.state === "withdrawn") return { state: "withdrawn" };
  const by = isRecord(payload.answer) ? payload.answer.by : undefined;
  const name = by === "operator" ? "operator" : isRecord(by) && typeof by.name === "string" ? by.name : undefined;
  return { state: "answered", ...(name ? { by: name } : {}) };
}

/** Whether a card is one this call reads: the asker is the attached session, or the card does not say (a card in a chat is its asker's). */
export function askedBy(payload: unknown, sessionId: string): boolean {
  const asker = isRecord(payload) && isRecord(payload.asker) ? payload.asker.sessionId : undefined;
  return asker === undefined || asker === sessionId;
}
