const SECRET_KEY_RE = /(token|secret|password|passwd|pwd|api[_-]?key|private[_-]?key|client[_-]?secret|signing[_-]?secret|auth)/i;

const ENV_SECRET_NAME = /TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY|ACCESS_KEY|_KEY/i;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(key);
}

export function redactJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => redactJson(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = isSecretKey(k) ? "[REDACTED]" : redactJson(v);
    }
    return out as T;
  }
  return value;
}

/**
 * A JSON key that names a secret by its last word: `token`, `access_token`, `clientSecret`, `api-key`.
 * Matched on the word's end, not inside it, so `author` and `tokens` (a count) stay as they are.
 */
const SECRET_JSON_KEY_END = /(?:token|secret|password|passwd|apikey|privatekey|auth)$/i;

function isSecretJsonKey(key: string): boolean {
  return SECRET_JSON_KEY_END.test(key.replace(/[_.-]/g, ""));
}

/**
 * The head of `"key": "value"` in text, also as it sits inside an escaped JSON string (`\"key\":\"value\"`).
 * The value is found by `jsonValueEnd`, in code: a pattern that repeats a group over a long value
 * overflows the regex engine's stack.
 */
const JSON_PAIR_HEAD = /\\?"([A-Za-z0-9_.-]{1,64})\\?"\s*:\s*\\?"/g;

/** Where a JSON string value that starts at `from` ends: at its quote, or at the escaped quote of an escaped string. */
function jsonValueEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '"') return i;
    if (text[i] === "\\" && text[i + 1] === '"') return i;
  }
  return text.length;
}

/** A range of text to redact, as `[from, to)`. */
type Span = [number, number];

/** The value of every pair whose key is a secret key, in text and in escaped text alike. */
function jsonPairSpans(text: string): Span[] {
  const spans: Span[] = [];
  for (let m = JSON_PAIR_HEAD.exec(text); m; m = JSON_PAIR_HEAD.exec(text)) {
    const valueStart = m.index + m[0].length;
    const valueEnd = jsonValueEnd(text, valueStart);
    JSON_PAIR_HEAD.lastIndex = valueEnd;
    if (valueEnd === valueStart || !isSecretJsonKey(m[1])) continue;
    spans.push([valueStart, valueEnd]);
  }
  return spans;
}

/** Replaces each span, spans that touch or overlap as one. */
function redactSpans(text: string, spans: Span[]): string {
  let out = "";
  let last = 0;
  let open: Span | undefined;
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    if (open && from <= open[1]) {
      open[1] = Math.max(open[1], to);
      continue;
    }
    if (open) {
      out += `${text.slice(last, open[0])}[REDACTED]`;
      last = open[1];
    }
    open = [from, to];
  }
  if (!open) return text;
  return `${out}${text.slice(last, open[0])}[REDACTED]${text.slice(open[1])}`;
}

/**
 * Where a quoted run that opens just before `from` ends: at its closing quote, else at the end of
 * its line, else at `limit`.
 */
function quotedRunEnd(text: string, from: number, quote: string, limit: number): number {
  let i = from;
  while (i < limit) {
    const c = text[i];
    if (c === quote || c === "\n") return i;
    i += c === "\\" && quote === '"' ? 2 : 1;
  }
  return limit;
}

/** A quote with the backslashes before it, or (with no `quote`) backslashes that escape no quote. */
interface Quote {
  quote: string;
  /** The quote and how deeply it is escaped: `"` and `\"` open and close different strings. */
  key: string;
  level: number;
  escaped: boolean;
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
  if (c !== '"' && c !== "'") return { quote: "", key: "", level: 0, escaped: false, end: at };
  // A `'` has no escaped form that opens a string of its own.
  const level = c === "'" ? 0 : escapeLevel(at - i);
  return { quote: c, key: `${level}${c}`, level, escaped: (at - i) % 2 === 1, end: at + 1 };
}

/** A quote that is only a character: `\'`, or the apostrophe inside a word. */
function isLiteralQuote(text: string, token: Quote): boolean {
  if (token.quote !== "'") return false;
  return token.escaped || (/[A-Za-z]/.test(text[token.end - 2] ?? "") && /[A-Za-z]/.test(text[token.end] ?? ""));
}

