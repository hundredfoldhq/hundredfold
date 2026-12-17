/**
 * The gateway's promise about a prompt: text the operator did not type into the chat (a Todo's words, a comment, a
 * report, another session's message) is for the model to read, and the engine itself never acts on it.
 */

/** Not text. Tab and line breaks stay. */
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

// One backslash more than the text has, so `withoutPlainMarks` gives back exactly what was written. An address or a
// package version (`a@b`) has a visible character in front and is left as it is.
const UNMARKED = /(^|[^\x21-\x7e])(\\*)@/g;
const MARKED = /(^|[^\x21-\x7e])(\\*)\\@/g;

export function withoutControls(text: string): string {
  return text.replace(CONTROLS, "");
}

function plain(text: string): string {
  return text.replace(UNMARKED, "$1$2\\@");
}

/** Where `words` last stand in `text` up to the end of a line, or -1. */
function lastStanding(text: string, words: string): number {
  if (!words) return -1;
  for (let at = text.lastIndexOf(words); at >= 0; at = at === 0 ? -1 : text.lastIndexOf(words, at - 1)) {
    const next = text[at + words.length];
    if (next === undefined || next === "\n" || next === "\r") return at;
  }
  return -1;
}

/**
 * `prompt` as plain text, apart from `typed`: the operator's own message, which the prompt carries among what the
 * gateway adds around it. Without `typed`, or when the prompt does not carry it whole, all of it is plain.
 */
export function plainPrompt(prompt: string, typed?: string): string {
  const text = withoutControls(prompt);
  const own = withoutControls(typed ?? "").trim();
  const at = lastStanding(text, own);
  if (at < 0) return plain(text);
  return plain(text.slice(0, at)) + own + plain(text.slice(at + own.length));
}

/** What was written, from a prompt {@link plainPrompt} made: how an engine's own transcript is matched to a stored message. */
export function withoutPlainMarks(text: string): string {
  return text.replace(MARKED, "$1$2@");
}

/** A template's rendered text: a value filled in at the start is words, as it is anywhere else. */
export function plainOpening(template: string, rendered: string): string {
  const opening = /^\s*([/!])/.exec(rendered);
  if (!opening || template.trimStart().startsWith(opening[1]!)) return rendered;
  return rendered.replace(/^\s*/, "$&\\");
}
