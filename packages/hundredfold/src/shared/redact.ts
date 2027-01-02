import {
  ARGS_FIELD,
  BETWEEN_ITEMS,
  commandLineSpans,
  CURL_ITEM,
  curlListFirstSpans,
  curlListSpans,
  holdsPassword,
  isCurlName,
  namesCurl,
  redactCurlItems,
} from "./redact-curl-list.js";
import { curlCommands, FLAGS_BEFORE_USER, pastNextKey, unbundled, unindented, type CurlCommands } from "./redact-curl-words.js";

const SECRET_KEY_RE = /(token|secret|password|passwd|pwd|api[_-]?key|private[_-]?key|client[_-]?secret|signing[_-]?secret|access[_-]?key(?![_-]?id)|passphrase|auth|bootstrap[_-]?grant(?![_-]?[a-z])|session[_-]?capability)/i;

const ENV_SECRET_NAME = /TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|ACCESS_KEY|PASSPHRASE|_KEY|SESSION_?CAPABILITY/i;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

/**
 * A structured value with its secrets hidden by the key that names them, the cookies of a `cookie` or `set-cookie`
 * field, and curl's passwords and cookies where the value's shape says whose they are: an item of a list, or the
 * arguments beside `command: "curl"`.
 */
export function redactJson<T>(value: T): T {
  return redactStructured(value, false);
}

/** `redactJson`, and with `wider` what is added to it for a tool call's input. */
function redactStructured<T>(value: T, wider: boolean): T {
  if (Array.isArray(value)) return redactCookieItems(redactCurlItems(value.map((v) => redactStructured(v, wider)), false, wider), false) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k) ? "[REDACTED]" : redactCookieField(k, redactStructured(v, wider));
    }
    if (namesCurl(out, wider)) redactCurlArguments(out, wider);
    return out as T;
  }
  return value;
}

/** Hides curl's passwords in the arguments of an object that names it, whether they are a list or one string. */
function redactCurlArguments(fields: Record<string, unknown>, wider: boolean): void {
  const command = "curl ";
  for (const [key, value] of Object.entries(fields)) {
    if (!ARGS_FIELD.test(key)) continue;
    if (Array.isArray(value)) fields[key] = redactCookieItems(redactCurlItems(value, true, wider), true);
    else if (typeof value === "string") {
      // On its own first: beside `curl `, a rule can take less of what the value hides by itself.
      const own = wider ? redactLargeText(value) : value;
      fields[key] = redactLargeText(command + own).slice(command.length);
    }
  }
}

/** A key that holds cookies, with `set-` a response's. */
const COOKIE_KEY = /(?<![a-z])(set-)?cookie$/i;

/** The value of the field `key` with its cookies hidden, where it holds them as a string or a list of strings. */
function redactCookieField(key: string, value: unknown): unknown {
  const named = COOKIE_KEY.exec(key);
  if (!named) return value;
  const next = named[1] ? NEXT_SET_COOKIE : NEXT_COOKIE;
  const hide = (item: unknown): unknown => (typeof item === "string" ? hideCookies(item, next) : item);
  return Array.isArray(value) ? value.map(hide) : hide(value);
}

/** A header's own name, where a string of cookies starts with it. */
const LEADING_COOKIE_NAME = /^\s{0,64}(set-)?cookie\s{0,8}:/i;

/** A string of cookies, as a header holds them, with or without its name, with their values hidden. */
function hideCookies(value: string, next: RegExp): string {
  const spans = namedCookiesIn(value, next);
  append(spans, partedCookieTails(value, next, spans));
  return redactSpans(value, spans);
}

/** Where a line of a string of cookies ends, as it is or as a string writes it. */
const COOKIE_LINE_END = /[\r\n]|(?<!\\)\\+[nr]/g;

/**
 * What is hidden besides `found`, for the values that are found only with the codes left out, as a code can part a
 * name or stand before the quote that opens a value: all of the line from such a value. The text rules read this
 * string again once it is serialised, and a mark amid the line may take a name that they go by.
 */
function partedCookieTails(value: string, next: RegExp, found: readonly Span[]): Span[] {
  const readings = [COLOUR_OR_ERASE_CODES, TERMINAL_CODES].map((pattern) => withoutCodes(value, pattern, () => ""));
  const parted = readings.flatMap((codeless) => (codeless.codes.length === 0 ? [] : placesWithCodes(codeless, namedCookiesIn(codeless.view, next))));
  if (parted.length === 0) return [];
  const known = [...found].sort((a, b) => a[0] - b[0]);
  const tails: Span[] = [];
  let i = 0;
  /** Where the furthest of `known` that starts by the place in hand ends. */
  let reach = 0;
  let end = 0;
  for (const [a, b] of parted.sort((x, y) => x[0] - y[0])) {
    if (a < end) continue;
    while (i < known.length && known[i][0] <= a) reach = Math.max(reach, known[i++][1]);
    if (b <= reach) continue;
    end = skipTo(value, a, COOKIE_LINE_END);
    tails.push([a, end]);
  }
  return tails;
}

/** Where the values of the cookies in `value` stand, past the header's name where it starts with one. */
function namedCookiesIn(value: string, next: RegExp): Span[] {
  const named = LEADING_COOKIE_NAME.exec(value);
  if (!named) return cookiesIn(value, next);
  const at = named[0].length;
  return cookiesIn(value.slice(at), named[1] ? NEXT_SET_COOKIE : NEXT_COOKIE).map(([a, b]): Span => [a + at, b + at]);
}

/** Curl's `-b` or `--cookie` as a whole item, also behind other flags, and at the start of one that holds the cookies. */
const COOKIE_OPTION = String.raw`(?:-${FLAGS_BEFORE_USER}{0,24}b|--cookie)`;
const WHOLE_COOKIE_OPTION = new RegExp(`^${COOKIE_OPTION}$`);
const STARTS_COOKIE_OPTION = new RegExp(String.raw`^(?:-${FLAGS_BEFORE_USER}{0,24}b=?|--cookie=)`);

/** Where the cookies start in `item`, one of curl's arguments after `before`. None where it holds none. */
function cookiesStart(before: unknown, item: string): number | undefined {
  if (typeof before === "string" && WHOLE_COOKIE_OPTION.test(before)) return 0;
  return STARTS_COOKIE_OPTION.exec(item)?.[0].length;
}

/** `list` with the cookies that curl is given hidden, after its `curl` item or, with `allCurls`, anywhere in it. */
function redactCookieItems(list: unknown[], allCurls: boolean): unknown[] {
  const first = allCurls ? 0 : list.findIndex(isCurlName);
  if (first < 0) return list;
  return list.map((item, i) => {
    if (i < first || typeof item !== "string") return item;
    const at = cookiesStart(list[i - 1], item);
    return at === undefined ? item : item.slice(0, at) + hideCookies(item.slice(at), NEXT_COOKIE);
  });
}

/**
 * `redactJson` for a tool call's input, whose strings are then redacted one by one, so that more is told by the shape:
 * the item after a secret option of a list, as `["--password", "x"]`; `-U` and `--proxy-user` items; and the
 * arguments beside a command line that runs curl. Not for a value that is redacted again as text: the other rules
 * read it with these items in it, and may go by them to hide what follows. The last pass over a text adds its own.
 */
export function redactToolInput<T>(input: T): T {
  // Each over the finished value of the one before: a rule can go by an item that a later one hides, as `-su`.
  return redactOptionValues(redactStructured(redactJson(input), true)) as T;
}

function redactOptionValues(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item, i) => {
      if (isOptionValue(value[i - 1], item)) return "[REDACTED]";
      return typeof item === "string" ? item.replace(GLUED_SECRET_OPTION, "$1[REDACTED]") : redactOptionValues(item);
    });
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactOptionValues(v)]));
}

/** Whether `item` is the value of the secret option `before` it, and no option itself. */
function isOptionValue(before: unknown, item: unknown): boolean {
  if (typeof before !== "string" || !WHOLE_SECRET_OPTION.test(before)) return false;
  if (typeof item === "number") return true;
  return typeof item === "string" && item !== "" && !OPTION_ITEM.test(item.slice(0, 100));
}

/**
 * A JSON key that names a secret by its last word: `token`, `access_token`, `clientSecret`, `api-key`.
 * Matched on the word's end, not inside it, so `author` and `tokens` (a count) stay as they are.
 */
const SECRET_JSON_KEY_END = /(?:token|secret|password|passwd|passphrase|apikey|privatekey|accesskey|secretkey|auth|bootstrapgrant|sessioncapability)$/i;

function isSecretJsonKey(key: string): boolean {
  return SECRET_JSON_KEY_END.test(key.replace(/[_.-]/g, ""));
}

/** A range of text to redact, as `[from, to)`. */
type Span = [number, number];

/** Replaces each span, spans that touch or overlap as one, and moves `moving` as `replaceMoving` does. */
function redactSpans(text: string, spans: Span[], moving: Span[] = []): string {
  const merged = mergedSpans(spans);
  const edits: Edit[] = [];
  let out = "";
  let last = 0;
  for (const [from, end] of merged) {
    // A mark stays where it ends a span: a later pass goes by it too.
    const to = beforeMark(text, from, end);
    out += text.slice(last, from);
    edits.push({ at: from, length: to - from, put: REDACTED_MARK.length, kept: 0, shift: out.length - from });
    out += REDACTED_MARK;
    last = to;
  }
  moveSpans(moving, edits);
  return out + text.slice(last);
}

/** A shell's line continuation, as written and as a JSON string writes it. */
const CONTINUATION = String.raw`(?:\\\r?\n|\\{3,}(?:r\\+)?n)`;
/** The indent of a line, with tabs as a JSON string writes them. */
const INDENT = String.raw`\s*(?:\\+t\s*)*`;
/**
 * A name with a value of its own: `password: x`, `"token": "x"`, `API_TOKEN= x`, `API_TOKEN='x'`. Before a `=` it must
 * hold a secret word, since a base64 value can end in one, with a closing quote after it. Its length is bounded, or one
 * long word would take quadratic time.
 */
const NAMES_VALUE = String.raw`(?:\\*["'])?[\w.-]+(?:\\*["'])?\s*:\s|\w{0,64}(?:token|secret|pass|pwd|_key|session_capability)\w{0,64}\s*=(?:\s|\s*\\*["'])`;
/**
 * Where a value can start on a continued line: past its indent, and not at an option or a name with a value of its
 * own. `mysql --password \` prompts for the password, and the line after it holds the next option.
 */
const VALUE_START = String.raw`(?!\s|\\+t|${CONTINUATION}|--[a-z]|-[a-z](?![\w-])|${NAMES_VALUE})`;
/** Line continuations, each with the indent of its next line. What stands after them is still the value of what stands before. */
const CONTINUATIONS = `(?:(?:${CONTINUATION}${INDENT})+${VALUE_START})?`;
/** The space after a name, before its value: it may open with a continuation glued to the name, then an indent. */
const SPACE = String.raw`(?:\s+${CONTINUATIONS}|${CONTINUATION}(?=\s|\\+t)${INDENT}${CONTINUATIONS}${VALUE_START})`;

const SECRET_OPTION_NAME = "--(?:password|passwd|pwd|passphrase|token|secret|api-key|access-key|secret-key|secret-access-key)";
/**
 * More options that take a secret, and curl's option for a token. Apart from those: among the other rules, the value of
 * one would take text that a later rule goes by, as in `--access-token Authorization: Bearer x`.
 */
const MORE_OPTION_NAME = "--(?:access-token|auth-token|client-secret|db-password|session-capability)";
const LATE_OPTION_NAME = `(?:--oauth2-bearer|${MORE_OPTION_NAME})`;
/** In a structured list, any of them. */
const WHOLE_SECRET_OPTION = new RegExp(`^(?:${SECRET_OPTION_NAME}|${LATE_OPTION_NAME})$`, "i");
/** Such an option with its value in the same item, which is all of the rest of it. */
const GLUED_SECRET_OPTION = new RegExp(`^((?:${SECRET_OPTION_NAME}|${LATE_OPTION_NAME})=)[^]+$`, "i");
/** What stands between an option and its value: `=` or space, which a continuation may come before or after. */
const OPTION_SEPARATOR = `(?:=${CONTINUATIONS}|${SPACE})`;

/**
 * Where a quoted run that opens just before `from` ends: at its closing quote, else at the end of
 * its line, else at `limit`. `escapes` says whether a backslash escapes a quote in it.
 */
function quotedRunEnd(text: string, from: number, quote: string, limit: number, escapes: boolean): number {
  let i = from;
  while (i < limit) {
    const c = text[i];
    if (c === quote || c === "\n") return i;
    i += c === "\\" && escapes ? 2 : 1;
  }
  return limit;
}

/** A quote with the backslashes before it, or (with no `quote`) backslashes that escape no quote. */
interface Quote {
  quote: string;
  /** The quote and how deeply it is escaped: `"` and `\"` open and close different strings. */
  key: string;
  level: number;
  /** How many backslashes stand before it. */
  backslashes: number;
  end: number;
}

/**
 * How deeply a `"` after `backslashes` of them is escaped: 0 as written, 1 as in a JSON string, 3 as
 * in JSON inside JSON. Backslashes beyond a level are literal ones.
 */
function escapeLevel(backslashes: number): number {
  let level = 0;
  while (backslashes % (2 * level + 2) !== level) level = 2 * level + 1;
  return level;
}

/** Reads the backslashes and quote at `i`. The open-string and value readers both go through this, so they agree. */
function readQuote(text: string, i: number): Quote {
  let at = i;
  while (text[at] === "\\") at += 1;
  const c = text[at];
  if (c !== '"' && c !== "'") return { quote: "", key: "", level: 0, backslashes: at - i, end: at };
  // A `'` has no escaped form that opens a string of its own.
  const level = c === "'" ? 0 : escapeLevel(at - i);
  return { quote: c, key: `${level}${c}`, level, backslashes: at - i, end: at + 1 };
}

