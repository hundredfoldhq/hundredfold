import { isTodoId } from "../work-items/id.js";
import { DECISION_SURFACES, type DecisionOption, type DecisionSurface } from "./types.js";

/**
 * Parsing and limits for what an agent asks and what an operator answers. Every refusal names the field and
 * the limit; nothing is truncated or repaired.
 */

export const QUESTION_MAX = 300;
export const OPTIONS_MIN = 2;
export const OPTIONS_MAX = 4;
export const LABEL_MAX = 80;
export const DETAIL_MAX = 200;
export const CONTEXT_MAX = 1000;
export const ANSWER_TEXT_MAX = 2000;
export const EMPTY_ANSWER_MESSAGE = "Write an answer, or pick an option";

export class DecisionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecisionInputError";
  }
}

export interface ParsedAsk {
  question: string;
  options: DecisionOption[];
  recommended: number | null;
  allowOther: boolean;
  context: string | null;
  workItemId: string | null;
}

function text(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string") throw new DecisionInputError(`${field}: must be a string`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw new DecisionInputError(`${field}: must not be empty`);
  if (trimmed.length > max) throw new DecisionInputError(`${field}: at most ${max} characters are allowed (got ${trimmed.length})`);
  return trimmed;
}

function parseOptions(value: unknown): DecisionOption[] {
  if (!Array.isArray(value) || value.length < OPTIONS_MIN || value.length > OPTIONS_MAX) {
    throw new DecisionInputError(`options: ${OPTIONS_MIN} to ${OPTIONS_MAX} are allowed`);
  }
  const seen = new Set<string>();
  return value.map((entry, index): DecisionOption => {
    const where = `options[${index + 1}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new DecisionInputError(`${where}: must be an object with a label`);
    const raw = entry as Record<string, unknown>;
    const label = text(raw.label, `${where}.label`, 1, LABEL_MAX);
    const folded = label.toLowerCase();
    if (seen.has(folded)) throw new DecisionInputError(`${where}.label: options must be distinct (case-insensitively); "${label}" repeats`);
    seen.add(folded);
    const detail = absent(raw.detail) ? undefined : text(raw.detail, `${where}.detail`, 1, DETAIL_MAX);
    return { n: index + 1, label, ...(detail ? { detail } : {}) };
  });
}

function parseRecommended(value: unknown, optionCount: number): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > optionCount) {
    throw new DecisionInputError(`recommended: must be an option number from 1 to ${optionCount}`);
  }
  return value;
}

const absent = (value: unknown): boolean => value === undefined || value === null || value === "";

function parseTodoId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !isTodoId(value)) throw new DecisionInputError("workItemId: expected a Todo id such as ABC-1");
  return value;
}

export function parseAsk(body: Record<string, unknown>): ParsedAsk {
  const question = text(body.question, "question", 1, QUESTION_MAX);
  const options = parseOptions(body.options);
  if (body.allowOther !== undefined && typeof body.allowOther !== "boolean") throw new DecisionInputError("allowOther: must be true or false");
  return {
    question,
    options,
    recommended: parseRecommended(body.recommended, options.length),
    allowOther: body.allowOther !== false,
    context: absent(body.context) ? null : text(body.context, "context", 1, CONTEXT_MAX),
    workItemId: parseTodoId(body.workItemId),
  };
}

export interface ParsedAnswer {
  option: number | null;
  text: string | null;
  surface: DecisionSurface;
}

function parseSurface(value: unknown): DecisionSurface {
  if (typeof value !== "string" || !(DECISION_SURFACES as readonly string[]).includes(value)) {
    throw new DecisionInputError(`surface: must be one of ${DECISION_SURFACES.join(", ")}`);
  }
  return value as DecisionSurface;
}

function parseAnswerText(value: unknown): string {
  if (typeof value !== "string") throw new DecisionInputError("text: must be a string");
  const trimmed = value.trim();
  if (!trimmed) throw new DecisionInputError(EMPTY_ANSWER_MESSAGE);
  if (trimmed.length > ANSWER_TEXT_MAX) throw new DecisionInputError(`text: at most ${ANSWER_TEXT_MAX} characters are allowed (got ${trimmed.length})`);
  return trimmed;
}

/** Exactly one of option or text must be sent. */
function answerKind(body: Record<string, unknown>): "option" | "text" {
  const hasOption = body.option !== undefined && body.option !== null;
  const hasText = body.text !== undefined && body.text !== null;
  if (hasOption && hasText) throw new DecisionInputError("send exactly one of option or text, not both");
  if (!hasOption && !hasText) throw new DecisionInputError(EMPTY_ANSWER_MESSAGE);
  return hasOption ? "option" : "text";
}

/** The answer's shape, before it is held against the decision it answers (unknown option, Other off). */
export function parseAnswer(body: Record<string, unknown>): ParsedAnswer {
  const surface = parseSurface(body.surface);
  if (answerKind(body) === "text") return { option: null, text: parseAnswerText(body.text), surface };
  if (typeof body.option !== "number" || !Number.isInteger(body.option) || body.option < 1) throw new DecisionInputError("option: must be an option number");
  return { option: body.option, text: null, surface };
}
