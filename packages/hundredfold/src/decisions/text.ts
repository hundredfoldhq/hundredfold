import type { DecisionSurface, DecisionWithdrawReason } from "./types.js";

/**
 * The words a decision is read in outside the card: the plain-text rendering that the chat block's
 * fallback, the decision comment's stored body and the transcript carry, the message the asker is
 * woken with, and the line the voice call speaks. One module, so every surface says the same thing.
 *
 * It works on {@link TextView}, which both a stored row and a wire payload reduce to, so a block can
 * render its own fallback from its payload without the table. It imports nothing but types.
 */

export interface TextView {
  question: string;
  options: ReadonlyArray<{ n: number; label: string; detail?: string }>;
  recommended: number | null;
  allowOther: boolean;
  state: "open" | "answered" | "withdrawn";
  answerOption: number | null;
  answerText: string | null;
  answeredAt: string | null;
  /** How the answerer reads in prose: "the operator", or a member's name. */
  answeredBy: string;
  withdrawnReason: DecisionWithdrawReason | null;
}

/** "2 · <label>": how an option is named on every surface, and in every answer. */
export function optionName(option: { n: number; label: string }): string {
  return `${option.n} · ${option.label}`;
}

function optionNumbered(view: Pick<TextView, "options">, n: number | null): TextView["options"][number] | undefined {
  return n === null ? undefined : view.options.find((option) => option.n === n);
}

/** How a withdrawal reads, as a clause that follows "This decision was …" or "Withdrawn: …". */
export function withdrawnPhrase(reason: DecisionWithdrawReason): string {
  if (reason === "asker") return "withdrawn by the agent";
  if (reason === "todo-closed") return "closed with the Todo";
  return "withdrawn because the Todo moved on";
}

/** The answer as one phrase: the option as "2 · <label>", or the operator's own words quoted. */
export function answerPhrase(view: Pick<TextView, "options" | "answerOption" | "answerText">): string {
  const option = optionNumbered(view, view.answerOption);
  return option ? optionName(option) : `"${view.answerText ?? ""}"`;
}

/** The state as one line. */
export function stateLine(view: TextView): string {
  if (view.state === "answered") return `Answered: ${answerPhrase(view)}, by ${view.answeredBy}, at ${view.answeredAt}`;
  if (view.state === "withdrawn") return `Withdrawn: ${withdrawnPhrase(view.withdrawnReason ?? "asker")}`;
  return "Open: waiting for the operator";
}

/** The plain-text rendering: question, numbered options (recommended marked), whether Other is allowed, then the state. */
export function decisionFallbackText(view: TextView): string {
  const lines = [`Decision: ${view.question}`];
  for (const option of view.options) {
    const recommended = view.recommended === option.n ? " (recommended)" : "";
    lines.push(`${option.n}. ${option.label}${recommended}${option.detail ? `: ${option.detail}` : ""}`);
  }
  if (view.allowOther) lines.push("Other answers in the operator's own words are allowed.");
  lines.push(stateLine(view));
  return lines.join("\n");
}

/** The fallback of a `decision` block, read back from the wire payload it carries. Unreadable parts read as absent. */
export function decisionBlockFallback(payload: Record<string, unknown>): string {
  const options = Array.isArray(payload.options)
    ? payload.options.filter((o): o is { n: number; label: string; detail?: string } => !!o && typeof o === "object" && typeof (o as { n?: unknown }).n === "number" && typeof (o as { label?: unknown }).label === "string")
    : [];
  const answer = (payload.answer && typeof payload.answer === "object" ? payload.answer : undefined) as
    { option?: number | null; text?: string | null; at?: string; by?: unknown } | undefined;
  const withdrawn = (payload.withdrawn && typeof payload.withdrawn === "object" ? payload.withdrawn : undefined) as { reason?: DecisionWithdrawReason } | undefined;
  const by = answer?.by;
  const byName = by && typeof by === "object" && typeof (by as { name?: unknown }).name === "string" ? (by as { name: string }).name : "the operator";
  const state = payload.state === "answered" || payload.state === "withdrawn" ? payload.state : "open";
  return decisionFallbackText({
    question: typeof payload.question === "string" ? payload.question : "A decision",
    options,
    recommended: typeof payload.recommended === "number" ? payload.recommended : null,
    allowOther: payload.allowOther === true,
    state,
    answerOption: typeof answer?.option === "number" ? answer.option : null,
    answerText: typeof answer?.text === "string" ? answer.text : null,
    answeredAt: answer?.at ?? null,
    answeredBy: byName,
    withdrawnReason: withdrawn?.reason ?? null,
  });
}

/** What the asker reads when its decision is answered. */
export function answerDeliveryMessage(
  view: Pick<TextView, "question" | "options" | "answerOption" | "answerText">,
  id: string,
  surface: DecisionSurface,
  who: string,
  ownerNote?: string,
): string {
  const option = optionNumbered(view, view.answerOption);
  const answer = option ? `${optionName(option)}.` : `Answer: "${view.answerText ?? ""}"`;
  const lines = [`Decision ${id} answered by ${who} (${surface}): ${answer}`, `Question: ${view.question}`];
  if (ownerNote) lines.push(ownerNote);
  return lines.join("\n");
}

const ORDINALS = ["One", "Two", "Three", "Four"];

/** The line a voice call speaks when a decision is asked or read again. The context is never read. */
export function voiceReadOut(view: Pick<TextView, "question" | "options" | "recommended" | "allowOther">): string {
  const parts = [view.question.trim()];
  for (const option of view.options) parts.push(`${ORDINALS[option.n - 1] ?? option.n}: ${option.label}.`);
  const recommended = optionNumbered(view, view.recommended);
  if (recommended) parts.push(`I'd go with option ${recommended.n}, ${recommended.label}.`);
  if (view.allowOther) parts.push("Or say something else.");
  return parts.join(" ");
}
