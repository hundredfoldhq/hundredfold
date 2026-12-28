/**
 * Finds `-u` and `--user` among curl's own arguments, also bundled behind other short flags (`-sSu`). The command
 * is read as a shell reads it, so that a quoted argument over several lines does not end it, while an operator
 * or a line break outside quotes does.
 */

/** A `-u` or `--user` word of a curl command: where its `-` stands and how long the flag is. */
export interface CurlUserOption {
  at: number;
  length: number;
  /** The command is `curl.exe`, or a quoted line break stands in it before this flag. */
  offLine: boolean;
}

/** The strings open around a place, outermost first, by their quotes' keys (`0'`, `0"`, `1"`). */
export type OuterStrings = (at: number) => readonly string[];

/** `curl` as a word of its own, also after a line break as a string writes it. */
const CURL_WORD = /(?<=^|[^\w.-]|\\[nrt])curl(?:\.exe)?(?![\w.-])/gi;
const AT_CURL = new RegExp(CURL_WORD.source, "iy");
/** `u` with the short flags of curl that take no value before it, so that what follows is still `-u`'s. */
const AT_USER_FLAG = /-[#0-46:aBfgGiIjJklLMnNOpqRsSvVZ]{0,24}u|--user(?![\w-])/y;
/** A quote of a command that a single-quoted string holds: the string is closed, a quote added and it is opened again. */
const AT_SPLICE = /'\\+''|'\\*"'\\*"'/y;
const AT_WRITTEN_BREAK = /(?:r\\+)?n/y;

interface Walk {
  text: string;
  i: number;
  /** The quote that the command has open. */
  quote: string;
  /** How many backslashes the command's own `"` has: more where the command stands in a JSON string. */
  level: number;
  /** The command stands in a `'` string. */
  inSingle: boolean;
  /** Also a quoted line break ends the command. */
  byLine: boolean;
  wordStart: boolean;
  /** For the command and each substitution open in it, whether it is curl's. */
  curls: boolean[];
  found: CurlUserOption[];
  offLine: boolean;
  ended: boolean;
}

function sticky(pattern: RegExp, text: string, at: number): string | undefined {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
}

/** Steps over `length` characters that are part of a word. */
function pass(walk: Walk, length: number, wordStart = false): void {
  walk.i += length;
  walk.wordStart = wordStart;
}

function stepSplice(walk: Walk): boolean {
  if (!walk.inSingle) return false;
  const splice = sticky(AT_SPLICE, walk.text, walk.i);
  if (!splice) return false;
  if (!walk.quote) walk.quote = "'";
  else if (walk.quote === "'") walk.quote = "";
  pass(walk, splice.length);
  return true;
}

/** Whether the quote at `at`, after `backslashes` of them, closes a string that the command stands in. */
function endsOuter(walk: Walk, quote: string, backslashes: number): boolean {
  return quote === "'" ? walk.inSingle && backslashes === 0 : backslashes < walk.level;
}

/** A quote with the backslashes before it: it opens or closes a string of the command, ends the command, or is a character. */
function stepQuote(walk: Walk, quote: string, backslashes: number): void {
  if (endsOuter(walk, quote, backslashes)) {
    walk.ended = true;
    return;
  }
  const own = quote === "'" ? backslashes === 0 || walk.quote === "'" : backslashes === walk.level;
  if (own && !walk.quote) walk.quote = quote;
  else if (own && walk.quote === quote) walk.quote = "";
  pass(walk, backslashes + 1);
}

/** A line break, real or written, after the backslashes that start at the walk's place. */
function stepBrokenLine(walk: Walk, backslashes: number): boolean {
  const end = walk.i + backslashes;
  if (walk.text[end] === "\n" || walk.text.startsWith("\r\n", end)) {
    if (backslashes % 2 === 0) pass(walk, backslashes);
    else pass(walk, backslashes + (walk.text[end] === "\r" ? 2 : 1), true);
    return true;
  }
  const written = sticky(AT_WRITTEN_BREAK, walk.text, end);
  if (written) stepWrittenBreak(walk, backslashes, written.length);
  return written !== undefined;
}

/** Three backslashes or more are a continuation as a string writes it. One is the string's own line break. */
function stepWrittenBreak(walk: Walk, backslashes: number, length: number): void {
  if (backslashes >= 3) pass(walk, backslashes + length, true);
  else if ((!walk.quote || walk.byLine) && (walk.level > 0 || walk.inSingle)) walk.ended = true;
  else pass(walk, backslashes + length);
}

function stepBackslashes(walk: Walk): void {
  let end = walk.i;
  while (walk.text[end] === "\\") end += 1;
  const count = end - walk.i;
  const next = walk.text.charAt(end);
  if (next === '"' || next === "'") stepQuote(walk, next, count);
  else if (stepBrokenLine(walk, count)) return;
  else if (next === "t" && walk.level > 0) pass(walk, count + 1, true);
  // An odd number escapes what follows, which is then part of the word.
  else pass(walk, count + (count % 2 === 1 && next ? 1 : 0));
}

/** `$(` and a backtick open a command of their own, and `)` or a second backtick closes it. */
function stepSubstitution(walk: Walk): boolean {
  const c = walk.text[walk.i];
  if (c === "`" && walk.curls.length > 1) walk.curls.pop();
  else if (c === "`" || (c === "$" && walk.text[walk.i + 1] === "(")) walk.curls.push(false);
  else if (c === ")" && walk.curls.length > 1) walk.curls.pop();
  else return false;
  pass(walk, c === "$" ? 2 : 1, true);
  return true;
}

/** An operator, a line break or a comment ends the command: `&` of a redirect (`2>&1`) does not. */
function endsCommand(walk: Walk): boolean {
  const { text, i } = walk;
  const c = text[i];
  if (c === "&") return text[i - 1] !== ">" && text[i + 1] !== ">";
  return c === "\n" || c === ";" || c === "|" || c === ")" || (c === "#" && walk.wordStart);
}

/** At the start of a word of the command: whether it is `curl`, or curl's `-u`. */
function readWordStart(walk: Walk): void {
  const curls = walk.curls;
  const name = sticky(AT_CURL, walk.text, walk.i);
  if (name) curls[curls.length - 1] = true;
  walk.offLine ||= name?.toLowerCase() === "curl.exe";
  if (!curls[curls.length - 1]) return;
  const flag = sticky(AT_USER_FLAG, walk.text, walk.i);
  if (flag) walk.found.push({ at: walk.i, length: flag.length, offLine: walk.offLine });
}

function stepUnquoted(walk: Walk): void {
  if (stepSubstitution(walk)) return;
  if (endsCommand(walk)) {
    walk.ended = true;
    return;
  }
  const space = /\s/.test(walk.text[walk.i]);
  if (!space && walk.wordStart) readWordStart(walk);
  pass(walk, 1, space);
}

function step(walk: Walk): void {
  if (stepSplice(walk)) return;
  const c = walk.text[walk.i];
  if (c === "\\") stepBackslashes(walk);
  else if (c === '"' || c === "'") stepQuote(walk, c, 0);
  else if (!walk.quote) stepUnquoted(walk);
  else if (c === "\n" && walk.byLine) walk.ended = true;
  else {
    walk.offLine ||= c === "\n";
    pass(walk, 1);
  }
}

/** How many backslashes the command's own `"` has, inside the strings `outer`. */
function commandLevel(outer: readonly string[]): number {
  const string = outer.filter((key) => key.endsWith('"')).at(-1);
  return string === undefined ? 0 : 2 * Number.parseInt(string, 10) + 1;
}

/** Reads the command that the `curl` at `from` starts, and returns where it ends. */
function walkCommand(text: string, from: number, outer: readonly string[], byLine: boolean, found: CurlUserOption[]): number {
  const walk: Walk = {
    text, i: from, quote: "", level: commandLevel(outer), inSingle: outer.includes("0'"),
    byLine, wordStart: true, curls: [false], found, offLine: false, ended: false,
  };
  while (walk.i < text.length && !walk.ended) step(walk);
  return walk.i;
}

/**
 * Every `-u` and `--user` among curl's arguments in `text`, each character read once. With `byLine` each line is
 * read by itself, so that a stray quote on one cannot hide the command on the next.
 */
export function curlUserOptions(text: string, outerAt: OuterStrings, byLine: boolean): CurlUserOption[] {
  const found: CurlUserOption[] = [];
  let read = 0;
  for (const curl of text.matchAll(CURL_WORD)) {
    if (curl.index >= read) read = walkCommand(text, curl.index, outerAt(curl.index), byLine, found);
  }
  return found;
}