const QUOTE_OR_ESCAPE = /["'\\]/;

/**
 * The strings open around a position, read from the start of its line, outermost first. Quotes nest
 * (`"run 'a b'"`). `at` only grows from one call to the next, so the text is read once.
 */
function openStrings(text: string): (at: number) => readonly string[] {
  let i = 0;
  let open: string[] = [];
  return (at) => {
    while (i < at) {
      if (!QUOTE_OR_ESCAPE.test(text[i])) {
        if (text[i] === "\n") open = [];
        i += 1;
        continue;
      }
      const token = readQuote(text, i);
      const depth = open.indexOf(token.key);
      if (depth >= 0) open.length = depth;
      else if (token.quote && !isLiteralQuote(text, token)) open.push(token.key);
      i = token.end;
    }
    return open;
  };
}

/** Where a run opened by `opening` closes: the closing quote's first backslash and the end of it. */
type RunClose = { start: number; end: number };
type CloseFinder = (from: number, opening: Quote, around: readonly string[]) => RunClose | undefined;

/** Whether `token` ends a string that holds the run `opening` started, so the run cannot go past it. */
function endsOuterString(token: Quote, opening: Quote, around: readonly string[]): boolean {
  if (!token.quote) return false;
  return around.includes(token.key) || (token.quote === opening.quote && token.level < opening.level);
}

/** The same quote at the same escape level, on the same line. A failed search is not repeated. */
function closeFinder(text: string): CloseFinder {
  const noneBefore = new Map<string, number>();
  return (from, opening, around) => {
    if (from < (noneBefore.get(opening.key) ?? 0)) return undefined;
    let i = from;
    while (i < text.length && text[i] !== "\n") {
      if (!QUOTE_OR_ESCAPE.test(text[i])) {
        i += 1;
        continue;
      }
      const token = readQuote(text, i);
      if (token.key === opening.key) return { start: i, end: token.end };
      if (endsOuterString(token, opening, around)) break;
      i = token.end;
    }
    noneBefore.set(opening.key, i);
    return undefined;
  };
}

/** What may follow a quote that closes a string: whitespace, the text's end, or shell and code punctuation. */
const AFTER_CLOSING_QUOTE = /^[\s),;\]}|&<>.:]?$/;

/**
 * Whether the quote at `i` starts a quoted run of the value. It does not when a string open around it
 * is closed by it (`echo "TOKEN=abc" >> file`), nor, past the value's first character, when what
 * follows it is what follows a closing quote.
 */
function opensRun(text: string, valueStart: number, i: number, token: Quote, around: readonly string[]): boolean {
  if (!token.quote || isLiteralQuote(text, token) || around.includes(token.key)) return false;
  return i === valueStart || !AFTER_CLOSING_QUOTE.test(text.charAt(token.end));
}

interface Word {
  end: number;
  /** Where the last quoted run ends, or the word's start when it has none. */
  runsEnd: number;
  /** The run the word starts with, as `[inside, close]`. */
  first?: { inside: number; close: RunClose };
}

/**
 * The word from `valueStart`: up to whitespace, but for a quoted run that closes on its line, which
 * is taken whole. So it is never shorter than the run of non-whitespace.
 */
