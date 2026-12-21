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

/** Replaces the value of every pair whose key is a secret key, in text and in escaped text alike. */
function redactJsonPairs(text: string): string {
  let out = "";
  let last = 0;
  for (let m = JSON_PAIR_HEAD.exec(text); m; m = JSON_PAIR_HEAD.exec(text)) {
    const valueStart = m.index + m[0].length;
    const valueEnd = jsonValueEnd(text, valueStart);
    JSON_PAIR_HEAD.lastIndex = valueEnd;
    if (valueEnd === valueStart || !isSecretJsonKey(m[1])) continue;
    out += `${text.slice(last, valueStart)}[REDACTED]`;
    last = valueEnd;
  }
  return out + text.slice(last);
}

/**
 * Where a quoted value that opens just before `from` ends: at its closing quote, else at the end of
 * its line. Each call covers only text no later call will scan again, so a line costs one pass.
 */
function quotedValueEnd(text: string, from: number, quote: string): number {
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === quote || c === "\n") return i;
    i += c === "\\" && quote === '"' ? 2 : 1;
  }
  return text.length;
}

/** What may follow a quote that closes a string: whitespace, the text's end, or shell and code punctuation. */
const AFTER_CLOSING_QUOTE = /^[\s),;\]}|&<>]?$/;

/**
 * Which quote is open at `at`, reading its line as a shell would: `'`, `"`, or "" for none. `at` only
 * grows from one call to the next, so the text is read once.
 */
function quoteTracker(text: string): (at: number) => string {
  let i = 0;
  let open = "";
  return (at) => {
    for (; i < at; i += 1) {
      const c = text[i];
      if (c === "\n") open = "";
      else if (c === "\\" && open !== "'") i += 1;
      else if (c === open) open = "";
      else if (!open && (c === '"' || c === "'")) open = c;
    }
    return open;
  };
}

/**
 * Whether the quote at `i` closes a string opened before the value (`echo "TOKEN=abc" >> file`),
 * rather than opening a quoted run of its own. A value already redacted counts too: a chunk seam
 * reads it again without the string's opening quote.
 */
function closesOuterString(text: string, i: number, quoteAt: (at: number) => string): boolean {
  if (!AFTER_CLOSING_QUOTE.test(text.charAt(i + 1))) return false;
  return quoteAt(i) === text[i] || /\[REDACTED\]["']?$/.test(text.slice(Math.max(0, i - 11), i));
}

/**
 * End of the shell word that starts at `from`. Whitespace outside quotes ends it, and so does the
 * quote that closes a string around it. A quoted run is taken whole, so `"ab"cd` and `'a'\''b'` are
 * each one word. A quote left open runs to its line's end.
 */
function shellWordEnd(text: string, from: number, quoteAt: (at: number) => string): number {
  let i = from;
  while (i < text.length && !/\s/.test(text[i])) {
    const c = text[i];
    if (c !== '"' && c !== "'") {
      i += 1;
      continue;
    }
    if (i > from && closesOuterString(text, i, quoteAt)) break;
    const close = quotedValueEnd(text, i + 1, c);
    i = close < text.length && text[close] === c ? close + 1 : close;
  }
  return i;
}

/**
 * Where the word holding an assignment's value is read from, or undefined when there is no value.
 * A quote after `=` that matches one just before the name may close a string: with nothing running
 * on from it there is no value (`grep "TOKEN=" file`), else the value is what runs on.
 */
function valueWordStart(text: string, nameStart: number, valueStart: number, quoteAt: (at: number) => string): number | undefined {
  const quote = text[valueStart];
  if ((quote !== '"' && quote !== "'") || text[nameStart - 1] !== quote) return valueStart;
  if (AFTER_CLOSING_QUOTE.test(text.charAt(valueStart + 1))) return undefined;
  return quoteAt(valueStart) === quote ? valueStart + 1 : valueStart;
}

/** Whether `[from, end)` is exactly one quoted string. */
function isOneQuotedString(text: string, from: number, end: number): boolean {
  const quote = text[from];
  if (quote !== '"' && quote !== "'") return false;
  return end - from >= 2 && text[end - 1] === quote && quotedValueEnd(text, from + 1, quote) === end - 1;
}

/**
 * The part of an assignment's value to replace, as `[from, to)`, or undefined when there is nothing
 * to replace. A value that is exactly one quoted string keeps its quotes; an empty pair stays as it is.
 */
function secretSpan(text: string, nameStart: number, valueStart: number, quoteAt: (at: number) => string): [number, number] | undefined {
  const wordStart = valueWordStart(text, nameStart, valueStart, quoteAt);
  if (wordStart === undefined) return undefined;
  const end = shellWordEnd(text, wordStart, quoteAt);
  if (end === valueStart) return undefined;
  if (wordStart !== valueStart || !isOneQuotedString(text, valueStart, end)) return [valueStart, end];
  return end - valueStart === 2 ? undefined : [valueStart + 1, end - 1];
}

/**
 * `NAME=value` where the name holds a secret word, of any length. The name is matched on its own
 * and tested in code (`[A-Z0-9_]*KEYWORD[A-Z0-9_]*` backtracks quadratically on one long word),
 * and only a secret's value is consumed: a plain pair in front of a secret one (`a=1&token=x`)
 * must not swallow it. The value is the whole shell word that follows, so `NAME="two words"` and
 * `NAME="abc"tail` are each taken to their end.
 */
function redactAssignments(text: string): string {
  let out = "";
  let last = 0;
  const quoteAt = quoteTracker(text);
  for (const m of text.matchAll(/\b([A-Z0-9_]+)(\s*=\s*)/gi)) {
    const valueStart = m.index + m[0].length;
    if (valueStart < last || !ENV_SECRET_NAME.test(m[1])) continue;
    const span = secretSpan(text, m.index, valueStart, quoteAt);
    if (!span) continue;
    out += `${text.slice(last, span[0])}[REDACTED]`;
    last = span[1];
  }
  return out + text.slice(last);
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
  s = redactAssignments(s);
  s = s.replace(/\b((?:sk|pk|rk|xox[baprs]|gh[pousr]|glpat|hf|api)[-_][A-Za-z0-9._-]{8,})\b/g, "[REDACTED]");
  // The scheme is bounded: unbounded, a long run like `a.a.a.…` is rescanned from every `\b` in it.
  s = s.replace(/\b([a-z][a-z0-9+.-]{0,31}:\/\/)([^\s/@:]+):([^\s/@]+)@/gi, "$1$2:[REDACTED]@");
  s = redactJsonPairs(s);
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
function cutKind(text: string, i: number): string {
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
      const end = quotedValueEnd(text, i + 1, c);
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

/**
 * Where a chunk ends: after a line break, a space or a delimiter, the nearest to its end. A cut is
 * never taken inside a quoted value, since the seam sees only the redacted half of a value it splits.
 * Where there is no cut point before the end, the first one after it is taken, and failing that the
 * end itself.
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
  return reach === text.length ? text.length : limit;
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