/** Stands among the open strings before a `'` one that is printed as source code, so that it doubles its backslashes. */
const PRINTED = "printed";
/** What stands before such a string: `{'out': '...'}`, `run('...')`. A shell's `'...'` follows a space or a `=`. */
const BEFORE_PRINTED = /[:,[({]\s{0,4}$/;

/** Whether a `'` whose backslashes, or the quote itself, start at `i` opens such a string. */
function opensPrinted(text: string, i: number): boolean {
  return BEFORE_PRINTED.test(text.slice(Math.max(0, i - 5), i));
}

/**
 * Whether `count` backslashes escape the character after them. Inside a double-quoted string each
 * backslash of the value is written as two, or more where that string is itself escaped, and a
 * printed string doubles them once more.
 */
function escapesNext(count: number, around: readonly string[]): boolean {
  const string = around.filter((key) => key.endsWith('"')).at(-1);
  const perBackslash = (string ? 2 * Number.parseInt(string, 10) + 2 : 1) * (around.includes(PRINTED) ? 2 : 1);
  return Math.ceil(count / perBackslash) % 2 === 1;
}

/**
 * How many backslashes the strings outside a printed one write for each of its own, or undefined where no
 * string is printed.
 */
function printedUnit(around: readonly string[]): number | undefined {
  const printed = around.lastIndexOf(PRINTED);
  if (printed < 0) return undefined;
  const outer = around.slice(0, printed).filter((key) => key.endsWith('"')).at(-1);
  return outer ? 2 * Number.parseInt(outer, 10) + 2 : 1;
}

/** The level of a string that nothing escaped can be outside of: the printed string itself. */
const PRINTED_LEVEL = -1;

/** The level of the string that a `"` after so many backslashes opens or closes. */
function quoteLevel(backslashes: number, around: readonly string[]): number {
  const unit = printedUnit(around);
  if (unit === undefined) return escapeLevel(backslashes);
  const printed = (backslashes - unit + 1) / unit;
  return printed < 0 ? PRINTED_LEVEL : escapeLevel(Math.floor(printed / 2));
}

/** Whether `token` is a quote that the printed string around it escapes: `'it\'s \\"here\\"'`. */
function isPrintedEscape(token: Quote, around: readonly string[]): boolean {
  if (!token.quote || token.backslashes === token.level) return false;
  const unit = printedUnit(around);
  if (unit === undefined) return false;
  if (token.quote === "'") return Math.floor(token.backslashes / unit) % 2 === 1;
  return ((token.backslashes - token.level) / (2 * token.level + 2)) % 2 === 1;
}

/** A quote that is only a character: `\'`, the apostrophe inside a word, or one that a printed string escapes. */
function isLiteralQuote(text: string, token: Quote, around: readonly string[]): boolean {
  if (token.quote !== "'") return isPrintedEscape(token, around);
  if (token.backslashes > 0) return token.backslashes % 2 === 1 || escapesNext(token.backslashes, around);
  if (!/[A-Za-z]/.test(text[token.end - 2] ?? "") || !/[A-Za-z]/.test(text[token.end] ?? "")) return false;
  // The `n` of a line break as a string writes it is no letter of a word.
  return !/\\[nrt]$/.test(text.slice(Math.max(0, token.end - 3), token.end - 1));
}

const QUOTE_OR_ESCAPE = /["'\\]/;
const QUOTE_ESCAPE_OR_BREAK = /["'\\\n]/g;
const NEXT_QUOTE_OR_ESCAPE = /["'\\]/g;

/** The first character from `i` that `stop`, a global pattern of one character, matches, else the text's end. */
function skipTo(text: string, i: number, stop: RegExp): number {
  stop.lastIndex = i;
  return stop.exec(text)?.index ?? text.length;
}

/** The strings open around a position, outermost first, by their quotes' keys. */
type OpenStrings = (at: number) => readonly string[];

/** Whether the `'` at `at` is read as one that opens no string, though it is no literal quote by itself. */
type NeverOpens = (text: string, at: number) => boolean;

/** A `'` after a letter and before a space: a plural's apostrophe (`the users' keys`), or the end of `b'two words'`. */
const WORD_ENDS_IN_QUOTE = /'(?<=[a-z]')(?=\s|\\+[nrt])/i;
const AT_WORD_END = new RegExp(WORD_ENDS_IN_QUOTE.source, "iy");

/** The lenient reading of the quotes around a value: a `'` that ends a word opens no string. */
const endsWord: NeverOpens = (text, at) => {
  AT_WORD_END.lastIndex = at;
  return AT_WORD_END.test(text);
};

/**
 * How a rule reads the quotes around a value: the strings that the text starts in, and whether it is the lenient
 * reading. That one is made as well as the strict one and what both find is hidden, so it only ever hides more.
 */
interface Reading {
  outer: readonly string[];
  lenient: boolean;
}

function readStrings(text: string, { outer, lenient }: Reading): OpenStrings {
  return openStrings(text, outer, lenient ? endsWord : undefined);
}

/** Closes the string at `depth` and those inside it, with the mark of a printed one. */
function closeFrom(open: string[], depth: number): void {
  open.length = depth > 0 && open[depth - 1] === PRINTED ? depth - 1 : depth;
}

/** Opens or closes what the `token` read at `i` does among the `open` strings. */
function readInto(open: string[], text: string, i: number, token: Quote, neverOpens: NeverOpens | undefined): void {
  const depth = open.indexOf(token.key);
  if (depth >= 0 && !isPrintedEscape(token, open)) closeFrom(open, depth);
  else if (token.quote && !isLiteralQuote(text, token, open) && !neverOpens?.(text, i)) {
    if (token.quote === "'" && opensPrinted(text, i)) open.push(PRINTED);
    open.push(token.key);
  } else if (isWrittenBreak(text, token)) closeInnerLine(open, token.backslashes);
}

/**
 * Reads the strings open around a position from the start of its line. Quotes nest (`"run 'a b'"`),
 * and a line break written inside a string (`\\n`) ends what was opened in it, as a real one ends all.
 * `at` only grows from one call to the next, so the text is read once. `outer` are the strings open
 * where the text starts, when it is a part of a longer one. With `overLines`, no line break ends anything.
 */
function openStrings(text: string, outer: readonly string[], neverOpens?: NeverOpens, overLines = false): OpenStrings {
  let i = 0;
  let open = [...outer];
  return (at) => {
    for (i = skipTo(text, i, QUOTE_ESCAPE_OR_BREAK); i < at; i = skipTo(text, i, QUOTE_ESCAPE_OR_BREAK)) {
      if (text[i] === "\n") {
        if (!overLines) open = [];
        i += 1;
        continue;
      }
      const token = readQuote(text, i);
      if (!overLines || !isWrittenBreak(text, token)) readInto(open, text, i, token, neverOpens);
      i = token.end;
    }
    return open;
  };
}

/** Whether `token` is the backslashes of a line break as some string writes one: `\\n`. */
function isWrittenBreak(text: string, token: Quote): boolean {
  return !token.quote && token.backslashes > 0 && /[nr]/.test(text.charAt(token.end));
}

/** The level of the string that writes a line break with so many backslashes: one more than its closing quote has. */
function breakLevel(backslashes: number, around: readonly string[]): number {
  const unit = printedUnit(around);
  if (unit === undefined) return escapeLevel(backslashes - 1);
  // The printed string doubles the backslashes of a line break inside it. Its own has one more than the text before it.
  const printed = Math.floor(backslashes / unit);
  return printed % 2 === 1 || printed === 0 ? PRINTED_LEVEL : escapeLevel(printed / 2 - 1);
}

/** Closes the strings opened inside the one that a line break with so many backslashes belongs to, when that one is open. */
function closeInnerLine(open: string[], backslashes: number): void {
  const level = breakLevel(backslashes, open);
  const at = level === PRINTED_LEVEL ? open.lastIndexOf(PRINTED) + 1 : open.indexOf(`${level}"`);
  if (at >= 0) open.length = Math.min(open.length, at + 1);
}

/** Where a run opened by `opening` closes: the closing quote's first backslash and the end of it. */
type RunClose = { start: number; end: number };
type CloseFinder = (from: number, opening: Quote, around: readonly string[]) => RunClose | undefined;

/** Whether `token` ends a string that holds the run `opening` started, so the run cannot go past it. */
function endsOuterString(token: Quote, opening: Quote, around: readonly string[]): boolean {
  if (!token.quote || isPrintedEscape(token, around)) return false;
  return around.includes(token.key) || (token.quote === opening.quote && token.level < opening.level);
}

/** The level of the innermost JSON string around, or `PRINTED_LEVEL` where there is none. */
function innermostLevel(around: readonly string[]): number {
  const string = around.filter((key) => key.endsWith('"')).at(-1);
  return string === undefined ? PRINTED_LEVEL : Number.parseInt(string, 10);
}

/** Whether `token` is a line break of a string further out than the one that the run `opening` started is in, so the run cannot go past it. */
function endsOuterLine(text: string, token: Quote, opening: Quote, around: readonly string[]): boolean {
  if (!isWrittenBreak(text, token)) return false;
  // A `"` is escaped once deeper than the string it stands in. One not escaped stands in the printed string itself, or in none.
  const holder = opening.quote === '"' ? Math.floor((quoteLevel(opening.backslashes, around) - 1) / 2) : innermostLevel(around);
  return breakLevel(token.backslashes, around) < holder;
}

/**
 * What a quote opens and closes. One that the printed string around it escapes goes by its level in that
 * string: `'NAME=\'two words\''`, and a value may end in backslashes of its own.
 */
function runKind(token: Quote, around: readonly string[]): string {
  if (!isPrintedEscape(token, around)) return token.key;
  return token.quote === "'" ? "printed'" : `printed${quoteLevel(token.backslashes, around)}"`;
}

/**
 * How far a closing quote is looked for: on the same line, on any later one, or there and past what only looks like an
 * end: a splice, which writes a `'` of the run (`'it'\''s'`), and a line break of a string further out.
 */
type CloseReach = "line" | "lines" | "word";

/** Where the splice that `token` is the first quote of ends, for a reach that goes past it. */
function tokenSpliceEnd(text: string, token: Quote, reach: CloseReach): number | undefined {
  return reach === "word" && token.quote ? endOf(AT_SPLICE, text, token.end - 1) : undefined;
}

/** Whether `token` is a quote that closes a run of that kind. */
function isOfKind(token: Quote, kind: string, around: readonly string[]): boolean {
  return token.quote !== "" && runKind(token, around) === kind;
}

/** Whether the run that `opening` started cannot go past `token`. */
function endsRun(text: string, token: Quote, opening: Quote, around: readonly string[], reach: CloseReach): boolean {
  return endsOuterString(token, opening, around) || (reach !== "word" && endsOuterLine(text, token, opening, around));
}

/** The same quote at the same escape level. A failed search is not repeated. */
function closeFinder(text: string, reach: CloseReach = "line"): CloseFinder {
  const stop = reach === "line" ? QUOTE_ESCAPE_OR_BREAK : NEXT_QUOTE_OR_ESCAPE;
  const noneBefore = new Map<string, number>();
  return (from, opening, around) => {
    const kind = runKind(opening, around);
    if (from < (noneBefore.get(kind) ?? 0)) return undefined;
    let i = skipTo(text, from, stop);
    while (i < text.length && text[i] !== "\n") {
      const token = readQuote(text, i);
      const splice = tokenSpliceEnd(text, token, reach);
      if (!splice && isOfKind(token, kind, around)) return { start: i, end: token.end };
      if (!splice && endsRun(text, token, opening, around, reach)) break;
      i = skipTo(text, splice ?? token.end, stop);
    }
    noneBefore.set(kind, i);
    return undefined;
  };
}

/**
 * The head of `"key": "value"` in text, at any depth of escaping (`\"key\": \"value\"`), and of the
 * single-quoted pair a dict is printed as. Only the head is a pattern: one that repeats a group over
 * a long value overflows the regex engine's stack, so `pairValueEnd` finds the end in code.
 */
const PAIR_HEAD = /(["'])([A-Za-z0-9_.-]{1,64})\\*\1\s*:\s*(\\*)(["'])/g;
/** The prefix of a Python or Rust string: `b'two words'`. */
const PREFIX = "[bBrRuUfF]{1,2}";
/** The same head where the value has such a prefix, which stands before its quote. */
const PREFIXED_PAIR_HEAD = new RegExp(String.raw`(["'])([A-Za-z0-9_.-]{1,64})\\*\1\s*:(?:\s|\\+[nrt])*${PREFIX}(\\*)(["'])`, "g");

/** Line breaks as a string writes them, one at least, between a pair's colon and its value. The heads above read real ones. */
const WRITTEN_BREAKS = String.raw`\s*(?:\\+[nrt]\s*)+`;
const BROKEN_PAIR_HEAD = new RegExp(String.raw`(["'])([A-Za-z0-9_.-]{1,64})\\*\1\s*:${WRITTEN_BREAKS}(\\*)(["'])`, "g");

/** What follows a quote that closes a string, and not one that opens a value: `"Password:\n" && next`. */
const AT_STRING_END = /(?:\s|$|[,)\]}<>]|&&|\|\||\\+[nrt]|[;|&.:](?:[\s"'\\]|$))/y;

function closesBefore(text: string, at: number): boolean {
  AT_STRING_END.lastIndex = at;
  return AT_STRING_END.test(text);
}

/** A quote that ends a word before a space: a plural's apostrophe, or inches (`a 5" disk`). */
const AT_QUOTE_AFTER_WORD = /(?<=\w)\\*["'](?=\s|\\+[nrt]|$)/y;

/**
 * The reading that tells whether a quote closes a string: one that ends a word opens none. A string read as open
 * where there is none would have a value's own quote close it, and the value stay in clear.
 */
const opensNoString: NeverOpens = (text, at) => {
  AT_QUOTE_AFTER_WORD.lastIndex = at;
  return AT_QUOTE_AFTER_WORD.test(text);
};

/**
 * The same, but that a string's prefix is no word (`f" started"`), and that a quote after one opens no string
 * before a closing bracket or a separator either (`(5")`).
 */
const AT_QUOTE_AFTER_WORD_NOT_PREFIX = /(?<=\w)(?<!(?<!\w)[bBrRuUfF]{1,2})\\*["'](?=\s|\\+[nrt]|[)\]},;]|$)/y;

const opensNoStringButPrefixes: NeverOpens = (text, at) => {
  AT_QUOTE_AFTER_WORD_NOT_PREFIX.lastIndex = at;
  return AT_QUOTE_AFTER_WORD_NOT_PREFIX.test(text);
};

/** The strings open around a place, as read from the start of its line, and over the lines before it. */
interface Around {
  line: OpenStrings;
  overLines: OpenStrings;
}

function readAround(text: string, outer: readonly string[], neverOpens = opensNoString): Around {
  return { line: openStrings(text, outer, neverOpens), overLines: openStrings(text, outer, neverOpens, true) };
}

/**
 * The readings that all have to find a quote closing a string before the value after it is left in clear. Each
 * one misreads quotes that another reads right.
 */
function readArounds(text: string, outer: readonly string[]): Around[] {
  return [readAround(text, outer), readAround(text, outer, opensNoStringButPrefixes)];
}

/** Whether `token` is the quote of a string in `open`, and not a character in it. */
function closesOneOf(text: string, token: Quote, open: readonly string[]): boolean {
  return open.includes(token.key) && !isLiteralQuote(text, token, open);
}

/** Whether what stands at `at` can follow a string's end. A letter or a digit is a value's: the readings of the strings around can be wrong. */
function mayFollowString(text: string, at: number): boolean {
  return !/\w/.test(text.charAt(at));
}

/** How far before a key, and after its break, the printed string that holds them is looked for. */
const PRINTED_BEFORE = 256;
const PRINTED_AFTER = 1024;
const SINGLE_QUOTES = /(\\*)'/g;

/** The `'`s in `text`, as where each stands and how many backslashes it has. */
function singleQuotes(text: string): { at: number; backslashes: number }[] {
  return [...text.matchAll(SINGLE_QUOTES)].map((m) => ({ at: m.index, backslashes: m[1].length }));
}

/**
 * Whether a quote escaped like `token` is still open where the key stands, in the printed string that holds both,
 * with only prose after it: an odd number of them stand before the key, the last one follows no word, as a plural's
 * apostrophe does, and no bracket stands between it and the key, which would then be a dict's or a call's.
 */
function followsOpenEscape(text: string, token: Quote, keyAt: number): boolean {
  const before = text.slice(Math.max(0, keyAt - PRINTED_BEFORE), keyAt).split("\n").at(-1) ?? "";
  const quotes = singleQuotes(before);
  const opening = quotes.map((q) => q.backslashes === 0 && opensPrinted(before, q.at)).lastIndexOf(true);
  // A splice's quotes are not ones that a printed string escapes.
  if (opening < 0 || SPLICE.test(before)) return false;
  const alike = quotes.slice(opening + 1).filter((q) => q.backslashes === token.backslashes && !isContraction(before, q.at));
  const last = alike.at(-1)?.at ?? 0;
  if (alike.length % 2 === 0 || /\w/.test(before.charAt(last - 1))) return false;
  // A value may end in punctuation before its quote (`b!\\'`), after the bracket of what holds the key. The
  // character at a bare key's place is that of the comma after the item before it.
  if (holdsOpenDict(before.slice(alike[0].at, last)) || holdsOpenLiteral(before.slice(alike[0].at) + text.charAt(keyAt))) return false;
  // A bare key's place is that of the bracket or comma before it.
  return !OPENING_BRACKET.test(before.slice(last) + text.charAt(keyAt));
}

/** A `{` with a key after it. */
const AT_DICT_KEY = /\{\s{0,4}(?:\\{0,7}["'])?[\w.-]{1,64}(?:\\{0,7}["'])?\s{0,4}:/y;

/** Whether a dict is still open where `text` ends: a `{` before a key, that no `}` has closed. */
function holdsOpenDict(text: string): boolean {
  const open: number[] = [];
  for (const brace of text.matchAll(/[{}]/g)) {
    if (brace[0] === "{") open.push(brace.index);
    else open.pop();
  }
  return open.some((at) => {
    AT_DICT_KEY.lastIndex = at;
    return AT_DICT_KEY.test(text);
  });
}

/** The same with line breaks as a string writes them after the brace, and spaces in the key. */
const AT_SPACED_DICT_KEY = /\{(?:\s|\\{1,7}[nrt]){0,4}(?:\\{0,7}["'])?[\w.-][\w. -]{0,63}(?:\\{0,7}["'])?\s{0,4}:/y;
/** A `[` or `(` with a quoted item and a comma after it, as a list or a call has. */
const AT_LIST_ITEM = /[[(](?:\s|\\{1,7}[nrt]){0,4}\\{0,7}["'][^"'\\\n]{0,64}\\{0,7}["']\s{0,4},/y;

/** A bracket, or a quote with the backslashes before it. */
const BRACKET_OR_QUOTE = /[{}()[\]]|(?<!\\)\\*["']/g;
/** What stands before the quote of a key, a value or an item. */
const BEFORE_ITEM = /[{[(:,](?:\s|\\{1,7}[nrt]){0,4}$/;
const OPENERS: Record<string, string> = { "}": "{", "]": "[", ")": "(" };

/** Drops the last of the brackets at `open` that is an `opener`, with those inside it. */
function closeBracket(open: number[], text: string, opener: string): void {
  let at = open.length - 1;
  while (at >= 0 && text[open[at]] !== opener) at -= 1;
  if (at >= 0) open.length = at;
}

/** Where the string that `quote` opens at the end of `text.slice(0, from)` ends, else `from`. */
function pastItem(text: string, from: number, quote: string): number {
  for (let at = text.indexOf(quote, from); at >= 0; at = text.indexOf(quote, at + 1)) {
    // With more backslashes before it, it is a quote of the string's own.
    if (text[at - 1] !== "\\") return at + quote.length;
  }
  return from;
}

/**
 * As `holdsOpenDict`, also for a list or a call, a `[` or `(` before a quoted item. A bracket closes only one of
 * its own kind, and one in a quoted value is the value's.
 */
function holdsOpenLiteral(text: string): boolean {
  const open: number[] = [];
  const next = new RegExp(BRACKET_OR_QUOTE);
  for (let m = next.exec(text); m; m = next.exec(text)) {
    if ("{[(".includes(m[0])) open.push(m.index);
    else if (m[0] in OPENERS) closeBracket(open, text, OPENERS[m[0]]);
    else if (open.length > 0 && BEFORE_ITEM.test(text.slice(Math.max(0, m.index - 32), m.index))) next.lastIndex = pastItem(text, next.lastIndex, m[0]);
  }
  return open.some((at) => [AT_SPACED_DICT_KEY, AT_LIST_ITEM].some((literal) => standsFrom(literal, text, at)));
}

/** Whether the sticky `pattern` matches at `at`. */
function standsFrom(pattern: RegExp, text: string, at: number): boolean {
  pattern.lastIndex = at;
  return pattern.test(text);
}

/** Whether no quote escaped like `token` follows it before the printed string ends, as one that closes a value would. */
function endsItsEscapes(text: string, token: Quote): boolean {
  const after = text.slice(token.end, token.end + PRINTED_AFTER).split("\n")[0];
  const quotes = singleQuotes(after);
  const closing = quotes.findIndex((q) => q.backslashes === 0);
  if (closing < 0 || SPLICE.test(after)) return false;
  return quotes.slice(0, closing).every((q) => q.backslashes !== token.backslashes);
}

/** A bracket that opens a dict, a list or a call, which a prompt seldom has. */
const OPENING_BRACKET = /[{[(]/;

/** A shell variable glued to a quote, then the next command: what a prompt's string goes on with. */
const AT_VARIABLE_THEN_COMMAND = /"?\$\{?[A-Za-z_]\w*\}?"?(?=[ \t]*;[ \t]|[ \t]+(?:&&|\|\||\|)[ \t])/y;

/**
 * Whether `token`, a `'` that a printed string escapes, closes one that was escaped the same way before the key:
 * `'echo \'Enter password:\\n\'$NEXT; ls'`. A value that is cut off before its closing quote can look the same
 * up to there, so only that shape is taken.
 */
function closesEscapedQuote(text: string, token: Quote, keyAt: number): boolean {
  AT_VARIABLE_THEN_COMMAND.lastIndex = token.end;
  if (token.quote !== "'" || token.backslashes === 0 || !AT_VARIABLE_THEN_COMMAND.test(text)) return false;
  return followsOpenEscape(text, token, keyAt) && endsItsEscapes(text, token);
}

/** Prose before a quoted word, as no key of a dict or of JSON has: `Enter "token"`. */
const AFTER_A_WORD = /[A-Za-z][ \t]+$/;

/** A shell operator with spaces around it, or a `;` before one: what follows a prompt's closing quote. */
const BEFORE_NEXT_COMMAND = /(?:[ \t]*;|[ \t]+(?:&&|\|\||\|))[ \t]/y;

function precedesCommand(text: string, at: number): boolean {
  BEFORE_NEXT_COMMAND.lastIndex = at;
  return BEFORE_NEXT_COMMAND.test(text);
}

const QUOTES_WITH_BACKSLASHES = /(\\*)(["'])/g;

/** What stands before a quote that opens a string of a command: `echo "x"`, `A="x"`, `$("x"`. */
const BEFORE_COMMAND_STRING = /[\s=(]/;

/** Whether the quotes at `open` and `close` hold a string of a command, and are not a value's end and a later quote. */
function holdsCommandString(text: string, open: RegExpExecArray, close: RegExpExecArray): boolean {
  const start = open.index + open[0].length;
  if (!BEFORE_COMMAND_STRING.test(text.charAt(open.index - 1)) || /\s/.test(text.charAt(start))) return false;
  return close.index > start && closesBefore(text, close.index + close[0].length);
}

/**
 * Whether the quotes like `token` on the rest of its line are those of whole strings, as after a prompt. After one
 * that opens a value, the first of them closes it, whether or not their number is even.
 */
function pairsUpAfter(text: string, token: Quote): boolean {
  const rest = text.slice(token.end, token.end + PRINTED_AFTER).split("\n")[0];
  // A line read only in part says nothing.
  if (rest.length === PRINTED_AFTER) return false;
  const alike = [...rest.matchAll(QUOTES_WITH_BACKSLASHES)].filter((m) => m[2] === token.quote && m[1].length === token.backslashes);
  return alike.length % 2 === 0 && alike.every((open, i) => i % 2 === 1 || holdsCommandString(rest, open, alike[i + 1]));
}

/**
 * Whether the quote that a key starts with closes a string around it, so that the key is a quoted word of that
 * string. A string from an earlier line is taken for one only around prose, where a command follows the value's quote.
 */
function closesKeyString(text: string, keyAt: number, keyQuote: Quote, valueQuote: Quote, around: Around): boolean {
  if (closesOneOf(text, keyQuote, around.line(keyAt))) return true;
  if (!AFTER_A_WORD.test(text.slice(Math.max(0, keyAt - 8), keyAt))) return false;
  if (!precedesCommand(text, valueQuote.end) || !pairsUpAfter(text, valueQuote)) return false;
  return closesOneOf(text, keyQuote, around.overLines(keyAt));
}

/** A value that starts as none of a prompt's string goes on, and closes right before the dict's closing brace. */
const AT_VALUE_AND_BRACE = /[ \t]{0,4}[^\s+,;&|)\]}"'\\][^"'\n]{0,1024}(["'])\s{0,4}\}/y;

/**
 * Whether the pair is the first of a dict and its value ends the dict: `{'password':\n 'x y'}`. A stray quote earlier
 * on the line (`tr -d '\\''`) makes the key's own quote read as closing a string.
 */
function isWholeDictValue(text: string, token: Quote, keyAt: number): boolean {
  if (token.backslashes > 0 || !/\{\s{0,4}$/.test(text.slice(Math.max(0, keyAt - 8), keyAt))) return false;
  AT_VALUE_AND_BRACE.lastIndex = token.end;
  return AT_VALUE_AND_BRACE.exec(text)?.[1] === token.quote;
}

/**
 * Whether `token`, the quote that a broken head ends in, closes a string around the pair, so that no value follows it:
 * `"Enter the password:\n" + more`. `keyAt` is where the pair starts, and `keyQuote` the quote there, if it has one.
 */
function closesString(text: string, token: Quote, keyAt: number, readings: readonly Around[], keyQuote?: Quote): boolean {
  if (!mayFollowString(text, token.end)) return false;
  // The key's quotes are a pair of their own, so the same quote after them opens a value, unless the key's first closed a string.
  if (keyQuote && keyQuote.key === token.key && keyQuote.backslashes === token.backslashes) {
    if (isWholeDictValue(text, token, keyAt)) return false;
    return readings.every((around) => closesKeyString(text, keyAt, keyQuote, token, around));
  }
  if (closesEscapedQuote(text, token, keyAt)) return true;
  return readings.every(
    (around) => closesBefore(text, token.end) || closesOneOf(text, token, around.line(keyAt)) || closesOneOf(text, token, around.overLines(keyAt)),
  );
}

/** Where the backslashes before `at` start. */
function backslashesStart(text: string, at: number): number {
  let start = at;
  while (text[start - 1] === "\\") start -= 1;
  return start;
}

/** What may follow the quote that closes a pair's value. */
const AFTER_PAIR_VALUE = /^[\s,}\])\\"]?$/;
/** The same where the text around the pair may escape its quotes: spaces can follow a quote of the value too. */
const AFTER_PRINTED_VALUE = /^\s*(?:[,}\])\\"]|$)/;

/** The quote that opens a pair's value, the backslashes before it, and the strings open around the pair, read when they matter. */
interface PairOpening {
  quote: string;
  backslashes: number;
  around: () => readonly string[];
}

/** Whether a pair can end at `token`, a quote with more backslashes than the one that opens its value. */
function mayEndPair(text: string, token: Quote, opening: PairOpening): boolean {
  if (!AFTER_PAIR_VALUE.test(text.charAt(token.end))) return false;
  return token.quote === "'" || AFTER_PRINTED_VALUE.test(text.slice(token.end, token.end + 16)) || !isPrintedEscape(token, opening.around());
}

/**
 * Whether `token`, a quote after `backslashes` of them, closes the value that `opening` opens. A quote
 * escaped deeper than that one is in the value.
 */
function closesPairValue(text: string, token: Quote, opening: PairOpening): boolean {
  const { backslashes } = token;
  // More backslashes than the opening quote has end a value only where a pair can end: JSON printed inside a dict
  // writes an escaped quote with two.
  const mayEnd = backslashes <= opening.backslashes || mayEndPair(text, token, opening);
  if (token.quote === '"') return mayEnd && token.level <= escapeLevel(opening.backslashes);
  if (backslashes > 0 && backslashes <= opening.backslashes) return true;
  if (isLiteralQuote(text, token, [])) return false;
  // `\\'` is a backslash and the closing quote as written, but an escaped quote inside a JSON string. A
  // chunk can start inside that string, so what follows the quote has to agree.
  return mayEnd && (backslashes === 0 || !escapesNext(backslashes, opening.around()));
}

/** Where the value from `from` ends: at the quote that closes it, else at the text's end, or at the line's when `oneLine`. */
function pairValueEnd(text: string, from: number, opening: PairOpening, oneLine: boolean): number {
  let i = skipTo(text, from, QUOTE_ESCAPE_OR_BREAK);
  while (i < text.length && !(oneLine && text[i] === "\n")) {
    // A line break reads as no quote, ending where it starts.
    const token = readQuote(text, i);
    // Backslashes beyond the opening quote's own number are the value's.
    if (token.quote === opening.quote && closesPairValue(text, token, opening)) return i + Math.max(0, token.backslashes - opening.backslashes);
    i = skipTo(text, Math.max(token.end, i + 1), QUOTE_ESCAPE_OR_BREAK);
  }
  return i;
}

/** The value of every pair that `head` finds whose key is a secret key, at every depth of escaping. */
function pairSpans(text: string, reading: Reading, head: RegExp): Span[] {
  const spans: Span[] = [];
  const openAt = readStrings(text, reading);
  const around = readArounds(text, reading.outer);
  head.lastIndex = 0;
  for (let m = head.exec(text); m; m = head.exec(text)) {
    // A plain pair's value is read on: it can hold pairs of its own, escaped once more.
    if (!isSecretJsonKey(m[2])) continue;
    const from = m.index + m[0].length;
    const quote = m[4];
    const at = m.index;
    if (head === BROKEN_PAIR_HEAD) {
      const keyAt = backslashesStart(text, at);
      if (closesString(text, readQuote(text, from - 1 - m[3].length), keyAt, around, readQuote(text, keyAt))) continue;
    }
    // A JSON value cut by a raw line break is still hidden whole; a dict's never holds one.
    const to = pairValueEnd(text, from, { quote, backslashes: m[3].length, around: () => openAt(at) }, m[1] === "'" || quote === "'");
    head.lastIndex = to;
    if (to > from) spans.push([from, to]);
  }
  return spans;
}

/**
 * The head of a pair whose key has no quotes, as an object is written in code or printed: `{ key: 'value' }`.
 * Only after a brace or a comma: at the start of a line it is a line's `name: value`.
 */
const BARE_PAIR_HEAD = /[{,](?:\s|\\+[nrt])*([A-Za-z0-9_$-]{1,64})\s*:\s*(\\*)(["'])(?!\\+''|\\*"'\\*"')/g;
/** The same head where the value has a string's prefix. */
const PREFIXED_BARE_PAIR_HEAD = new RegExp(String.raw`[{,](?:\s|\\+[nrt])*([A-Za-z0-9_$-]{1,64})\s*:(?:\s|\\+[nrt])*${PREFIX}(\\*)(["'])`, "g");

/** The bare head where line breaks are written after the colon. */
const BROKEN_BARE_PAIR_HEAD = new RegExp(String.raw`[{,](?:\s|\\+[nrt])*([A-Za-z0-9_$-]{1,64})\s*:${WRITTEN_BREAKS}(\\*)(["'])(?!\\+''|\\*"'\\*"')`, "g");

function barePairSpans(text: string, reading: Reading, head: RegExp): Span[] {
  const spans: Span[] = [];
  const openAt = readStrings(text, reading);
  const around = readArounds(text, reading.outer);
  head.lastIndex = 0;
  for (let m = head.exec(text); m; m = head.exec(text)) {
    if (!isSecretJsonKey(m[1])) continue;
    const at = m.index;
    const from = at + m[0].length;
    if (head === BROKEN_BARE_PAIR_HEAD && closesString(text, readQuote(text, from - 1 - m[2].length), at, around)) continue;
    const to = pairValueEnd(text, from, { quote: m[3], backslashes: m[2].length, around: () => openAt(at) }, true);
    head.lastIndex = to;
    if (to > from) spans.push([from, to]);
  }
  return spans;
}

const SPLICE = /'\\+''|'\\*"'\\*"'/;

/**
 * The head of a dict's pair inside a single-quoted shell string, which writes each `'` of the dict as
 * `'\''` or `'"'"'`: the string is closed, a quote is added, and the string is opened again. `colon` is what
 * may stand around the pair's colon, and `prefix` what stands before the value's quote.
 */
const splicedHead = (colon: string, prefix: string): RegExp =>
  new RegExp(String.raw`(?:(${SPLICE.source})|[{,](?:\s|\\+[nrt])*)([A-Za-z0-9_.-]{1,64})\1\s*:${colon}${prefix}(?:(${SPLICE.source})|(\\*)")`, "g");

const SPLICED_PAIR_HEAD = splicedHead(String.raw`\s*`, "");
/** The spliced head where line breaks are written after the colon. */
const BROKEN_SPLICED_PAIR_HEAD = splicedHead(WRITTEN_BREAKS, "");
/** The same heads where the value has a string's prefix. Read as well as those two, whose matches they could else take. */
const PREFIXED_SPLICED_PAIR_HEAD = splicedHead(String.raw`\s*`, PREFIX);
const PREFIXED_BROKEN_SPLICED_PAIR_HEAD = splicedHead(WRITTEN_BREAKS, PREFIX);

/** Reads which splices have opened a string that is not closed yet. `at` only grows from one call to the next. */
function openSplices(text: string): (at: number) => ReadonlySet<string> {
  const open = new Set<string>();
  const splices = text.matchAll(new RegExp(SPLICE, "g"));
  let next = splices.next();
  return (at) => {
    for (; !next.done && next.value.index < at; next = splices.next()) {
      const splice = next.value[0];
      const before = text.charAt(next.value.index - 1);
      const after = text.charAt(next.value.index + splice.length);
      if (open.has(splice)) {
        // `don'\''t` in it is an apostrophe.
        if (!/[A-Za-z]/.test(before) || !/[A-Za-z]/.test(after)) open.delete(splice);
      } else if (!/\w/.test(before) || !/[\s\w]/.test(after)) open.add(splice);
    }
    return open;
  };
}

/** What stands before the quote of a dict's key, and not before one that closes a word of a string. */
const OPENS_KEY = /[{[(,](?:\s|\\+[nrt])*$/;

/**
 * How far the newer rules read for what closes a value, and back from a splice for what opens its string. Read to
 * the line's end instead, a long run of values that are never closed would take quadratic time.
 */
const VALUE_REACH = 1024;
/** A `'` that opens a string, and is not the first of a splice. */
const OPENS_SINGLE_QUOTED = /(?:^|[\s=])'(?!\\+''|\\*"'\\*")/g;
/** A `;` before a space, or another operator between spaces: what starts a next command, and seldom a value. */
const NEXT_COMMAND = /;(?:\s|$)|\s(?:&&|\|\||\||&)(?:\s|$)|^(?:&&|\|\||\||&)/;

function spliceAt(text: string, at: number): string | undefined {
  AT_SPLICE.lastIndex = at;
  return AT_SPLICE.exec(text)?.[0];
}

/** The splice at `at`, unless it closes a run. Undefined too where the string that it would stand in is not found, but for `anywhere`. */
function openingSplice(text: string, at: number, anywhere = false): string | undefined {
  const splice = spliceAt(text, at);
  if (!splice) return undefined;
  const before = text.slice(Math.max(0, at - VALUE_REACH), at);
  const opener = [...before.matchAll(OPENS_SINGLE_QUOTED)].at(-1);
  if (!opener) return anywhere ? splice : undefined;
  const inner = before.slice(opener.index) + splice;
  return openSplices(inner)(inner.length - splice.length).has(splice) ? undefined : splice;
}

/**
 * The quoted run that the splice at `at` opens in a command held by a single-quoted string: its text, and where the
 * splice that closes it ends. None where the splice closes a run instead, where no second one closes it, or where
 * it would run over a next command.
 */
function splicedRun(text: string, at: number): { from: number; to: number; end: number } | undefined {
  const splice = openingSplice(text, at);
  if (!splice) return undefined;
  const from = at + splice.length;
  const to = splicedValueEnd(text.slice(0, from + VALUE_REACH), from, splice);
  return text.startsWith(splice, to) && !NEXT_COMMAND.test(text.slice(from, to)) ? { from, to, end: to + splice.length } : undefined;
}

/**
 * What `closesString` tells, of a spliced head: `m` is its match, and `from` where its value would start. A key in
 * splices of its own, where a dict has its keys, is followed by a value, however many splices stand before it.
 */
function closesSplicedString(text: string, m: RegExpExecArray, from: number, splicesAt: (at: number) => ReadonlySet<string>, readings: readonly Around[]): boolean {
  const splice = m[3];
  const isKey = m[1] !== undefined && OPENS_KEY.test(text.slice(Math.max(0, m.index - 32), m.index));
  if (!splice) {
    const token = readQuote(text, from - 1 - m[4].length);
    if (!isKey) return closesString(text, token, m.index, readings);
    // Only a string that is open can be closed by it: `" two words"` is a value.
    return mayFollowString(text, token.end) && readings.every((around) => closesOneOf(text, token, around.line(m.index)) || closesOneOf(text, token, around.overLines(m.index)));
  }
  if (!mayFollowString(text, from) || (isKey && m[1] === splice)) return false;
  const closes = splicesAt(m.index).has(splice);
  return m[1] === splice ? closes : closes || closesBefore(text, from);
}

/** Where a value that `splice` opens ends: at the next one, but for an apostrophe of the value, which the dict escapes. */
function splicedValueEnd(text: string, from: number, splice: string): number {
  let to = text.indexOf(splice, from);
  while (to > from && text[to - 1] === "\\") to = text.indexOf(splice, to + 1);
  // Looked for only up to the splice: to the line's end it would be read again for every pair on a long line.
  const lineBreak = text.slice(from, to < 0 ? undefined : to).indexOf("\n");
  if (lineBreak >= 0) return from + lineBreak;
  return to < 0 ? text.length : to;
}

function splicedPairSpans(text: string, outer: readonly string[], head: RegExp, broken: boolean): Span[] {
  if (!SPLICE.test(text)) return [];
  const spans: Span[] = [];
  const splicesAt = openSplices(text);
  const around = readArounds(text, outer);
  head.lastIndex = 0;
  for (let m = head.exec(text); m; m = head.exec(text)) {
    // With no splice on either side it is a pair that the rules above read.
    if (!isSecretJsonKey(m[2]) || !(m[1] || m[3])) continue;
    const from = m.index + m[0].length;
    if (broken && closesSplicedString(text, m, from, splicesAt, around)) continue;
    const to = m[3] ? splicedValueEnd(text, from, m[3]) : pairValueEnd(text, from, { quote: '"', backslashes: m[4].length, around: () => [] }, true);
    head.lastIndex = to;
    if (to > from) spans.push([from, to]);
  }
  return spans;
}

/** A dict's pair with a `"` key and a value in splices: `'{"password": '\\''two words'\\''}'`. */
const SPLICED_VALUE_HEAD = new RegExp(String.raw`[{,](?:\s|\\+[nrt])*"([A-Za-z0-9_.-]{1,64})"\s*:\s*(${SPLICE.source})`, "g");

function splicedValueSpans(text: string): Span[] {
  const spans: Span[] = [];
  SPLICED_VALUE_HEAD.lastIndex = 0;
  for (let m = SPLICED_VALUE_HEAD.exec(text); m; m = SPLICED_VALUE_HEAD.exec(text)) {
    if (!isSecretJsonKey(m[1])) continue;
    const from = m.index + m[0].length;
    const to = splicedValueEnd(text, from, m[2]);
    // The search goes on inside: the splice that ends this value can be the one that opens the next pair's.
    // Only a value that is closed: without its second splice, what follows may be anything.
    if (to > from && text.startsWith(m[2], to)) spans.push([from, to]);
  }
  return spans;
}

/** What may follow a quote that closes a string: whitespace, the text's end, or shell and code punctuation. */
const AFTER_CLOSING_QUOTE = /^[\s),;\]}|&<>.:]?$/;

/** The apostrophe of a contraction or a possessive: `it's`, `don't`. */
const CONTRACTION = String.raw`[a-z]'(?:s|t|d|m|re|ve|ll)(?!\w)`;
/** The same, also as a printed string writes it: `it\'s`. */
const AT_CONTRACTION = new RegExp(CONTRACTION.replace("'", String.raw`\\*'`), "iy");

/** Whether the quote written from `at`, backslashes first, is the apostrophe of a contraction. */
function isContraction(text: string, at: number): boolean {
  AT_CONTRACTION.lastIndex = at - 1;
  return at > 0 && AT_CONTRACTION.test(text);
}

/**
 * Whether a `'` that reads as only a character opens a quoted run of a value all the same (`b'two words'`): the next
 * one closes it, unless that is the apostrophe of a contraction, as in `it's what we don't do`.
 */
function opensGluedRun(text: string, token: Quote, around: readonly string[], closeOf: CloseFinder): boolean {
  if (token.quote !== "'" || !isLiteralQuote(text, token, around)) return false;
  if (token.backslashes === 0 ? around.includes(token.key) : !isPrintedEscape(token, around)) return false;
  const close = closeOf(token.end, token, around);
  if (!close || isContraction(text, close.start)) return false;
  // `isn't set, so run 'setup'`: after a contraction, a quote that a space stands before opens a word of its own.
  return !(isContraction(text, token.end - 1 - token.backslashes) && /\s/.test(text.charAt(close.start - 1)));
}

/**
 * Whether the quote at `i` starts a quoted run of the value. It does not when a string open around it
 * is closed by it (`echo "TOKEN=abc" >> file`), nor, past the value's first character, when what
 * follows it is what follows a closing quote.
 */
function opensRun(text: string, valueStart: number, i: number, token: Quote, around: readonly string[]): boolean {
  if (i === valueStart && isPrintedEscape(token, around)) return true;
  if (!token.quote || isLiteralQuote(text, token, around) || around.includes(token.key)) return false;
  return i === valueStart || !AFTER_CLOSING_QUOTE.test(text.charAt(token.end));
}

/** What a value is read with, over one text. */
interface Readers {
  openAt: OpenStrings;
  closeOf: CloseFinder;
  lenient: boolean;
}

interface Word {
  end: number;
  /** Where the last quoted run ends, or the word's start when it has none. */
  runsEnd: number;
  /** The run the word starts with, as `[inside, close]`. */
  first?: { inside: number; close: RunClose };
}

function addRun(word: Word, run: { inside: number; close: RunClose }, startsWord: boolean): void {
  if (startsWord) word.first = run;
  word.runsEnd = run.close.end;
}

/** A space or separator that backslashes escape, or a line break after which the word goes on with no space. */
const ESCAPABLE = /^(?:[ \t;|&,]|\r?\n(?=\S))/;

/** Where the `token` read at `i` ends: past what it escapes, when it is backslashes that escape something. */
function escapeEnd(text: string, i: number, token: Quote, around: readonly string[]): number {
  const escaped = token.quote ? null : ESCAPABLE.exec(text.slice(token.end, token.end + 3));
  return escaped && escapesNext(token.end - i, around) ? token.end + escaped[0].length : token.end;
}

/** What a word is read by: whitespace, quotes and backslashes, and past an escaped space the separators too. */
const WORD_BREAK = /[\s"'\\]/g;
const WORD_BREAK_PAST_SPACE = /[\s"'\\;|&,]/g;

/**
 * Whether the word, once past an escaped space, stops at `token`: at the end of a string open around
 * it, or at a line break as a JSON string writes it. Before that space the word goes on through both.
 */
function stopsAfterSpace(text: string, token: Quote, backslashes: number, around: readonly string[]): boolean {
  return token.quote ? around.includes(token.key) : isInnerBreak(text, token, backslashes, around);
}

/**
 * Whether the word ends at what stands right after a quoted run: a line break, or the quote that closes a
 * string open around it (`"NAME='a b'","next"`). After anything else the value may go on.
 */
function stopsAfterRun(text: string, token: Quote, backslashes: number, around: readonly string[], afterRun: boolean): boolean {
  if (!afterRun) return false;
  if (!token.quote) return isInnerBreak(text, token, backslashes, around);
  return around.includes(token.key) && !isLiteralQuote(text, token, around) && AFTER_CLOSING_QUOTE.test(text.charAt(token.end));
}

/** Whether `token` is the backslashes of a line break as the string around it writes one. */
function isInnerBreak(text: string, token: Quote, backslashes: number, around: readonly string[]): boolean {
  if (token.quote || !/[nr]/.test(text.charAt(token.end))) return false;
  const unit = printedUnit(around);
  // The printed string's own, or that of a JSON string in it.
  if (unit !== undefined) return backslashes === unit || backslashes === 2 * unit;
  const string = around.filter((key) => key.endsWith('"')).at(-1);
  return string !== undefined && backslashes === Number.parseInt(string, 10) + 1;
}

/** Where the run that the `token` read at `i` opens in a value closes, when it opens one. */
function runClose(text: string, valueStart: number, i: number, token: Quote, { openAt, closeOf, lenient }: Readers): RunClose | undefined {
  const around = openAt(i);
  const glued = lenient && i > valueStart && opensGluedRun(text, token, around, closeOf);
  return glued || opensRun(text, valueStart, i, token, around) ? closeOf(token.end, token, around) : undefined;
}

/**
 * The word from `valueStart`: up to whitespace, but for an escaped space and a quoted run that closes
 * on its line, which is taken whole. So it is never shorter than the run of non-whitespace. Past an
 * escaped space it ends at a separator too, so that it never covers the name of another assignment.
 */
function readWord(text: string, valueStart: number, readers: Readers): Word {
  const { openAt } = readers;
  const word: Word = { end: valueStart, runsEnd: valueStart };
  let stop = WORD_BREAK;
  let i = skipTo(text, valueStart, stop);
  while (QUOTE_OR_ESCAPE.test(text.charAt(i))) {
    const token = readQuote(text, i);
    const around = openAt(i);
    const stops = stop === WORD_BREAK_PAST_SPACE ? stopsAfterSpace : stopsAfterRun;
    if (stops(text, token, token.end - i, around, i === word.runsEnd && i > valueStart)) break;
    const close = runClose(text, valueStart, i, token, readers);
    if (close) addRun(word, { inside: token.end, close }, i === valueStart);
    const end = escapeEnd(text, i, token, around);
    if (/[ \t]/.test(text.slice(token.end, end))) stop = WORD_BREAK_PAST_SPACE;
    i = skipTo(text, close ? close.end : end, stop);
  }
  word.end = i;
  return word;
}

/** Quotes, escapes and punctuation, which belong to the text around a value when they trail it. */
const TRAILING = /[),;\]}|&<>.:"'\\]/;

/**
 * Where the value in a word stops. Only quotes and punctuation are ever left out: all of them after
 * the last quoted run, else from the first quote among those that end the word.
 */
function valueEndOf(text: string, word: Word, valueStart: number): number {
  let tail = word.end;
  while (tail > word.runsEnd && TRAILING.test(text[tail - 1])) tail -= 1;
  if (tail === word.runsEnd && word.runsEnd > valueStart) return tail;
  const quote = text.slice(tail, word.end).search(/["']/);
  if (quote < 0) return word.end;
  let end = tail + quote;
  while (end > word.runsEnd && text[end - 1] === "\\") end -= 1;
  return end;
}

/**
 * The part of an assignment's value to replace, as `[from, to)`, or undefined when there is nothing
 * to replace. A value that is exactly one quoted string keeps its quotes; an empty pair stays as it is.
 */
function secretSpan(text: string, valueStart: number, readers: Readers): Span | undefined {
  const word = readWord(text, valueStart, readers);
  const end = valueEndOf(text, word, valueStart);
  if (end === valueStart) return undefined;
  if (word.first?.close.end !== end) return [valueStart, end];
  const { inside, close } = word.first;
  return inside === close.start ? undefined : [inside, close.start];
}

/**
 * What sets a variable from the quoted argument right after it, also as items of a JSON array. Only
 * these: another option's argument can be a command, a pattern or prose that starts with an
 * assignment and goes on (`sh -c 'TOKEN=x ./run'`), and that text is to stay.
 */
const BEFORE_ARGUMENT = /(?:^|[\s"'`([,;|&])(?:(-e|--(?:env|env-add|build-arg|set|set-string|from-literal|form|form-string|data|data-raw|data-binary|data-urlencode))\\*["']?(?:=|,?\s*)|(?:export|env|declare|typeset|readonly|local|set|setx)\s+)$/;
/** Commands whose `-e` takes code, a pattern or text to print, where they are not the value of an option (`--name node`). */
const TEXT_COMMAND = /(?:^|[\s;|&("'`/])(?:node|bun|deno|perl|ruby|php|lua|sed|grep|egrep|fgrep|zgrep|ugrep|rg|ag|ack|echo|printf)(?=[\\"',\s])(?<!\s--?[\w-]{1,40}\s\w+)/;
/** How far before an argument's quote its option and command are looked for. */
const OPTION_REACH = 200;

/** Where the item before the `,` at the end of `text.slice(0, end)` starts, when it is a quoted one: at its text. */
function itemBefore(text: string, end: number): number {
  let close = end - 1;
  while (close > 0 && /\s/.test(text[close - 1])) close -= 1;
  const quote = text[close - 1];
  if (quote !== '"' && quote !== "'") return -1;
  return text.lastIndexOf(quote, close - 2) + 1 || -1;
}

/**
 * Whether the quote at `quoteStart` starts an item of a list of assignments (`["A=x", "B=y"]`): the
 * first item, or one after another assignment. After any other item it can be a command's text.
 */
function startsListItem(text: string, quoteStart: number): boolean {
  let i = quoteStart;
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  if (text[i - 1] === "[") return true;
  if (text[i - 1] !== ",") return false;
  const item = itemBefore(text, i);
  return item >= 0 && /^\w{1,100}=/.test(text.slice(item, item + 101));
}

/** The start of a YAML list's item, on a line of its own, of a diff, or of a JSON string. */
const BEFORE_LINE_ITEM = /(?:\n|\\[nr]|^)[ \t]{0,80}(?:[+-][ \t]{0,80})?-[ \t]{1,8}$/;

/** Whether the argument that a quote opens at `quoteStart` and closes at `close` is a whole item of a list. */
function isListItem(text: string, quoteStart: number, close: RunClose): boolean {
  const after = text.slice(close.end, close.end + 32);
  if (/^\s*[,\]]/.test(after) && startsListItem(text, quoteStart)) return true;
  const from = Math.max(0, quoteStart - OPTION_REACH);
  const before = `${from > 0 ? "." : ""}${text.slice(from, quoteStart)}`;
  return /^[ \t]*(?:[\r\n\\"]|#|$)/.test(after) && BEFORE_LINE_ITEM.test(before);
}

/** The part of `before` in the same command as its end: after the last separator, or the bracket of a JSON array. */
function lastCommand(before: string): string {
  return before.split(/[;|&\n]|\[(?=\\*["'])/).at(-1) ?? "";
}

/** The strings around the one that `opening` opens. A quote that a printed string escapes is not among the open ones. */
function aroundArgument(opening: Quote, open: readonly string[]): readonly string[] {
  return isPrintedEscape(opening, open) ? open : open.filter((key) => key !== opening.key);
}

/** Whether `before`, the text before a quote, ends in an option or a command that sets a variable from what is quoted. */
function setsVariable(before: string): boolean {
  const setter = BEFORE_ARGUMENT.exec(before);
  return setter !== null && !(setter[1] === "-e" && TEXT_COMMAND.test(lastCommand(before)));
}

/**
 * Where the quoted argument that starts at `nameStart` closes, when it is one assignment and nothing
 * else (`-e 'NAME=two words'`), so its value runs to the closing quote and not to the first space.
 */
function argumentEnd(text: string, nameStart: number, valueStart: number, openAt: OpenStrings, closeOf: CloseFinder): number | undefined {
  const quote = text[nameStart - 1];
  if (quote !== '"' && quote !== "'") return undefined;
  let quoteStart = nameStart - 1;
  while (quoteStart > 0 && text[quoteStart - 1] === "\\") quoteStart -= 1;
  const before = text.slice(Math.max(0, quoteStart - OPTION_REACH), quoteStart);
  const isSetter = setsVariable(before);
  if (!isSetter && !/[[,-]/.test(before.trimEnd().slice(-1))) return undefined;
  const opening = readQuote(text, quoteStart);
  // What stands before the quote says that it opens the argument, also where a stray quote earlier on the line hides that.
  const close = closeOf(valueStart, opening, aroundArgument(opening, openAt(nameStart)));
  return close && (isSetter || isListItem(text, quoteStart, close)) ? close.start : undefined;
}

/** Whether the quote at `i` ends an item of a compact JSON array, or a line of a JSON string: what follows it has no space before it. */
function endsArrayItem(text: string, i: number): boolean {
  return /^\\*["'](?:,\\*["']|\]|\\+[nr])/.test(text.slice(i, i + 32));
}

/**
 * What may stand before the quote of such a value, as in `b"two words"`, also once the letters have been replaced
 * as an option's plain value. Bounded, as it is read at every value.
 */
const BEFORE_SECOND_PAIR = /\[REDACTED\]|[A-Za-z]{0,16}/y;

/** What follows a quote that does close the string around it: a space or the end, or the punctuation after an item. */
const CLOSES_THE_STRING = /^(?:\s|$|[,)\]}]|[;|&<>.:](?:[\s"'\\]|$))/;

/** Whether a quote that reads as closing a string open around it may instead open a second pair inside it. */
function mayOpenSecondPair(text: string, token: Quote, around: readonly string[]): boolean {
  // An escaped `'` is an apostrophe or a printed string's own quoting, not a second pair.
  if (token.quote === "'" && token.backslashes > 0) return false;
  if (!around.includes(token.key) || isPrintedEscape(token, around)) return false;
  return !CLOSES_THE_STRING.test(text.slice(token.end, token.end + 2));
}

/**
 * The value inside a second pair of quotes, written as those of a string around it are: `sh -c "x NAME="two words" y"`.
 * Its quote reads as closing that string, but text follows it. It runs to the next such quote, and both stay.
 */
function rewrappedSpan(text: string, from: number, around: readonly string[], closeOf: CloseFinder): Span | undefined {
  if (around.length === 0) return undefined;
  BEFORE_SECOND_PAIR.lastIndex = from;
  const token = readQuote(text, from + (BEFORE_SECOND_PAIR.exec(text)?.[0].length ?? 0));
  if (!mayOpenSecondPair(text, token, around)) return undefined;
  const close = closeOf(token.end, token, around);
  // A word after the second quote: it opens a string of its own, as in `"NAME=" + x, "next"`.
  if (!close || /\w/.test(text.charAt(close.end))) return undefined;
  const to = close.end - 1 - token.level;
  return to > token.end ? [token.end, to] : undefined;
}

/** The part of the assignment's value to replace: its shell word, or the rest of the quoted argument that it is. */
function assignedSpan(text: string, valueStart: number, argument: number | undefined, readers: Readers): Span | undefined {
  // The word would run on through every later item, and take the readers past the names in them.
  if (argument !== undefined && argument > valueStart && endsArrayItem(text, argument)) return [valueStart, argument];
  const span = secretSpan(text, valueStart, readers);
  const cutShort = span && argument !== undefined && span[1] < argument && /[\s\w]/.test(text.slice(span[1], argument));
  return cutShort ? [valueStart, argument] : span;
}

const ASSIGNMENT = new RegExp(String.raw`\b([A-Z0-9_]+)(\s*=\s*${CONTINUATIONS})`, "gi");

/**
 * `NAME=value` where the name holds a secret word, of any length. The name is matched on its own
 * and tested in code (`[A-Z0-9_]*KEYWORD[A-Z0-9_]*` backtracks quadratically on one long word),
 * and only a secret's value is consumed: a plain pair in front of a secret one (`a=1&token=x`)
 * must not swallow it. The value is the shell word that follows, so `NAME="two words"` and
 * `NAME="abc"tail` are each taken to their end, or the rest of a quoted argument that is the assignment.
 */
function assignmentSpans(text: string, reading: Reading): Span[] {
  const spans: Span[] = [];
  let last = 0;
  const openAt = readStrings(text, reading);
  const closeOf = closeFinder(text);
  for (const m of text.matchAll(ASSIGNMENT)) {
    const valueStart = m.index + m[0].length;
    if (valueStart < last || !ENV_SECRET_NAME.test(m[1])) continue;
    // A space before the `=` is code or a search pattern, not an argument.
    const argument = m[2].startsWith("=") ? argumentEnd(text, m.index, valueStart, openAt, closeOf) : undefined;
    // Added to what the word reads as, never in place of it.
    const rewrapped = rewrappedSpan(text, valueStart, openAt(valueStart), closeOf);
    if (rewrapped) spans.push(rewrapped);
    const span = assignedSpan(text, valueStart, argument, { openAt, closeOf, lenient: reading.lenient });
    if (!span) continue;
    spans.push(span);
    last = span[1];
  }
  return spans;
}

/** An option that takes a secret, up to its value. */
const SECRET_OPTION = new RegExp(`${SECRET_OPTION_NAME}${OPTION_SEPARATOR}`, "gi");

/**
 * The value of an option that is quoted as the string around it is, unescaped, and holds an escaped quote:
 * `sh -c "x --password="a b\\"c" y"`. Its quote reads as closing that string, so the word would end at its first
 * space. It is taken up to the quote that closes it, which stays: it may be the string's own.
 */
function nestedQuotedSpan(text: string, from: number, around: readonly string[]): Span | undefined {
  if (text[from] !== '"' || !around.includes('0"')) return undefined;
  const end = quotedRunEnd(text, from + 1, '"', text.length, true);
  return text[end] === '"' && text.slice(from + 1, end).includes('\\"') ? [from, end] : undefined;
}

/**
 * The value of every such option: a shell word, as an assignment's is. `redactText` has replaced a
 * plain one before; this takes what follows it in the word, and one whose quotes are escaped.
 */
function optionSpans(text: string, reading: Reading, option = SECRET_OPTION): Span[] {
  const spans: Span[] = [];
  const openAt = readStrings(text, reading);
  const closeOf = closeFinder(text);
  let last = 0;
  for (const m of text.matchAll(option)) {
    const from = m.index + m[0].length;
    // An option inside the value before it: read again for each, one long word would take quadratic time.
    if (from < last) continue;
    const around = openAt(from);
    const rewrapped = rewrappedSpan(text, from, around, closeOf);
    if (rewrapped) spans.push(rewrapped);
    const nested = nestedQuotedSpan(text, from, around);
    const span = nested ?? secretSpan(text, from, { openAt, closeOf, lenient: reading.lenient });
    if (!span) continue;
    // A quoted value goes with its quotes, as `redactText` replaces a plain one.
    spans.push(!nested && /["']/.test(text.charAt(from)) && span[0] > from ? [from, span[1] + 1] : span);
    last = span[1];
  }
  return spans;
}

/** What may stand between two items of a list, where a string around it may write a line break as `\n`. */
const LIST_COMMA = "(?:\\s|\\\\+[nrt]){0,200},(?:\\s|\\\\+[nrt]){0,200}";
/** An option as an item of a list, up to the text of the item after it. */
interface OptionItem {
  /** `["--password", "`. */
  plain: RegExp;
  /** The same where the value's item has a string's prefix. */
  prefixed: RegExp;
  /** The same inside a single-quoted shell string, which writes each `'` of the list as `'\\''`. */
  spliced: RegExp;
}

const optionItem = (name: string): OptionItem => ({
  plain: new RegExp(`(["'])${name}\\\\*\\1${LIST_COMMA}(\\\\*)(["'])`, "gi"),
  prefixed: new RegExp(`(["'])${name}\\\\*\\1${LIST_COMMA}${PREFIX}(\\\\*)(["'])`, "gi"),
  spliced: new RegExp(`('\\\\+''|'\\\\*"'\\\\*"')${name}\\1${LIST_COMMA}\\1`, "gi"),
});
const SECRET_OPTION_ITEM = optionItem(SECRET_OPTION_NAME);
/** An item that is an option of its own: the secret one before it has no value. */
const OPTION_ITEM = /^(?:--[a-z][\w-]*(?:=.*)?|-[a-z]{1,3})$/i;
/** A call that names the option as its first argument defines or looks it up: `option("--token", "help text")`. */
const BEFORE_DEFINED_OPTION = /\w\(\s{0,4}\\*$/;
/** What follows an item that is the key of the next pair, no value: `{"flag": "--token", "about": "..."}`. */
const AFTER_KEY = /^[\\"']+\s*:/;

/** The item after every such option, in a list written in JSON or in code. */
function optionItemSpans(text: string, reading: Reading, item = SECRET_OPTION_ITEM): Span[] {
  const spans: Span[] = [];
  const openAt = readStrings(text, reading);
  const add = (pattern: RegExp, valueEnd: (m: RegExpExecArray, from: number) => number): void => {
    pattern.lastIndex = 0;
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
      const from = m.index + m[0].length;
      const to = BEFORE_DEFINED_OPTION.test(text.slice(Math.max(0, m.index - 16), m.index)) ? from : valueEnd(m, from);
      const hasValue = to > from && !OPTION_ITEM.test(text.slice(from, Math.min(to, from + 100))) && !AFTER_KEY.test(text.slice(to, to + 32));
      if (hasValue) spans.push([from, to]);
      // An item that is no value can be a secret's option itself, so it is read again from its quote.
      pattern.lastIndex = hasValue ? to : from - (m[3] ?? m[1]).length;
    }
  };
  const itemEnd = (m: RegExpExecArray, from: number): number => pairValueEnd(text, from, { quote: m[3], backslashes: m[2].length, around: () => openAt(m.index) }, true);
  add(reading.lenient ? item.prefixed : item.plain, itemEnd);
  if (SPLICE.test(text)) add(item.spliced, (m, from) => splicedValueEnd(text, from, m[1]));
  return spans;
}

/** `name: value` at the start of a line. `[ \t]*`, not `\s*`: a run of blank lines must not be matched from each of its starts. */
const LINE_PAIR = /^([ \t]*)([\w.-]+)[ \t]*:[ \t]*/gm;
/** The same in a diff or a list, after the mark that starts the line: `+name: value`, `- name: value`. */
const MARKED_LINE_PAIR = /^([ \t]*(?:\+[ \t]*(?:-[ \t]+)?|-[ \t]+(?:-[ \t]+)?))([\w.][\w.-]*)[ \t]*:[ \t]*/gm;
/**
 * The same after grep's `path:line:` (or `path-line-`) prefix, after a bare `line:`, and after a path
 * with a space in it, none of which the rule above, anchored at the line start, can see past. Each is
 * read on its own: as one pattern, a path with a space would run over a bare line's name into its
 * value, and a plain name before a `#` would hide the secret one after it. Every count is bounded:
 * unbounded, a run of `-123-` words backtracks the name at each start.
 */
const GREP_PAIRS = [
  /^(\S{1,200}?[:-]\d{1,9}[:-][ \t]*)([\w.-]{1,100})[ \t]*:(?!#)[ \t]*/gm,
  /^(\S{1,200}?[:-]\d{1,9}[:-][ \t]*)([\w.-]{1,100})[ \t]*:(?=#)/gm,
  /^(\d{1,9}[:-][ \t]*)([\w.-]{1,100})[ \t]*:[ \t]*/gm,
  /^(?=\S{0,200}[ \t])([^\n]{1,200}?[:-]\d{1,9}[:-][ \t]*)([\w.-]{1,100})[ \t]*:[ \t]*/gm,
  // With a column after the line number, which the patterns above read as the name. The prefix is read back from the
  // numbers, so that a line without them costs nothing.
  /:\d{1,9}:\d{1,9}:(?<=^([^\n"]{1,200}):\d{1,9}:\d{1,9}:)[ \t]*([\w.-]{1,100})[ \t]*:[ \t]*/gm,
];

/**
 * Whether a prefix with a space in it is JSON or code and no path, so that its line holds more than the
 * value: a quote or a brace is still open where it ends.
 */
function isCodePrefix(prefix: string): boolean {
  const count = (char: string): number => prefix.split(char).length - 1;
  return /\s\S/.test(prefix) && (count('"') % 2 === 1 || count("{") !== count("}"));
}

/** Whether the `#` at `i` starts a comment: it stands between spaces. Any other is taken as the value's. */
function startsComment(text: string, i: number): boolean {
  return text[i] === "#" && /[ \t]/.test(text[i - 1]) && /^\s?$/.test(text.charAt(i + 1));
}

const LINE_VALUE_STOP = /["'\\\n#]/g;

/** Where a line's value ends: at the line's end, or before the spaces that lead to a comment outside quotes. */
function lineValueEnd(text: string, from: number, closeOf: CloseFinder): number {
  let i = skipTo(text, from, LINE_VALUE_STOP);
  while (i < text.length && text[i] !== "\n") {
    if (startsComment(text, i)) return from + text.slice(from, i).trimEnd().length;
    // Any other `#` reads as no quote, ending where it starts.
    const token = readQuote(text, i);
    const close = token.quote && !isLiteralQuote(text, token, []) ? closeOf(token.end, token, []) : undefined;
    i = skipTo(text, close ? close.end : Math.max(token.end, i + 1), LINE_VALUE_STOP);
  }
  return i;
}

/** The value of every line that `pattern` reads as a secret's `name: value`. */
function lineSpans(text: string, pattern: RegExp): Span[] {
  const spans: Span[] = [];
  const closeOf = closeFinder(text);
  for (const m of text.matchAll(pattern)) {
    if (/^authorization\b/i.test(m[2]) || !SECRET_KEY_RE.test(m[2]) || isCodePrefix(m[1])) continue;
    const from = m.index + m[0].length;
    const to = lineValueEnd(text, from, closeOf);
    if (to > from) spans.push([from, to]);
  }
  return spans;
}

/**
 * Whether a name in a marked line, or in a line inside a JSON string, is a secret's. Narrower than
 * `SECRET_KEY_RE`, for text that is often prose: not `author`, `authentication`, or a plural such as `tokens`.
 */
function isSecretLineName(name: string): boolean {
  return SECRET_KEY_RE.test(name.replace(/auth(?!$|[_.-])/gi, "")) && !/s$/i.test(name);
}

function markedLineSpans(text: string): Span[] {
  const spans: Span[] = [];
  const closeOf = closeFinder(text);
  for (const m of text.matchAll(MARKED_LINE_PAIR)) {
    if (!isSecretLineName(m[2])) continue;
    const from = m.index + m[0].length;
    const to = lineValueEnd(text, from, closeOf);
    if (to > from) spans.push([from, to]);
  }
  return spans;
}

/** A line inside a JSON string, as `[from, to)`: after a line break as the string writes one, or from the string's start. */
interface InnerLine {
  from: number;
  to: number;
  /** The backslashes of what it starts after. */
  backslashes: number;
  /** Whether that is a line break, or else the string's opening quote. */
  afterBreak: boolean;
}

/** What such a line starts after: an escaped line break, or the quote that opens a pair's value. A real line break ends one. */
const INNER_LINE_START = /\n|(?<!\\)(\\+)[nr]|"\s*:\s*(\\*)"/g;
/** A tab as a JSON string writes it. */
const ESCAPED_TAB = /(?<!\\)\\+t/g;

function innerLines(text: string): InnerLine[] {
  const lines: InnerLine[] = [];
  let open: InnerLine | undefined;
  for (const m of text.matchAll(INNER_LINE_START)) {
    if (open) open.to = m.index;
    if (open && open.to > open.from) lines.push(open);
    const escapes = m[1] ?? m[2] ?? "";
    open = m[0] === "\n" ? undefined : { from: m.index + m[0].length, to: text.length, backslashes: escapes.length, afterBreak: m[1] !== undefined };
  }
  if (open) lines.push(open);
  return lines;
}

/** Whether `token` ends a line inside a string of `level`: a line break as that string writes it, or its closing quote. */
function endsInnerLine(text: string, token: Quote, level: number, around: readonly string[]): boolean {
  if (token.quote === '"') return quoteLevel(token.backslashes, around) <= level;
  if (token.quote) return around.includes(token.key) && !isLiteralQuote(text, token, around);
  return token.backslashes > 0 && /[nr]/.test(text.charAt(token.end)) && breakLevel(token.backslashes, around) <= level;
}

/** Where the value of a line inside a string of `level` ends. */
function innerValueEnd(text: string, from: number, level: number, around: readonly string[], closeOf: CloseFinder): number {
  let i = skipTo(text, from, LINE_VALUE_STOP);
  while (i < text.length && text[i] !== "\n") {
    if (startsComment(text, i)) return from + text.slice(from, i).trimEnd().length;
    const token = readQuote(text, i);
    if (endsInnerLine(text, token, level, around)) return i;
    const close = token.quote && !isLiteralQuote(text, token, around) ? closeOf(token.end, token, [...around, `${level}"`]) : undefined;
    const inLine = close && !/\\[nr]/.test(text.slice(token.end, close.start));
    i = skipTo(text, inLine ? close.end : Math.max(token.end, i + 1), LINE_VALUE_STOP);
  }
  return i;
}

const INNER_LINE_PAIRS = [LINE_PAIR, MARKED_LINE_PAIR, ...GREP_PAIRS];

/** What a line has to hold for any of those to find a secret in it. Most have none, and are not read further. */
const NAMES_SECRET = new RegExp(`${SECRET_KEY_RE.source}[\\w.-]{0,100}(?:[ \\t]|\\\\+t)*:`, "i");

/** Where the values in an inner line start: after a secret's name, with any prefix that a line may have. */
function innerValueStarts(line: string): number[] {
  if (!NAMES_SECRET.test(line)) return [];
  const view = line.replace(ESCAPED_TAB, (tab) => " ".repeat(tab.length));
  return INNER_LINE_PAIRS.flatMap((pattern) => [...view.matchAll(pattern)])
    .filter((m) => isSecretLineName(m[2]) && !isCodePrefix(m[1]))
    .map((m) => m.index + m[0].length);
}

/** The value of every secret's `name: value` line inside a JSON string. */
function innerLineSpans(text: string, reading: Reading): Span[] {
  const spans: Span[] = [];
  const openAt = readStrings(text, reading);
  const closeOf = closeFinder(text);
  for (const { from, to, backslashes, afterBreak } of innerLines(text)) {
    for (const start of innerValueStarts(text.slice(from, to))) {
      const around = openAt(from);
      const level = (afterBreak ? breakLevel : quoteLevel)(backslashes, around);
      const end = innerValueEnd(text, from + start, level, around, closeOf);
      if (end > from + start) spans.push([from + start, end]);
    }
  }
  return spans;
}

/**
 * The line values that no pair's value already covers. A JSON string with a raw line break in it can
 * hold what reads as a line of its own; the text after that string is the JSON's, not the line's.
 */
function outsidePairs(text: string, lines: Span[], pairs: Span[]): Span[] {
  let p = 0;
  return lines.sort((a, b) => a[0] - b[0]).filter(([from]) => {
    while (p < pairs.length && pairs[p][1] < from) p += 1;
    const pair = pairs[p];
    return !pair || from < pair[0] || !/^\\*["']\s*(?:[,}\]]|$)/.test(text.slice(pair[1], pair[1] + 16));
  });
}

/**
 * A line break inside a word, which the shell joins: after an odd number of backslashes. The break is looked for
 * first, or a long run of backslashes would be read back at every one of them.
 */
const JOINED_BREAK = String.raw`(?=\r?\n)(?<=(?<!\\)(?:\\\\)*\\)\r?\n`;
/** A word of the characters that `kind` matches, over the lines that it is continued on. */
const joinedWord = (kind: string): string => `${kind}+(?:${JOINED_BREAK}${kind}+)*`;
const API_KEY_HEADER = new RegExp(String.raw`\b(x-api-key\s*:\s*${CONTINUATIONS})[^\s'"]+`, "gi");
const PLAIN_OPTION_VALUE = new RegExp(String.raw`(${SECRET_OPTION_NAME}${OPTION_SEPARATOR})(?:"[^"]*(?<!\\)"|'[^']*'|[^\s"'\\]+)`, "gi");
const USER_PASSWORD = new RegExp(String.raw`(\s(?:-u|--user)${SPACE})(?:"[^":]*:[^"]*"|'[^':]*:[^']*'|[^\s"':]+:[^\s"']+)`, "g");
const AUTHORIZATION_HEADER = new RegExp(String.raw`\b(Authorization\s*:\s*(?:Bearer|Basic)${SPACE})[^\s,;]+`, "gi");

/**
 * Stands after a replaced header value that the shell joins to the next line, until `continuedSpans` hides the rest.
 * No rule reads it as a space, a quote or a backslash, so each reads the next line as it would without it.
 */
const JOINED_MARK = "\u0001";
const CONTINUED_VALUE = new RegExp(String.raw`\[REDACTED\]${JOINED_MARK}\r?\n${joinedWord(String.raw`[^\s"']`)}`, "g");
/** A `-u` value whose line breaks before the colon, which `USER_PASSWORD` does not read. */
const CONTINUED_USER = new RegExp(String.raw`(\s(?:-u|--user)${SPACE})(${joinedWord(String.raw`[^\s"':]`)}:${joinedWord(String.raw`[^\s"']`)})`, "g");

/** Whether the word that ends at `end` goes on at the start of the next line. */
function isJoinedToNextLine(text: string, end: number): boolean {
  if (!/^\r?\n[^\s"']/.test(text.slice(end, end + 3))) return false;
  let at = end;
  while (text[at - 1] === "\\") at -= 1;
  return (end - at) % 2 === 1;
}

/** Replaces the value after each name that `pattern` captures. What the value goes on with is left for `continuedSpans`. */
function hideHeaderValue(text: string, pattern: RegExp, moving: Span[]): string {
  const standIn = (match: string, name: string, at: number): string => `${name}[REDACTED]${isJoinedToNextLine(text, at + match.length) ? JOINED_MARK : ""}`;
  return replaceMoving(text, pattern, standIn, moving);
}

/**
 * The rest of each continued header value. Spans like any other rule's, since the next line can start with a name
 * that another rule goes by.
 */
function continuedSpans(text: string): Span[] {
  const rest = [...text.matchAll(CONTINUED_VALUE)].map((m): Span => [m.index, m.index + m[0].length]);
  const user = [...text.matchAll(CONTINUED_USER)].filter((m) => m[2].includes("\n")).map((m): Span => [m.index + m[1].length, m.index + m[0].length]);
  return [...rest, ...user];
}

/** A `-u` value whose password is quoted: `-u name:'two words'`, also where the name is continued. */
const QUOTED_PASSWORD_USER = new RegExp(String.raw`(\s(?:-u|--user)${SPACE})(${joinedWord(String.raw`[^\s"':]`)}:(?=\\*["']))`, "g");

/** A line break after backslashes: a real one, or as a string writes it. */
const BREAK_AFTER_BACKSLASHES = /\r?\n|(?:r\\+)?n/y;
const TAIL_STOP = /[\s"'\\]/g;

/** One step along a continued value: where it goes on, and what the step found there. */
interface Step {
  to: number;
  /** It joined a line to the word. */
  joins?: boolean;
  /** It passed a quote that opens a part of the value. */
  quotes?: boolean;
  /** It passed an escaped space, which the value goes on after. */
  spaces?: boolean;
  /** The quote it passed is the apostrophe of a contraction, as prose after a header has. */
  apostrophe?: boolean;
  /** Its part stands in no quotes, so a shell operator in it ends the word. */
  unquoted?: boolean;
  part?: Span;
}

/** What has been passed on the way along a value. */
interface Passed {
  joined: boolean;
  quoted: boolean;
  /** A quote that is no contraction's apostrophe. */
  opened: boolean;
  spaced: boolean;
  /** A shell operator or separator outside quotes: what follows it is no part of the value. */
  separated: boolean;
}

/** What a value's tail is read by: the strings open where it starts, as `closesString` takes them. */
interface TailReaders {
  around: readonly string[];
  overLines: readonly string[];
  closeOf: CloseFinder;
  /** Also reads splices, and takes a value that holds an operator within a word. What it finds is added to the rest. */
  wider?: boolean;
  /** Set to read an escaped quote that opens no run as a character, and to tell that one was. */
  literal?: { found: boolean };
}

/** The step over a space or an operator that the backslashes `token` escape, which are characters of the word. */
function escapedStep(text: string, token: Quote, around: readonly string[]): Step | undefined {
  const next = text.charAt(token.end);
  const isSpace = next === " " || next === "\t";
  if (!(isSpace || WORD_END.test(next)) || !escapesNext(token.backslashes, around)) return undefined;
  return isSpace ? { to: token.end + 1, spaces: true } : { to: token.end + 1, part: [token.end, token.end + 1] };
}

/** The step over the backslashes `token`, or undefined where the word ends at a line break that a string writes. */
function backslashStep(text: string, token: Quote, around: readonly string[]): Step | undefined {
  BREAK_AFTER_BACKSLASHES.lastIndex = token.end;
  const found = BREAK_AFTER_BACKSLASHES.exec(text)?.[0];
  const real = found?.endsWith("\n");
  // A continuation as a string writes it has three backslashes or more. With fewer it is the string's own line break.
  if (found && (real ? token.backslashes % 2 === 1 : token.backslashes >= 3)) return { to: token.end + found.length, joins: true };
  const escaped = escapedStep(text, token, around);
  if (escaped) return escaped;
  return !real && /[nrt]/.test(text.charAt(token.end)) ? undefined : { to: token.end };
}

/** The step over the quote `token` and what it quotes, or undefined where it closes a string around the value. */
function quoteStep(text: string, token: Quote, { around, overLines, closeOf }: TailReaders): Step | undefined {
  if (token.quote === "'" && token.backslashes % 2 === 1) return { to: token.end };
  if (closesBefore(text, token.end) || closesOneOf(text, token, around)) return undefined;
  if (overLines.includes(token.key) && mayFollowString(text, token.end)) return undefined;
  const close = closeOf(token.end, token, around);
  return close ? { to: close.end, quotes: true, part: [token.end, close.start] } : { to: token.end, quotes: true };
}

function tailStep(text: string, i: number, readers: TailReaders): Step | undefined {
  const token = readQuote(text, i);
  if (token.quote) {
    const step = quoteStep(text, token, readers);
    return step && { ...step, apostrophe: token.quote === "'" && isContraction(text, i) };
  }
  if (token.backslashes > 0) return backslashStep(text, token, readers.around);
  const to = skipTo(text, i + 1, TAIL_STOP);
  return { to, part: [i, to], unquoted: true };
}

function markPassed(passed: Passed, step: Step): void {
  passed.joined ||= step.joins === true;
  passed.quoted ||= step.quotes === true;
  passed.opened ||= step.quotes === true && !step.apostrophe;
  passed.spaced ||= step.spaces === true;
}

/** Whether a header rule's match, which ends at `headEnd`, covers what the step found, or prose's apostrophe led to it. */
function isHeadsOwn({ part, apostrophe }: Step, passed: Passed, headEnd: number): boolean {
  return !passed.joined && (apostrophe === true || (part?.[1] ?? 0) <= headEnd);
}

/** What ends a shell word outside quotes. */
const WORD_END = /[;|&<>()`]/;
/** Punctuation that belongs to the text around a word where it only trails it. */
const TRAILING_PUNCTUATION = /[\]}.,:]/;

/** An unquoted part up to what ends the word, after which nothing more of it is taken. */
function upToWordEnd(text: string, part: Span, passed: Passed): Span | undefined {
  const found = text.slice(part[0], part[1]).search(WORD_END);
  if (found >= 0) passed.separated = true;
  let end = found < 0 ? part[1] : part[0] + found;
  while (end > part[0] && TRAILING_PUNCTUATION.test(text[end - 1])) end -= 1;
  return end > part[0] ? [part[0], end] : undefined;
}

/**
 * What of a step's part to hide, being past a quote or an escaped space, and not hidden by a header rule already:
 * on a continued line, or beyond where the rule's match ends.
 */
function tailPart(text: string, step: Step, passed: Passed, headEnd: number): Span | undefined {
  const { part } = step;
  if (!part || part[1] <= part[0]) return undefined;
  // All that follows a quoted part of a continued value is taken, operators too.
  if (passed.joined && passed.quoted) return part;
  if (isHeadsOwn(step, passed, headEnd) || passed.separated || !(passed.opened || passed.spaced)) return undefined;
  return step.unquoted ? upToWordEnd(text, part, passed) : part;
}

/** Whether a step went from prose's apostrophe over words: to a later quote, which may stand past other values. */
function isProseJump(text: string, { apostrophe, part }: Step): boolean {
  return apostrophe === true && part !== undefined && /\s/.test(text.slice(part[0], part[1]));
}

/**
 * The quoted parts of the value from `from`, and what follows them or an escaped space in the same word, also over
 * the lines that it is continued on. The header rules stop at a quote or a space, or take a quote for a part of an
 * unquoted value; what stands before `headEnd`, where their match ends, is theirs.
 */
function valueTail(text: string, from: number, headEnd: number, readers: TailReaders): { spans: Span[]; end: number } {
  const spans: Span[] = [];
  const passed: Passed = { joined: false, quoted: false, opened: false, spaced: false, separated: false };
  let i = from;
  let proseFrom: number | undefined;
  while (i < text.length && !/\s/.test(text[i])) {
    const step = tailStep(text, i, readers);
    if (!step) break;
    if (!passed.joined && isProseJump(text, step)) proseFrom ??= i;
    markPassed(passed, step);
    const part = tailPart(text, step, passed, headEnd);
    if (part) spans.push(part);
    i = step.to;
  }
  // A header after prose's apostrophe has a value of its own to read: `abc's value, or x-api-key: ...`.
  return { spans, end: proseFrom ?? i };
}

/** A quoted part of a `-u` name, as `"$USER"` is. */
const QUOTED_NAME_PART = String.raw`\\{0,7}"[^"\\\n]{0,128}\\{0,7}"|\\{0,7}'[^'\\\n]{0,128}\\{0,7}'`;
/** The rest of a `-u` name. Only a quoted part can follow it: two in a row would split one word in countless ways. */
const PLAIN_NAME_PART = String.raw`[^\s"':\\]{0,128}`;
/** The space between an option and what it takes, also over lines that the command is continued on. */
const COMMAND_GAP = String.raw`(?:\s+(?:${CONTINUATION}\s*){0,4}|(?:${CONTINUATION}\s*){1,4})`;
/** `-u name:` or `--user=name:`, up to the password. */
const USER_WORD = new RegExp(String.raw`\s(?:-u${COMMAND_GAP}|--user(?:${COMMAND_GAP}|=))(?=[^\s:])${PLAIN_NAME_PART}(?:(?:${QUOTED_NAME_PART})${PLAIN_NAME_PART}){0,4}:`, "g");
/** What a quoted part of a name holds, with backslashes of its own, as `DOMAIN\name` has. */
const nameText = (quote: string): string => String.raw`(?:[^${quote}\\\n]|\\{1,7}(?=[^"'\\\n])){0,128}`;
/** `QUOTED_NAME_PART` with those. */
const WIDE_NAME_PART = String.raw`\\{0,7}"${nameText('"')}\\{0,7}"|\\{0,7}'${nameText("'")}\\{0,7}'`;
/** The space after `-u`, also with the tabs that a string writes. */
const USER_GAP = String.raw`(?:${COMMAND_GAP}|(?=\\{1,7}t))(?:\\{1,7}t\s{0,8}){0,4}`;
/** `-u` or `--user`, up to what it takes. A `-u` with its value glued to it is told by `isOthersOption`. */
const userOption = (short: string): string => String.raw`\s(?:${short}(?:${USER_GAP}|(?=[^\s:=\\]|\\{1,7}["']))|--user(?:${USER_GAP}|=(?:${CONTINUATION}\s*){0,4}))`;
const USER_OPTION = userOption("-u");
/** `USER_WORD` with any such option, read as well as it: its matches could else take that one's. */
const WIDE_USER_WORD = new RegExp(String.raw`${USER_OPTION}(?=[^\s:=])${PLAIN_NAME_PART}(?:(?:${WIDE_NAME_PART})${PLAIN_NAME_PART}){0,4}:`, "g");
/**
 * `-u "name:`, where one quote holds the name and the password: a quote that a string escapes or a shell splices,
 * or any after `--user=` or a glued `-u`. A `+` starts a date's format, not a name.
 */
const WRAPPED_USER = new RegExp(
  String.raw`${USER_OPTION}(\\{1,7}["']|${SPLICE.source}|(?<=--user=|\s-u)["'])(?!\+)(?:[^\s"':\\]|\\{1,7}(?=[^\s"'\\])){0,128}:`,
  "g",
);
/** `-u :password`, with no name before it. */
const NAMELESS_USER = new RegExp(String.raw`\s(?:-u(?:${USER_GAP})?|--user(?:${USER_GAP}|=(?:${CONTINUATION}\s*){0,4})):(?=\S)`, "g");
/**
 * `-u "name"':'"password"`: the colon stands in a quoted part of the word, whose quote is captured. Also behind other
 * flags: `':'` reads as a key of an object, so `unbundled` leaves those.
 */
const SPLIT_USER = new RegExp(
  String.raw`${userOption(`-${FLAGS_BEFORE_USER}{0,24}u`)}(?=[^\s:=])${PLAIN_NAME_PART}(?:(?:${WIDE_NAME_PART})${PLAIN_NAME_PART}){0,4}?(\\{0,7}["'])[^\s"':\\;|&]{0,128}:`,
  "g",
);
/** A header given to curl as an unquoted word, up to its value: `-H x-api-key:`. */
const HEADER_WORD = new RegExp(String.raw`\s(?:-H|--header)(?:${COMMAND_GAP}|=)x-api-key:(?=\S)`, "gi");
/** The same with the header quoted, up to its value: the quote is captured. */
const QUOTED_HEADER = new RegExp(String.raw`\s(?:-H|--header)(?:${COMMAND_GAP}|=)?(\\{0,7}["'])x-api-key[ \t]*:[ \t]*`, "gi");
/** The same, also for an `Authorization` header's token. */
const QUOTED_CREDENTIAL = new RegExp(
  String.raw`\s(?:-H|--header)(?:${COMMAND_GAP}|=)?(\\{0,7}["'])(?:x-api-key[ \t]*:|Authorization[ \t]*:[ \t]*(?:Bearer|Basic)(?=[ \t]))[ \t]*`,
  "gi",
);

/** What ends the unquoted part of a shell word, or starts what reads differently. */
const SHELL_STOP = /[\s"'\\;|&<>()`]/g;

/**
 * Whether the quote `token` in a shell word closes a string around it. A letter or a digit after it is the value's:
 * a stray quote earlier on the line (`size (5")`) makes the value's own quote read as closing one.
 */
function endsWordString(text: string, token: Quote, { around, overLines }: TailReaders): boolean {
  return mayFollowString(text, token.end) && (closesOneOf(text, token, around) || closesOneOf(text, token, overLines));
}

/** What can stand after the quote that ends a string, and seldom starts a value. */
const AFTER_A_STRING = /[\s;|&,)\]}.:]/;

/**
 * Whether a quoted run of a shell word is a value's. One that does not start with a letter, a digit or a `$` may be
 * from a quote left over, running to the quote that opens a later string: it has to end as a word does. One that also
 * starts as the text after a string goes on may run over the next command, so it has to hold no operator.
 */
function holdsValue(text: string, from: number, close: RunClose, wider = false): boolean {
  if (/[\w$]/.test(text.charAt(from))) return true;
  if (!mayFollowString(text, close.end)) return false;
  return !AFTER_A_STRING.test(text.charAt(from)) || !(wider ? NEXT_COMMAND : /[;|&]/).test(text.slice(from, close.start));
}

/** What follows a quote that ends a string, as JSON and code write one: not the rest of a password. */
const AFTER_STRING_END = /$|\s|\\+[nrt]|[,:}\])](?:$|\s|\\+[nrt]|\\*["'{[\]}),]|-?\d|true|false|null)/y;

/** The step over a quote in a shell word, or undefined where the word ends. */
function shellQuoteStep(text: string, token: Quote, readers: TailReaders): Step | undefined {
  if (endsWordString(text, token, readers)) return undefined;
  const { around, closeOf } = readers;
  // `pa\'ss` is an apostrophe of the word. One that a printed string escapes is the shell's own quote.
  const isCharacter = token.quote === "'" && token.backslashes % 2 === 1 && !isPrintedEscape(token, around);
  if (isCharacter) return { to: token.end, part: [token.end - 1, token.end] };
  const close = closeOf(token.end, token, around);
  if (close && holdsValue(text, token.end, close, readers.wider)) return { to: close.end, part: [token.end, close.start] };
  // `pa\"ss`: an escaped quote that opens no run is a character of the word.
  if (!readers.literal || token.backslashes === 0 || standsFrom(AFTER_STRING_END, text, token.end)) return undefined;
  readers.literal.found = true;
  return { to: token.end, part: [token.end - 1 - token.backslashes, token.end] };
}

/** The step over backslashes in a shell word: the word ends at a line break, real or written. */
function shellBackslashStep(text: string, i: number, token: Quote, around: readonly string[]): Step | undefined {
  const next = text.charAt(token.end);
  // The backslashes of an escaped space or operator stay, as after a header's value.
  if (/[ \t;|&<>()`]/.test(next) && escapesNext(token.backslashes, around)) return { to: token.end + 1, part: /\s/.test(next) ? undefined : [token.end, token.end + 1] };
  return /[nrt\r\n]/.test(next) || next === "" ? undefined : { to: token.end, part: [i, token.end] };
}

/** The step over a quoted run of a command that is itself in a single-quoted string, as `'\\''two words'\\''`. */
function shellSpliceStep(text: string, i: number): Step | undefined {
  const value = splicedRun(text, i);
  return value && { to: value.end, part: [value.from, value.to] };
}

function shellStep(text: string, i: number, readers: TailReaders): Step | undefined {
  const spliced = readers.wider ? shellSpliceStep(text, i) : undefined;
  if (spliced) return spliced;
  const token = readQuote(text, i);
  if (token.quote) return shellQuoteStep(text, token, readers);
  if (token.backslashes > 0) return shellBackslashStep(text, i, token, readers.around);
  const to = skipTo(text, i, SHELL_STOP);
  return to > i ? { to, part: [i, to], unquoted: true } : undefined;
}

/** Every part of the shell word from `from`, inside its quotes and out: all of it is the secret. */
function shellWordSpans(text: string, from: number, readers: TailReaders): { spans: Span[]; end: number } {
  const spans: Span[] = [];
  let i = from;
  let last: Step | undefined;
  while (i < text.length) {
    const step = shellStep(text, i, readers);
    if (!step) break;
    if (step.part && step.part[1] > step.part[0]) spans.push(step.part);
    last = step;
    i = step.to;
  }
  // Punctuation that ends an unquoted word belongs to the text around it.
  const tail = last?.unquoted ? spans.at(-1) : undefined;
  while (tail && tail[1] > tail[0] && TRAILING_PUNCTUATION.test(text[tail[1] - 1])) tail[1] -= 1;
  return { spans: spans.filter(([a, b]) => b > a), end: i };
}

/** A `-u` with its value glued to it. */
const GLUED_USER = /^\s-u(?!\s|\\{1,7}[tnr\r\n])/;
/** How far back from a glued `-u` the `curl` of its command is looked for, and how far at first. */
const COMMAND_REACH = 2048;
const NEAR_REACH = 64;
/** A line continuation, from the first of its backslashes: from each of them, a long run would take quadratic time. */
const CONTINUED_LINE = new RegExp(String.raw`(?<!\\)(?:\\+\r?\n|${CONTINUATION})`, "g");
const QUOTED_WORD = /"[^"\n]*"|'[^'\n]*'/g;
/** The word `curl`, with what is to follow it still to come or at the end. */
const CURL_WORD = /(?<!\w)curl(?!\S)/g;

/** The command line that ends at `at`, from its last `curl`, as far back as `reach`. None where it has no `curl`. */
function fromCurl(text: string, at: number, reach: number): string | undefined {
  const before = text.slice(Math.max(0, at - reach), at).replace(CONTINUED_LINE, " ");
  const line = before.slice(before.lastIndexOf("\n") + 1);
  const curl = [...line.matchAll(CURL_WORD)].at(-1)?.index;
  return curl === undefined ? undefined : line.slice(curl);
}

/**
 * Whether the match is a `-u` glued to its value in a command that is not curl's. Others have options that start
 * so, like `-url:`.
 */
function isOthersOption(text: string, m: RegExpExecArray, isCurls: CurlCommands): boolean {
  if (!GLUED_USER.test(m[0]) || isCurls(m.index)) return false;
  return !followsCurlPlainly(curlCommandBefore(text, m.index));
}

/** The command line from a `curl` to `at`, if there is one in reach. */
function curlCommandBefore(text: string, at: number): string | undefined {
  // Most are a few words on, and each would else have all of the longer reach read for it.
  return fromCurl(text, at, NEAR_REACH) ?? fromCurl(text, at, COMMAND_REACH);
}

/** Whether such a command has no operator outside its quotes. */
function followsCurlPlainly(command: string | undefined): boolean {
  return command !== undefined && !/[;|&]/.test(command.replace(QUOTED_WORD, ""));
}

/** The values of `-u name:` and of an unquoted `-H x-api-key:`, read as the shell reads a word. */
function commandWordSpans(text: string, outer: readonly string[], isCurls: CurlCommands): Span[] {
  const spans: Span[] = [];
  const passes: readonly [RegExp, boolean][] = [[USER_WORD, false], [HEADER_WORD, false], [WIDE_USER_WORD, true], [HEADER_WORD, true]];
  for (const [pattern, wider] of passes) {
    const closeOf = closeFinder(text);
    const { line, overLines } = readAround(text, outer);
    let read = 0;
    for (const m of text.matchAll(pattern)) {
      const from = m.index + m[0].length;
      if (from < read || (wider && isOthersOption(text, m, isCurls))) continue;
      const found = shellWordSpans(text, from, { around: line(from), overLines: overLines(from), closeOf, wider });
      read = found.end;
      spans.push(...found.spans);
    }
  }
  return spans;
}

/** What a value goes on with on the lines that its command is continued on. */
const CONTINUED_REST = new RegExp(String.raw`(?:${CONTINUATION}[^\s"'\\;|&<>()\x60]+)+`, "y");

/** The shell word from `from`, also over the lines that it is continued on. */
function continuedWordSpans(text: string, from: number, readers: TailReaders): { spans: Span[]; end: number } {
  const { spans, end } = shellWordSpans(text, from, readers);
  CONTINUED_REST.lastIndex = end;
  if (!CONTINUED_REST.test(text)) return { spans, end };
  return { spans: [...spans, [end, CONTINUED_REST.lastIndex]], end: CONTINUED_REST.lastIndex };
}

/** The values of curl's `-u :password`. Only curl's: `docker run -u :1000` names a group. */
function namelessUserSpans(text: string, outer: readonly string[], isCurls: CurlCommands): Span[] {
  const spans: Span[] = [];
  const closeOf = closeFinder(text);
  const { line, overLines } = readAround(text, outer);
  let read = 0;
  for (const m of text.matchAll(NAMELESS_USER)) {
    const from = m.index + m[0].length;
    if (from < read || !isCurls(m.index)) continue;
    const found = continuedWordSpans(text, from, { around: line(from), overLines: overLines(from), closeOf, wider: true });
    read = found.end;
    spans.push(...found.spans);
  }
  return spans;
}

/** An option and the space after it, with nothing of the value yet. */
const ONLY_OPTION = /^\s(?:-[^\s"'\\]{0,24}?u|--user=?)(?:\s|\\+t|\\+\r?\n)*$/;
/** A splice that ends here: its last quote opens no part of a word. */
const ENDS_IN_SPLICE = new RegExp(`(?:${SPLICE.source})$`);

/**
 * Whether a quoted run from `from` is no part of the word: it has a space and a letter follows, as between two quotes
 * left open, or it has an operator and does not end as a word does, so it may open a later command's string.
 */
function isStrayRun(text: string, from: number, close: RunClose): boolean {
  const run = text.slice(from, close.start);
  return !mayFollowString(text, close.end) && (/\s/.test(run) || NEXT_COMMAND.test(run));
}

/**
 * What to hide after the colon that `m` ends in: the rest of its quoted part, and what is glued to that. None where the
 * quote ends the string that the command is in or is a splice's, or where the part holds the name and the whole
 * password, which the other rules read.
 */
function splitValueSpans(text: string, m: RegExpExecArray, readers: CredentialReaders): { spans: Span[]; end: number } | undefined {
  const from = m.index + m[0].length;
  const quoteAt = m.index + m[0].lastIndexOf(m[1]);
  const opening = readQuote(text, quoteAt);
  const around = readers.line(quoteAt);
  if (closesOneOf(text, opening, around) || ENDS_IN_SPLICE.test(text.slice(Math.max(m.index, quoteAt - 16), opening.end))) return undefined;
  const close = readers.closeOf(from, opening, around);
  if (!close || isStrayRun(text, from, close)) return undefined;
  const glued = continuedWordSpans(text, close.end, { around, overLines: readers.overLines(quoteAt), closeOf: readers.wordCloseOf, wider: true });
  const isWholeValue = ONLY_OPTION.test(text.slice(m.index, quoteAt));
  if (isWholeValue && glued.spans.length === 0) return undefined;
  // The plain rules hide a whole value in quotes as written: hidden here too, it and what is glued to it would be one.
  const own: Span[] = close.start > from && !(isWholeValue && opening.backslashes === 0) ? [[from, close.start]] : [];
  return { spans: [...own, ...glued.spans], end: glued.end };
}

/** The passwords of curl's `-u` whose colon is in quotes that the name is not all in. */
function splitUserSpans(text: string, outer: readonly string[], isCurls: CurlCommands): Span[] {
  const spans: Span[] = [];
  const readers = { ...readAround(text, outer), closeOf: closeFinder(text), spliceCloseOf: closeFinder(text), wordCloseOf: closeFinder(text) };
  let read = 0;
  for (const m of text.matchAll(SPLIT_USER)) {
    if (m.index + m[0].length < read || !isCurls(m.index)) continue;
    const found = splitValueSpans(text, m, readers);
    if (!found) continue;
    spans.push(...found.spans);
    read = found.end;
  }
  return spans;
}

/** Where the text from `from` comes to the end of a string around it, else `to`: a splice can be paired past one. */
function stringEndBefore(text: string, from: number, to: number, around: readonly string[]): number {
  // Looked for only up to there: to the text's end it would be read again for every value on a long line.
  const read = text.slice(0, to);
  for (let i = skipTo(read, from, QUOTE_ESCAPE_OR_BREAK); i < to; ) {
    const splice = endOf(AT_SPLICE, text, i);
    const token = readQuote(text, i);
    // A splice's quotes end no string.
    if (splice === undefined && token.quote && closesOneOf(text, token, around) && standsFrom(AFTER_STRING_END, text, token.end)) return i;
    i = skipTo(read, splice ?? Math.max(token.end, i + 1), QUOTE_ESCAPE_OR_BREAK);
  }
  return to;
}

/** `spans` up to where the text from `from` leaves a string around it. */
function withinStrings(text: string, from: number, end: number, around: readonly string[], spans: readonly Span[]): Span[] {
  const stop = stringEndBefore(text, from, end, around);
  return spans.filter(([a]) => a < stop).map(([a, b]): Span => [a, Math.min(b, stop)]);
}

/**
 * The passwords of curl's `-u` that hold an escaped quote, as `name:pa\"ss`. Read besides the other rules, and only
 * what such a word holds is added.
 */
function escapedQuoteSpans(text: string, isCurls: CurlCommands): Span[] {
  if (!/\\["']/.test(text)) return [];
  const { view } = unbundled(unindented(text).view, isCurls);
  const spans: Span[] = [];
  for (const pattern of [WIDE_USER_WORD, NAMELESS_USER]) {
    const closeOf = closeFinder(view);
    const { line, overLines } = readAround(view, []);
    let read = 0;
    for (const m of view.matchAll(pattern)) {
      const from = m.index + m[0].length;
      if (from < read || (pattern === NAMELESS_USER ? !isCurls(m.index) : isOthersOption(view, m, isCurls))) continue;
      const literal = { found: false };
      const found = continuedWordSpans(view, from, { around: line(from), overLines: overLines(from), closeOf, wider: true, literal });
      read = found.end;
      if (literal.found) append(spans, withinStrings(view, from, found.end, line(from), found.spans));
    }
  }
  return spans;
}

/** A `-u` or `--user` right after a quote that opens: `'-u'`, `"--user=name:password"`. The quote is captured. */
const QUOTED_OPTION = new RegExp(String.raw`(?<=\s|\\[nrt])(\\{0,7}["']|${SPLICE.source})(?:-${FLAGS_BEFORE_USER}{0,24}u|(--user)(?![\w-]))`, "g");
/** What parts an option from the word that it takes, as after an unquoted `-u`. */
const WORD_GAP = new RegExp(USER_GAP, "y");
/**
 * What a shell joins to a quoted option, as in `"-u"name:password`. Not what goes on after a string's end: a written
 * line break, or the colon of a key.
 */
const GLUED_WORD = /[\w$.@=%+]|:(?!\s|\\*["']|\\+[nrt])|\\{0,7}["']|\\{1,7}[^\w\r\n\\]/y;
/** Spaces that the quotes hold before a value. */
const HELD_SPACE = /[ \t]{0,8}/y;

/** Where the match of the sticky `pattern` at `at` ends. */
function endOf(pattern: RegExp, text: string, at: number): number | undefined {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : undefined;
}

/** What is read of a value: the ranges to hide if it holds a password, and where it ends. */
interface Value {
  spans: Span[];
  end: number;
}

/** What can be glued to a value whose colon is still to come: more quotes, or the colon. */
const BEFORE_COLON = /:|\\{0,7}["']/y;

/** The value from `from` that stands in quotes up to `to`, with what is glued to the closing quote of `length`. */
function quotedValue(text: string, from: number, to: number, length: number, readers: TailReaders): Value {
  // Else a quote that was taken for the closing one could open the next string, whose colon is no password's.
  const goesOn = text.slice(from, to).includes(":") || standsFrom(BEFORE_COLON, text, to + length);
  const glued = goesOn ? continuedWordSpans(text, to + length, readers) : { spans: [], end: to + length };
  return { spans: to > from ? [[from, to], ...glued.spans] : glued.spans, end: glued.end };
}

/** The word at `at`, the one that a quoted option takes. None where the quote there ends a string around the option. */
function takenValue(text: string, at: number, readers: TailReaders): Value {
  let quoteAt = at;
  while (text[quoteAt] === "\\") quoteAt += 1;
  const quote = text.charAt(quoteAt);
  if ((quote === '"' || quote === "'") && !splicedRun(text, at)) {
    const token = readQuote(text, at);
    if (endsWordString(text, token, readers)) return { spans: [], end: at };
    // Plain quotes are followed to their end, whatever they hold.
    const close = readers.closeOf(token.end, token, readers.around);
    if (close) return quotedValue(text, token.end, close.start, close.end - close.start, readers);
  }
  return continuedWordSpans(text, at, readers);
}

/** The value in the same quotes as its option, from `from`, just past the option. */
function heldValue(text: string, m: RegExpExecArray, readers: () => TailReaders): Value | undefined {
  const [match, quote] = m;
  const from = m.index + match.length;
  const long = m[2] !== undefined;
  // `--user` takes its value after a `=` or a space, `-u` also straight after it.
  if (long && !/[=\s]/.test(text.charAt(from))) return undefined;
  const past = long && text[from] === "=" ? from + 1 : from;
  const start = endOf(HELD_SPACE, text, past) ?? past;
  const tail = readers();
  const quoteAt = m.index;
  if (SPLICE.test(quote)) {
    const to = splicedValueEnd(text.slice(0, start + VALUE_REACH), start, quote);
    return text.startsWith(quote, to) ? quotedValue(text, start, to, quote.length, tail) : undefined;
  }
  // The same quote, and not past the end of a string around the option.
  const close = tail.closeOf(start, readQuote(text, quoteAt), tail.around);
  return close ? quotedValue(text, start, close.start, close.end - close.start, tail) : undefined;
}

/** Where the word after a quoted option starts: past a gap, or straight after the quote, as a shell joins them. */
function takenAt(text: string, at: number, long: boolean): number | undefined {
  const past = endOf(WORD_GAP, text, at);
  if (past !== undefined && past > at) return past;
  if (long) return text[at] === "=" ? at + 1 : undefined;
  return standsFrom(GLUED_WORD, text, at) ? at : past;
}

/** The value that the quoted option `m` takes: in the same quotes, or the word after them. */
function optionValue(text: string, m: RegExpExecArray, readers: () => TailReaders): Value | undefined {
  const [match, quote, long] = m;
  const from = m.index + match.length;
  if (!text.startsWith(quote, from)) return heldValue(text, m, readers);
  const at = takenAt(text, from + quote.length, long !== undefined);
  return at === undefined ? undefined : takenValue(text, at, readers());
}

/** The end of one string of a list or an object and the start of the next. */
const NEXT_FIELD = /["']\s{0,8}[,:]\s{0,8}(?:\\*["']|\\*$)/;

/**
 * Whether the quoted option at `at`, its dash at `dash`, is curl's. Asked on both sides of the quote: an operator
 * before it, or a list's next item, ends the command. A quote earlier on the line, as in `'C:\'`, can mislead
 * that reading, so a `curl` with nothing but plain words up to the option also tells.
 */
function isCurlsOption(text: string, at: number, dash: number, isCurls: CurlCommands): boolean {
  if (isCurls(at) && isCurls(dash)) return true;
  // An escaped operator starts no command.
  const command = curlCommandBefore(text, at)?.replace(/\\+[;|&]/g, "");
  return followsCurlPlainly(command) && !NEXT_FIELD.test(command ?? "");
}

/** The passwords of curl's `-u` where the option is in quotes, which the other rules look for a space before. */
function quotedOptionSpans(text: string, isCurls: CurlCommands): Span[] {
  const spans: Span[] = [];
  const closeOf = closeFinder(text);
  const { line, overLines } = readAround(text, []);
  let read = 0;
  for (const m of text.matchAll(QUOTED_OPTION)) {
    if (m.index < read || !isCurlsOption(text, m.index, m.index + m[1].length, isCurls)) continue;
    // The strings around the command: from inside the option's quote, that quote would read as one of them.
    const value = optionValue(text, m, () => ({ around: line(m.index), overLines: overLines(m.index), closeOf, wider: true, literal: { found: false } }));
    if (!value) continue;
    read = value.end;
    const taken = withinStrings(text, m.index + m[0].length, value.end, line(m.index), value.spans);
    if (holdsPassword(taken.map(([a, b]) => text.slice(a, b)).join(""))) append(spans, taken);
  }
  return spans;
}

/** The value of a header that is quoted whole, `-H "x-api-key: a'b;c"`: all of it up to the closing quote. */
function quotedHeaderSpans(text: string, outer: readonly string[]): Span[] {
  const spans: Span[] = [];
  const closeOf = closeFinder(text);
  const openAt = openStrings(text, outer, opensNoString);
  for (const m of text.matchAll(QUOTED_HEADER)) {
    const from = m.index + m[0].length;
    const quoteAt = m.index + m[0].indexOf(m[1]);
    const opening = readQuote(text, quoteAt);
    const close = closeOf(from, opening, aroundArgument(opening, openAt(quoteAt)));
    // A quote before a letter or a digit opens a later string: this header's own was never closed.
    if (close && close.start > from && mayFollowString(text, close.end)) spans.push([from, close.start]);
  }
  return spans;
}

/** How many apostrophes spliced into one header value are read past. */
const SPLICES_IN_VALUE = 16;

/**
 * Where a `'` as written closes the string for good, when `close` only adds a `'` of the value's own, as
 * `'ab'\\''cd'` does. None where there is no such splice, or no closing quote past it.
 */
function pastSplices(text: string, close: RunClose, opening: Quote, around: readonly string[], closeOf: CloseFinder): RunClose | undefined {
  if (opening.quote !== "'" || opening.backslashes > 0) return undefined;
  let last: RunClose | undefined = close;
  for (let read = 0; last && read < SPLICES_IN_VALUE; read += 1) {
    AT_SPLICE.lastIndex = last.start;
    const splice = AT_SPLICE.exec(text)?.[0];
    if (!splice) break;
    last = closeOf(last.start + splice.length, opening, around);
  }
  return last && last !== close && mayFollowString(text, last.end) ? last : undefined;
}

/** What the shell glues to a quoted header, as `"x-api-key: ab"cd`. */
const GLUED_TO_QUOTE = /[\w$"']/y;

/** Whether such a part starts at `at`. A splice there that opens no run closes the string that the header is in. */
function opensGluedPart(text: string, at: number, gluedTo = GLUED_TO_QUOTE): boolean {
  if (!standsFrom(gluedTo, text, at)) return false;
  return !standsFrom(AT_SPLICE, text, at) || splicedRun(text, at) !== undefined;
}

/** What quoted credentials are read with over one text. A closer each, as they are asked at places of their own. */
interface CredentialReaders {
  line: OpenStrings;
  overLines: OpenStrings;
  closeOf: CloseFinder;
  spliceCloseOf: CloseFinder;
  wordCloseOf: CloseFinder;
  /** What may be glued to the closing quote of a credential, where that is more than `GLUED_TO_QUOTE`. */
  gluedTo?: RegExp;
}

/** What to hide of the quoted credential that `m` heads, and how far that reads. None where it is left as it is. */
function credentialSpans(text: string, m: RegExpExecArray, readers: CredentialReaders): { spans: Span[]; end: number } | undefined {
  const from = m.index + m[0].length;
  const quoteAt = m.index + m[0].indexOf(m[1]);
  const opening = readQuote(text, quoteAt);
  const around = aroundArgument(opening, readers.line(quoteAt));
  const first = readers.closeOf(from, opening, around);
  if (!first) return undefined;
  const close = pastSplices(text, first, opening, around, readers.spliceCloseOf) ?? first;
  const isOneWord = !/\s/.test(text.slice(from, close.start));
  // A token has no space. Where there is one, the quote may be a later string's, and a command stand before it.
  if (!isOneWord && /authorization/i.test(m[0])) return undefined;
  const isGlued = isOneWord && opensGluedPart(text, close.end, readers.gluedTo);
  // A quote before a letter or a digit opens a later string: this header's own was never closed.
  if (!isGlued && !mayFollowString(text, close.end)) return undefined;
  const spans: Span[] = close.start > from ? [[from, close.start]] : [];
  if (!isGlued) return { spans, end: close.start };
  const word = shellWordSpans(text, close.end, { around, overLines: readers.overLines(quoteAt), closeOf: readers.wordCloseOf, wider: true });
  return { spans: [...spans, ...word.spans], end: word.end };
}

/**
 * What `quotedHeaderSpans` leaves of a quoted credential: an `Authorization` token, an apostrophe spliced into the
 * value, and what is glued to the closing quote where the value has no space.
 */
function quotedCredentialSpans(text: string, outer: readonly string[], pattern = QUOTED_CREDENTIAL, gluedTo = GLUED_TO_QUOTE): Span[] {
  const spans: Span[] = [];
  const readers = { ...readAround(text, outer), closeOf: closeFinder(text), spliceCloseOf: closeFinder(text), wordCloseOf: closeFinder(text), gluedTo };
  let read = 0;
  for (const m of text.matchAll(pattern)) {
    // A header inside what was hidden: read again for each, a long run of them would take quadratic time.
    if (m.index + m[0].length < read) continue;
    const found = credentialSpans(text, m, readers);
    if (!found) continue;
    spans.push(...found.spans);
    read = found.end;
  }
  return spans;
}

/** Where the password from `from` ends, when a second `quote` like the one before the name closes it. */
function wrappedEnd(text: string, from: number, quote: string, around: () => readonly string[]): number | undefined {
  const pair: PairOpening = { quote: quote.slice(-1), backslashes: quote.length - 1, around };
  const to = pairValueEnd(text.slice(0, from + VALUE_REACH), from, pair, true);
  return text.startsWith(quote, to) && !NEXT_COMMAND.test(text.slice(from, to)) ? to : undefined;
}

/** The password of a `-u "name:password"`, up to the quote that closes it. */
function wrappedUserSpans(text: string, outer: readonly string[], isCurls: CurlCommands): Span[] {
  const spans: Span[] = [];
  const openAt = openStrings(text, outer, opensNoString);
  let read = 0;
  for (const m of text.matchAll(WRAPPED_USER)) {
    const from = m.index + m[0].length;
    // Read again for each inside the password before, a long run of them would take quadratic time.
    if (from < read || isOthersOption(text, m, isCurls)) continue;
    const quote = m[1];
    let to: number | undefined;
    if (SPLICE.test(quote)) {
      // What the splice opens starts with the name, which stays.
      const run = splicedRun(text, m.index + m[0].indexOf(quote));
      to = run?.to;
    } else to = wrappedEnd(text, from, quote, () => openAt(m.index));
    // Only a value that is closed: without its second quote, what follows may be anything.
    if (to === undefined || to <= from) continue;
    read = to;
    spans.push([from, to]);
  }
  return spans;
}

/** What every header and -u value goes on with: its quoted parts, and what a continuation or an escaped space adds. */
function valueTailSpans(text: string, outer: readonly string[]): Span[] {
  const spans: Span[] = [];
  const isContinued = /\\\r?\n|\\{3}(?:r\\+)?n/.test(text);
  for (const pattern of [API_KEY_HEADER, AUTHORIZATION_HEADER, USER_PASSWORD, CONTINUED_USER, QUOTED_PASSWORD_USER]) {
    // For each its own: these only read on, and each pattern starts at the front.
    const closeOf = closeFinder(text);
    const { line, overLines } = readAround(text, outer);
    let read = 0;
    for (const m of text.matchAll(pattern)) {
      const from = m.index + m[1].length;
      const headEnd = m.index + m[0].length;
      // A name inside the word before: read again for each, a long run of them would take quadratic time. Most values
      // have no quote or backslash in or after them, and no more to read.
      if (from < read || !(isContinued || /["'\\]/.test(text.slice(from, headEnd + 1)))) continue;
      const found = valueTail(text, from, headEnd, { around: line(from), overLines: overLines(from), closeOf });
      read = found.end;
      spans.push(...found.spans);
    }
  }
  return spans;
}

/** One replacement: where its match stood, how long that was and its stand-in, and how much of the two is the same. */
interface Edit {
  at: number;
  length: number;
  put: number;
  kept: number;
  /** How far the replacements before this one moved what stands here. */
  shift: number;
}

/** Where the place `p` of a text is after `edits`. One inside what was replaced goes to the start or end of its stand-in. */
function movedPlace(edits: readonly Edit[], p: number, isEnd: boolean): number {
  // The last replacement that starts before `p`, found by halving: there can be as many as there are places.
  let low = 0;
  let high = edits.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (edits[middle].at + edits[middle].kept < p) low = middle + 1;
    else high = middle;
  }
  if (low === 0) return p;
  const { at, length, put, kept, shift } = edits[low - 1];
  if (p < at + length) return at + shift + (isEnd ? put : kept);
  return p + shift + put - length;
}

/** Moves `spans`, places in a text, to where the same text is after `edits`. */
function moveSpans(spans: Span[], edits: readonly Edit[]): void {
  if (edits.length === 0) return;
  for (const span of spans) [span[0], span[1]] = [movedPlace(edits, span[0], false), movedPlace(edits, span[1], true)];
}

/** Replaces as `text.replace` does, and moves `spans`, places in `text`, to where the same text is in the result. */
function replaceMoving(text: string, pattern: RegExp, standIn: (match: string, name: string, at: number) => string, spans: Span[]): string {
  const edits: Edit[] = [];
  let shift = 0;
  const out = text.replace(pattern, (...args: [string, ...unknown[]]) => {
    const match = args[0];
    // The match's offset is the number among the arguments, after the groups.
    const at = args.find((arg): arg is number => typeof arg === "number") ?? 0;
    const put = standIn(match, String(args[1]), at);
    if (spans.length > 0) {
      let kept = 0;
      while (kept < match.length && match[kept] === put[kept]) kept += 1;
      edits.push({ at, length: match.length, put: put.length, kept, shift });
      shift += put.length - match.length;
    }
    return put;
  });
  moveSpans(spans, edits);
  return out;
}

const REDACTED_MARK = "[REDACTED]";

/** A span that ends inside a `[REDACTED]` of the text, as one that drops a trailing `]`, taken to its end. */
function overMark(text: string, [from, to]: Span): Span {
  const first = Math.max(0, to - REDACTED_MARK.length + 1);
  const found = text.slice(first, to + REDACTED_MARK.length - 1).indexOf(REDACTED_MARK);
  return [from, found < 0 ? to : Math.max(to, first + found + REDACTED_MARK.length)];
}

/** What the header and `-u` rules find in `text`, before one of them replaces a part that another goes by. */
function tailSpans(text: string, outer: readonly string[], isCurls: CurlCommands): Span[] {
  const spans = [...valueTailSpans(text, outer), ...commandWordSpans(text, outer, isCurls), ...quotedHeaderSpans(text, outer), ...quotedCredentialSpans(text, outer), ...wrappedUserSpans(text, outer, isCurls), ...namelessUserSpans(text, outer, isCurls), ...splitUserSpans(text, outer, isCurls)];
  return spans.map((span) => overMark(text, span));
}

/** Adds one by one: a long value has more parts than one call takes arguments. */
function append<T>(items: T[], more: readonly T[]): void {
  for (const item of more) items.push(item);
}

/** A `-u name:` with its name or password in splices. */
const SPLICED_USER = new RegExp(String.raw`\s(?:-u\s{0,8}|--user(?:=|\s{1,8}))(${SPLICE.source})?[^\s"':\\]{1,128}:(${SPLICE.source})?`, "g");
/** What ends a shell word, or the string that the command stands in. */
const AT_WORD_CLOSE = /$|[\s;|&)"]|'(?![\\"'])/y;

/**
 * Curl's passwords in splices that hold an operator, as `bob:'\''a; b'\''`: `splicedRun` leaves them, since a splice
 * may open a later string. Here the word has to end at the closing one, and the password not to start as such a string.
 */
function splicedPasswordSpans(text: string, isCurls: CurlCommands): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(SPLICED_USER)) {
    const splice = m[2] ?? m[1];
    const from = m.index + m[0].length;
    if (!splice || AFTER_A_STRING.test(text.charAt(from)) || !isCurls(m.index)) continue;
    const to = splicedValueEnd(text.slice(0, from + VALUE_REACH), from, splice);
    // Without an operator it is one that the other rules read.
    const holdsOperator = text.startsWith(splice, to) && NEXT_COMMAND.test(text.slice(from, to));
    if (holdsOperator && standsFrom(AT_WORD_CLOSE, text, to + splice.length)) spans.push([from, to]);
  }
  return spans;
}

/** A line break, real or as a string writes it, but no continuation. */
const COMMAND_BREAK = /(?<!\\|\\\r)(?:\\\\)*\r?\n|(?<!\\|\\{3}r)\\{1,2}(?:r\\{1,2})?n/g;

/** Whether a curl's `-u` may stand in `line`. The option is looked for once, after the first `curl`. */
function mayHoldUser(line: string): boolean {
  const curl = line.search(/curl/i);
  return curl >= 0 && /\s(?:-u|--user)/.test(line.slice(curl));
}

/** Whether each of `quotes` stands an even number of times in `text`. */
function arePaired(text: string, quotes: readonly string[]): boolean {
  const count = new Map(quotes.map((key) => [key, 0]));
  for (let i = skipTo(text, 0, QUOTE_ESCAPE_OR_BREAK); i < text.length; ) {
    const token = readQuote(text, i);
    const seen = count.get(token.key);
    if (seen !== undefined) count.set(token.key, seen + 1);
    i = skipTo(text, Math.max(token.end, i + 1), QUOTE_ESCAPE_OR_BREAK);
  }
  return [...count.values()].every((n) => n % 2 === 0);
}

/**
 * What a curl's line holds, read by itself, where a quote is left open before it, as in a log. The rules else take
 * the line's first quote as closing that one. Only where the line's own such quotes pair up.
 */
function ownLineSpans(text: string, outer: readonly string[], isCurls: CurlCommands): Span[] {
  const spans: Span[] = [];
  const { line, overLines } = readAround(text, outer);
  const breaks = [...text.matchAll(COMMAND_BREAK)];
  breaks.forEach((found, i) => {
    const from = found.index + found[0].length;
    const own = text.slice(from, breaks[i + 1]?.index ?? text.length);
    if (!mayHoldUser(own)) return;
    const around = [...line(from)];
    const leftOpen = overLines(from).filter((key) => !around.includes(key));
    if (leftOpen.length === 0 || !arePaired(own, leftOpen)) return;
    append(spans, tailSpans(own, around, (at) => isCurls(at + from)).map(([a, b]): Span => [a + from, b + from]));
  });
  return spans;
}

/** What the `-u` rules find in `view`, where the flags bundled before each `-u` at `options` are blanked. */
function bundledUserSpans(view: string, options: readonly number[], outer: readonly string[], isCurls: CurlCommands): Span[] {
  const spans = [...tailSpans(view, outer, isCurls), ...continuedSpans(view)];
  for (const m of view.matchAll(USER_PASSWORD)) spans.push([m.index + m[1].length, m.index + m[0].length]);
  const isPastString = pastNextKey(view, options);
  return spans.sort((a, b) => a[0] - b[0]).filter(([from]) => !isPastString(from));
}

/** What the `-u` rules find where the option starts a line that a string writes, with no indent: `\n-u name:pw`. */
function unindentedUserSpans(text: string, outer: readonly string[], isCurls: CurlCommands): Span[] {
  const lines = unindented(text);
  if (lines.options.length === 0) return [];
  const { view, options } = unbundled(lines.view, isCurls);
  return bundledUserSpans(view, [...lines.options, ...options].sort((a, b) => a - b), outer, isCurls);
}

/** What the `-u` rules leave of curl's passwords. */
function curlUserSpans(text: string, outer: readonly string[], isCurls: CurlCommands): Span[] {
  const { view, options } = unbundled(text, isCurls);
  const spans = [...splicedPasswordSpans(view, isCurls), ...ownLineSpans(view, outer, isCurls)];
  if (options.length > 0) append(spans, bundledUserSpans(view, options, outer, isCurls));
  append(spans, unindentedUserSpans(text, outer, isCurls));
  return spans;
}

/** A dict's pair inside a JSON string, its value in splices: `'{\\"password\\": '\\''...'\\''}'`. */
const ESCAPED_KEY_SPLICE = new RegExp(String.raw`\\{1,8}"([A-Za-z0-9_.-]{1,64})\\{1,8}"\s{0,8}:\s{0,8}(?:${SPLICE.source})`, "g");

/** The splice that closes a dict's value: not the one that writes an apostrophe of the value, which the dict escapes. */
const CLOSING_SPLICE = new RegExp(String.raw`(?<!\\)(?:${SPLICE.source})`);

const GOES_ON_AS_DICT = new RegExp(String.raw`^(?:${SPLICE.source})\s{0,8}[,}]`);
const SPLICED_VALUE_REACH = 8192;

function escapedKeySpliceSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(ESCAPED_KEY_SPLICE)) {
    if (!isSecretJsonKey(m[1])) continue;
    const from = m.index + m[0].length;
    const rest = text.slice(from, from + SPLICED_VALUE_REACH);
    const value = rest.slice(0, Math.max(0, rest.search(CLOSING_SPLICE)));
    // A `,`, a `}` or a space first is the text after a string that ends here.
    if (!value || /[\s;|&,)\]}:]/.test(value[0]) || value.includes("\n")) continue;
    // One with an operator may run on over a command, unless the dict goes on after it.
    if (!NEXT_COMMAND.test(value) || GOES_ON_AS_DICT.test(rest.slice(value.length, value.length + 32))) spans.push([from, from + value.length]);
  }
  return spans;
}

const KEY_MARK = "[REDACTED PRIVATE KEY]";

/** As `overMark`, for the mark of a private key, whose spaces end a word. */
function overKeyMark(text: string, [from, to]: Span): Span {
  const first = Math.max(0, to - KEY_MARK.length + 1);
  const found = text.slice(first, to + KEY_MARK.length - 1).indexOf(KEY_MARK);
  return [from, found < 0 ? to : Math.max(to, first + found + KEY_MARK.length)];
}

/** `-U`, also behind other flags, and `--proxy-user`, up to its `user`: what takes a name and password as `-u` does. */
const PROXY_USER = new RegExp(String.raw`(?:(?<![\w-])|(?<=\\[nrt]))(?:-${FLAGS_BEFORE_USER}{0,24}U|--proxy-(?=user(?![\w-])))`, "g");

/** A text with those options written as `-u` and `--user`, for the rules that read them. */
interface AsUser {
  view: string;
  /** Where each of the options is in `view`. */
  options: number[];
  /** Where a place of `view` is in the text. */
  back: (at: number) => number;
}

/** None where the text has no such option. A `-U` is one only in curl's command: `sudo -U name` has its own. */
function asUserOptions(text: string, isCurls: CurlCommands): AsUser | undefined {
  const options: number[] = [];
  /** Where in `view` characters were dropped. */
  const dropped: number[] = [];
  const drop = "proxy-".length;
  const view = text.replace(PROXY_USER, (option: string, at: number) => {
    const isLong = option.startsWith("--");
    // One in quotes is read by rules that ask whose it is themselves, a list before its command among them.
    if (!isLong && !/["']/.test(text.charAt(at - 1)) && !isCurls(at) && !followsCurlPlainly(curlCommandBefore(text, at))) return option;
    const put = at - dropped.length * drop;
    options.push(put);
    if (!isLong) return `${option.slice(0, -1)}u`;
    dropped.push(put + "--".length);
    return "--";
  });
  if (options.length === 0) return undefined;
  const back = (at: number): number => {
    let low = 0;
    let high = dropped.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (dropped[middle] < at) low = middle + 1;
      else high = middle;
    }
    return at + low * drop;
  };
  return { view, options, back };
}

/**
 * Hides curl's passwords that hold an escaped quote, or whose option is in quotes or in a list before its command.
 * Read over what the other rules leave, so that it can only hide more: among their spans, one of these could take
 * the text that a later rule goes by, as the `@` after a URL's password.
 */
function hideQuotedPasswords(text: string, moving: Span[]): string {
  if (!/curl/i.test(text)) return text;
  const isCurls = curlCommands(text);
  const spans = [...escapedQuoteSpans(text, isCurls), ...quotedOptionSpans(text, isCurls), ...curlListFirstSpans(text)];
  return redactSpans(text, spans.map((span) => overKeyMark(text, overMark(text, span))), moving);
}

/**
 * A late option up to its value: the quote before it, if there is one, the same quote where it closes the option,
 * and what parts the option from the value.
 */
const lateOption = (name: string): RegExp => new RegExp(String.raw`(?<![\w-])(?<=(${SPLICE.source}|\\{0,16}["'])?)${name}(\1)?(${OPTION_SEPARATOR})(?!\s|\$\()`, "gi");
const LATE_OPTION = lateOption(LATE_OPTION_NAME);
/** curl's option and the others, read apart: where quotes are left open, what one takes could else change how another is read. */
const LATE_READINGS = ["--oauth2-bearer", MORE_OPTION_NAME].map((name) => ({ option: lateOption(name), item: optionItem(name) }));
const HAS_LATE_OPTION = new RegExp(LATE_OPTION_NAME, "i");
/**
 * One of the others with what of its value is not quoted: all up to a space, as for `--token`, so that a shell's
 * operators are part of it, as in `--db-password a&b`. curl's token is read only as the shell reads it.
 */
const MORE_PLAIN_VALUE = new RegExp(String.raw`(${MORE_OPTION_NAME}${OPTION_SEPARATOR})[^\s"'\\]+`, "gi");
/** How a list or an object goes on after the string that is the option: `["--oauth2-bearer" ]`. */
const AFTER_AN_ITEM = /[,:}\])]/y;
/** An option that is the whole of a field, `"args": "--oauth2-bearer=x -s"`, can have others after it. */
const AFTER_FIELD_KEY = /:\s{0,8}$/;
/** What of a value is taken where its quote does not close: up to the next quote, or inside a word up to a space. */
const UNCLOSED_VALUE = /(?:[^"'\\\r\n]|\\+(?![\\"'nrt]))+/y;
const UNCLOSED_REST = /[^\s"'\\]+/y;
/** After a quote that ends the string which the option ends in: `"x --oauth2-bearer "`. */
const PAST_A_STRING = /[\s;&,)\]}:"'\\`]|[|.](?![\w.+/~|=-])|$/y;

/** The strings of both readings can end a word, whichever is taken for the ones around it. */
const OTHER_READING: Record<keyof Around, keyof Around> = { line: "overLines", overLines: "line" };

/** The values of the late options, each read as the shell reads a word, or as the next item of a list. */
function lateOptionSpans(text: string): Span[] {
  if (!HAS_LATE_OPTION.test(text)) return [];
  const spans = [...text.matchAll(MORE_PLAIN_VALUE)].map((m): Span => [m.index + m[1].length, m.index + m[0].length]);
  for (const { option, item } of LATE_READINGS) {
    append(spans, optionItemSpans(text, { outer: [], lenient: false }, item));
    append(spans, optionItemSpans(text, { outer: [], lenient: true }, item));
    append(spans, lateWordSpans(text, option, "line"));
    append(spans, lateWordSpans(text, option, "overLines"));
  }
  return spans;
}

/**
 * The values of the options that `option` matches, each read as the shell reads a word. The strings around are read in
 * both ways: from its line's start, the quote that ends a string of the lines before reads as opening one.
 */
function lateWordSpans(text: string, option: RegExp, reading: keyof Around): Span[] {
  const spans: Span[] = [];
  const closeOf = closeFinder(text);
  const strings = readAround(text, []);
  const readersAt = (at: number): TailReaders => ({ around: strings[reading](at), overLines: strings[OTHER_READING[reading]](at), closeOf, wider: true, literal: { found: false } });
  const options = [...text.matchAll(option)].filter((m) => !endsItem(text, m));
  let read = 0;
  for (const [i, m] of options.entries()) {
    // Of the options inside a value only the last can have its own run on past that one's end. All of them read again would add up.
    if (i + 1 < options.length && options[i + 1].index < read) continue;
    const { value, around } = lateValue(text, m, readersAt);
    read = Math.max(read, value.end);
    append(spans, withinStrings(text, m.index + m[0].length, value.end, around, value.spans));
  }
  return spans;
}

/** Whether the option is the last item of a list or an object, `["--oauth2-bearer" ]`, or a space stands before the next comma. */
function endsItem(text: string, m: RegExpExecArray): boolean {
  return m[2] !== undefined && !m[3].startsWith("=") && standsFrom(AFTER_AN_ITEM, text, m.index + m[0].length);
}

/** The value of the option `m`, and the strings that it stands in. */
function lateValue(text: string, m: RegExpExecArray, readersAt: (at: number) => TailReaders): { value: Value; around: readonly string[]; held: boolean } {
  // Asked in order of place. From inside the option's own quotes, their first would read as a string around the command.
  const before = readersAt(m.index - (m[1] ?? "").length);
  const held = heldToken(text, m, before);
  const readers = held || m[2] ? before : readersAt(m.index);
  return { value: held ?? lateToken(text, m.index + m[0].length, readers), around: readers.around, held: held !== undefined };
}

/** How long a value that runs over lines can be: a quote that was never closed has no end. */
const OVER_LINES_MAX = 8_192;
/** What may stand after a closing quote, and what before a quote that opens a string and does not close one. */
const OVER_LINES_WORD_END = /$|[\s;&|<>(),}\]]/y;
const BEFORE_OPENING_QUOTE = /[ \t([{,+]/;
const AT_LINE_END = /$|\r|\n/y;

/**
 * Whether the quote at `[at, end)` can close the value that opens at `from` on an earlier line, and is not the one that
 * opens the next string after a value that was cut off: `password: "abc`, then `say "hello"`.
 */
function closesOverLines(text: string, from: number, at: number, end: number): boolean {
  const value = text.slice(from, Math.min(end, from + OVER_LINES_MAX + 1));
  if (value.length > OVER_LINES_MAX) return false;
  return !value.includes("\n") || isClosingShaped(text, at, end);
}

/** Whether what stands around the quote at `[at, end)` is what stands around a closing one. */
function isClosingShaped(text: string, at: number, end: number): boolean {
  if (text[end - 1] === "'" && isContraction(text, end - 1)) return false;
  const before = text.charAt(at - 1);
  // Glued text goes on after it: `"one\ntwo"tail`.
  if (!standsFrom(OVER_LINES_WORD_END, text, end)) return /\w/.test(before) && /[\w"'$]/.test(text.charAt(end));
  return !BEFORE_OPENING_QUOTE.test(before) || standsFrom(AT_LINE_END, text, end);
}

/** `closeOf`, without a quote on a later line that does not close what the one at `from` opens. */
function closingOverLines(text: string, closeOf: CloseFinder): CloseFinder {
  return (from, opening, around) => {
    const close = closeOf(from, opening, around);
    return close && closesOverLines(text, from, close.start, close.end) ? close : undefined;
  };
}

/**
 * The values of the late options that run over a line break inside their quotes: `--db-password="one`, and `two"` on
 * the next line. Read before the other rules, as `password="one` is an assignment, whose rule takes the opening quote,
 * and hidden after them (`hideLast`).
 */
function overLinesSpans(text: string, reading: keyof Around, option = LATE_OPTION): Span[] {
  if (!text.includes("\n")) return [];
  const spans: Span[] = [];
  const closeOnAnyLine = closeFinder(text, "lines");
  // The apostrophe of `--db-password isn't` opens nothing that a later line could close.
  const closeAfterWord: CloseFinder = (from, opening, around) =>
    isContraction(text, opening.end - 1 - opening.backslashes) ? undefined : closeOnAnyLine(from, opening, around);
  // The late options keep their reading; the others are read only where it is the value's quote that closes.
  const closeOf = option === LATE_OPTION ? closeAfterWord : closingOverLines(text, closeAfterWord);
  const strings = readAround(text, []);
  const readersAt = (at: number): TailReaders => ({ around: strings[reading](at), overLines: strings[OTHER_READING[reading]](at), closeOf, wider: true, literal: { found: false } });
  let read = 0;
  for (const m of text.matchAll(option)) {
    const from = m.index + m[0].length;
    if (from < read || endsItem(text, m)) continue;
    const { value, around, held } = lateValue(text, m, readersAt);
    read = value.end;
    if (!text.slice(from, value.end).includes("\n")) continue;
    // With its quotes, as `--token`'s goes. One in the same quotes as its option leaves them.
    append(spans, withinStrings(text, from, value.end, around, held ? value.spans : [[from, value.end]]));
  }
  return spans;
}

/**
 * The token in the same quotes as its option, `"--oauth2-bearer=x"`, with what is glued to them. Where those are a
 * field's, or do not close, it is what comes before a space.
 */
function heldToken(text: string, m: RegExpExecArray, readers: TailReaders): Value | undefined {
  const [match, quote, closing, separator] = m;
  if (!quote || closing || !separator.startsWith("=")) return undefined;
  const from = m.index + match.length;
  const quoteAt = m.index - quote.length;
  const to = AFTER_FIELD_KEY.test(text.slice(Math.max(0, quoteAt - 16), quoteAt)) ? undefined : heldEnd(text, from, quoteAt, quote, readers);
  if (to === undefined) {
    const rest = endOf(UNCLOSED_REST, text, from);
    return rest === undefined ? undefined : { spans: [[from, rest]], end: rest };
  }
  const end = to + quote.length;
  const glued = standsFrom(GLUED_WORD, text, end) ? continuedWordSpans(text, end, readers) : { spans: [], end };
  return { spans: [[from, to], ...glued.spans], end: glued.end };
}

/** Where the quote at `quoteAt` closes again after `from`. */
function heldEnd(text: string, from: number, quoteAt: number, quote: string, readers: TailReaders): number | undefined {
  const isSplice = SPLICE.test(quote);
  const to = isSplice ? splicedValueEnd(text.slice(0, from + VALUE_REACH), from, quote) : readers.closeOf(from, readQuote(text, quoteAt), readers.around)?.start;
  return to !== undefined && text.startsWith(quote, to) ? to : undefined;
}

/** The token at `at`. */
function lateToken(text: string, at: number, readers: TailReaders): Value {
  // `$'x'` is a quoted word too.
  const from = /^\$\\{0,7}["']/.test(text.slice(at, at + 9)) ? at + 1 : at;
  const token = readQuote(text, from);
  if (token.quote && !splicedRun(text, from)) return quotedToken(text, from, token, readers);
  return withUnclosedRest(text, continuedWordSpans(text, from, readers), readers);
}

/** The token that `token`, the quote at `at`, opens, whatever it holds. None where that quote ends a string around the option. */
function quotedToken(text: string, at: number, token: Quote, readers: TailReaders): Value {
  const none = { spans: [], end: at };
  if (endsWordString(text, token, readers) && standsFrom(PAST_A_STRING, text, token.end)) return none;
  const close = readers.closeOf(token.end, token, readers.around);
  const mayBePast = /[\s,:}\])]/.test(text.charAt(token.end));
  if (!close) {
    // The text is cut off before its quote closes.
    const end = mayBePast ? undefined : endOf(UNCLOSED_VALUE, text, token.end);
    return end === undefined ? none : { spans: [[token.end, end]], end };
  }
  // A quote left over from before can run to the one that opens a later string.
  if (mayBePast && !mayFollowString(text, close.end)) return none;
  const glued = standsFrom(GLUED_WORD, text, close.end) ? continuedWordSpans(text, close.end, readers) : { spans: [], end: close.end };
  return { spans: [[token.end, close.start], ...glued.spans], end: glued.end };
}

/** A word that stopped at a quote which does not close, with what follows that. */
function withUnclosedRest(text: string, { spans, end }: Value, readers: TailReaders): Value {
  const token = readQuote(text, end);
  if (!token.quote || endsWordString(text, token, readers) || AFTER_A_STRING.test(text.charAt(token.end))) return { spans, end };
  const rest = endOf(UNCLOSED_REST, text, token.end);
  return rest === undefined ? { spans, end } : { spans: [...spans, [token.end, rest]], end: rest };
}

/** What follows a quote that ends a string, where only one of the two readings of the strings around says that it does. */
const SURELY_PAST_A_STRING = /[\s,}\])]|$/y;

/** The strings around the option whose value is read, in both readings, and those of them that both find. */
interface ValueStrings {
  line: readonly string[];
  overLines: readonly string[];
  both: readonly string[];
}

/**
 * Whether `token` ends the string that the option stands in: `{"a":"x --db-password ","b":1}`. After a value that had
 * no quotes so far (`bare`), either of the two readings is enough.
 */
function endsOptionsString(text: string, token: Quote, { line, overLines }: ValueStrings, bare = false): boolean {
  if (bare && line.includes(token.key) && standsFrom(PAST_A_STRING, text, token.end)) return true;
  // From its line's start, the quote that ends a string of the lines before reads as opening one.
  return overLines.includes(token.key) && standsFrom(line.includes(token.key) ? PAST_A_STRING : SURELY_PAST_A_STRING, text, token.end);
}

/** Where the run that `splice` opens at `at` ends: past the next one, whatever stands between, unless the string around ends first. */
function splicePieceEnd(text: string, at: number, splice: string, strings: ValueStrings): number | undefined {
  const from = at + splice.length;
  const to = text.indexOf(splice, from);
  const outer = strings.both.filter((key) => key.endsWith('"'));
  return to < 0 || stringEndBefore(text, from, to, outer) < to ? undefined : to + splice.length;
}

/** Where what the quote `token` opens in a value ends, on any line. One that is `first` can be what is left of a string that is cut off. */
function quotedPieceEnd(text: string, token: Quote, { first, bare }: PiecePlace, strings: ValueStrings, closeOf: CloseFinder): number | undefined {
  if (endsOptionsString(text, token, strings, bare && !first)) return undefined;
  if (!first && isContraction(text, token.end - 1 - token.backslashes)) return undefined;
  const close = closeOf(token.end, token, strings.both);
  if (!close || (first && /[\s,:}\])]/.test(text.charAt(token.end)) && !mayFollowString(text, close.end))) return undefined;
  return close.end;
}

const AT_BACKSLASHES = /\\+/y;

/** Where one piece of a value ends, and what it tells of the next. */
interface Piece {
  end: number | undefined;
  inSplices: boolean;
  bare: boolean;
}

/** Where the piece at `at` ends that stands in splices, or, among those, is a backslash and the quote after it, itself a splice. */
function splicedPieceEnd(text: string, at: number, { first, inSplices }: PiecePlace, strings: ValueStrings): number | undefined {
  const escaped = inSplices ? endOf(AT_BACKSLASHES, text, at) : undefined;
  const escapedQuote = escaped === undefined ? undefined : endOf(AT_SPLICE, text, escaped);
  if (escapedQuote !== undefined) return escapedQuote;
  const splice = inSplices ? spliceAt(text, at) : openingSplice(text, at, first);
  return splice ? splicePieceEnd(text, at, splice, strings) : undefined;
}

/** What is known of a piece from those before it. */
interface PiecePlace {
  first: boolean;
  /** One of them stood in splices. */
  inSplices: boolean;
  /** None of them had quotes. */
  bare: boolean;
}

/** The piece of a value at `at`: a quoted run, a quote that is only a character, or what is not quoted, up to a space. */
function valuePiece(text: string, at: number, place: PiecePlace, strings: ValueStrings, closeOf: CloseFinder): Piece {
  const { first, inSplices, bare } = place;
  const spliced = splicedPieceEnd(text, at, place, strings);
  if (spliced !== undefined) return { end: spliced, inSplices: true, bare: false };
  const token = readQuote(text, at);
  if (!token.quote) return { end: endOf(UNCLOSED_REST, text, at), inSplices, bare };
  if (token.quote === "'" && token.backslashes > 0) return { end: first ? undefined : token.end, inSplices, bare };
  return { end: quotedPieceEnd(text, token, place, strings, closeOf), inSplices, bare: false };
}

/**
 * Where the value at `from` of one of the late options ends, as far as it can be read: each quoted run to where it
 * closes, whatever it holds and on any line, and what is not quoted up to a space, as for `--token`.
 */
function wholeValueEnd(text: string, from: number, strings: ValueStrings, closeOf: CloseFinder): number {
  let at = from;
  let piece = valuePiece(text, at, { first: true, inSplices: false, bare: true }, strings, closeOf);
  while (piece.end !== undefined) {
    at = piece.end;
    piece = valuePiece(text, at, { first: false, inSplices: piece.inSplices, bare: piece.bare }, strings, closeOf);
  }
  return at;
}

const MORE_OPTION = new RegExp(`${MORE_OPTION_NAME}${OPTION_SEPARATOR}`, "gi");

/** One of the options in `MORE_OPTION_NAME`: where its value starts, and the strings around it. */
interface MoreOption {
  from: number;
  around: readonly string[];
}

/** `spans`, what is found of the values of `options`, up to where each leaves the string around its option. */
function withinOptionStrings(text: string, options: readonly MoreOption[], spans: readonly Span[]): Span[] {
  const found: Span[] = [];
  let next = 0;
  for (const span of [...spans].sort((a, b) => a[0] - b[0])) {
    while (next + 1 < options.length && options[next + 1].from <= span[0]) next += 1;
    append(found, withinStrings(text, span[0], span[1], options[next].around, [span]));
  }
  return found;
}

/**
 * The values of the options in `MORE_OPTION_NAME`, read as those of `--token` are: first each word as far as its quotes
 * tell, then what `optionSpans` finds besides. That reads letters in place of the words, so that their quotes tell
 * nothing of the strings around, and in place of an option that ends its string.
 */
function moreOptionSpans(text: string): Span[] {
  const spans: Span[] = [];
  const options: MoreOption[] = [];
  const closeOf = closeFinder(text, "word");
  const { line, overLines } = readAround(text, []);
  let view = "";
  let last = 0;
  const cover = (from: number, to: number): void => {
    view += text.slice(last, from) + "x".repeat(to - from);
    last = to;
  };
  for (const m of text.matchAll(MORE_OPTION)) {
    const from = m.index + m[0].length;
    if (m.index < last) continue;
    const strings: ValueStrings = { line: [...line(from)], overLines: overLines(from), both: [] };
    strings.both = strings.line.filter((key) => strings.overLines.includes(key));
    const end = wholeValueEnd(text, from, strings, closeOf);
    if (end > from) {
      spans.push([from, end]);
      cover(from, end);
    } else if (endsOptionsString(text, readQuote(text, from), strings)) {
      cover(m.index, from);
      continue;
    }
    options.push({ from, around: strings.both });
  }
  view += text.slice(last);
  for (const lenient of [false, true]) append(spans, withinOptionStrings(view, options, optionSpans(view, { outer: [], lenient }, MORE_OPTION)));
  return spans;
}

/** A `"` or a `'` that is not escaped, as a level none of the JSON or printed strings around it: the shell's own. */
const SHELL_QUOTES: readonly string[] = [`0"`, "0'"];

/** A command substitution inside double quotes, whose own quotes close nothing outside it. One level of them. */
const SUBSTITUTION = String.raw`\$\((?:[^()"'\\]|\\[^]|"(?:[^"\\]|\\[^])*"|'[^']*')*\)`;
const DOUBLE_QUOTED = String.raw`"(?:[^"\\$]|\\[^]|\$(?!\()|${SUBSTITUTION})*"`;
/** A quoted run as the shell reads it, `$'it\'s'` among them. */
const SHELL_RUN = new RegExp(String.raw`\$'(?:[^'\\]|\\[^])*'|'[^']*'|${DOUBLE_QUOTED}`, "y");
/** What of a shell word stands outside quotes. An operator ends it here: what runs on past one is read by other rules. */
const SHELL_BARE = /(?:[^\s"'\\;&|<>()$]|\\[^\r\n]|\$(?![('"]))+/y;
/** What may follow a word, and a quoted run of it where the readings of the strings around it differ. */
const AFTER_SHELL_WORD = /$|[\s;&|<>)]/y;
/** How far a value is read by the rules below: past it, one long unclosed quote would be read for every name. */
const WORD_REACH = 4096;

/** Whether the quoted run at `[at, end)` can be one of a value's word: no apostrophe's, and closed by its own quote. */
function isWordRun(text: string, at: number, end: number, strict: boolean): boolean {
  if (text[at] === "'" && isContraction(text, at)) return false;
  if (strict && !standsFrom(AFTER_SHELL_WORD, text, end)) return false;
  return closesOverLines(text, at + 1, end - 1, end);
}

/**
 * Where the shell word at `from` ends, when it has a quoted run and each closes. With `strict`, each run has to end as
 * a word does, so that the quote which closes a string is not taken to open one: `{"a":"x --token ","b":1}`.
 */
function shellWordEnd(text: string, from: number, strict: boolean): number | undefined {
  const read = text.slice(0, from + WORD_REACH);
  let at = from;
  let quoted = false;
  for (;;) {
    const run = endOf(SHELL_RUN, read, at);
    if (run === undefined) {
      const bare = endOf(SHELL_BARE, read, at);
      if (bare === undefined) break;
      at = bare;
      continue;
    }
    if (!isWordRun(read, at, run, strict)) return undefined;
    at = run;
    quoted = true;
  }
  return quoted && standsFrom(AFTER_SHELL_WORD, text, at) ? at : undefined;
}

/** What the rules for one quoted run read otherwise than the shell: `$'it\'s'`, `"$(cat "a")"`, `"a\"b"`, a line break. */
const HARD_TO_READ = /\$\(|\\|\n/;

/** Where the line of a place starts. Asked in order of place, so that a long line is searched once. */
function lineStarts(text: string): (at: number) => number {
  let start = 0;
  let next = text.indexOf("\n");
  return (at) => {
    while (next >= 0 && next < at) {
      start = next + 1;
      next = text.indexOf("\n", start);
    }
    return start;
  };
}

/**
 * The value of an option that stands in no string, as the whole text reads, taken as the shell takes it: `$'it\'s x'`,
 * `"$(cat "a b")"`, and a `"` after a string of the lines before, which from its line's start reads as closing one.
 */
function shellValueSpans(text: string, option: RegExp): Span[] {
  const spans: Span[] = [];
  const { line, overLines } = readAround(text, []);
  // A reader of its own, as each is asked in order of place.
  const atLineStart = readAround(text, []).overLines;
  const lineStart = lineStarts(text);
  const isInString = (key: string): boolean => SHELL_QUOTES.includes(key);
  let read = 0;
  for (const m of text.matchAll(option)) {
    const from = m.index + m[0].length;
    if (from < read) continue;
    // A string of the lines before that ends on this one is read from the line's start as one that opens here.
    const isAfterLines = atLineStart(lineStart(m.index)).some(isInString);
    const misread = line(from).some(isInString) || isAfterLines;
    if (overLines(from).some(isInString)) continue;
    const end = shellWordEnd(text, from, misread);
    // Any other is left to the other rules, which keep its quotes.
    if (end === undefined || !(misread || HARD_TO_READ.test(text.slice(from, end)))) continue;
    spans.push([from, end]);
    read = end;
  }
  return spans;
}

/** The quoted value of a list's item that runs over a line break: `["--token", "one` and `two"]` on the next line. */
const ITEM_RUN = new RegExp(String.raw`(?:"[^"\\]*(?:\\[^][^"\\]*)*"|'[^'\\]*(?:\\[^][^'\\]*)*')(?=\s{0,200}(?:[,\])}]|$))`, "y");

function listItemSpans(text: string, item: OptionItem): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(item.plain)) {
    // Written inside a JSON string, its line breaks are written too, and the other rules read it.
    if (m[2] !== "") continue;
    const from = m.index + m[0].length - 1;
    // Bounded: over millions of escapes the pattern overflows the regex engine's stack.
    const end = endOf(ITEM_RUN, text.slice(0, from + OVER_LINES_MAX), from);
    if (end !== undefined && text.slice(from, end).includes("\n")) spans.push([from + 1, end - 1]);
  }
  return spans;
}

/** A value in double quotes, in a command inside them, after an escaped line continuation: `--token \\` then `\"x\"`. */
const ESCAPED_CONTINUATION = new RegExp(String.raw`(?:${SECRET_OPTION_NAME}|${LATE_OPTION_NAME})[ \t]{1,64}\\\\\r?\n[ \t]{0,64}\\(["'])`, "gi");

function escapedContinuationSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(ESCAPED_CONTINUATION)) {
    const from = m.index + m[0].length;
    const to = text.slice(from, from + WORD_REACH).indexOf(`\\${m[1]}`);
    if (to > 0) spans.push([from, from + to]);
  }
  return spans;
}

/**
 * A quoted value after a line break that a string writes, with no space: `--token\n"x"`. Not where the quote is followed
 * as the end of a string is: `"usage: --token\n" + more`.
 */
const AFTER_WRITTEN_BREAK = new RegExp(
  String.raw`(?:${SECRET_OPTION_NAME}|${LATE_OPTION_NAME})[ \t]{0,64}(?:\\+(?:r\\+)?n[ \t]{0,64}){1,8}(\\{0,16})(["'])(?![\s+,;.:&|<>)\]}\\]|$)`,
  "gi",
);

function writtenBreakSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(AFTER_WRITTEN_BREAK)) {
    const [match, backslashes, quote] = m;
    const from = m.index + match.length;
    const to = pairValueEnd(text.slice(0, from + WORD_REACH), from, { quote, backslashes: backslashes.length, around: () => [] }, true);
    if (to > from && text.startsWith(backslashes + quote, to)) spans.push([from, to]);
  }
  return spans;
}

/** curl's token in splices, up to the splice that ends its word: it may hold an operator, a line break or an apostrophe. */
const SPLICED_BEARER = new RegExp(String.raw`(?<![\w-])--oauth2-bearer${OPTION_SEPARATOR}(${SPLICE.source})`, "gi");
const SPLICE_AT_WORD_END = /(?=[\s"']|$)/y;
/** An operator after it can be the next command's, or stand in the value: `'a'\\''|b'`. */
const SPLICE_BEFORE_OPERATOR = /[;|&<>)]/y;

/**
 * Whether the splice before `at` ends the value: at a word's end, or before an operator when those left on its line
 * come in pairs, as the next command's quotes do.
 */
function endsSplicedValue(text: string, at: number, splice: string): boolean {
  if (standsFrom(SPLICE_AT_WORD_END, text, at)) return true;
  if (!standsFrom(SPLICE_BEFORE_OPERATOR, text, at)) return false;
  const rest = text.slice(at, at + VALUE_REACH).split("\n")[0];
  return (rest.split(splice).length - 1) % 2 === 0;
}

function splicedBearerSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(SPLICED_BEARER)) {
    const splice = m[m.length - 1];
    const from = m.index + m[0].length;
    const read = text.slice(from, from + VALUE_REACH);
    for (let at = read.indexOf(splice); at >= 0; at = read.indexOf(splice, at + 1)) {
      if (!endsSplicedValue(text, from + at + splice.length, splice)) continue;
      spans.push([from, from + at]);
      break;
    }
  }
  return spans;
}

/** A name whose value can be quoted over lines, and whether its match is of a secret. */
interface NamedValue {
  name: RegExp;
  isSecret: (m: RegExpExecArray) => boolean;
}

const isSecretLine = (m: RegExpExecArray): boolean => !/^authorization\b/i.test(m[2]) && SECRET_KEY_RE.test(m[2]) && !isCodePrefix(m[1]);

const NAMED_VALUES: readonly NamedValue[] = [
  { name: ASSIGNMENT, isSecret: (m) => ENV_SECRET_NAME.test(m[1]) },
  { name: LINE_PAIR, isSecret: isSecretLine },
  ...GREP_PAIRS.map((name) => ({ name, isSecret: isSecretLine })),
  { name: MARKED_LINE_PAIR, isSecret: (m) => isSecretLineName(m[2]) },
];

/** What stops the text glued to such a value's closing quote: what follows it stays. */
const ENDS_NAMED_VALUE = /$|[\s;&|<>(),}\]]/y;

/** Where the text glued to a value's closing quote, from `end`, stops. */
function gluedEnd(text: string, end: number, strings: ValueStrings, closeOf: CloseFinder): number {
  let at = end;
  while (!standsFrom(ENDS_NAMED_VALUE, text, at)) {
    const next = valuePiece(text, at, { first: false, inSplices: false, bare: false }, strings, closeOf).end;
    if (next === undefined || next <= at) break;
    at = next;
  }
  return at;
}

/**
 * Where the value at `from` ends, when it opens with a quote and runs over a line break inside it. `open` are the
 * strings around it, in either reading: each misses some that the other finds.
 */
function quotedOverLinesEnd(text: string, from: number, open: readonly string[], closeOf: CloseFinder): number | undefined {
  const token = readQuote(text, text[from] === "$" ? from + 1 : from);
  if (!token.quote) return undefined;
  const endsOpen = (quote: Quote): boolean => open.includes(quote.key) && standsFrom(PAST_A_STRING, text, quote.end);
  // Nor is a quote whose very next one ends such a string: `grep "PASSWORD='" .env`.
  if (endsOpen(token) || endsOpen(readQuote(text, token.end))) return undefined;
  const end = closeOf(token.end, token, open)?.end;
  if (end === undefined || !text.slice(from, end).includes("\n")) return undefined;
  return gluedEnd(text, end, { line: open, overLines: open, both: open }, closeOf);
}

/**
 * The values of assignments and `name:` lines that open with a quote and run over a line break inside it, which the
 * rules that find those names read only to the break. One that would leave a string around the name is not taken:
 * `const a = "x PASSWORD=";` and the next line's quote are no pair.
 */
function namedValueSpans(text: string): Span[] {
  if (!text.includes("\n")) return [];
  const spans: Span[] = [];
  const closeOf = closingOverLines(text, closeFinder(text, "word"));
  for (const { name, isSecret } of NAMED_VALUES) {
    const { line, overLines } = readAround(text, []);
    let read = 0;
    for (const m of text.matchAll(name)) {
      const from = m.index + m[0].length;
      if (from < read || !isSecret(m)) continue;
      const end = quotedOverLinesEnd(text, from, [...new Set([...line(from), ...overLines(from)])], closeOf);
      if (end === undefined) continue;
      spans.push([from, end]);
      read = end;
    }
  }
  return spans;
}

const ANY_SECRET_OPTION_NAME = `(?:${SECRET_OPTION_NAME}|${LATE_OPTION_NAME})`;
const HAS_SECRET_OPTION = new RegExp(ANY_SECRET_OPTION_NAME, "i");
/**
 * `tool "--token" "x"`: `--token` or the like with its name quoted, after a word of a command, and a quoted value. A list
 * or a sentence that only names the option has neither.
 */
const QUOTED_SECRET_OPTION = new RegExp(
  String.raw`(?<![\w-])(?<=[\w./=-][ \t]{1,16}(${SPLICE.source}|\\{0,16}["']))${SECRET_OPTION_NAME}(\1)(${OPTION_SEPARATOR})(?=\$?\\{0,16}["'])`,
  "gi",
);
/** `--token` and the like, read as the late options are. */
const SECRET_LATE_OPTION = lateOption(SECRET_OPTION_NAME);
const ANY_LATE_OPTION = lateOption(ANY_SECRET_OPTION_NAME);
const ANY_OPTION_ITEM = [SECRET_OPTION_ITEM, ...LATE_READINGS.map(({ item }) => item)];

/**
 * What an escaped quote wrapper around a value hides: in a line read without its outer strings, the shell's reading
 * takes the escaped quotes of a JSON or printed string for its own and takes them into the span, `\"x\"` or `\\"x\\"`.
 * Hiding only what stands between them keeps the wrapper, which belongs to the string around the value.
 */
function withinEscapedQuotes(text: string, [from, to]: Span): Span {
  const value = text.slice(from, to);
  const lead = /^\\+(["'])/.exec(value);
  const trail = /\\+(["'])$/.exec(value);
  if (!lead || !trail || lead[1] !== trail[1]) return [from, to];
  const start = from + lead[0].length;
  const end = to - trail[0].length;
  return end > start ? [start, end] : [from, to];
}

/**
 * What the options' values hold that the rules reading them do not take. `writtenLine` is true for a written line
 * read on its own, with no outer strings: its shell spans keep only the value inside an escaped quote wrapper.
 */
function optionValueSpans(text: string, writtenLine: boolean): Span[] {
  if (!HAS_SECRET_OPTION.test(text)) return [];
  const spans = moreOptionSpans(text);
  for (const reading of ["line", "overLines"] as const) {
    append(spans, overLinesSpans(text, reading));
    append(spans, overLinesSpans(text, reading, SECRET_LATE_OPTION));
    append(spans, lateWordSpans(text, QUOTED_SECRET_OPTION, reading));
  }
  const shell = shellValueSpans(text, ANY_LATE_OPTION);
  append(spans, writtenLine ? shell.map((span): Span => withinEscapedQuotes(text, span)) : shell);
  for (const item of ANY_OPTION_ITEM) append(spans, listItemSpans(text, item));
  append(spans, escapedContinuationSpans(text));
  append(spans, writtenBreakSpans(text));
  append(spans, splicedBearerSpans(text));
  return spans;
}

/**
 * What is read of values before the other rules, sorted: of the options, and of what runs over a line break. Read from
 * the text as given, since a rule that takes a value's first line takes its opening quote. `hideLast` hides it.
 * `writtenLine` trims escaped quote wrappers from the shell's spans, for a written line read on its own.
 */
function lateSpans(text: string, writtenLine = false): Span[] {
  const spans = optionValueSpans(text, writtenLine);
  append(spans, namedValueSpans(text));
  return spans.sort((a, b) => a[0] - b[0]);
}

/** What every `-u` rule finds where the option is curl's `-U` or `--proxy-user`. */
function proxyUserSpans(text: string): Span[] {
  const isCurls = curlCommands(text);
  const read = asUserOptions(text, isCurls);
  if (!read) return [];
  const { view, options, back } = read;
  const isThere: CurlCommands = (at) => isCurls(back(at));
  const spans = bundledUserSpans(view, options, [], isThere);
  append(spans, curlUserSpans(view, [], isThere));
  append(spans, curlListSpans(view));
  append(spans, curlListFirstSpans(view));
  append(spans, commandLineSpans(view));
  append(spans, escapedQuoteSpans(view, isThere));
  append(spans, quotedOptionSpans(view, isThere));
  return spans.map(([a, b]): Span => [back(a), back(b)]);
}

/** A space between the parts of a header: as it is, escaped for the shell, or a break or a tab as a string writes it. */
const HEADER_GAP = String.raw`(?:\\{0,16}\s|\\{3,16}(?:r\\{1,16})?n|\\{1,16}t)`;
/** A header's colon, also escaped for the shell: `x-api-key\:k`. */
const HEADER_COLON = String.raw`\\{0,16}:`;
/** The gateway's own headers whose whole value is a credential, under any codename. */
const OWN_HEADER = "x-[a-z0-9]{1,32}-(?:hook-secret|bootstrap-grant|session-capability)";
/** Those, and an API key's. */
const KEY_HEADER = `(?:x-api-key|${OWN_HEADER})`;
/** A text that may name a header that carries a credential. */
const NAMES_CREDENTIAL_HEADER = /x-api-key|-hook-secret|-bootstrap-grant|-session-capability|authorization/i;
/** A header that carries a credential, up to the credential. */
const CREDENTIAL_HEADER = new RegExp(
  String.raw`(?:${KEY_HEADER}${HEADER_GAP}{0,8}${HEADER_COLON}${HEADER_GAP}{0,8}|Authorization${HEADER_GAP}{0,8}${HEADER_COLON}${HEADER_GAP}{0,8}(?:Bearer|Basic)${HEADER_GAP}{1,8})`,
  "gi",
);
/** A line break or a tab as a string writes it, whose letter is no part of the word after it. */
const ENDS_IN_WRITTEN_BREAK = /\\[nrt]$/;
/** Curl's `-H`, also behind other flags. */
const GLUED_HEADER_FLAG = String.raw`-${FLAGS_BEFORE_USER}{0,24}H`;
/** Such a flag with the header glued to it. */
const ENDS_IN_GLUED_FLAG = new RegExp(String.raw`(?:(?<![\w-])|(?<=\\[nrt]))${GLUED_HEADER_FLAG}$`);
/** The flag that gives curl a header, and what stands between the two. */
const GIVES_HEADER = String.raw`\s(?:${GLUED_HEADER_FLAG}|--header)(?:${COMMAND_GAP}|=)?`;
/** A quoted header's name, up to its value. */
const CREDENTIAL_NAME = String.raw`(?:${KEY_HEADER}[ \t]*:|Authorization[ \t]*:[ \t]*(?:Bearer|Basic)(?=[ \t]))[ \t]*`;
/** `QUOTED_CREDENTIAL` with every such flag and header. */
const QUOTED_FLAGGED_CREDENTIAL = new RegExp(String.raw`${GIVES_HEADER}(\\{0,7}["'])${CREDENTIAL_NAME}`, "gi");
/** And where the quote opens before the flag, as an item of a list has it: `"-Hx-api-key: k"`. */
const QUOTED_GLUED_CREDENTIAL = new RegExp(String.raw`(\\{0,7}["'])${GLUED_HEADER_FLAG}${CREDENTIAL_NAME}`, "gi");
/** A space between two items of a list, also as a string writes it. */
const ITEM_GAP = String.raw`(?:\s|\\{1,7}[nrt]){0,16}`;
/** And where the header is an item of its own, after the flag's: `["-H", "x-api-key: k"]`, `["--header=x-api-key: k"]`. */
const LISTED_CREDENTIAL = new RegExp(
  String.raw`(\\{0,7}["'])(?:--header=|(?<=(?:${GLUED_HEADER_FLAG}|--header)\\{0,7}["']${ITEM_GAP},${ITEM_GAP}\\{0,7}["']))${CREDENTIAL_NAME}`,
  "gi",
);
/** A quote that opens after the header's colon, with the scheme in it: `-H Authorization:' Bearer k'`. */
const QUOTED_SCHEME = new RegExp(String.raw`${GIVES_HEADER}Authorization:(\\{0,7}["'])[ \t]*(?:Bearer|Basic)[ \t]+`, "gi");
/** A header whose name alone is quoted, up to its value: `-H "x-api-key":\ k`. */
const QUOTED_NAME = new RegExp(
  String.raw`${GIVES_HEADER}(\\{0,7}["'])(?:${KEY_HEADER}\1${HEADER_COLON}${HEADER_GAP}{0,8}|Authorization\1${HEADER_COLON}${HEADER_GAP}{0,8}(?:Bearer|Basic)${HEADER_GAP}{1,8})`,
  "gi",
);
/** One of the gateway's own headers, up to a value on its line: the rules for a header's plain value do not name it. */
const OWN_PLAIN = new RegExp(String.raw`${OWN_HEADER}[ \t]*:[ \t]*${CONTINUATIONS}(?=\S)`, "gi");
/** One of them continued: a rule for a line's value takes the backslash before the one for a header reads it. */
const OWN_CONTINUED = new RegExp(String.raw`${OWN_HEADER}[ \t]*:[ \t]*(?:${CONTINUATION}${INDENT})+${VALUE_START}`, "gi");
/** What may also be glued to a quoted header here, as the `-k` of `"x-api-key:"-k`. */
const WIDE_GLUED_TO_QUOTE = /[\w$"'-]/y;

/** How many `$(...)` before a credential are read past, and how long each can be. */
const SUBSTITUTIONS = 4;
const SUBSTITUTION_REACH = 256;
/** What starts a literal part of a word, after a substitution. */
const LITERAL_PART = /[\w.~+/=-]/y;

/** Where the `$(...)` that opens at `at` ends. None where it does not close within reach. */
function substitutionEnd(text: string, at: number): number | undefined {
  let depth = 1;
  let i = at + 2;
  for (const end = Math.min(i + SUBSTITUTION_REACH, text.length); i < end && depth > 0; i += 1) {
    if (text[i] === "(") depth += 1;
    else if (text[i] === ")") depth -= 1;
  }
  return depth > 0 ? undefined : i;
}

/**
 * Where the literal part of a credential starts: at `from`, or past the `$(...)` that it is written after. None where
 * a command's output is all there is, which is not written here.
 */
function literalStart(text: string, from: number): number | undefined {
  let at = from;
  for (let read = 0; read < SUBSTITUTIONS && text.startsWith("$(", at); read += 1) {
    const end = substitutionEnd(text, at);
    if (end === undefined) return undefined;
    at = end;
  }
  return at === from || standsFrom(LITERAL_PART, text, at) ? at : undefined;
}

/** A value in quotes, which the rules for a header's plain value stop at. */
const QUOTED_VALUE = /\\{0,7}["'][\w$]/y;

/** Whether the header that `m` matches, with no quote of its own, is one that the other rules leave. */
function isUnreadHeader(text: string, m: RegExpExecArray): boolean {
  if (ENDS_IN_GLUED_FLAG.test(text.slice(Math.max(0, m.index - 32), m.index))) return true;
  // A written break's letter stands before the name, so no `\b` is there for the other rules.
  if (ENDS_IN_WRITTEN_BREAK.test(text.slice(Math.max(0, m.index - 2), m.index))) return true;
  if (/\w/.test(text.charAt(m.index - 1))) return false;
  // A header with plain spaces and no quoted value is theirs.
  return m[0].includes("\\") || standsFrom(QUOTED_VALUE, text, m.index + m[0].length);
}

/** The credential after each header that `pattern` reads up to it, read as the shell reads a word. */
function bareCredentialSpans(text: string, pattern: RegExp, isRead: (m: RegExpExecArray) => boolean): Span[] {
  const spans: Span[] = [];
  const closeOf = closeFinder(text);
  const { line, overLines } = readAround(text, []);
  let read = 0;
  for (const m of text.matchAll(pattern)) {
    const after = m.index + m[0].length;
    if (after < read || !isRead(m)) continue;
    const from = literalStart(text, after);
    if (from === undefined) continue;
    const around = line(m.index);
    const value = lateToken(text, from, { around, overLines: overLines(m.index), closeOf, wider: true, literal: { found: false } });
    const found = withinStrings(text, from, value.end, around, value.spans);
    append(spans, found);
    // No further than what was hidden: a header past the end of this one's string is still to be read.
    read = found.reduce((end, span) => Math.max(end, span[1]), from);
  }
  return spans;
}

/**
 * The credential of a header that the other rules do not see: one of the gateway's own, one whose spaces or colon
 * are escaped, as `Authorization:\ Bearer\ x`, one glued to its flag, as `-HAuthorization: Bearer x`, one after a
 * written line break, or one quoted where those rules do not look for the quote.
 */
function credentialHeaderSpans(text: string): Span[] {
  if (!NAMES_CREDENTIAL_HEADER.test(text)) return [];
  const spans: Span[] = [];
  for (const pattern of [QUOTED_FLAGGED_CREDENTIAL, QUOTED_GLUED_CREDENTIAL, LISTED_CREDENTIAL, QUOTED_SCHEME]) {
    append(spans, quotedCredentialSpans(text, [], pattern, WIDE_GLUED_TO_QUOTE));
  }
  append(spans, bareCredentialSpans(text, CREDENTIAL_HEADER, (m) => isUnreadHeader(text, m)));
  append(spans, bareCredentialSpans(text, QUOTED_NAME, () => true));
  append(spans, bareCredentialSpans(text, OWN_PLAIN, () => true));
  return spans;
}

/** What the rule for a key, or a token, takes as its value: it reads over a written break, as that is no space. */
const HEADER_RUN = /x-api-key\s*:\s*[^\s'"]+|Authorization\s*:\s*(?:Bearer|Basic)\s+[^\s,;]+/gi;
/** A quoted header that holds only its name, with a value glued after it that starts with a dash. */
const DASH_AFTER_NAME = new RegExp(String.raw`${GIVES_HEADER}(\\{0,7}["'])${KEY_HEADER}[ \t]*:[ \t]*\1(?=-)`, "gi");
/** One of the gateway's own headers, from its name. */
const NAMES_OWN_HEADER = new RegExp(`^${OWN_HEADER}`, "i");
/** An option, or the command, that a rule of the last pass goes by. */
const LAST_PASS_WORD = /--(?:oauth2-bearer|proxy-user|user)|-[#\w]{0,24}u(?![\w-])|curl/i;

/**
 * The credentials that are found before any rule replaces a part of the text: of a header after a written break whose
 * name the value before it takes, as `Bearer a\nx-api-key: k` has it, and of `DASH_AFTER_NAME`, whose quote the rule
 * for a key takes. One of the gateway's own is found with anything before its name, as the `+` of a diff: no other rule
 * reads its value once the name is gone. The rest is `credentialHeaderSpans`, read last. None that holds a header's name, or a word, which is
 * read then: hidden first, it would not be there.
 */
function earlyHeaderSpans(text: string): Span[] {
  if (!NAMES_CREDENTIAL_HEADER.test(text)) return [];
  const runs = [...text.matchAll(HEADER_RUN)];
  let next = 0;
  // Asked in the order of the headers, so the runs are passed once.
  const isTaken = (m: RegExpExecArray): boolean => {
    while (next < runs.length && runs[next].index + runs[next][0].length <= m.index) next += 1;
    if (next >= runs.length || runs[next].index >= m.index) return false;
    return ENDS_IN_WRITTEN_BREAK.test(text.slice(m.index - 2, m.index)) || NAMES_OWN_HEADER.test(m[0]);
  };
  const spans = bareCredentialSpans(text, CREDENTIAL_HEADER, isTaken);
  append(spans, bareCredentialSpans(text, DASH_AFTER_NAME, () => true));
  return spans.filter(([from, to]) => {
    const found = text.slice(from, to);
    return !LAST_PASS_WORD.test(found) && !NAMES_CREDENTIAL_HEADER.test(found);
  });
}

/** A space within a cookie header: as it is, escaped, a tab as a string writes it, or a continuation. */
const COOKIE_GAP = String.raw`(?:\\{0,16}[ \t]|\\{1,16}t|${CONTINUATION})`;
/**
 * A request's cookie header, or with `set-` a response's, up to its first pair. A word of its own, so that
 * `parseCookie:` is none; the letter of a written break before it is no part of it, nor is curl's `-H` glued to it.
 */
const COOKIE_NAMED = String.raw`(?:(?<![a-z])|(?<=\\[nrt])|(?<=(?:(?<![\w-])|(?<=\\[nrt]))${GLUED_HEADER_FLAG}))(set-)?cookie${COOKIE_GAP}{0,8}\\{0,16}:`;
const COOKIE_HEADER = new RegExp(COOKIE_NAMED, "gi");
/** A cookie's name, its `=`, and a quote that opens its value. Servers take more in a name than the standard does. */
const COOKIE_NAME = new RegExp(String.raw`${COOKIE_GAP}{0,8}[^\s;=,"'\\(){}<>]{1,256}=(\\{0,7}["'])?`, "y");
/** Characters of a cookie's value, and a `'` or a comma that the value goes on after. */
const COOKIE_VALUE = /[^\s;,"'\\]+|[,'](?=[^\s;,"'\\)\]}])/y;
/** What a quoted value holds, spaces too. */
const COOKIE_QUOTED = { '"': /[^"\\\r\n]*/y, "'": /[^'\\\r\n]*/y };
/** One of a terminal's colour codes, as it is or as a string writes it. */
const COLOUR_CODE = String.raw`(?:\x1b|(?<!\\)\\+(?:u001b|x1b|033|e))\[[0-9;]{0,32}m`;
/** A terminal's code that erases the rest of a line. */
const ERASE_CODE = String.raw`(?:\x1b|(?<!\\)\\+(?:u001b|x1b|033|e))\[[0-2]?K`;
const LEADING_CODES = new RegExp(`(?:${COLOUR_CODE})*`, "iy");
/** A step through a value that holds `plain`: also over the codes that `more` of it stands after. */
const colouredStep = (plain: string, more: string): RegExp => new RegExp(String.raw`(?:${COLOUR_CODE})+(?=${more})|${plain}|\x1b`, "iy");
/** Each kind of value, as it is read over colour codes. */
const COLOURED_VALUE = {
  unquoted: colouredStep(
    String.raw`[^\s;,"'\\\x1b]+|[,'](?=(?:${COLOUR_CODE})*[^\s;,"'\\)\]}])`,
    String.raw`[^\s;,"'\\]|[,'](?=(?:${COLOUR_CODE})*[^\s;,"'\\)\]}])`,
  ),
  '"': colouredStep(String.raw`[^"\\\r\n\x1b]+`, String.raw`[^"\\\r\n]`),
  "'": colouredStep(String.raw`[^'\\\r\n\x1b]+`, String.raw`[^'\\\r\n]`),
  /** A word of a shell's command line. */
  bare: colouredStep(String.raw`[^\s;|&"'\\<>()\x60\x1b]+`, String.raw`[^\s;|&"'\\<>()\x60]`),
};
type ValueKind = keyof typeof COLOURED_VALUE;
/** How far each kind of value has been read over colour codes: a value that starts before that ends there too. */
type Reached = Partial<Record<ValueKind, number>>;
const COOKIE_QUOTE = /\\{0,7}["']/y;
/** Where the next cookie of a header can start, or what ends the search for it: the line, or the next header. */
const nextCookie = (separator: string): RegExp =>
  new RegExp(String.raw`((?:(?<!\\)${CONTINUATION}[ \t]{0,64}){0,4}${separator})|\r|\n|(?<!\\)\\+[nr]|${COOKIE_NAMED}`, "gi");
/** A request's cookies are parted by `;`. */
const NEXT_COOKIE = nextCookie(";");
/** A response's `;` parts its attributes: several of them joined into one line are parted by `,`. */
const NEXT_SET_COOKIE = nextCookie(",");

/** Where the value of the cookie at `at` stands, and where the text goes on. None where no `name=` starts there. */
function cookieAt(text: string, at: number): { value: Span; end: number; kind: ValueKind } | undefined {
  COOKIE_NAME.lastIndex = at;
  const name = COOKIE_NAME.exec(text);
  if (!name) return undefined;
  const from = COOKIE_NAME.lastIndex;
  const quote = name[1]?.slice(-1) as keyof typeof COOKIE_QUOTED | undefined;
  let to = from;
  if (quote) to = endOf(COOKIE_QUOTED[quote], text, from) ?? from;
  else for (let next = endOf(COOKIE_VALUE, text, to); next !== undefined; next = endOf(COOKIE_VALUE, text, to)) to = next;
  return { value: [from, to], end: quote ? (endOf(COOKIE_QUOTE, text, to) ?? to) : to, kind: quote ?? "unquoted" };
}

/**
 * The whole of the value that starts at `from`, where colour codes part it and it goes on past `to`. Codes before its
 * first character are left as they are.
 */
function pastColourCodes(text: string, [from, to]: Span, kind: ValueKind, reached: Reached): Span[] {
  if (from < (reached[kind] ?? 0)) return [];
  const start = endOf(LEADING_CODES, text, from) ?? from;
  let end = start;
  for (let next = endOf(COLOURED_VALUE[kind], text, end); next !== undefined; next = endOf(COLOURED_VALUE[kind], text, end)) end = next;
  reached[kind] = end;
  return end > Math.max(start, to) ? [[start, end]] : [];
}

/** Past the next `separator` of the header's line, where `pattern` finds one. */
function pastSeparator(text: string, at: number, pattern: RegExp): number | undefined {
  pattern.lastIndex = at;
  const found = pattern.exec(text);
  return found?.[1] ? pattern.lastIndex : undefined;
}

/**
 * The values of one header's cookies, from `at`, the next of them found by `next`, and where the last of them ends as
 * far as a colour code.
 */
function headerCookieSpans(
  text: string,
  at: number,
  next: RegExp,
  reached: Reached = {},
  endsAt: (value: Span) => number = ([, to]) => to,
): { spans: Span[]; read?: number } {
  const spans: Span[] = [];
  let read: number | undefined;
  for (let from: number | undefined = at; from !== undefined; ) {
    const cookie = cookieAt(text, from);
    if (cookie) {
      const value: Span = [cookie.value[0], endsAt(cookie.value)];
      spans.push(value);
      for (const whole of pastColourCodes(text, cookie.value, cookie.kind, reached)) spans.push([whole[0], endsAt(whole)]);
      read = value[1];
      // The header ends with its string: what follows is read for itself.
      if (value[1] < cookie.value[1]) break;
    }
    from = pastSeparator(text, cookie?.end ?? from, next);
  }
  return { spans, read };
}

/** The quote that ends a string of JSON: what closes its object or list follows it, or the next key or item. */
const ENDS_JSON_STRING = /"\s{0,64}(?:$|[}\]]|,\s{0,64}(?:["{[\d-]|true|false|null))/y;

/**
 * Where a value ends in `text`: where it does as read, but no further than the string of JSON that its name is in. A
 * `'` that is not closed there would take the quote that ends the string, and what follows; so would that quote itself,
 * right after a `=` with no value. Only a value that holds or follows a `"` has the strings read.
 */
function endsWithinItsString(text: string): (value: Span) => number {
  let strings: Span[] | undefined;
  return ([from, to]) => {
    if (!text.slice(from - 1, to).includes('"')) return to;
    strings ??= jsonStrings(text);
    let low = 0;
    let high = strings.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (strings[middle][0] <= from) low = middle + 1;
      else high = middle;
    }
    const end = strings[low - 1]?.[1] ?? 0;
    return end >= from - 1 && end < to && standsFrom(ENDS_JSON_STRING, text, end) ? end : to;
  };
}

/**
 * The values of the cookies in cookie headers. A pair that is none (`flag`) does not end the header. Of a
 * `Set-Cookie`, the first pair of each cookie: the rest are its attributes.
 */
function cookieSpans(text: string): Span[] {
  const spans: Span[] = [];
  const reached: Reached = {};
  const withinString = endsWithinItsString(text);
  let read = 0;
  for (const m of text.matchAll(COOKIE_HEADER)) {
    // A name inside a value already read.
    if (m.index < read) continue;
    const found = headerCookieSpans(text, m.index + m[0].length, m[1] ? NEXT_SET_COOKIE : NEXT_COOKIE, reached, withinString);
    append(spans, found.spans.filter(([from, to]) => to > from));
    read = found.read ?? read;
  }
  return spans;
}

/** Spaces between the parts of a logged object, also line breaks and tabs as a string writes them. */
const FIELD_GAP = String.raw`(?:\s|\\{1,16}[nrt]){0,64}`;
/** A quote that opens a string: as it is, escaped, or spliced into a `'...'` one. */
const OPENING_QUOTE = String.raw`(?:${SPLICE.source}|\\{0,7}["'])`;
/** A `cookie` or `set-cookie` field of a logged object, up to the string, or the first one of a list, that it holds. */
const COOKIE_FIELD = new RegExp(
  String.raw`(?:(?<![a-z])|(?<=\\[nrt]))(set-)?cookie(?:\\{0,7}["'])?${FIELD_GAP}:${FIELD_GAP}(\[${FIELD_GAP})?(${OPENING_QUOTE})`,
  "gi",
);
const NEXT_STRING = new RegExp(String.raw`${FIELD_GAP},${FIELD_GAP}(${OPENING_QUOTE})`, "y");
/**
 * How much of a string of cookies is passed over once it has been read: a `cookie` field or a `-b` in it, further on
 * than this, is read by itself too, as the string may have no closing quote, and its cookies need not reach that far.
 */
const COOKIE_STRING_REACH = 8192;

/**
 * Where the string that `quote` opens right before `from` ends, at the latest where its line does, and where the text
 * goes on after it. Read however far that is: a string of the same kind cannot open before this one has closed, so
 * no part is read more often than there are kinds of quote.
 */
function cookieStringEnd(text: string, from: number, quote: string): { to: number; end: number } {
  const mark = quote.at(-1);
  const level = quote.length - 1;
  // A splice, unlike an escaped quote, starts with a quote. Its like closes it.
  const isSplice = level > 0 && quote.startsWith("'");
  let slashes = 0;
  let i = from;
  for (; i < text.length && text[i] !== "\n" && text[i] !== "\r"; i += 1) {
    if (isSplice ? text.startsWith(quote, i) : text[i] === mark && closesAt(slashes, level)) {
      return isSplice ? { to: i, end: i + quote.length } : { to: i - Math.min(slashes, level), end: i + 1 };
    }
    slashes = text[i] === "\\" ? slashes + 1 : 0;
  }
  return { to: i, end: i };
}

/** Whether a quote with `slashes` backslashes before it ends a string opened with `level`: its own, or one around. */
function closesAt(slashes: number, level: number): boolean {
  return slashes < level || slashes % (2 * level + 2) === level;
}

/** Where the values of the cookies in `value`, a string of them, stand. */
function cookiesIn(value: string, next: RegExp): Span[] {
  return headerCookieSpans(value, 0, next).spans.filter(([from, to]) => to > from);
}

/**
 * The cookies of the string that `quote` opens right before `from`, where the text goes on, and up to where later
 * matches are passed over.
 */
function cookieStringSpans(text: string, from: number, quote: string, next: RegExp): { spans: Span[]; end: number; read: number } {
  const { to, end } = cookieStringEnd(text, from, quote);
  const spans = cookiesIn(text.slice(from, to), next).map(([a, b]): Span => [a + from, b + from]);
  return { spans, end, read: Math.min(end, from + COOKIE_STRING_REACH) };
}

/** The cookies that the `cookie` and `set-cookie` fields of logged requests and responses hold. */
function cookieFieldSpans(text: string): Span[] {
  const spans: Span[] = [];
  let read = 0;
  for (const m of text.matchAll(COOKIE_FIELD)) {
    if (m.index < read) continue;
    let from = m.index + m[0].length;
    let quote: string | undefined = m[3];
    // The list goes on past a long string, but what is passed over ends in the first of those.
    let cut = false;
    while (quote !== undefined) {
      const found = cookieStringSpans(text, from, quote, m[1] ? NEXT_SET_COOKIE : NEXT_COOKIE);
      append(spans, found.spans);
      if (!cut) read = found.read;
      cut ||= found.read < found.end;
      NEXT_STRING.lastIndex = found.end;
      quote = m[2] ? NEXT_STRING.exec(text)?.[1] : undefined;
      from = NEXT_STRING.lastIndex;
    }
  }
  return spans;
}

/** Curl's `-b` or `--cookie` up to its value, also behind other flags and glued to it: `-sbname=x`. */
const CURL_COOKIE = new RegExp(String.raw`(?<=\s|\\[nrt])(?:-${FLAGS_BEFORE_USER}{0,24}b|--cookie(?![\w-]))(?:${USER_GAP}|=)?`, "g");
const AT_COOKIE_STRING = new RegExp(String.raw`\$?(${OPENING_QUOTE})`, "y");
/** The name of a cookie written as a word of its own, its `=`, and a quote that opens its value. */
const BARE_NAME = String.raw`[^\s;=,"'\\(){}<>|&-][^\s;=,"'\\(){}<>|&]{0,255}=(?:\\{0,7}["'])?`;
const AT_BARE_NAME = new RegExp(BARE_NAME, "y");
/** Such a cookie with all of its value, up to where the shell ends the word. */
const BARE_COOKIE = new RegExp(String.raw`(${BARE_NAME})([^\s;|&"'\\<>()\x60]+)`, "y");

/** A `;` that a backslash keeps in the shell's word, and any space it keeps the same way: another cookie follows. */
const ESCAPED_SEPARATOR = /(?:\\{0,7}["'])?\\{1,16};(?:\\{1,16}[ \t])*/y;
/** What a word holds of a part that is no cookie. */
const BARE_PART = /[^\s;|&"'\\<>()\x60]*/y;

/**
 * The cookies of the word at `at`. It stops at a part that starts with a dash, which may be read as an option by
 * itself: so no part is read twice.
 */
function bareCookieSpans(text: string, at: number): Span[] {
  const spans: Span[] = [];
  const reached: Reached = {};
  for (let from: number | undefined = at; from !== undefined; ) {
    BARE_COOKIE.lastIndex = from;
    const bare = BARE_COOKIE.exec(text);
    if (bare) spans.push([from + bare[1].length, from + bare[0].length]);
    let end = bare ? from + bare[0].length : (endOf(BARE_PART, text, from) ?? from);
    // A code can also stand before the first character of the value, where no word is read.
    const value = endOf(AT_BARE_NAME, text, from);
    for (const whole of value === undefined ? [] : pastColourCodes(text, [value, bare ? end : value], "bare", reached)) {
      spans.push(whole);
      end = whole[1];
    }
    const next: number | undefined = endOf(ESCAPED_SEPARATOR, text, end);
    from = next !== undefined && text[next] !== "-" ? next : undefined;
  }
  return spans;
}

/** The cookies that curl is given. A value with no `=` names a file of them. */
function curlCookieSpans(text: string): Span[] {
  if (!/curl/i.test(text)) return [];
  const isCurls = curlCommands(text);
  const spans: Span[] = [];
  let read = 0;
  for (const m of text.matchAll(CURL_COOKIE)) {
    if (m.index < read || !isCurls(m.index)) continue;
    const at = m.index + m[0].length;
    AT_COOKIE_STRING.lastIndex = at;
    const quote = AT_COOKIE_STRING.exec(text)?.[1];
    if (quote !== undefined) {
      const found = cookieStringSpans(text, AT_COOKIE_STRING.lastIndex, quote, NEXT_COOKIE);
      append(spans, found.spans);
      read = found.read;
      continue;
    }
    append(spans, bareCookieSpans(text, at));
  }
  return spans;
}

/** Curl's `-b` as an item of a list, up to the text of the item after it, whose quote is captured. */
const COOKIE_ITEM = new RegExp(
  String.raw`(?<!\\)(\\*)(["'\x60])${COOKIE_OPTION}\1\2${BETWEEN_ITEMS}[bBrRuUfF]{0,2}(\\*["'\x60])`,
  "g",
);
/** The same with the cookies in the item itself, up to them. Its quote is captured. */
const GLUED_COOKIE_ITEM = new RegExp(String.raw`(?<!\\)(\\*["'\x60])(?:-${FLAGS_BEFORE_USER}{0,24}b=?|--cookie=)(?![\\"'\x60])`, "g");

/** The cookies among the items of a list of curl's arguments, by their ranges. */
function listCookieSpans(text: string, items: readonly Span[]): Span[] {
  const spans: Span[] = [];
  items.forEach(([from, to], i) => {
    const at = cookiesStart(i > 0 ? text.slice(...items[i - 1]) : undefined, text.slice(from, to));
    if (at === undefined) return;
    for (const [a, b] of cookiesIn(text.slice(from + at, to), NEXT_COOKIE)) spans.push([from + at + a, from + at + b]);
  });
  return spans;
}

/**
 * The cookies that curl is given as items of a list: after its `curl` item, or beside a command line that runs it.
 */
function cookieItemSpans(text: string): Span[] {
  const spans: Span[] = commandLineSpans(text, listCookieSpans);
  const curl = CURL_ITEM.exec(text)?.index;
  if (curl === undefined) return spans;
  for (const pattern of [COOKIE_ITEM, GLUED_COOKIE_ITEM]) {
    let read = 0;
    for (const m of text.matchAll(pattern)) {
      if (m.index < read || m.index < curl) continue;
      // The last group is the quote that opens the cookies' string.
      const found = cookieStringSpans(text, m.index + m[0].length, m[m.length - 1], NEXT_COOKIE);
      append(spans, found.spans);
      read = found.read;
    }
  }
  return spans;
}

/** Terminals' colour codes, as they are or as a string writes them. The last letter of one stands right before the next word. */
const COLOUR_CODES = new RegExp(`(?:${COLOUR_CODE})+`, "gi");
const WORD_CHAR = /\w/;

/** Past the last line break, as it is or as a string writes it, between `from` and `to`, else past the last space, else `to`. */
function cutBefore(text: string, from: number, to: number): number {
  const part = text.slice(from, to);
  const written = part.lastIndexOf("\\n");
  const found = Math.max(part.lastIndexOf("\n") + 1, written < 0 ? 0 : written + 2) || part.lastIndexOf(" ") + 1;
  return found ? from + found : to;
}

/** The scheme that stays before a header's credential. */
const SCHEME_FIRST = /(?:Bearer|Basic)[ \t]+/iy;

/** The secrets that `part`, which starts inside the strings `outer`, tells by a name before them or by their own shape. */
function namedSpans(part: string, outer: readonly string[], lenientOuter: readonly string[]): Span[] {
  const found = pairingSpans(part, outer, lenientOuter, urlPasswordSpans(part));
  append(found, tokenShapeSpans(part));
  return found.map(([a, b]): Span => {
    const past = endOf(SCHEME_FIRST, part, a);
    return [past !== undefined && past < b ? past : a, b];
  });
}

/** What `read` finds of the part of `view` from `from` to `to`, as places in `view`. */
function partSpans(view: string, from: number, to: number, read: (part: string) => Span[]): Span[] {
  // A part cut in mid-line starts no line: without this, a rule for a line's `name:` would take all of its rest.
  const mark = from > 0 && view[from - 1] !== "\n" ? "," : "";
  return read(mark + view.slice(from, to)).map(([a, b]): Span => [a - mark.length + from, b - mark.length + from]);
}

/**
 * The parts of `view` that held one of the `codes`, each ending where `endOfPart` says and overlapping the one before.
 * One at a time: `endOfPart` may ask the strings open around a place, which reads forward only, and so may who reads
 * the part. Where the next part ends is asked once this one has been read.
 */
function* codedParts(view: string, codes: readonly { at: number }[], endOfPart: (from: number) => number): Generator<Span> {
  let code = 0;
  for (let from = 0; ; ) {
    const to = endOfPart(from);
    while (code < codes.length && codes[code].at < from) code += 1;
    if (code < codes.length && codes[code].at <= to) yield [from, to];
    if (to === view.length) return;
    // No overlap after a part too short for one: its cut is the last there was, and the next part must move on.
    from = to - 2 * REDACT_SEAM > from ? cutBefore(view, to - 2 * REDACT_SEAM, to - REDACT_SEAM) : to;
  }
}

/** The strings open around the places of `view`, in both readings. Each is asked with places that only grow. */
function viewStrings(view: string): { openAt: OpenStrings; lenientAt: OpenStrings | undefined } {
  return { openAt: openStrings(view, []), lenientAt: WORD_ENDS_IN_QUOTE.test(view) ? openStrings(view, [], endsWord) : undefined };
}

/** What a name or a shape tells of `view`, in parts cut at any line break or space. */
function namedPartSpans(view: string, codes: readonly { at: number }[]): Span[] {
  const { openAt, lenientAt } = viewStrings(view);
  const endOfPart = (from: number) => (view.length - from <= REDACT_CHUNK ? view.length : cutBefore(view, from + REDACT_CHUNK - REDACT_SEAM, from + REDACT_CHUNK));
  const spans: Span[] = [];
  for (const [from, to] of codedParts(view, codes, endOfPart)) {
    const outer = [...openAt(from)];
    append(spans, partSpans(view, from, to, (part) => namedSpans(part, outer, lenientAt ? [...lenientAt(from)] : outer)));
  }
  return spans;
}

/**
 * What every rule tells of a part of `view` read as a text of its own, as many rules tell an option by what stands
 * before it. These parts are cut as the chunks of a long text are, so that no cut parts a value from its name; `uncut`
 * is `view` with no space where a code stood within a word, for a cut to go by.
 */
function ownPartSpans(view: string, uncut: string, codes: readonly { at: number }[]): Span[] {
  const { openAt, lenientAt } = viewStrings(view);
  const { gaps, far } = keyGaps(uncut);
  // A value further from its key than a part is long would be in no part with it.
  const spans = far.map((gap) => quotedValueSpan(view, gap.valueAt));
  for (const [from, to] of codedParts(view, codes, chunkEnds({ text: uncut, gaps }, openAt))) {
    append(spans, partSpans(view, from, to, (part) => lineAloneSpans(part, from, openAt, lenientAt)));
  }
  return spans;
}

/** A colour code, or the one that erases the rest of a line, which `grep --color` writes after each of its own. */
const COLOUR_OR_ERASE_CODES = new RegExp(`(?:${COLOUR_CODE}|${ERASE_CODE})+`, "gi");

/**
 * What starts a terminal's sequence: the escape itself, or as a string writes it, from the first backslash of its run.
 * A run right behind another escape starts one too: the backslash that ends a string sequence stands before it there.
 */
const ESCAPE_NAMED = String.raw`(?:u001b|x1b|033)`;
const ESCAPE_LETTERS = String.raw`(?:u001b|x1b|033|e)`;
const BEHIND_ESCAPE = String.raw`(?<=(?:\x1b|\\${ESCAPE_LETTERS})\\{1,16})`;
const WRITTEN_ESCAPE = String.raw`(?:(?<!\\)|${BEHIND_ESCAPE})\\+`;
const ANY_ESCAPE = String.raw`(?:\x1b|${WRITTEN_ESCAPE}${ESCAPE_LETTERS})`;
/** A control sequence: colours in any form, as `38:5:196m`, erasing, moving the cursor. */
const CONTROL_BODY = String.raw`\[[0-?]{0,64}(?:(?<=\d) |[!$])?[@a-z\x60~]`;
const CONTROL_SEQUENCE = ANY_ESCAPE + CONTROL_BODY;
/** A character set's choice, as `tput sgr0` writes it: `ESC(B`. */
const CHARSET_BODY = String.raw`[()*+%#][0-9a-z<=>@]`;
const CHARSET_SEQUENCE = ANY_ESCAPE + CHARSET_BODY;
/** An escape and one character. Not behind a written `\e`, which a path can hold before any letter. */
const SHORT_BODY = "[78=>cdehm]";
const SHORT_SEQUENCE = String.raw`(?:\x1b|${WRITTEN_ESCAPE}${ESCAPE_NAMED})` + SHORT_BODY;
/** `ESC\`, which ends a string for the terminal. A string writes it with twice the backslashes of the escape. */
const STRING_END = String.raw`\x1b\\|(?<!\\)(?:\\${ESCAPE_LETTERS}\\{2}|\\{2}${ESCAPE_LETTERS}\\{4}|\\{4}${ESCAPE_LETTERS}\\{8})`;
/** A string for the terminal, as a hyperlink's address or a window's title: `ESC]`, what it holds, a BEL or `ESC\`. */
const STRING_BODY = String.raw`\][^\x00-\x1f"\\]*(?:\\+(?:/|u00[2-7][0-9a-f])[^\x00-\x1f"\\]*)*(?:\x07|\\+(?:u0007|x07|007|a)|${STRING_END})`;
const STRING_SEQUENCE = ANY_ESCAPE + STRING_BODY;
/** The shift that `tput sgr0` writes after its colour code for some terminals, as `screen`. */
const SHIFT = String.raw`(?:[\x0e\x0f]|${WRITTEN_ESCAPE}(?:u000[ef]|x0[ef]|01[67]))`;
const TERMINAL_CODES = new RegExp(`(?:${STRING_SEQUENCE}|${CONTROL_SEQUENCE}|${CHARSET_SEQUENCE}|${SHORT_SEQUENCE}|${SHIFT})+`, "gi");
/**
 * What follows the escape of a string for the terminal that `STRING_SEQUENCE` does not take, with a quote or a backslash
 * in it. After a raw escape it is in no string of JSON, which holds no raw control character.
 */
const RAW_STRING = String.raw`(?<=\x1b)\][^\x00-\x1f]*(?:\x07|\x1b\\)`;
/**
 * And as a string writes it, with `\"`, `\\` and any character by its code but a control's: never a bare quote, which
 * ends the string, and not over the next such sequence. The group is bounded, as an unbounded one overflows on a long
 * string, and so is the end's run of backslashes, which is tried again after each step back through the group.
 */
const WRITTEN_STRING = String.raw`\][^\x00-\x1f"\\]*(?:(?:\\{2}(?!\\{0,16}${ESCAPE_LETTERS}\])|\\(?:["/]|u(?!00[01])[0-9a-f]{4}))[^\x00-\x1f"\\]*){0,4096}(?:\\{1,16}(?:u0007|x07|007|a)|${STRING_END})`;
/**
 * `TERMINAL_CODES` and those, and an escape and one character behind a written `\e` too: a path can hold that, so no
 * other reading leaves it out. The escape is matched once for all of them: once for each is slow on a run of backslashes.
 */
const WIDE_CODES = new RegExp(
  `(?:${ANY_ESCAPE}(?:${RAW_STRING}|${WRITTEN_STRING}|${STRING_BODY}|${CONTROL_BODY}|${CHARSET_BODY}|${SHORT_BODY})|${SHIFT})+`,
  "gi",
);
/**
 * The code that moves the cursor forward, which stands where a space would. Its `C` is a capital, as `c` is another
 * code; the escape before it is written in either case. Only its last backslash is matched, so a long run is read once.
 */
const CURSOR_FORWARD = /(?:\x1b|\\(?:[uU]001[bB]|[xX]1[bB]|033|[eE]))\[[0-9]{0,8}C/;
/** A run of sequences that `COLOUR_OR_ERASE_CODES` takes all of. */
const ONLY_COLOUR_OR_ERASE = new RegExp(`^(?:${COLOUR_CODE}|${ERASE_CODE})+$`, "i");

/** A text with its colour codes left out: where it goes on after each, and how much has been dropped up to there. */
interface Codeless {
  view: string;
  codes: { at: number; dropped: number }[];
}

/** `text` with `put` for each match of `pattern`, its codes. */
function withoutCodes(text: string, pattern: RegExp, put: (code: string, at: number) => string): Codeless {
  const codes: Codeless["codes"] = [];
  let dropped = 0;
  const view = text.replace(pattern, (code: string, at: number) => {
    const kept = put(code, at);
    const after = at - dropped + kept.length;
    dropped += code.length - kept.length;
    codes.push({ at: after, dropped });
    return kept;
  });
  return { view, codes };
}

/** Whether the code at `at` parts a word. */
function isWithinWord(text: string, code: string, at: number): boolean {
  return WORD_CHAR.test(text.charAt(at - 1)) && WORD_CHAR.test(text.charAt(at + code.length));
}

/** Where the place `at` of a view is in the text that it was made from, after any code there. */
function placeBack({ codes }: Codeless, at: number): number {
  let low = 0;
  let high = codes.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (codes[middle].at <= at) low = middle + 1;
    else high = middle;
  }
  return at + (low > 0 ? codes[low - 1].dropped : 0);
}

/** The places of a view as places in the text that it was made from. */
function placesWithCodes(codeless: Codeless, spans: readonly Span[]): Span[] {
  const back = (at: number): number => placeBack(codeless, at);
  // A mark that ends a span stands after any code there, which is not a part of the value.
  return spans.filter(([a, b]) => b > a).map(([a, b]): Span => [back(a), back(beforeMark(codeless.view, a, b) - 1) + 1]);
}

/**
 * What is told apart once the colour codes are left out, but for a space where one stands between two words. The last
 * letter of a code stands right before a name or a token, which then starts no word of its own.
 */
function colouredSpans(text: string): Span[] {
  const coded = withoutCodes(text, COLOUR_CODES, (code, at) => (isWithinWord(text, code, at) ? " " : ""));
  const { view, codes } = coded;
  if (codes.length === 0) return [];
  const spans = cookieSpans(view);
  append(spans, cookieFieldSpans(view));
  if (NAMES_CREDENTIAL_HEADER.test(view)) append(spans, bareCredentialSpans(view, CREDENTIAL_HEADER, () => true));
  append(spans, namedPartSpans(view, codes));
  const uncut = text.replace(COLOUR_CODES, (code: string, at: number) => (isWithinWord(text, code, at) ? "_" : ""));
  // The headers read above are no longer headers here: the rules for a plain one would run its value on over a line
  // break that a string writes, and hide the lines after it.
  const unnamed = view.replace(CREDENTIAL_HEADER, (header) => `_${header.slice(1)}`);
  append(spans, ownPartSpans(unnamed, uncut, codes));
  // A code can stand between a written line break and the first word of its line.
  append(spans, writtenLineSpans(view));
  append(spans, writtenTokenSpans(view));
  // Over the whole text: the `curl` that an option is told by can be further back than a part reaches.
  append(spans, curlUserSpans(view, [], curlCommands(view)));
  append(spans, proxyUserSpans(view));
  append(spans, curlCookieSpans(view));
  append(spans, cookieItemSpans(view));
  return placesWithCodes(coded, spans);
}

/** What a string of JSON holds that the text around it is read without: a value after its name, a second word or line. */
const READ_BY_ITSELF = /[:=][^\s:=]|\S(?:[ \t]|\\[nrt])/;
/** What ends a string of JSON, or is skipped in it. A raw line break ends one that was cut. */
const STRING_END_OR_ESCAPE = /\\[^\n]|["\n]/g;

/** What the strings of JSON in `text` hold, by their ranges: those that no other string is written around. */
function jsonStrings(text: string): Span[] {
  const found: Span[] = [];
  const brackets: Bracket[] = [];
  let read = 0;
  for (let i = text.indexOf('"'); i >= 0; i = text.indexOf('"', read)) {
    readBrackets(brackets, text, read, i);
    read = i + 1;
    if (text[i - 1] === "\\" || !openedJson(text, i, readQuote(text, i), brackets.at(-1) ?? "")) continue;
    let end = skipTo(text, i + 1, STRING_END_OR_ESCAPE);
    while (text[end] === "\\") end = skipTo(text, end + 2, STRING_END_OR_ESCAPE);
    found.push([i + 1, end]);
    read = end + 1;
  }
  return found;
}

/** An escape in a string of JSON, and what each letter there stands for. */
const JSON_ESCAPE = /\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt])/g;
const ESCAPED: Readonly<Record<string, string>> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/** What a string of JSON stands for, with the places where its escapes were. */
function decodedJson(content: string): Codeless {
  return withoutCodes(content, JSON_ESCAPE, (escape) =>
    escape.length > 2 ? String.fromCharCode(Number.parseInt(escape.slice(2), 16)) : (ESCAPED[escape[1]] ?? escape[1]),
  );
}

/**
 * What a blanked string keeps: `curl`, the option for its user that one word starts with, the option that it ends in,
 * whose value is the next item of a list, its spaces, and a `:`, which tells a user's password from a name.
 */
const KEPT_IN_BLANK = new RegExp(
  String.raw`[: ]|\bcurl\b|^(?:--(?:proxy-)?user=|-${FLAGS_BEFORE_USER}{0,24}u)(?=[^\s\\]*$)|(?<!\S)--?[\w-]+$|[^]`,
  "gi",
);

/** `content` of a string with all else in it replaced, so that no rule runs over its lines or past its end. */
function blanked(content: string): string {
  // The option that ends a string of more than one line is not an argument.
  const kept = /\\[nr]/.test(content) ? /[^]/g : KEPT_IN_BLANK;
  return content.replace(kept, (part) => (part.length > 1 || part === ":" || part === " " ? part : "x"));
}

/**
 * What the rules hide of `text`, which held codes at the places `codes`. Each string of JSON that has a code is read by
 * itself, as the text it stands for: the rules that take the rest of a line then end at its lines, which the string
 * writes as `\\n`, and not at the end of the text around it. That text is read with such strings blanked.
 */
function plainSpans(text: string, codes: readonly number[]): Span[] {
  const spans: Span[] = [];
  const around: number[] = [];
  const shown: string[] = [];
  let code = 0;
  const codesBefore = (end: number): number[] => {
    const first = code;
    while (code < codes.length && codes[code] < end) code += 1;
    return codes.slice(first, code);
  };
  let from = 0;
  for (const [start, end] of jsonStrings(text)) {
    const content = text.slice(start, end);
    if (!READ_BY_ITSELF.test(content)) continue;
    append(around, codesBefore(start));
    const blank = blanked(content);
    shown.push(text.slice(from, start), blank);
    from = end;
    const own = codesBefore(end + 1);
    // An option that it keeps can have its value in the text around it.
    if (/[^x: ]/.test(blank)) append(around, own);
    append(spans, decodedSpans(content, own.map((at) => at - start)).map(([a, b]): Span => [start + a, start + b]));
  }
  append(around, codesBefore(Infinity));
  if (around.length > 0) append(spans, textSpans(shown.join("") + text.slice(from), around.map((at) => ({ at }))));
  return spans;
}

/** What `plainSpans` hides of what a string of JSON stands for, as places in its `content`. */
function decodedSpans(content: string, codes: readonly number[]): Span[] {
  if (codes.length === 0) return [];
  const decoded = decodedJson(content);
  return plainSpans(decoded.view, placesDecoded(decoded, codes)).map(([a, b]): Span => [placeBack(decoded, a), placeBack(decoded, b)]);
}

/** Where `places` of a string, in their order, are in what it stands for. */
function placesDecoded({ codes: escapes }: Codeless, places: readonly number[]): number[] {
  let next = 0;
  return places.map((place) => {
    while (next < escapes.length && escapes[next].at + escapes[next].dropped <= place) next += 1;
    return place - (next > 0 ? escapes[next - 1].dropped : 0);
  });
}

/** What the rules hide of `text` in the parts of it that held one of the `codes`. */
function textSpans(text: string, codes: readonly { at: number }[]): Span[] {
  if (!MAY_HOLD_SECRET.test(text)) return [];
  const spans = ownPartSpans(text, text, codes);
  append(spans, writtenLineSpans(text));
  append(spans, writtenTokenSpans(text));
  append(spans, writtenHeaderSpans(text));
  if (NAMES_CREDENTIAL_HEADER.test(text)) append(spans, bareCredentialSpans(text, OWN_CONTINUED, () => true));
  append(spans, curlUserSpans(text, [], curlCommands(text)));
  return spans;
}

/** What may stand between a written line break and a value that starts its line: an indent, and a quote. */
const LINE_OPENING = /^(?:\\[rt]?|[\s"'])*$/;
/** How long that can be. */
const OPENING_REACH = 64;

/** `spans` in their order, those that touch or overlap as one. */
function mergedSpans(spans: readonly Span[]): Span[] {
  const merged: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const open = merged.at(-1);
    if (open && from <= open[1]) open[1] = Math.max(open[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

/**
 * The parts of `spans` on the line of their name, and those on the lines after it that `view` writes. A value that
 * starts such a line has all of it there.
 */
function byLineOfName(view: string, spans: readonly Span[]): { same: Span[]; later: Span[] } {
  const breaks = [...view.matchAll(WRITTEN_LINE_BREAK)].map((m): Span => [m.index, m.index + m[0].length]);
  const startsLine = (at: number, line: number): boolean => at - line <= OPENING_REACH && LINE_OPENING.test(view.slice(line, at));
  const same: Span[] = [];
  const later: Span[] = [];
  let next = 0;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    while (next < breaks.length && breaks[next][1] <= from) next += 1;
    const starts = next > 0 && startsLine(from, breaks[next - 1][1]);
    const end = starts ? from : Math.min(to, Math.max(from, breaks[next]?.[0] ?? to));
    if (end > from) same.push([from, end]);
    if (to > end) later.push([end, to]);
  }
  return { same, later };
}

/** What the rules hide of `view` as it is, its line ends marked, in the parts of it that hold one of the `places`. */
function encodedSpans(view: string, places: readonly number[]): Span[] {
  const ends = view.includes(LINE_END_MARK) ? [] : openValueLineEnds(view);
  const marked: Codeless = {
    view: [0, ...ends].map((from, i) => view.slice(from, ends[i])).join(LINE_END_MARK),
    codes: ends.map((end, i) => ({ at: end + i + 1, dropped: -(i + 1) })),
  };
  let passed = 0;
  const read = textSpans(
    marked.view,
    places.map((place) => {
      while (passed < ends.length && ends[passed] <= place) passed += 1;
      return { at: place + passed };
    }),
  );
  return read.map(([a, b]): Span => [placeBack(marked, a), placeBack(marked, b)]);
}

/**
 * `spans` of `view`, but on the written lines after their name's only what the rules hide of `view` as it is too. What
 * a string stands for can read on over its lines: after an open quote, or to the first word after a name without a value.
 */
function withinTheirLines(view: string, spans: readonly Span[]): Span[] {
  const { same, later } = byLineOfName(view, spans);
  if (later.length === 0) return same;
  const unsure = mergedSpans(later);
  const hiddenIn = spansInOrder(mergedSpans(encodedSpans(view, unsure.map(([from]) => from))));
  for (const [from, to] of unsure) append(same, hiddenIn(from, to).map(([a, b]): Span => [from + a, from + b]));
  return same;
}

/** A span without the spaces that end it: one that stands in for a code has only a part of the code's place. */
function beforeSpaces(text: string, [from, to]: Span): Span {
  let end = to;
  while (end > from && text[end - 1] === " ") end -= 1;
  return [from, end];
}

/**
 * What is told apart in `text` read with its codes left out entirely, as one can part a name: `pass`, a code, `word`.
 * `differs` says of each whether it makes this a view that no other reading has.
 */
function spansWithout(
  text: string,
  pattern: RegExp,
  differs: (code: string, at: number) => boolean,
  standIn: (code: string) => string = () => "",
): Span[] {
  let read = false;
  let stood = false;
  const codeless = withoutCodes(text, pattern, (code, at) => {
    read ||= differs(code, at);
    const put = standIn(code);
    stood ||= put !== "";
    return put;
  });
  if (!read) return [];
  const { view, codes } = codeless;
  const spans = cookieSpans(view);
  append(spans, cookieFieldSpans(view));
  append(spans, curlCookieSpans(view));
  append(spans, cookieItemSpans(view));
  append(spans, withinTheirLines(view, plainSpans(view, codes.map(({ at }) => at))));
  return placesWithCodes(codeless, stood ? spans.map((span) => beforeSpaces(view, span)) : spans);
}

/**
 * The readings with codes left out, besides the others, which only add places to hide: the rules take an erase-line
 * code, or any other of a terminal's sequences, for a part of the value it stands in, and a colour code within a word
 * for a space. Colour and erase-line codes are left out first, by themselves: the wider pattern can take a character
 * that a name needs, where what stands before it only looks like the start of a sequence.
 */
function codelessSpans(text: string): Span[] {
  // Without an erase code or a code within a word, this view is the one that `colouredSpans` reads.
  const spans = spansWithout(text, COLOUR_OR_ERASE_CODES, (code, at) => /k/i.test(code) || isWithinWord(text, code, at));
  append(spans, spansWithout(text, TERMINAL_CODES, (code) => !ONLY_COLOUR_OR_ERASE.test(code)));
  // Last, what only a wider pattern takes, and a space where the cursor moves forward.
  const differs = (code: string): boolean => CURSOR_FORWARD.test(code) || code.replace(TERMINAL_CODES, "") !== "";
  append(spans, spansWithout(text, WIDE_CODES, differs, (code) => (CURSOR_FORWARD.test(code) ? " " : "")));
  return spans;
}

/**
 * The credentials of the headers after a written line break, read from the text as given: the value of the line
 * before can take such a header's name, as in `-u name:pw\nAuthorization: Bearer x`.
 */
function writtenHeaderSpans(text: string): Span[] {
  if (!NAMES_CREDENTIAL_HEADER.test(text)) return [];
  return bareCredentialSpans(text, CREDENTIAL_HEADER, (m) => ENDS_IN_WRITTEN_BREAK.test(text.slice(Math.max(0, m.index - 2), m.index)));
}

/** A line break as a string writes it. Matched from the first backslash of its run, or a long run would be quadratic. */
const WRITTEN_LINE_BREAK = /(?<!\\)\\+(?:r\\+)?n/g;
/** A name that the rules for an assignment take a value after. */
const ASSIGNED_NAME = String.raw`(?:token|secret|pass|pwd|_key|session_?capability)\w{0,64}`;
/** A space, or a tab as a string writes it. */
const SPACE_OR_TAB = String.raw`(?:\s|\\{1,16}t)`;
/** Curl's `-u` and `-U`, also behind other flags: `-vu`. */
const USER_FLAG = String.raw`(?<![\w-])-[\w#]{0,24}u`;
/** What stands before the last word of a line, when a rule takes that word, and any written break glued to it, as a value. */
const BEFORE_TAKEN_WORD = new RegExp(
  String.raw`(?:Bearer|Basic|x-api-key\s*:|${ASSIGNED_NAME}(?:\\*["'])?${SPACE_OR_TAB}{0,16}=|${SECRET_OPTION_NAME}|--user|--proxy-user|${USER_FLAG})\\{0,16}${SPACE_OR_TAB}{0,16}$`,
  "i",
);
/** Or what that word itself holds: `API_TOKEN=x`, `--password=x`, `x-api-key:x`, `-ume:x`. */
const TAKEN_WORD = new RegExp(String.raw`${ASSIGNED_NAME}(?:\\{1,16}t){0,4}=|x-api-key:|${SECRET_OPTION_NAME}=|${USER_FLAG}(?=[^:\s]{0,256}:)`, "i");
/** What a line holds if any rule hides a part of it when it stands alone. Most lines that a value runs over do not. */
const MAY_HOLD_SECRET = /[:=_-]|eyJ|AKIA|ASIA/;

/**
 * Where `shown`, which is `text` with parts of it replaced by a mark, has the marks. What stands between two marks
 * may be found in more than one place: each replaced part is taken from the first it can start to the last it can end.
 */
function replacedSpans(text: string, shown: string): Span[] {
  if (text === shown) return [];
  const [head, ...kept] = shown.split(/\[REDACTED(?: PRIVATE KEY)?\]/);
  const tail = kept.pop() ?? "";
  const starts = [head.length];
  for (const part of kept) starts.push(text.indexOf(part, starts[starts.length - 1]) + part.length);
  const ends = [text.length - tail.length];
  for (let i = kept.length - 1; i >= 0; i -= 1) ends.unshift(text.lastIndexOf(kept[i], ends[0] - kept[i].length));
  return starts.map((from, i): Span => [from, ends[i]]);
}

/**
 * Whether a rule can take what follows `line` for more of its last value. `taken` says so of the line before, whose
 * value goes on over a line with no space in it.
 */
function takesNextLine(line: string, taken: boolean): boolean {
  // A value that was ended here would have taken the line after it, so that line is still read by itself.
  if (line.endsWith(LINE_END_MARK)) return true;
  let at = line.length;
  while (at > 0 && !WHITESPACE.test(line[at - 1])) at -= 1;
  // `secret =x`: the `=` that opens the last word belongs to the name before it.
  const end = line[at] === "=" ? at + 1 : at;
  return (at === 0 && taken) || TAKEN_WORD.test(line.slice(at)) || BEFORE_TAKEN_WORD.test(line.slice(Math.max(0, end - 64), end));
}

/**
 * What `line`, which starts at `from` in its text, has to hide besides: the late options, and where the value before it
 * has `taken` its first word, also what is found when it is read by itself.
 */
function writtenLineFinds(line: string, from: number, taken: boolean, openAt: OpenStrings, lenientAt: OpenStrings | undefined): Span[] {
  const late = [...lateSpans(line, true), ...lateOptionSpans(line)];
  return taken && MAY_HOLD_SECRET.test(line) ? [...late, ...lineAloneSpans(line, from, openAt, lenientAt)] : late;
}

/** What `line`, which starts at `from` in its text, has hidden when it is read by itself, inside the strings open there. */
function lineAloneSpans(line: string, from: number, openAt: OpenStrings, lenientAt: OpenStrings | undefined): Span[] {
  const outer = [...openAt(from)];
  const late = lateSpans(line);
  return replacedSpans(line, hideLast(redactPart(line, outer, lenientAt ? [...lenientAt(from)] : outer, late), late));
}

/**
 * What the lines that a string writes (`\\n`) have to hide besides what is found in the whole text. There, the break's
 * letter stands before a line's first word, so a late option is not seen; and the last value of the line before can
 * take a name, so such a line is read by itself. These places are only added: no rule reads other text for them.
 */
function writtenLineSpans(text: string): Span[] {
  const breaks = [...text.matchAll(WRITTEN_LINE_BREAK)];
  if (breaks.length === 0) return [];
  const openAt = openStrings(text, []);
  const lenientAt = WORD_ENDS_IN_QUOTE.test(text) ? openStrings(text, [], endsWord) : undefined;
  const spans: Span[] = [];
  let taken = takesNextLine(text.slice(0, breaks[0].index), false);
  let from = 0;
  for (let i = 0; i < breaks.length; i += 1) {
    // A break within the indent of the line before it.
    if (breaks[i].index < from) continue;
    from = pastBreaks(text, breaks[i].index + breaks[i][0].length);
    let next = i + 1;
    while (next < breaks.length && breaks[next].index < from) next += 1;
    const whole = text.slice(from, breaks[next]?.index ?? text.length);
    // Bounded, as `redactLargeText` bounds what is read at once.
    const line = whole.slice(0, REDACT_CHUNK);
    const found = writtenLineFinds(line, from, taken, openAt, lenientAt);
    append(spans, found.map(([a, b]): Span => [a + from, b + from]));
    taken = takesNextLine(whole, taken);
  }
  return spans;
}

/** Where a line ends, as it is or as a string writes it, or the mark before that. */
const LINE_END = /[\n\u2003]|\\(?=\\{0,15}[nr])/g;

/**
 * The tokens in what a value ran over before its line end was marked: up to the next space, and from there to the end
 * of that line, as the value of a header that starts a string did. Read with the written escapes as spaces: right
 * after `\\n` or `\\t` no shape starts a word.
 */
function ranOverTokenSpans(text: string): Span[] {
  const spans: Span[] = [];
  let read = 0;
  for (let at = text.indexOf(LINE_END_MARK); at >= 0; at = text.indexOf(LINE_END_MARK, at + 1)) {
    if (at < read) continue;
    read = at + 1;
    while (read < text.length && !WHITESPACE.test(text[read])) read += 1;
    read = skipTo(text, read, LINE_END);
    const run = text.slice(at + 1, read).replace(/(?<!\\)\\+[nrt]/g, (written) => " ".repeat(written.length));
    append(spans, tokenShapeSpans(run).map(([a, b]): Span => [at + 1 + a, at + 1 + b]));
  }
  return spans;
}

/** The places that are hidden after every rule has read the text, in the order that they start in. */
function addedSpans(text: string): Span[] {
  const spans = lateSpans(text);
  append(spans, writtenLineSpans(text));
  append(spans, ranOverTokenSpans(text));
  append(spans, writtenTokenSpans(text));
  if (NAMES_CREDENTIAL_HEADER.test(text)) append(spans, bareCredentialSpans(text, OWN_CONTINUED, () => true));
  append(spans, cookieFieldSpans(text));
  append(spans, curlCookieSpans(text));
  append(spans, cookieItemSpans(text));
  append(spans, colouredSpans(text));
  append(spans, codelessSpans(text));
  append(spans, writtenHeaderSpans(text));
  // Read here too, where `curl` still stands: the value of an empty `secret =` on the line before takes it.
  append(spans, proxyUserSpans(text));
  return spans.sort((a, b) => a[0] - b[0]);
}

/**
 * Stands before a line break that a JSON string writes, while the rules read the text. It is a space to them, so a
 * value that they take up to a space ends at that break, and not at the first space on the lines after it. A text that
 * holds this character already is read without marks, so it only ever hides more.
 */
const LINE_END_MARK = "\u2003";

/** Where the span from `from` to `end` ends without a mark that ends it. */
function beforeMark(text: string, from: number, end: number): number {
  return end - 1 > from && text[end - 1] === LINE_END_MARK ? end - 1 : end;
}

/**
 * What stands before the quote of a string in JSON, which has a written `\n` for a line break and nothing else: the
 * start of the text, or a bracket. A shell's `--user=name:"` is none of these, nor is its test `[ "`, where `\n` is
 * two characters.
 */
const JSON_STARTS = /(?:^|\[(?![ \t])|\[(?:\s{0,8}(?:-?[\d.]{1,24}|true|false|null)\s{0,8},){1,8})\s{0,64}$/;
/**
 * Or a key or the item before it. A shell and PowerShell write these too, as `Write-Host "a", "b"`, so they count only
 * inside a bracket that opens as one of JSON does.
 */
const JSON_GOES_ON = /\\{0,7}"\s{0,8}[:,](?:\s{0,8}(?:-?[\d.]{1,24}|true|false|null)\s{0,8},){0,8}\s{0,64}$/;
const AFTER_A_KEY = /"\s{0,8}:\s{0,64}$/;
const BRACKETS = /[{}[\]]/g;
/** What follows the bracket of an object or a list in JSON. A script's block and a hashtable do not start so. */
const AFTER_OBJECT = /(?:\s|\\{1,16}[nrt]){0,256}(?:\\{0,16}"[^"\\\n]{0,256}\\{0,16}"\s{0,8}:|\})/y;
const AFTER_LIST = /(?:\s|\\{1,16}[nrt]){0,256}(?:\\{0,16}"|[[\]{\d-]|true|false|null)/y;

/** A bracket that is open: the object's or the list's of JSON, or neither. */
type Bracket = "{" | "[" | "";

/** Keeps `open`, the brackets open in a string, up to date over the text from `from` to `to`. */
function readBrackets(open: Bracket[], text: string, from: number, to: number): void {
  for (const { 0: bracket, index } of text.slice(from, to).matchAll(BRACKETS)) {
    if (bracket === "}" || bracket === "]") open.pop();
    else if (bracket === "{") open.push(standsFrom(AFTER_OBJECT, text, from + index + 1) ? "{" : "");
    else open.push(standsFrom(AFTER_LIST, text, from + index + 1) ? "[" : "");
  }
}

/** A string of JSON that is open: where it starts, and what it is there. */
interface JsonString {
  start: number;
  /** The value of a key, an item of a list, or what no bracket tells. */
  place: "value" | "item" | "unknown";
}

/**
 * The string of JSON that the `"` read at `i` opens, inside `bracket`, or none where it opens none. One that starts
 * with `$(` is a shell's.
 */
function openedJson(text: string, i: number, token: Quote, bracket: Bracket): JsonString | undefined {
  if (token.quote !== '"' || text.startsWith("$(", token.end)) return undefined;
  const before = text.slice(Math.max(0, i - 80), i);
  if (!JSON_STARTS.test(before) && !(bracket !== "" && JSON_GOES_ON.test(before))) return undefined;
  const place = bracket === "{" && AFTER_A_KEY.test(before) ? "value" : bracket === "[" ? "item" : "unknown";
  return { start: token.end, place };
}

const SECRET_OPTIONS = `(?:${SECRET_OPTION_NAME}|${LATE_OPTION_NAME})`;
/** What stands before a value that a rule takes up to a space. */
const BEFORE_OPEN_VALUE = new RegExp(
  String.raw`(?:Bearer|Basic|x-api-key\s*:|${SECRET_OPTIONS}|--user|--proxy-user|${USER_FLAG})(?:=|${SPACE_OR_TAB}){1,16}$`,
  "i",
);
/** Or such a value with its name in the same word. */
const NAMED_OPEN_VALUE = new RegExp(String.raw`(?:x-api-key:|${SECRET_OPTIONS}=|${USER_FLAG}(?=[^:\s]{0,256}:))[^]`, "i");
/** The name of an assignment that is hidden, from its secret word, and its `=`. */
const SECRET_ASSIGNED = String.raw`(?:${ENV_SECRET_NAME.source})\w{0,64}`;
const ASSIGNS_IN_WORD = new RegExp(String.raw`${SECRET_ASSIGNED}=`, "i");
const ASSIGNS_BEFORE_WORD = new RegExp(String.raw`${SECRET_ASSIGNED}${SPACE_OR_TAB}{0,16}=${SPACE_OR_TAB}{0,16}$`, "i");

/**
 * What tells that a value goes on: a quote, a heredoc, or at its end a written tab or `cmd`'s `^`. A YAML block's `|`
 * or `>` is a value by itself.
 */
const GOES_ON = /["'`]|<<|(?:\\t|\^)$|^[|>][+-]?\d{0,2}$/;

/** Whether `value` has a bracket that is still open. */
function opensBracket(value: string): boolean {
  let depth = 0;
  for (const [bracket] of value.matchAll(/[()[\]{}]/g)) depth += "([{".includes(bracket) ? 1 : -1;
  return depth > 0;
}

/** Whether `line` ends in the value of `NAME=value`, and that value ends there: bare, with nothing left open. */
function endsInAssignedValue(line: string): boolean {
  let at = line.length;
  while (at > 0 && !WHITESPACE.test(line[at - 1])) at -= 1;
  const word = line.slice(at);
  const named = ASSIGNS_IN_WORD.exec(word);
  if (!named && !ASSIGNS_BEFORE_WORD.test(line.slice(Math.max(0, at - 96), at))) return false;
  const value = named ? word.slice(named.index + named[0].length) : word;
  if (value === "" || GOES_ON.test(value)) return false;
  // The `[` or `(` of a terminal code, as in `ESC(B`, opens nothing.
  return !opensBracket(value) || !opensBracket(value.replace(TERMINAL_CODES, ""));
}

/** An assignment that starts a string: `"NAME=value"`. In a list, the string is then an argument. */
const STARTS_WITH_ASSIGNMENT = /^\s{0,8}[\w.$:-]{0,128}\s{0,8}=/;

/**
 * Whether a `NAME=value` in `string` can end at a line break of it. Not in text that no bracket shows to be JSON, nor in
 * JSON that a script quotes, as `-d '{...}'`: `\n` may be two characters of a path there. Nor in an argument, which is
 * the value whole. `around` are the strings that this one is written in.
 */
function endsAssignments(text: string, { start, place }: JsonString, around: readonly string[], strings: ReadonlyMap<string, JsonString>): boolean {
  if (!around.every((key) => strings.has(key))) return false;
  return place === "value" || (place === "item" && !STARTS_WITH_ASSIGNMENT.test(text.slice(start, start + 160)));
}

/** Whether the word of `line` that `at` stands in, or ends, is such a value or ends in one. */
function isOpenValue(line: string, at: number): boolean {
  while (at > 0 && !WHITESPACE.test(line[at - 1])) at -= 1;
  if (at === line.length) return false;
  return NAMED_OPEN_VALUE.test(line.slice(at)) || BEFORE_OPEN_VALUE.test(line.slice(Math.max(0, at - 96), at));
}

/** Whether `line`, a written line or the end of one, ends in such a value. */
function endsInOpenValue(line: string): boolean {
  // The last word can close a quoted header: `-H "Authorization: Bearer k"`.
  if (isOpenValue(line, line.length)) return true;
  // Or a quoted value, which goes back to its opening quote, over any spaces in it.
  let quote = line.length;
  while (quote > 0 && `\\"'`.includes(line[quote - 1])) quote -= 1;
  if (!/["']/.test(line.slice(quote))) return false;
  const opening = line.slice(0, quote).lastIndexOf(line.slice(quote));
  return opening >= 0 && isOpenValue(line, opening);
}

/** A plural's apostrophe, as in `the users' files`, which opens no string. */
const PLURAL_APOSTROPHE = /'(?<=s')(?=[,.;:!?)]{0,4} )/y;
const opensNoPlural: NeverOpens = (text, at) => standsFrom(PLURAL_APOSTROPHE, text, at);

const QUOTES = /(?<!\\)(\\*)(["'])/g;

/** The quotes in `part` of a line that a JSON string of this `level` writes, without those that the line escapes. */
function ownQuotes(part: string, level: number): { quote: string; at: number }[] {
  const unit = 2 * level + 2;
  return [...part.matchAll(QUOTES)]
    .filter(([, backslashes, quote]) => ((backslashes.length - (quote === '"' ? unit - 1 : 0)) / unit) % 2 === 0)
    .map((m) => ({ quote: m[2], at: m.index }));
}

/** Whether `line` has a quote without its pair, but for the apostrophes of words. */
function hasUnpairedQuote(line: string, level: number): boolean {
  let single = false;
  let double = false;
  for (const { quote, at } of ownQuotes(line, level)) {
    if (quote === '"') double = !double;
    else if (single || !(isLiteralQuote(line, readQuote(line, at), []) || opensNoPlural(line, at))) single = !single;
  }
  return single || double;
}

/** Whether a shell that starts reading at `word` is inside a quoted string at its end. */
function leavesQuoteOpen(word: string, level: number): boolean {
  let open = "";
  for (const { quote } of ownQuotes(word, level)) {
    if (open === "") open = quote;
    else if (open === quote) open = "";
  }
  return open !== "";
}

/**
 * Whether the quotes of `line` are closed at its end, so that a value there ends with it. The last word is read by
 * itself too, for the apostrophe of `the '90s` pairs with the quote that opens a value: there, only quotes at its end
 * may close what an earlier word opened.
 */
function closesQuotes(line: string, level: number): boolean {
  if (hasUnpairedQuote(line, level)) return false;
  let from = line.length;
  while (from > 0 && !WHITESPACE.test(line[from - 1])) from -= 1;
  let word = line.slice(from);
  if (!leavesQuoteOpen(word, level)) return true;
  // `x'"` closes two of them.
  for (let i = 0; i < 2 && /["']$/.test(word); i += 1) {
    word = word.slice(0, -1).replace(/(?<!\\)\\+$/, "");
    if (!leavesQuoteOpen(word, level)) return !/(?:^|[=:$])$/.test(word);
  }
  return false;
}

/** An option that starts a string: `"--password=x"`. The string is the quote around its value. */
const STARTS_WITH_OPTION = /^--?[a-z]/i;

/**
 * Where a line that a JSON string writes ends in a value: at a break with exactly the backslashes of that string. More
 * are a continuation or a literal `\n`, as in a path, and in any other string `\n` may be two characters of the value.
 */
function openValueLineEnds(text: string): number[] {
  const ends: number[] = [];
  const open: string[] = [];
  /** The open strings of JSON, by their quote's key. */
  const strings = new Map<string, JsonString>();
  let from = 0;
  /** The brackets open outside all strings, then in each open string. */
  const brackets: Bracket[][] = [[]];
  let read = 0;
  const endsInValue = (at: number, backslashes: number): boolean => {
    const key = open.at(-1);
    const string = key === undefined ? undefined : strings.get(key);
    if (key === undefined || string === undefined) return false;
    const level = Number.parseInt(key, 10);
    if (backslashes !== level + 1) return false;
    const line = text.slice(Math.max(from, string.start), at).replace(COLOUR_CODES, "");
    if (from <= string.start && STARTS_WITH_OPTION.test(line)) return false;
    const ends = endsInOpenValue(line) || (endsInAssignedValue(line) && endsAssignments(text, string, open.slice(0, -1), strings));
    return ends && closesQuotes(line, level);
  };
  for (let i = skipTo(text, 0, QUOTE_ESCAPE_OR_BREAK); i < text.length; i = skipTo(text, i, QUOTE_ESCAPE_OR_BREAK)) {
    readBrackets(brackets[open.length], text, read, i);
    read = i;
    if (text[i] === "\n") {
      open.length = 0;
      brackets.length = 1;
      i += 1;
      from = i;
      continue;
    }
    const token = readQuote(text, i);
    if (isWrittenBreak(text, token)) {
      if (endsInValue(i, token.backslashes)) ends.push(i);
      from = token.end + 1;
    }
    const depth = open.length;
    readInto(open, text, i, token, opensNoPlural);
    if (open.length > depth) {
      const string = openedJson(text, i, token, brackets[depth].at(-1) ?? "");
      if (string) strings.set(token.key, string);
      else strings.delete(token.key);
    }
    // One read can open two entries: a printed string's mark and its quote.
    while (brackets.length <= open.length) brackets.push([]);
    brackets.length = open.length + 1;
    i = token.end;
    read = i;
  }
  return ends;
}

/** What `redact` makes of `text` when each such value ends at its written line break. */
function atLineEnds(text: string, redact: (marked: string) => string): string {
  const ends = /\\[nr]/.test(text) && !text.includes(LINE_END_MARK) ? openValueLineEnds(text) : [];
  if (ends.length === 0) return redact(text);
  const parts = [0, ...ends].map((from, i) => text.slice(from, ends[i]));
  return redact(parts.join(LINE_END_MARK)).replaceAll(LINE_END_MARK, "");
}

export function redactText(input: string): string {
  return atLineEnds(String(input ?? ""), redactMarked);
}

/** `redactText` over a text whose line ends are marked. */
function redactMarked(text: string): string {
  const late = addedSpans(text);
  return hideLast(redactPart(text, [], [], late), late);
}

/** An `Authorization` header up to what follows its `:` or `=`, also where a header of another scheme, or none, stands. */
const ANY_AUTHORIZATION = /(?:(?<![a-z0-9])|(?<=\\[nrt]))Authorization(?:(?:\\{0,16}[ \t]|\\{1,16}t){0,8}\\{0,16}:(?:\\{0,16}[ \t]|\\{1,16}t){0,8}|=)/gi;
/** A word of such a header's value: a scheme, or a credential, also quoted or named as `token=`. */
const AUTHORIZATION_WORD = /(?:(?:token|key|api_?key|credential)=)?(?:\\{0,7}["'])?([\w+/~-][\w.~+/=:|%!@#^*$-]*(?:\\{1,16}\/[\w.~+/=:|%!@#^*$-]*){0,4096})/iy;
const AUTHORIZATION_GAP = /(?:\\{0,16}[ \t]|\\{1,16}t){1,8}/y;
const AUTHORIZATION_SCHEME = /^(?:bearer|basic|token|digest|api-?key|key|bot|jwt|oauth2?|sso|splunk|hawk|negotiate|ntlm|signature|sharedaccesssignature|sharedkey|aws4-hmac-sha256|hmac-sha\d+)$/i;
/** A header of a scheme that gives its credential as one of several parameters. */
const SIGNED_AUTHORIZATION = /(?:(?<![a-z0-9])|(?<=\\[nrt]))Authorization(?:[ \t]{0,8}\\{0,16}:[ \t]{0,8}|=)(?:Digest|AWS4-HMAC-SHA256|Hawk|Signature|OAuth|SharedAccessSignature)[ \t]/gi;
/** The parameter that signs such a request. Repeated as one group per character, a long value overflows the stack. */
const SIGNATURE_PARAMETER = /\b(?:response|signature|oauth_signature|mac|sig)=(?:\\{0,7}")?([\w+/=%.~-]*(?:\\{1,16}\/[\w+/=%.~-]*){0,4096})/gi;
const HEADER_LINE_END = /[\r\n]|\\[nr]/g;

const SCHEME_WORD = /^[a-z][\w.-]{0,40}$/i;

/** A command's option, a file's name, or a path of lowercase names: prose and commands name these after the header. */
const OPTION_OR_FILE = /^--[a-z][a-z0-9-]*$|\.(?:md|json|ya?ml|toml|txt|html?|tsx?|m?js|py|sh|conf|ini|env)$|^[~.]{0,2}\/[a-z0-9_.\/-]*$/;
/** A value that is a parameter of the scheme, as `requestId=x`, and no credential of its own. */
const PARAMETER_WORD = /^[a-z_][\w-]{0,40}=[^=]/i;

/** Whether a word is made of names, as `config.oauth2.secretName` or `RFC7235-section-4`: parted, with a plain one. */
function isMadeOfNames(word: string, parts: RegExp): boolean {
  const names = word.split(parts);
  return names.length > 1 && names.some((name) => /^[a-z]{4,}$/.test(name)) && names.every((name) => name.length <= 12 || /^[a-z]+$/i.test(name));
}

/** A word of a header's value: where it starts, and where what was read of it ends. */
interface AuthorizationWord {
  word: string;
  from: number;
  to: number;
}

function authorizationWord(text: string, at: number): AuthorizationWord | undefined {
  AUTHORIZATION_WORD.lastIndex = at;
  const found = AUTHORIZATION_WORD.exec(text);
  if (!found) return undefined;
  const to = AUTHORIZATION_WORD.lastIndex;
  // A sentence's full stop or colon is no part of it.
  let length = found[1].length;
  while (".:!".includes(found[1].charAt(length - 1))) length -= 1;
  const from = to - found[1].length;
  return { word: found[1].slice(0, length), from, to };
}

/**
 * Whether a word reads as a credential, where prose and code name the header too: long enough, with letters and digits,
 * and no date, address or call.
 */
function looksLikeCredential(text: string, { word, to }: AuthorizationWord, shortest: number): boolean {
  if (word.length < shortest || !/\d/.test(word) || !/[a-z]/i.test(word)) return false;
  if (/^\d{4}-\d\d-\d\d/.test(word) || word.includes("://") || OPTION_OR_FILE.test(word)) return false;
  return !/^[({[]/.test(text.charAt(to)) || text.startsWith(REDACTED_MARK, to);
}

/** The word after `first`, on the same line. */
function wordAfter(text: string, { to }: AuthorizationWord): AuthorizationWord | undefined {
  AUTHORIZATION_GAP.lastIndex = to;
  return AUTHORIZATION_GAP.test(text) ? authorizationWord(text, AUTHORIZATION_GAP.lastIndex) : undefined;
}

/** What a header's first word and the next give away: the next after a scheme, and the first where it is no scheme. */
function credentialWords(text: string, first: AuthorizationWord): AuthorizationWord[] {
  const known = AUTHORIZATION_SCHEME.test(first.word);
  const second = known || SCHEME_WORD.test(first.word) ? wordAfter(text, first) : undefined;
  const found = second && isSchemesCredential(text, second, known) ? [second] : [];
  if (!known && looksLikeCredential(text, first, 12) && !isMadeOfNames(first.word, /\./)) found.push(first);
  return found;
}

/** Whether the word after a scheme is its credential. After a word that is no known scheme, prose is likelier. */
function isSchemesCredential(text: string, word: AuthorizationWord, known: boolean): boolean {
  if (PARAMETER_WORD.test(word.word) || !looksLikeCredential(text, word, known ? 8 : 12)) return false;
  return known || !isMadeOfNames(word.word, /[._/-]/);
}

/** The signatures of the headers that give one as a parameter, on the header's line. */
function signatureSpans(text: string): Span[] {
  const spans: Span[] = [];
  let read = 0;
  for (const m of text.matchAll(SIGNED_AUTHORIZATION)) {
    // A header on a line that was read has been read with it. Read again from each, a run of them takes quadratic time.
    if (m.index < read) continue;
    const from = m.index + m[0].length;
    HEADER_LINE_END.lastIndex = from;
    read = HEADER_LINE_END.exec(text)?.index ?? text.length;
    for (const found of text.slice(from, read).matchAll(SIGNATURE_PARAMETER)) {
      // A shorter value is a placeholder or a name, and no signature.
      if (found[1].length < 16) continue;
      const to = from + found.index + found[0].length;
      spans.push([to - found[1].length, to]);
    }
  }
  return spans;
}

/**
 * The credential of an `Authorization` header with no scheme, or with one other than `Bearer` or `Basic`, and of one
 * written with `=`. The name and the scheme stay.
 */
function otherAuthorizationSpans(text: string): Span[] {
  if (!/authorization/i.test(text)) return [];
  const spans: Span[] = [];
  let read = 0;
  for (const m of text.matchAll(ANY_AUTHORIZATION)) {
    // A name within the word just read is part of it. Read again from each, a run of them takes quadratic time.
    if (m.index < read) continue;
    const first = authorizationWord(text, m.index + m[0].length);
    if (!first) continue;
    read = first.to;
    append(spans, credentialWords(text, first).map(({ word, from }): Span => [from, from + word.length]));
  }
  append(spans, signatureSpans(text));
  return spans;
}

/**
 * The rules that read the whole text as the others leave it: curl's `-U` and `--proxy-user`, the arguments after a
 * command line that runs curl, a header with escaped spaces or glued to its `-H`, an `Authorization` header of another scheme, and the late options. Nothing else
 * reads the text after them, so they only hide more. `late` is what `lateSpans` found, moved to where it is in `text`:
 * no rule at all reads the text without it.
 */
function hideLast(text: string, late: Span[]): string {
  const read = hideQuotedPasswords(text, late);
  const spans = commandLineSpans(read);
  append(spans, proxyUserSpans(read));
  const hidden = redactSpans(read, spans.map((span) => overKeyMark(read, overMark(read, span))), late);
  // All over the same text: hidden first, a header's credential could be the option that another goes by.
  const last = lateOptionSpans(hidden);
  append(last, credentialHeaderSpans(hidden));
  append(last, otherAuthorizationSpans(hidden));
  append(last, cookieSpans(hidden));
  append(last, late);
  return redactSpans(hidden, last.map((span) => overKeyMark(hidden, overMark(hidden, span))));
}

/**
 * What a text holds where the lenient reading can find more than the strict one: a `'` after a letter that a
 * space or a letter follows, or a string's prefix before the quote of a value.
 */
const LENIENT_MAY_FIND_MORE = /'(?:(?<=[a-z]')(?=\s|\\+[nrt])|(?<=[a-z]\\*')(?=[a-z]))|[:,](?:\s|\\+[nrt])*[brfu]{1,2}\\*["']/i;

/** What every rule that goes by the strings around a value finds, in one reading of them. */
function readingSpans(text: string, reading: Reading): Span[] {
  return [
    ...assignmentSpans(text, reading),
    ...optionSpans(text, reading),
    ...optionItemSpans(text, reading),
    ...barePairSpans(text, reading, reading.lenient ? PREFIXED_BARE_PAIR_HEAD : BARE_PAIR_HEAD),
    ...innerLineSpans(text, reading),
  ];
}

/** What the spliced heads find: with a value straight after the colon or after written breaks, prefixed or not. */
function everySplicedSpan(text: string, outer: readonly string[]): Span[] {
  return [
    ...splicedPairSpans(text, outer, SPLICED_PAIR_HEAD, false),
    ...splicedPairSpans(text, outer, PREFIXED_SPLICED_PAIR_HEAD, false),
    ...splicedPairSpans(text, outer, BROKEN_SPLICED_PAIR_HEAD, true),
    ...splicedPairSpans(text, outer, PREFIXED_BROKEN_SPLICED_PAIR_HEAD, true),
    ...splicedValueSpans(text),
  ];
}

/**
 * A URL's `scheme://name:password@`. The scheme is bounded: unbounded, a long run like `a.a.a.…` is rescanned from
 * every `\b` in it.
 */
const URL_PASSWORD = /\b([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s/@:]+):([^\s/@]+)@/gi;

/** The passwords in URLs, read with the first rules: what one of those hides can run into a URL, up to a quote in its password. */
function urlPasswordSpans(text: string): Span[] {
  return [...text.matchAll(URL_PASSWORD)].map((m): Span => {
    const end = m.index + m[0].length - 1;
    return [end - m[3].length, end];
  });
}

/** A JSON web token, an AWS access key's id, and a key or token that starts with its issuer's mark. */
const JWT_SHAPE = String.raw`eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b`;
const AWS_KEY_ID_SHAPE = String.raw`(?:AKIA|ASIA)[0-9A-Z]{16}\b`;
const PREFIXED_TOKEN_SHAPE = String.raw`(?:sk|pk|rk|xox[baprs]|gh[pousr]|glpat|hf|api)[-_][A-Za-z0-9._-]{8,}\b`;
/**
 * Also matches a run that starts as a token does and is none, which `isJwt` tells apart: left unread, each `eyJ` after
 * a `-` in it would read it to its end again.
 */
const JWT = new RegExp(String.raw`\b(?:${JWT_SHAPE}|eyJ[A-Za-z0-9_-]*)`, "g");
const isJwt = (match: string): boolean => match.includes(".");
const AWS_KEY_ID = new RegExp(String.raw`\b${AWS_KEY_ID_SHAPE}`, "g");
const PREFIXED_TOKEN = new RegExp(String.raw`\b${PREFIXED_TOKEN_SHAPE}`, "g");
/** Any of them right after a written `\n`, `\r` or `\t`, whose letter leaves no `\b` before it. */
const TOKEN_AFTER_WRITTEN_SPACE = new RegExp(
  // A prefixed one must hold a digit: in a path, `\\napi-build-utils` is no written break before a key.
  String.raw`(?<=\\[nrt])(?:${JWT_SHAPE}|${AWS_KEY_ID_SHAPE}|(?=[A-Za-z._-]*\d)${PREFIXED_TOKEN_SHAPE})`,
  "g",
);

/** The tokens that `text` tells by their own shape. */
function tokenShapeSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (const pattern of [JWT, AWS_KEY_ID, PREFIXED_TOKEN]) {
    for (const m of text.matchAll(pattern)) if (pattern !== JWT || isJwt(m[0])) spans.push([m.index, m.index + m[0].length]);
  }
  return spans;
}

/** The tokens at the start of a line that a string writes, or after a tab it writes. */
function writtenTokenSpans(text: string): Span[] {
  return [...text.matchAll(TOKEN_AFTER_WRITTEN_SPACE)].map((m): Span => [m.index, m.index + m[0].length]);
}

/** What the rules that pair a name with its value find in `s`, with `tails`, which were found before. */
function pairingSpans(s: string, outer: readonly string[], lenientOuter: readonly string[], tails: readonly Span[]): Span[] {
  // Every rule here reads the same text, so none can remove what another goes by: a quoted assignment
  // can run over a later pair's key, a pair's value can hold the name of an assignment, and one with a
  // raw line break in it the name of a line.
  const strict: Reading = { outer, lenient: false };
  const lenient: Reading = { outer: lenientOuter, lenient: true };
  const pairs = pairSpans(s, strict, PAIR_HEAD);
  const lines = [...lineSpans(s, LINE_PAIR), ...GREP_PAIRS.flatMap((pattern) => lineSpans(s, pattern)), ...markedLineSpans(s)];
  const lenientSpans = LENIENT_MAY_FIND_MORE.test(s) ? [...readingSpans(s, lenient), ...pairSpans(s, lenient, PREFIXED_PAIR_HEAD)] : [];
  // Apart from `pairs`: a line's value is dropped where one of those covers it, and these are only to add.
  const broken = [...pairSpans(s, strict, BROKEN_PAIR_HEAD), ...barePairSpans(s, strict, BROKEN_BARE_PAIR_HEAD)];
  const others = [...readingSpans(s, strict), ...lenientSpans, ...broken, ...everySplicedSpan(s, outer), ...continuedSpans(s), ...tails];
  return [...others, ...pairs, ...outsidePairs(s, lines, pairs)];
}

/** What the whole of a longer text tells of a part of it: what is a curl's, and what to hide in its lists of arguments. */
interface Whole {
  isCurls: CurlCommands;
  listSpans: readonly Span[];
}

/**
 * `redactText` over a text, or a part of a longer one that starts inside the strings `outer`, which the lenient
 * reading of them makes `lenientOuter`. `late` are places in it that are hidden later, and moved here with their text.
 * `whole` is what is told of it from before the part.
 */
function redactPart(text: string, outer: readonly string[], lenientOuter: readonly string[], late: Span[], whole?: Whole): string {
  let s = text;
  s = replaceMoving(s, /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, () => KEY_MARK, late);
  // A body cut before its END line (a long file read) is still a key.
  s = replaceMoving(s, /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/, () => KEY_MARK, late);
  // Read before the header rules take the backslashes it goes by, and hidden with the rest, so that no rule reads less.
  const own = curlCommands(s);
  const fromWhole = s === text ? whole : undefined;
  const isCurls: CurlCommands = fromWhole ? (at) => own(at) || fromWhole.isCurls(at) : own;
  const tails = tailSpans(s, outer, isCurls);
  append(tails, curlUserSpans(s, outer, isCurls));
  append(tails, curlListSpans(s));
  append(tails, fromWhole?.listSpans ?? []);
  append(tails, escapedKeySpliceSpans(s));
  append(tails, urlPasswordSpans(s));
  append(tails, earlyHeaderSpans(s));
  const moving = [...tails, ...late];
  s = hideHeaderValue(s, API_KEY_HEADER, moving);
  // A value is taken up to its first backslash: `optionSpans` reads what that escapes.
  s = replaceMoving(s, PLAIN_OPTION_VALUE, (_match, name) => `${name}[REDACTED]`, moving);
  // curl's `-u user:pass`; a bare `-u name` (git, sort) carries no password.
  s = hideHeaderValue(s, USER_PASSWORD, moving);
  s = replaceMoving(s, JWT, (match) => (isJwt(match) ? "[REDACTED]" : match), moving);
  s = replaceMoving(s, AWS_KEY_ID, () => "[REDACTED]", moving);
  s = hideHeaderValue(s, AUTHORIZATION_HEADER, moving);
  s = redactSpans(s, pairingSpans(s, outer, lenientOuter, tails), late);
  s = replaceMoving(s, PREFIXED_TOKEN, () => REDACTED_MARK, late);
  return replaceMoving(s, URL_PASSWORD, (match) => `${match.slice(0, match.indexOf(":", match.indexOf("//")))}:${REDACTED_MARK}@`, late);
}

/** Tells the parts of `spans`, sorted by where they start, that are in `[from, to)`, as places in that part. Asked in order of `from`. */
function spansInOrder(spans: readonly Span[]): (from: number, to: number) => Span[] {
  let next = 0;
  return (from, to) => {
    const found: Span[] = [];
    while (next < spans.length && spans[next][1] <= from) next += 1;
    for (let i = next; i < spans.length && spans[i][0] < to; i += 1) {
      const [a, b] = spans[i];
      if (b > from) found.push([Math.max(a, from) - from, Math.min(b, to) - from]);
    }
    return found;
  };
}

/** Text longer than this is redacted a chunk at a time (see `redactLargeText`). */
const REDACT_CHUNK = 32_768;
/** How far back from a chunk's end a cut looks for a newline, a space, then a delimiter, before cutting mid-word. */
const REDACT_CUT_WINDOW = 8_192;
/** Text kept either side of each cut and redacted again, so a secret that straddles a cut is still seen whole. */
const REDACT_SEAM = 2_048;
const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const PRIVATE_KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/;

/** Private-key blocks span lines, so they are found over the whole text before it is cut into chunks. */
function redactPrivateKeys(text: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const begin = PRIVATE_KEY_BEGIN.exec(text.slice(from));
    if (!begin) return out + text.slice(from);
    const start = from + begin.index;
    out += `${text.slice(from, start)}[REDACTED PRIVATE KEY]`;
    const end = PRIVATE_KEY_END.exec(text.slice(start + begin[0].length));
    // A body cut before its END line (a long file read) is still a key.
    if (!end) return out;
    from = start + begin[0].length + end.index + end[0].length;
  }
}

/** How far past a chunk's end a cut is looked for when nothing before the end is a cut point. */
const REDACT_CUT_REACH = REDACT_CHUNK * 8;
/** Characters that cannot sit inside a value, so a cut after one is safe in compact JSON and minified output. */
const CUT_DELIMITERS = new Set([",", "}", "]", "&", ";"]);

interface CutPoints {
  newline: number;
  space: number;
  delimiter: number;
  /** The last cut point up to the chunk's end, of any kind. */
  any: number;
  /** The first cut point past the chunk's end. */
  after: number;
}

/** A secret's option, or what else a secret follows after a space: `-u`, and a header's scheme. */
const ENDS_IN_OPTION = new RegExp(String.raw`(?:${SECRET_OPTION_NAME}|\s(?:-${FLAGS_BEFORE_USER}{0,24}u|--user)|Authorization\s*:\s*(?:Bearer|Basic))$`, "i");

/** What may stand between a secret's option and a cut that would still part it from its value. A set: it is read at every space. */
const AFTER_OPTION = new Set([" ", "\t", "\r", "\n", "\\", '"', "'", ","]);
/** How far back through those an option is looked for, and how long its name can be. */
const OPTION_GAP = 64;
const OPTION_LENGTH = 40;
/** The letters that such a name can end in: most places are told apart by this one character. */
const OPTION_END = new Set("cdenrtuy" + "CDENRTUY");

/**
 * Runs that fill the whole gap, and so name no option within it. Told apart in one go: walking such a run back at every
 * character of it would add up.
 */
const FILLED_WITH_BREAKS = "\n".repeat(OPTION_GAP);
const FILLED_WITH_SPACES = " ".repeat(OPTION_GAP);
/** A gap shorter than this is walked back without looking for such a run first. */
const SHORT_GAP = 8;

/** Where what may stand between an option and `i` starts. */
function optionGapStart(text: string, i: number): number {
  const reach = Math.max(0, i - OPTION_GAP);
  let end = i;
  while (end > reach && i - end < SHORT_GAP && AFTER_OPTION.has(text[end - 1])) end -= 1;
  if (i - end < SHORT_GAP) return end;
  if (text.startsWith(FILLED_WITH_BREAKS, reach) || text.startsWith(FILLED_WITH_SPACES, reach)) return reach;
  while (end > reach && AFTER_OPTION.has(text[end - 1])) end -= 1;
  return end;
}

/**
 * Whether a cut after `text[i]` would part a secret's option from its value: only spaces and a continuation
 * stand between them, or, in a list, the quote and comma that end the option's item.
 */
function followsOption(text: string, i: number): boolean {
  const end = AFTER_OPTION.has(text.charAt(i - 1)) ? optionGapStart(text, i) : i;
  return OPTION_END.has(text.charAt(end - 1)) && ENDS_IN_OPTION.test(text.slice(Math.max(0, end - OPTION_LENGTH), end));
}

/** A line continuation, as written or as a string writes it, with the tabs that a string writes after it. */
const CONTINUATION_BEFORE = new RegExp(String.raw`${CONTINUATION}(?:\\+t)*$`);
const INDENT_END = /[^ \t]|$/g;

/**
 * Where the indent of a continued line ends, when the space or tab at `i` starts one, else `i`: a value of the line
 * before can still follow it.
 */
function pastContinuedIndent(text: string, i: number): number {
  if (!/[\nnt]/.test(text.charAt(i - 1))) return i;
  return CONTINUATION_BEFORE.test(text.slice(Math.max(0, i - 32), i)) ? skipTo(text, i, INDENT_END) : i;
}

/** `-u`, also with its value glued to it, which is told from a flag within a word by the space before it: a cut must leave it that space. */
const AT_USER_OPTION = new RegExp(String.raw`(?:-${FLAGS_BEFORE_USER}{0,24}u|--user(?=[\s\\=]))`, "y");

function precedesUserOption(text: string, i: number): boolean {
  AT_USER_OPTION.lastIndex = i + 1;
  return text[i + 1] === "-" && AT_USER_OPTION.test(text);
}

/** A character of a pair's key, and of what may close it: a quote, which can be written as a splice. */
const KEY_CHAR = /[\w$.-]/;
const KEY_CLOSING = /["'\\]/;
const KEY_LENGTH = 64;
/** How far back from a pair's colon the end of its key is looked for, and how long what closes a key can be. */
const BEFORE_COLON_REACH = 1024;
const CLOSING_LENGTH = 24;

const WHITESPACE = /\s/;
const WHITESPACE_END = /\S/g;
const BACKSLASHES_END = /[^\\]/g;
const AT_PREFIX = new RegExp(PREFIX, "y");

/**
 * Where the whitespace, line continuations and written breaks from `from` end. Read in code: a pattern that repeats
 * over a run of millions of them overflows the regex engine's stack.
 */
function pastBreaks(text: string, from: number): number {
  let i = skipTo(text, from, WHITESPACE_END);
  while (text[i] === "\\") {
    const end = skipTo(text, i, BACKSLASHES_END);
    if (!/[nrt\s]/.test(text.charAt(end))) return i;
    i = skipTo(text, WHITESPACE.test(text.charAt(end)) ? end : end + 1, WHITESPACE_END);
  }
  return i;
}

/** Whether a quoted value starts at `at`, with a string's prefix or without. */
function opensQuoted(text: string, at: number): boolean {
  AT_PREFIX.lastIndex = at;
  const quoteAt = skipTo(text, AT_PREFIX.test(text) ? AT_PREFIX.lastIndex : at, BACKSLASHES_END);
  return text[quoteAt] === '"' || text[quoteAt] === "'";
}

/** A splice that opens a value, after any string's prefix. */
const AT_SPLICED_VALUE = new RegExp(String.raw`(?:${PREFIX})?(${SPLICE.source})`, "y");

/**
 * Where the text from a value's start that no cut may fall in ends: at the start, but for a value in splices, taken
 * whole. The quotes of a splice are not ones that the cut's readings can pair up.
 */
function uncutValueEnd(text: string, at: number): number {
  AT_SPLICED_VALUE.lastIndex = at;
  const found = AT_SPLICED_VALUE.exec(text);
  return found ? splicedValueEnd(text, at + found[0].length, found[1]) : at;
}

/** Where the run of characters that `kind` matches, ending just before `end`, starts, no further back than `reach`. */
function runStart(text: string, end: number, kind: RegExp, reach: number): number {
  let start = end;
  while (start > end - reach && kind.test(text.charAt(start - 1))) start -= 1;
  return start;
}

/** A secret's `:` or `=`: where its key ends, and where its value starts and ends. */
interface KeyGap {
  keyEnd: number;
  valueAt: number;
  to: number;
}

/** The key that ends before a `:`, when it names a secret: `"password" :`. */
function colonGap(text: string, colon: number, valueAt: number): KeyGap | undefined {
  if (!opensQuoted(text, valueAt)) return undefined;
  const to = uncutValueEnd(text, valueAt);
  // With nothing but the colon between key and value, as in compact JSON, there is nowhere to cut.
  if (to === colon + 1 && !WHITESPACE.test(text.charAt(colon - 1))) return undefined;
  // However far back: the space before one separator is before no other, so all of it is read once.
  const keyEnd = runStart(text, colon, WHITESPACE, colon);
  const nameEnd = runStart(text, keyEnd, KEY_CLOSING, CLOSING_LENGTH);
  const name = text.slice(runStart(text, nameEnd, KEY_CHAR, KEY_LENGTH), nameEnd);
  return isSecretJsonKey(name) ? { keyEnd, valueAt, to } : undefined;
}

/** The name that ends before a `=` with space around it, which a cut could else part from it: `DB_PASSWORD = "x"`. */
function equalsGap(text: string, equals: number, valueAt: number): KeyGap | undefined {
  const keyEnd = runStart(text, equals, WHITESPACE, equals);
  const name = text.slice(runStart(text, keyEnd, WORD_CHAR, KEY_LENGTH), keyEnd);
  return ENV_SECRET_NAME.test(name) ? { keyEnd, valueAt, to: uncutValueEnd(text, valueAt) } : undefined;
}

/**
 * A bare key is told by the brace or comma before it, which a cut must leave it where its value is on a later line:
 * `, password:`. With the value on the same line, a chunk that starts at the key has it read as a line's.
 */
function withBracket(text: string, { keyEnd, valueAt }: KeyGap): number {
  if (!text.slice(keyEnd, valueAt).includes("\n")) return keyEnd;
  const name = runStart(text, keyEnd, KEY_CHAR, KEY_LENGTH);
  const before = runStart(text, name, WHITESPACE, BEFORE_COLON_REACH) - 1;
  return name < keyEnd && (text[before] === "{" || text[before] === ",") ? before : keyEnd;
}

/** A `:`, or a `=` with a space before it or two after: with less, a cut cannot part it from its name. */
const KEY_SEPARATOR = /:|=(?:(?<=\s=)|(?=\s\s))/g;

/** Where the next separator from `from` stands, else the text's end. `test`, as there can be millions of them. */
function nextSeparator(text: string, from: number): number {
  KEY_SEPARATOR.lastIndex = from;
  return KEY_SEPARATOR.test(text) ? KEY_SEPARATOR.lastIndex - 1 : text.length;
}

/**
 * Where a cut would part a secret's key from its value: between the two, however far a line break and an indent
 * put them apart. Found over the whole text at once, as `[from, to)` of the characters that no cut may follow. A
 * quoted value further from its key than a chunk is long has a cut before it whatever happens: those are `far`.
 */
function keyGaps(text: string): { gaps: Span[]; far: KeyGap[] } {
  const gaps: Span[] = [];
  const far: KeyGap[] = [];
  let next = 0;
  for (let at = nextSeparator(text, 0); at < text.length; at = nextSeparator(text, Math.max(next, at + 1))) {
    const valueAt = pastBreaks(text, at + 1);
    next = valueAt;
    const gap = text[at] === ":" ? colonGap(text, at, valueAt) : equalsGap(text, at, valueAt);
    if (!gap) continue;
    if (gap.to - gap.keyEnd > REDACT_CHUNK) {
      if (opensQuoted(text, valueAt)) far.push(gap);
      continue;
    }
    gaps.push([text[at] === ":" ? withBracket(text, gap) : gap.keyEnd, gap.to]);
    // Not the keys inside the value: read again for each, a long one would take quadratic time.
    next = gap.to;
  }
  return { gaps, far };
}

/** The inside of the quoted value that starts at `at`, after any string's prefix. */
function quotedValueSpan(text: string, at: number): Span {
  AT_SPLICED_VALUE.lastIndex = at;
  const spliced = AT_SPLICED_VALUE.exec(text);
  if (spliced) return [at + spliced[0].length, splicedValueEnd(text, at + spliced[0].length, spliced[1])];
  AT_PREFIX.lastIndex = at;
  const opening = readQuote(text, AT_PREFIX.test(text) ? AT_PREFIX.lastIndex : at);
  const pair: PairOpening = { quote: opening.quote, backslashes: opening.backslashes, around: () => [] };
  return [opening.end, pairValueEnd(text, opening.end, pair, true)];
}

/**
 * Hides each value that stands further from its key than a chunk is long, which no chunk would see with its key,
 * and gives the gaps of the text that is left.
 */
function hideFarValues(text: string): Cuttable {
  const { gaps, far } = keyGaps(text);
  const spans = far.map((gap) => quotedValueSpan(text, gap.valueAt)).filter(([from, to]) => to > from);
  if (spans.length === 0) return { text, gaps };
  const hidden = redactSpans(text, spans);
  return { text: hidden, gaps: keyGaps(hidden).gaps };
}

/** Whether a cut after `text[i]` falls in one of the `gaps`, which stand in order. */
function isInGap(gaps: readonly Span[], i: number): boolean {
  let low = 0;
  let high = gaps.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (gaps[middle][1] <= i) low = middle + 1;
    else high = middle;
  }
  return low < gaps.length && gaps[low][0] <= i;
}

/** A text being cut into chunks, and where its keys are apart from their values. */
interface Cuttable {
  text: string;
  gaps: readonly Span[];
}

/** Whether a cut after `text[i]` would hide from the next chunk what a secret is told by. */
function partsSecret({ text, gaps }: Cuttable, i: number): boolean {
  return followsOption(text, i) || precedesUserOption(text, i) || isInGap(gaps, i);
}

type CutKind = "nl" | "sp" | "dl" | "";

/** What kind of cut point `text[i]` is, or "" when it is none. */
function cutKind(cuttable: Cuttable, i: number): CutKind {
  const { text } = cuttable;
  const kind = separatorKind(text, i);
  // Of the delimiters only a comma can stand between an option and its value.
  if (!kind || (kind === "dl" && text[i] !== ",")) return kind;
  return partsSecret(cuttable, i) ? "" : kind;
}

/** The same by the character and what stands right before it. */
function separatorKind(text: string, i: number): CutKind {
  const c = text[i];
  // A value can go on past a line break that a backslash escapes.
  if (c === "\n") return /\\\r?$/.test(text.slice(Math.max(0, i - 2), i)) ? "" : "nl";
  if (c === " " || c === "\t") {
    // `name: value` and `NAME= value` keep their value with the name: a cut after the separator splits them.
    // Nor is one that a backslash escapes, which is in the value.
    return /[:=\\]/.test(text.charAt(i - 1)) ? "" : "sp";
  }
  return CUT_DELIMITERS.has(c) ? "dl" : "";
}

/** A contraction's apostrophe, that of a plural's possessive (`the users' keys`), or of a name such as `O'Brien`. */
const APOSTROPHE = new RegExp(String.raw`${CONTRACTION}|s'(?=\s|\\+[nrt])|(?<![a-z])[a-z]'(?=[a-z]{2})`, "iy");
/** A contraction's alone, which is all that the first reading of a cut takes for one. */
const CONTRACTION_APOSTROPHE = new RegExp(CONTRACTION, "iy");
/** What a text holds where those two can differ. */
const MORE_THAN_CONTRACTIONS = /'(?:(?<=s')(?=\s|\\+[nrt])|(?<=(?<![a-z])[a-z]')(?=[a-z]{2}))/i;
/** The word before a quote, when it is only a word, and the one before that. A string writes a space as `\n` or `\t`. */
const PROSE_WORDS = /(?:^|\s|\\[nrt])(?:([^\s]*?)(?:\s|\\+[nrt])+)?([^\s'"`:=\\]*[a-z])$/i;
const STRING_PREFIX = new RegExp(`^${PREFIX}$`);
/** A word that a value of any name can come after: `=`, `:`, `-u`, or one that escapes the space after it. */
const TAKES_VALUE = /[=\\]$|^\W*:$|^\W*(?:-u|--user)\W*$/;
/** How far back from a quote the two words before it are looked for. */
const PROSE_REACH = 200;

const ONLY_WRITTEN_BREAKS = /^(?:\\+[nrt])+$/;

/**
 * Where to read the words before `i` from, `start` at the furthest: past the last run without a space and the one
 * before it. `PROSE_WORDS` matches no more than that, and read over its whole reach it is tried from every character.
 */
function proseStart(text: string, i: number, start: number): number {
  let at = i;
  const back = (overSpace: boolean): void => {
    while (at > start && WHITESPACE.test(text[at - 1]) === overSpace) at -= 1;
  };
  back(false);
  let run: string;
  do {
    back(true);
    const end = at;
    back(false);
    run = text.slice(at, end);
  } while (at > start && ONLY_WRITTEN_BREAKS.test(run));
  return Math.max(start, at - 1);
}

/**
 * Whether the `'` at `i` is the apostrophe of a prose word and opens no quoted run. How the text goes on does not
 * settle it, since a value can be glued to letters and start as a contraction ends (`--password Ab's words'`):
 * the word must also stand where no secret's value can.
 */
function isApostrophe(text: string, i: number, apostrophe: RegExp = APOSTROPHE): boolean {
  if (!standsAt(apostrophe, text, i)) return false;
  const start = Math.max(0, i - PROSE_REACH);
  const from = proseStart(text, i, start);
  const words = PROSE_WORDS.exec(text.slice(from, i));
  // Words cut short by the reach may be of an option.
  if (!words || (from + words.index === start && start > 0)) return false;
  const [, before = "", word] = words;
  if (STRING_PREFIX.test(word) || TAKES_VALUE.test(before)) return false;
  return !(/[-:=]/.test(before) && isSecretName(before));
}

/** Whether `apostrophe`, a sticky pattern that starts with the letter before its quote, matches the `'` at `i`. */
function standsAt(apostrophe: RegExp, text: string, i: number): boolean {
  apostrophe.lastIndex = i - 1;
  return i > 0 && apostrophe.test(text);
}

/** Whether a word names a secret, as an option, an assignment or a key does. */
function isSecretName(word: string): boolean {
  return isSecretKey(word) || ENV_SECRET_NAME.test(word);
}

/**
 * Whether the quote at `i` opens a quoted run that a cut must not fall in: any but a `'` that is escaped or is an
 * apostrophe.
 */
function opensCutRun(text: string, i: number, apostrophe: RegExp): boolean {
  if (text[i] === '"') return true;
  let at = i;
  while (text[at - 1] === "\\") at -= 1;
  return at < i ? !isLiteralQuote(text, readQuote(text, at), []) : !isApostrophe(text, i, apostrophe);
}

/** Whether the quote at `at` stands where a value starts, after any letters of its own: after a `=`, or after an option and a space. */
function opensAfterName(text: string, at: number): boolean {
  let start = at;
  while (start > at - 16 && /[a-z]/i.test(text.charAt(start - 1))) start -= 1;
  const before = text.charAt(start - 1);
  return before === "=" || (/\s/.test(before) && followsOption(text, start - 1));
}

const AT_SPLICE = new RegExp(SPLICE.source, "y");

/** Whether the quote at `at`, which would close a run, opens a second pair inside it. */
function opensSecondPair(text: string, at: number): boolean {
  // `--password it's` ends in a word's apostrophe, not in the opening of a value.
  if (text[at] === "'" && isContraction(text, at)) return false;
  // Nor is the `'` that starts a splice (`NAME='\\''x'\\''`): it closes the run.
  AT_SPLICE.lastIndex = at;
  if (AT_SPLICE.test(text)) return false;
  return !CLOSES_THE_STRING.test(text.slice(at + 1, at + 3)) && opensAfterName(text, at);
}

/**
 * Where the run that the quote at `i` opens ends. Its closing quote may instead open a second pair inside it
 * (`"x NAME="two words" y"`): that pair and the rest of the run are then part of it.
 */
function cutRunEnd(text: string, i: number, reach: number): number {
  const quote = text[i];
  const escapes = quote === '"' || opensPrinted(text, i);
  let end = quotedRunEnd(text, i + 1, quote, reach, escapes);
  if (text[end] !== quote || !opensSecondPair(text, end)) return end;
  for (let rest = 0; rest < 2 && text[end] === quote; rest += 1) end = quotedRunEnd(text, end + 1, quote, reach, escapes);
  return end;
}

/** Where what starts at `i` and holds no cut point ends, the indent of a continued line or a quoted run, else `i`. */
function pastUncut(text: string, i: number, reach: number, apostrophe: RegExp): number {
  const c = text[i];
  if (c === " " || c === "\t") return pastContinuedIndent(text, i);
  if ((c !== '"' && c !== "'") || !opensCutRun(text, i, apostrophe)) return i;
  // Stop after the closing quote, or at the line break that ends an unclosed quote, which is a cut point of its own.
  const end = cutRunEnd(text, i, reach);
  return text[end] === c ? end + 1 : end;
}

/** The first position from `i` that may hold a cut point, `i` itself when it may. `i` only grows. */
type Skip = (i: number) => number;

/**
 * Skips what holds no cut point in two readings of the quotes, from where each starts. The second takes more of them
 * for apostrophes, and a point is one only outside the quoted runs of both: two quotes that either of them misreads
 * can cancel out.
 */
function skipBoth(text: string, reach: number, from: number, secondFrom: number): Skip {
  let end = from;
  let secondEnd = secondFrom;
  return (i) => {
    if (i >= end) end = pastUncut(text, i, reach, CONTRACTION_APOSTROPHE);
    if (i >= secondEnd) secondEnd = pastUncut(text, i, reach, APOSTROPHE);
    const both = Math.min(end, secondEnd);
    if (both > i) return both;
    return Math.max(end, secondEnd) > i ? i + 1 : i;
  };
}

/** The cut points from `from`. A quoted run is jumped whole, so a point inside a quoted value is not one. */
function cutPoints(cuttable: Cuttable, from: number, limit: number, reach: number, skip?: Skip): CutPoints {
  const { text } = cuttable;
  const cuts: CutPoints = { newline: -1, space: -1, delimiter: -1, any: -1, after: -1 };
  for (let i = from; i < reach; i += 1) {
    const past = skip ? skip(i) : pastUncut(text, i, reach, APOSTROPHE);
    if (past > i) {
      i = past - 1;
      continue;
    }
    const kind = cutKind(cuttable, i);
    if (!kind) continue;
    const p = i + 1;
    if (p > limit) {
      cuts.after = p;
      break;
    }
    cuts.any = p;
    if (kind === "nl") cuts.newline = p;
    else if (kind === "sp") cuts.space = p;
    else cuts.delimiter = p;
  }
  return cuts;
}

const WRITTEN_BREAK = /(?<!\\)\\+[nr]/y;

/** Whether a line break as a string writes it starts at `i`, with all its backslashes. */
function startsWrittenBreak(text: string, i: number): boolean {
  WRITTEN_BREAK.lastIndex = i;
  return text[i] === "\\" && WRITTEN_BREAK.test(text);
}

/** The last line break, space or delimiter before `limit`, quoted or not, else `limit` itself. */
function lastCutBefore(cuttable: Cuttable, from: number, limit: number): number {
  const { text, gaps } = cuttable;
  const windowStart = Math.max(from, limit - REDACT_CUT_WINDOW);
  const found = { nl: -1, sp: -1, dl: -1 };
  for (let i = windowStart; i < limit; i += 1) {
    const past = text[i] === " " || text[i] === "\t" ? pastContinuedIndent(text, i) : i;
    if (past > i) {
      i = past - 1;
      continue;
    }
    const kind = cutKind(cuttable, i);
    if (kind) found[kind] = i + 1;
    // The cut goes before one that a string writes, so that the next chunk sees where its line starts.
    // One written as `\\r\\n` is a single break: a cut in its middle would hide a continuation from the next chunk.
    else if (startsWrittenBreak(text, i) && !/\\r$/.test(text.slice(Math.max(0, i - 2), i)) && !isInGap(gaps, i - 1)) found.nl = i;
  }
  return [found.nl, found.sp, found.dl].find((p) => p >= 0) ?? limit;
}

/** Where the outermost of the strings `open` at `from` ends, else `limit`. */
function outerStringEnd(text: string, from: number, open: readonly string[], limit: number): number {
  const isPrinted = open[0] === PRINTED;
  const quote = open[isPrinted ? 1 : 0].slice(-1);
  return Math.min(limit, quotedRunEnd(text, from, quote, limit, isPrinted || quote === '"') + 1);
}

/**
 * Where a chunk that starts inside the strings `open` ends: after a line break, a space or a delimiter, the
 * nearest to its end. A cut is not taken inside a quoted value, since the seam sees only the redacted half
 * of a value it splits. Where there is no such point before the end, the first one after it is taken. Where
 * there is none at all, as in one long quoted string, the last one inside the quotes serves, so no word is split.
 */
function cutAt(cuttable: Cuttable, from: number, open: readonly string[], secondOpen: readonly string[] | undefined): number {
  const { text } = cuttable;
  const limit = Math.min(from + REDACT_CHUNK, text.length);
  if (limit === text.length) return limit;
  const reach = Math.min(text.length, from + REDACT_CUT_REACH);
  const startOf = (strings: readonly string[]): number => (strings.length > 0 ? outerStringEnd(text, from, strings, reach) : from);
  const cuts = secondOpen
    ? cutPoints(cuttable, from, limit, reach, skipBoth(text, reach, startOf(open), startOf(secondOpen)))
    : cutPoints(cuttable, startOf(open), limit, reach);
  const windowStart = limit - REDACT_CUT_WINDOW;
  // Compact JSON, minified output and base64 have neither a line break nor a space: a delimiter serves.
  for (const p of [cuts.newline, cuts.space, cuts.delimiter]) if (p >= windowStart) return p;
  if (cuts.any >= 0) return cuts.any;
  if (cuts.after >= 0) return cuts.after;
  return reach === text.length ? text.length : lastCutBefore(cuttable, from, limit);
}

/**
 * Where each chunk of a long text ends, asked by where it starts, with starts that only grow. `openAt` tells the
 * strings open there.
 */
function chunkEnds(cuttable: Cuttable, openAt: OpenStrings): (from: number) => number {
  const { text } = cuttable;
  // A second reading of the quotes, where the two can differ: a plural's apostrophe read as opening a string would hide
  // the next value's quote.
  const twoReadings = MORE_THAN_CONTRACTIONS.test(text);
  const openForCutAt = twoReadings && WORD_ENDS_IN_QUOTE.test(text) ? openStrings(text, [], isApostrophe) : openAt;
  return (from) => cutAt(cuttable, from, openAt(from), twoReadings ? openForCutAt(from) : undefined);
}

/**
 * `redactText` over a text of any length. `redactText` can backtrack badly on one huge run of
 * unbroken characters, so a long text is cut into chunks it handles in bounded time, after its
 * private-key blocks, the one secret that spans lines, are taken out whole. Cuts fall at a line
 * break, a space or a delimiter where the text has one; the text either side of every cut is then
 * redacted once more as a whole, so a secret on a cut is still found.
 */
export function redactLargeText(input: string): string {
  return atLineEnds(String(input ?? ""), redactLargeMarked);
}

/** `redactLargeText` over a text whose line ends are marked. */
function redactLargeMarked(text: string): string {
  if (text.length <= REDACT_CHUNK) return redactMarked(text);
  const cuttable = hideFarValues(text.includes("PRIVATE KEY-----") ? redactPrivateKeys(text) : text);
  const withoutKeys = cuttable.text;
  const pieces: string[] = [];
  // A cut can fall inside a string, and the text kept before a cut can start in one. How that string escapes is
  // known only from its start.
  const openAt = openStrings(withoutKeys, []);
  // The other reading differs only where a word ends in a `'`, and is a pass over the whole text.
  const lenientAt = WORD_ENDS_IN_QUOTE.test(withoutKeys) ? openStrings(withoutKeys, [], endsWord) : openAt;
  const endOfChunk = chunkEnds(cuttable, openAt);
  const isCurls = curlCommands(withoutKeys);
  const listSpansIn = spansInOrder(curlListSpans(withoutKeys));
  const lateIn = spansInOrder(addedSpans(withoutKeys));
  const late: Span[] = [];
  let carryLate: Span[] = [];
  let kept = 0;
  let carry = "";
  for (let from = 0; from < withoutKeys.length;) {
    const seam = Math.max(0, from - REDACT_SEAM);
    const aroundSeam = [...openAt(seam)];
    const lenientAroundSeam = [...lenientAt(seam)];
    const to = endOfChunk(from);
    const start = from;
    const whole: Whole = { isCurls: (at) => isCurls(start + at), listSpans: listSpansIn(from, to) };
    const chunkLate = lateIn(from, to);
    const chunk = redactPart(withoutKeys.slice(from, to), openAt(from), lenientAt(from), chunkLate, whole);
    const before = carry.length;
    const currentLate = [...carryLate, ...chunkLate.map(([a, b]): Span => [a + before, b + before])];
    const current = redactPart(carry + chunk.slice(0, REDACT_SEAM), aroundSeam, lenientAroundSeam, currentLate) + chunk.slice(REDACT_SEAM);
    from = to;
    if (from >= withoutKeys.length) {
      pieces.push(current);
      append(late, currentLate.map(([a, b]): Span => [a + kept, b + kept]));
      break;
    }
    const keep = Math.max(0, current.length - REDACT_SEAM);
    pieces.push(current.slice(0, keep));
    carry = current.slice(keep);
    // What reaches into the text carried over moves with it, when that is redacted again.
    append(late, currentLate.filter(([, b]) => b <= keep).map(([a, b]): Span => [a + kept, b + kept]));
    carryLate = currentLate.filter(([, b]) => b > keep).map(([a, b]): Span => [a - keep, b - keep]);
    kept += keep;
  }
  return hideLast(pieces.join(""), late);
}