function readWord(text: string, valueStart: number, openAt: (at: number) => readonly string[], closeOf: CloseFinder): Word {
  const word: Word = { end: valueStart, runsEnd: valueStart };
  let i = valueStart;
  while (i < text.length && !/\s/.test(text[i])) {
    if (!QUOTE_OR_ESCAPE.test(text[i])) {
      i += 1;
      continue;
    }
    const token = readQuote(text, i);
    const around = token.quote ? openAt(i) : [];
    const close = opensRun(text, valueStart, i, token, around) ? closeOf(token.end, token, around) : undefined;
    if (close && i === valueStart) word.first = { inside: token.end, close };
    if (close) word.runsEnd = close.end;
    i = close ? close.end : token.end;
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
function secretSpan(text: string, valueStart: number, openAt: (at: number) => readonly string[], closeOf: CloseFinder): Span | undefined {
  const word = readWord(text, valueStart, openAt, closeOf);
  const end = valueEndOf(text, word, valueStart);
  if (end === valueStart) return undefined;
  if (word.first?.close.end !== end) return [valueStart, end];
  const { inside, close } = word.first;
  return inside === close.start ? undefined : [inside, close.start];
}

/**
 * `NAME=value` where the name holds a secret word, of any length. The name is matched on its own
 * and tested in code (`[A-Z0-9_]*KEYWORD[A-Z0-9_]*` backtracks quadratically on one long word),
 * and only a secret's value is consumed: a plain pair in front of a secret one (`a=1&token=x`)
 * must not swallow it. The value is the shell word that follows, so `NAME="two words"` and
 * `NAME="abc"tail` are each taken to their end.
 */
function assignmentSpans(text: string): Span[] {
  const spans: Span[] = [];
  let last = 0;
  const openAt = openStrings(text);
  const closeOf = closeFinder(text);
  for (const m of text.matchAll(/\b([A-Z0-9_]+)(\s*=\s*)/gi)) {
    const valueStart = m.index + m[0].length;
    if (valueStart < last || !ENV_SECRET_NAME.test(m[1])) continue;
    const span = secretSpan(text, valueStart, openAt, closeOf);
    if (!span) continue;
    spans.push(span);
    last = span[1];
  }
  return spans;
}

export function redactText(input: string): string {
  let s = String(input ?? "");
  s = s.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]");
  // A body cut before its END line (a long file read) is still a key.
  s = s.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/, "[REDACTED PRIVATE KEY]");
  s = s.replace(/\b(x-api-key\s*:\s*)[^\s'"]+/gi, "$1[REDACTED]");
  s = s.replace(/(--(?:password|passwd|pwd|token|secret|api-key)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s"']+)/gi, "$1[REDACTED]");
  // curl's `-u user:pass`; a bare `-u name` (git, sort) carries no password.
  s = s.replace(/(\s(?:-u|--user)\s+)(?:"[^"]*:[^"]*"|'[^']*:[^']*'|[^\s"':]+:[^\s"']+)/g, "$1[REDACTED]");
  s = s.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]");
  s = s.replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED]");
  s = s.replace(/\b(Authorization\s*:\s*(?:Bearer|Basic)\s+)[^\s,;]+/gi, "$1[REDACTED]");
  // Both rules read the same text, so neither can remove what the other goes by: a quoted assignment
  // can run over a later pair's key, and a pair's value can hold the name of an assignment.
  s = redactSpans(s, [...assignmentSpans(s), ...jsonPairSpans(s)]);
  s = s.replace(/\b((?:sk|pk|rk|xox[baprs]|gh[pousr]|glpat|hf|api)[-_][A-Za-z0-9._-]{8,})\b/g, "[REDACTED]");
  // The scheme is bounded: unbounded, a long run like `a.a.a.…` is rescanned from every `\b` in it.
  s = s.replace(/\b([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s/@:]+):([^\s/@]+)@/gi, "$1$2:[REDACTED]@");
  // `[ \t]*`, not `\s*`: a run of blank lines must not be matched from every one of its starts.
  s = s.replace(/^([ \t]*)([\w.-]+)([ \t]*:[ \t]*)[^\n#]+/gim, (whole, indent: string, name: string, colon: string) =>
    !/^authorization\b/i.test(name) && SECRET_KEY_RE.test(name) ? `${indent}${name}${colon}[REDACTED]` : whole);
  // The same rule after grep's `path:line:` (or `path-line-`, or a bare `line:`) prefix, which the rule
  // above, anchored at the line start, cannot see past. Every count is bounded: unbounded, a run of
  // `-123-` words backtracks the name at each of its starts.
  s = s.replace(/^((?:\S{1,200}?[:-])?\d{1,9}[:-][ \t]*)([\w.-]{1,100})([ \t]*:[ \t]*)[^\n#]+/gm, (whole, prefix: string, name: string, colon: string) =>
    !/^authorization\b/i.test(name) && SECRET_KEY_RE.test(name) ? `${prefix}${name}${colon}[REDACTED]` : whole);
  return s;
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

/** What kind of cut point `text[i]` is, or "" when it is none. */
function cutKind(text: string, i: number): "nl" | "sp" | "dl" | "" {
  const c = text[i];
  if (c === "\n") return "nl";
  if (c === " " || c === "\t") {
    // `name: value` and `NAME= value` keep their value with the name: a cut after the separator splits them.
    return text[i - 1] === ":" || text[i - 1] === "=" ? "" : "sp";
  }
  return CUT_DELIMITERS.has(c) ? "dl" : "";
}

/** The cut points from `from`. A quoted run is jumped whole, so a point inside a quoted value is not one. */
function cutPoints(text: string, from: number, limit: number, reach: number): CutPoints {
  const cuts: CutPoints = { newline: -1, space: -1, delimiter: -1, any: -1, after: -1 };
  for (let i = from; i < reach; i += 1) {
    const c = text[i];
    if (c === '"' || c === "'") {
      // Stop at the closing quote, or at the line break that ends an unclosed quote, which is a cut point of its own.
      const end = quotedRunEnd(text, i + 1, c, reach);
      i = text[end] === c ? end : end - 1;
      continue;
    }
    const kind = cutKind(text, i);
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

/** The last line break, space or delimiter before `limit`, quoted or not, else `limit` itself. */
function lastCutBefore(text: string, from: number, limit: number): number {
  const windowStart = Math.max(from, limit - REDACT_CUT_WINDOW);
  const found = { nl: -1, sp: -1, dl: -1 };
  for (let i = windowStart; i < limit; i += 1) {
    const kind = cutKind(text, i);
    if (kind) found[kind] = i + 1;
  }
  return [found.nl, found.sp, found.dl].find((p) => p >= 0) ?? limit;
}

/**
 * Where a chunk ends: after a line break, a space or a delimiter, the nearest to its end. A cut is
 * not taken inside a quoted value, since the seam sees only the redacted half of a value it splits.
 * Where there is no such point before the end, the first one after it is taken. Where there is none
 * at all, as in one long quoted string, the last one inside the quotes serves, so no word is split.
 */
function cutAt(text: string, from: number): number {
  const limit = Math.min(from + REDACT_CHUNK, text.length);
  if (limit === text.length) return limit;
  const reach = Math.min(text.length, from + REDACT_CUT_REACH);
  const cuts = cutPoints(text, from, limit, reach);
  const windowStart = limit - REDACT_CUT_WINDOW;
  // Compact JSON, minified output and base64 have neither a line break nor a space: a delimiter serves.
  for (const p of [cuts.newline, cuts.space, cuts.delimiter]) if (p >= windowStart) return p;
  if (cuts.any >= 0) return cuts.any;
  if (cuts.after >= 0) return cuts.after;
  return reach === text.length ? text.length : lastCutBefore(text, from, limit);
}

/**
 * `redactText` over a text of any length. `redactText` can backtrack badly on one huge run of
 * unbroken characters, so a long text is cut into chunks it handles in bounded time, after its
 * private-key blocks, the one secret that spans lines, are taken out whole. Cuts fall at a line
 * break, a space or a delimiter where the text has one; the text either side of every cut is then
 * redacted once more as a whole, so a secret on a cut is still found.
 */
export function redactLargeText(input: string): string {
  const text = String(input ?? "");
  if (text.length <= REDACT_CHUNK) return redactText(text);
  const withoutKeys = text.includes("PRIVATE KEY-----") ? redactPrivateKeys(text) : text;
  const pieces: string[] = [];
  let carry = "";
  for (let from = 0; from < withoutKeys.length;) {
    const to = cutAt(withoutKeys, from);
    const chunk = redactText(withoutKeys.slice(from, to));
    const current = redactText(carry + chunk.slice(0, REDACT_SEAM)) + chunk.slice(REDACT_SEAM);
    from = to;
    if (from >= withoutKeys.length) {
      pieces.push(current);
      break;
    }
    const keep = Math.max(0, current.length - REDACT_SEAM);
    pieces.push(current.slice(0, keep));
    carry = current.slice(keep);
  }
  return pieces.join("");
}
