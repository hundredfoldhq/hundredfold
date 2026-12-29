/**
 * The gateway's promise about a prompt: text the operator did not type into the chat (a Todo's words, a comment, a
 * report, another session's message) is for the model to read, and the engine itself never acts on it. A brief an
 * employee writes may still open with a slash command, as a hook's template may: that is its author's own instruction.
 */

/** Not text. Tab and line breaks stay. */
const CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

/** Characters that show nothing; a word may hold some. */
const UNSEEN = "[\\p{Cf}\\p{Cs}\\p{Co}\\p{Cn}\\p{Default_Ignorable_Code_Point}]*";
const spelled = (word: string): string => [...word].join(UNSEEN);

/** Where plain text carries a mark: what stands before it, and what follows. */
const SPOTS: ReadonlyArray<readonly [before: string, rest: string]> = [
  // An address or a package version (`a@b`) has a visible character in front, and is words.
  ["(?:^|[^\\x21-\\x7e])", "@"],
  [spelled("ultra") + UNSEEN, `(?:${["code", "think", "plan", "review"].map(spelled).join("|")})`],
];
// A spot is marked with one backslash more than the text has there, so `withoutPlainMarks` gives back exactly what was written.
const UNMARKED = SPOTS.map(([before, rest]) => new RegExp(`(${before})(\\\\*)(?=${rest})`, "giu"));
const MARKED = SPOTS.map(([before, rest]) => new RegExp(`(${before})(\\\\*)\\\\(?=${rest})`, "giu"));
const ANY_MARKS = SPOTS.map(([before, rest]) => new RegExp(`(${before})\\\\+(?=${rest})`, "giu"));

export function withoutControls(text: string): string {
  return text.replace(CONTROLS, "");
}

function plain(text: string): string {
  return UNMARKED.reduce((marked, spot) => marked.replace(spot, "$1$2\\"), text);
}

/** Where `words` last stand in `text`, not inside a longer word and up to the end of a line, or -1. */
function lastStanding(text: string, words: string): number {
  if (!words) return -1;
  for (let at = text.lastIndexOf(words); at >= 0; at = at === 0 ? -1 : text.lastIndexOf(words, at - 1)) {
    const next = text[at + words.length];
    const startsWord = at === 0 || /\s/.test(text[at - 1]!);
    if (startsWord && (next === undefined || next === "\n" || next === "\r")) return at;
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
  return MARKED.reduce((written, spot) => written.replace(spot, "$1$2"), text);
}

/** One spelling for a message and for the engine's copy of it, whether that copy was made plain or sent as typed. */
export function comparablePrompt(text: string): string {
  return ANY_MARKS.reduce((written, spot) => written.replace(spot, "$1"), withoutControls(text));
}

/** The first visible character, when it is one a command starts with. */
const OPENING = /^[^\x21-\x7e]*([/!])/;

/** A template's rendered text: a value filled in at the start is words, as it is anywhere else. */
export function plainOpening(template: string, rendered: string): string {
  const opening = OPENING.exec(rendered);
  if (!opening || OPENING.exec(template)?.[1] === opening[1]) return rendered;
  return `${rendered.slice(0, opening[0].length - 1)}\\${rendered.slice(opening[0].length - 1)}`;
}
