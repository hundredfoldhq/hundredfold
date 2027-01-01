/**
 * Curl's `-u` where the command is a list of arguments, as `["curl", "-u", "name:password"]` or
 * `spawn("curl", ["-u", "name:password"])`. The option is found by itself, with the item after it, and is curl's
 * where a `curl` item stands before it: what is between may be any code, so it is not read. A list before its
 * command, as `{"args": [...], "command": "curl"}`, is read item by item. A call's input is read here as it is
 * structured too, before it is text: each of its strings is redacted on its own, where none says it is curl's.
 *
 * What is asked for as `wider` is added for a tool call's input, and for the last pass over a text: `-U` and
 * `--proxy-user` items, which take a name and password as `-u` does, and a command line that runs curl. Without it
 * the answers are those that the other text rules go by.
 */
import { curlCommands, FLAGS_BEFORE_USER } from "./redact-curl-words.js";

/** An item that is `curl`, or a path to it. */
export const CURL_ITEM = /(?<!\\)(\\*)(["'])(?:[^"'\n]{0,256}[/\\])?curl(?:\.exe)?\1\2/i;
/** `-u`, also behind other flags, or `--user`. */
const USER_NAME = String.raw`(?:-${FLAGS_BEFORE_USER}{0,24}u|--user)`;
/** What stands between two items, also with the line breaks that a string writes. */
export const BETWEEN_ITEMS = String.raw`(?:\s|\\+[nrt]){0,64},(?:\s|\\+[nrt]){0,64}`;
/** Such an option as an item, up to the text of the item after it, whose quote and its backslashes are captured. */
const USER_ITEM = new RegExp(String.raw`(?<!\\)(\\*)(["'\x60])${USER_NAME}\1\2${BETWEEN_ITEMS}[bBrRuUfF]{0,2}(\\*)(["'\x60])`, "g");
/** The same with the value in the item itself, up to that value. */
const GLUED_ITEM = new RegExp(String.raw`(?<!\\)(\\*)(["'\x60])(?:-${FLAGS_BEFORE_USER}{0,24}u|--user=)`, "g");
/** What can follow an item's closing quote. */
const AFTER_AN_ITEM = /(?:\s|\\+[nrt]){0,64}(?:$|[,\])}+%.;|:]|\\*["'\x60])/y;
/** What follows an item that is the key of an object's next pair, no value. */
const AFTER_KEY = /\s{0,8}:/y;
/** What stands between an item and the next string, also where the list ends. */
const ONLY_SEPARATORS = /^(?:[\s,;[\](){}]|\\+[nrt])*$/;
const ITEM_REACH = 8192;

function standsAt(pattern: RegExp, text: string, at: number): boolean {
  pattern.lastIndex = at;
  return pattern.test(text);
}

function slashesBefore(text: string, at: number): number {
  let start = at;
  while (text[start - 1] === "\\") start -= 1;
  return at - start;
}

/**
 * Where the text of a string from `from` ends, one whose quotes have `slashes` backslashes before them. A quote with
 * more is in the text, and one with fewer ends a string around this one. None where it does not end on its line.
 *
 * `pa\\'` is either all of an item that ends in a backslash, or `pa\'` as a string around the list writes it, with the
 * rest of the item to come. So such a quote is the end only where no certain one follows, or where that one opens the
 * next item.
 */
export function textEnd(text: string, from: number, quote: string, slashes: number): number | undefined {
  const reach = Math.min(text.length, from + ITEM_REACH);
  let likely: number | undefined;
  for (let i = from; i < reach && text[i] !== "\n"; i += 1) {
    if (text[i] !== quote) continue;
    const extra = slashesBefore(text, i) - slashes;
    if (extra < 0) break;
    if (extra === 0) return likely !== undefined && opensNextItem(text, likely + slashes + 1, i, slashes) ? likely : i - slashes;
    // The string's own backslashes come in pairs, at each level that it is escaped.
    if (extra % (2 * (slashes + 1)) === 0 && standsAt(AFTER_AN_ITEM, text, i + 1)) likely = i - slashes;
  }
  return likely;
}

/** Whether the quote at `at` opens an item after one that ended before `from`: only separators are between. */
function opensNextItem(text: string, from: number, at: number, slashes: number): boolean {
  return ONLY_SEPARATORS.test(text.slice(from, at - slashes)) && !standsAt(AFTER_AN_ITEM, text, at + 1);
}

/** Whether a value holds a password: something after its colon. */
export function holdsPassword(value: string): boolean {
  const colon = value.indexOf(":");
  return colon >= 0 && colon < value.length - 1;
}

/** The value from `from` as a range to hide, where it ends and holds a password. */
function valueSpan(text: string, from: number, quote: string, slashes: number): [number, number] | undefined {
  const to = textEnd(text, from, quote, slashes);
  if (to === undefined || !holdsPassword(text.slice(from, to))) return undefined;
  return standsAt(AFTER_KEY, text, to + slashes + 1) ? undefined : [from, to];
}

/** Spaces and line breaks, also as a string writes them. */
const GAP = String.raw`(?:\s|\\+[nrt]){0,64}`;
/** A key of an object, with its colon and what stands around that. */
const keyOf = (name: string): string => String.raw`(?:\\{0,16}["'])?(?:${name})(?:\\{0,16}["'])?\s{0,8}:${GAP}`;
const ARGS_NAMES = "args|argv|arguments";
/** The key of a list of arguments, up to inside its `[`. */
const ARGS_KEY = new RegExp(String.raw`(?<![\w-])${keyOf(ARGS_NAMES)}\[`, "gi");
/** What every such key has. Asked first: `ARGS_KEY` starts at any quote, which is slow over a long text that has none. */
const HAS_ARGS_KEY = new RegExp(String.raw`(?:${ARGS_NAMES})(?:\\{0,16}["'])?\s{0,8}:`, "i");
/** Whether a key is that of a command's arguments. */
export const ARGS_FIELD = new RegExp(`^(?:${ARGS_NAMES})$`, "i");
/** A comma, then the key of the next pair, which is captured. */
const NEXT_PAIR = new RegExp(String.raw`${GAP},${GAP}(?:\\{0,16}["'])?([\w-]{1,32})(?:\\{0,16}["'])?\s{0,8}:${GAP}`, "y");
/** The keys that name a command. A `file` is one only where it names curl. */
const COMMAND_KEY = /^(?:command|cmd|program|executable)$/i;
const FILE_KEY = /^file$/i;
const CURL_NAME = /^(?:[^"'\n]{0,256}[/\\])?curl(?:\.exe)?$/i;
/** A command line's quoted word. A quote that does not close is matched too, or each one would be read on to the end again. */
const QUOTED = /"(?:\\[\s\S]|[^"\\])*"?|'[^']*'?/g;
/** What ends one command of a line and starts the next, which is no redirect's `&`. */
const NEXT_IN_LINE = /&&|[;|\n()\x60]|(?<![>\d])&(?!>)/;
/** The word of a command that is curl. */
const CURL_WORD_ITEM = /^(?:.*[/\\])?curl(?:\.exe)?$/i;
/** A program that runs the rest of its command, or a shell's word that a command follows. */
const BEFORE_A_PROGRAM = /^(?:(?:.*[/\\])?(?:sudo|doas|env|nice|nohup|time|timeout|exec|command|stdbuf|setsid|xargs)|if|then|else|elif|do|while|until|!|\{)$/;
/** How many pairs can stand between a list and its command. */
const PAIRS_BETWEEN = 4;
const AT_GAP = new RegExp(GAP, "y");
const AT_NO_STRING = /-?[\d.]{1,32}|true|false|null|True|False|None/y;
/** An item that is `-u` or `--user`, and one that starts with it and its value. */
const WHOLE_USER = new RegExp(`^${USER_NAME}$`);
const STARTS_USER = new RegExp(String.raw`^(?:-${FLAGS_BEFORE_USER}{0,24}u|--user=)`);
/** The same with `-U` and `--proxy-user`. */
const WHOLE_ANY_USER = new RegExp(`^(?:-${FLAGS_BEFORE_USER}{0,24}[uU]|--(?:proxy-)?user)$`);
const STARTS_ANY_USER = new RegExp(`^(?:-${FLAGS_BEFORE_USER}{0,24}[uU]|--(?:proxy-)?user=)`);

function skip(pattern: RegExp, text: string, at: number): number {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : at;
}

/** The string or other plain value at `at`: its text's range, and where it ends. None for a list or an object. */
function readScalar(text: string, at: number): { from: number; to: number; end: number } | undefined {
  let quoteAt = at;
  while (text[quoteAt] === "\\") quoteAt += 1;
  const quote = text.charAt(quoteAt);
  if (quote !== '"' && quote !== "'") {
    const to = skip(AT_NO_STRING, text, at);
    return to === at ? undefined : { from: at, to, end: to };
  }
  const to = textEnd(text, quoteAt + 1, quote, quoteAt - at);
  return to === undefined ? undefined : { from: quoteAt + 1, to, end: to + quoteAt - at + 1 };
}

/** Whether the program of a command is curl: the first word past assignments, and past what runs the rest. */
function hasCurlProgram(words: readonly string[]): boolean {
  let wrapped = false;
  let afterOption = false;
  for (const word of words) {
    if (CURL_WORD_ITEM.test(word)) return true;
    const before = BEFORE_A_PROGRAM.test(word);
    wrapped ||= before;
    if (before || /^\w+=/.test(word)) afterOption = false;
    else if (!wrapped) return false;
    else if (word.startsWith("-")) afterOption = true;
    // A number, or one word after an option: its value. Any other is the program.
    else if (afterOption || /^\d/.test(word)) afterOption = false;
    else return false;
  }
  return false;
}

/**
 * Whether a command is curl's name, or a command line that runs curl and has no other command after it: the
 * arguments beside it are curl's.
 */
function runsCurl(value: unknown): boolean {
  if (typeof value !== "string" || !/curl/i.test(value)) return false;
  if (CURL_NAME.test(value)) return true;
  const words = value.replace(/\\\r?\n/g, " ").replace(QUOTED, (word) => {
    if (word.length < 2 || word.at(-1) !== word[0]) return word;
    return CURL_NAME.test(word.slice(1, -1)) ? "curl" : "word";
  });
  const runs = words.split(NEXT_IN_LINE).some((command) => hasCurlProgram(command.trim().split(/\s+/)));
  // Asked as for an option that is added to the line.
  return runs && curlCommands(`${value} -u`)(value.length + 1);
}

/** The text of a string that is written in `text` from `from`, with its escapes read, once for each level of them. */
function unwritten(text: string, from: number, to: number): string {
  let value = text.slice(from, to);
  for (let slashes = slashesBefore(text, from - 1); ; slashes >>= 1) {
    value = value.replace(/\\(["'\\/nrt])/g, (_, c: string) => (c === "n" ? "\n" : c === "t" ? "\t" : c === "r" ? "" : c));
    if (slashes === 0) return value;
  }
}

/** Whether a pair names curl as the command. A list does by an item, and a `file` by its name: neither is a command line. */
function pairRunsCurl(key: string, value: unknown): boolean {
  if (Array.isArray(value)) return (COMMAND_KEY.test(key) || FILE_KEY.test(key)) && value.some(isCurlName);
  return COMMAND_KEY.test(key) ? runsCurl(value) : FILE_KEY.test(key) && isCurlName(value);
}

/**
 * Whether a pair of `text` names curl: by curl's name alone, or with `wider` by a command line too, its value as it
 * is written or with the escapes of its string read.
 */
function writtenPairNamesCurl(text: string, key: string, { from, to }: { from: number; to: number }, wider: boolean): boolean {
  const written = text.slice(from, to);
  if (!wider) return (COMMAND_KEY.test(key) || FILE_KEY.test(key)) && isCurlName(written);
  return pairRunsCurl(key, written) || pairRunsCurl(key, unwritten(text, from, to));
}

/** Whether what follows a list at `at` names curl as its command. The first key that names a command tells. */
function namesCurlNext(text: string, at: number, wider: boolean): boolean {
  let from = at;
  for (let pairs = 0; pairs <= PAIRS_BETWEEN; pairs += 1) {
    NEXT_PAIR.lastIndex = from;
    const key = NEXT_PAIR.exec(text)?.[1];
    const value = key === undefined ? undefined : readScalar(text, NEXT_PAIR.lastIndex);
    if (key === undefined || !value) return false;
    const isCurl = writtenPairNamesCurl(text, key, value, wider);
    if (COMMAND_KEY.test(key) || isCurl) return isCurl;
    from = value.end;
  }
  return false;
}

/** The strings of the list that `from` is inside, and where reading it stopped: past its `]` when it `closed`. */
function readList(text: string, from: number): { items: [number, number][]; end: number; closed: boolean } {
  const items: [number, number][] = [];
  let i = from;
  for (;;) {
    i = skip(AT_GAP, text, i);
    if (text[i] === "]") return { items, end: i + 1, closed: true };
    const value = readScalar(text, i);
    if (!value) return { items, end: i + 1, closed: false };
    if (value.from > i) items.push([value.from, value.to]);
    i = value.end;
    i = skip(AT_GAP, text, i);
    if (text[i] === ",") i += 1;
    else if (text[i] !== "]") return { items, end: i, closed: false };
  }
}

/** A command's key, up to its value. */
const COMMAND_PAIR = new RegExp(`(?<![\\w-])${keyOf("command|cmd|program|executable")}`, "gi");

/** The passwords in the list of arguments that follows a command at `at`, in the same object. */
function argsAfterSpans(text: string, at: number, read: ItemsReader): [number, number][] {
  let from = at;
  for (let pairs = 0; pairs <= PAIRS_BETWEEN; pairs += 1) {
    NEXT_PAIR.lastIndex = from;
    const key = NEXT_PAIR.exec(text)?.[1];
    if (key === undefined) break;
    const valueAt = NEXT_PAIR.lastIndex;
    if (ARGS_FIELD.test(key) && text[valueAt] === "[") return read(text, readList(text, valueAt + 1).items);
    const value = readScalar(text, valueAt);
    if (!value) break;
    from = value.end;
  }
  return [];
}

/** Which of curl's arguments hold a password, and from which character of each. */
function passwordPlaces(items: readonly string[], wider = false): [index: number, from: number][] {
  const [whole, starts] = wider ? [WHOLE_ANY_USER, STARTS_ANY_USER] : [WHOLE_USER, STARTS_USER];
  const places: [number, number][] = [];
  items.forEach((item, i) => {
    if (whole.test(item)) {
      if (holdsPassword(items[i + 1] ?? "")) places.push([i + 1, 0]);
      return;
    }
    const option = starts.exec(item)?.[0];
    if (option && holdsPassword(item.slice(option.length))) places.push([i, option.length]);
  });
  return places;
}

/** What a list of curl's arguments, by the ranges of its items, has to hide. */
export type ItemsReader = (text: string, items: readonly [number, number][]) => [number, number][];

/** The passwords among the items of a list of curl's arguments. */
function itemSpans(text: string, items: readonly [number, number][]): [number, number][] {
  const places = passwordPlaces(items.map(([from, to]) => text.slice(from, to)));
  return places.map(([i, at]) => [items[i][0] + at, items[i][1]]);
}

export const isCurlName = (value: unknown): boolean => typeof value === "string" && CURL_NAME.test(value);

/**
 * `list` with curl's passwords hidden: those after its `curl` item, or anywhere in it where the object around it
 * names curl as the command of these arguments.
 */
export function redactCurlItems(list: unknown[], allCurls = false, wider = false): unknown[] {
  const first = allCurls ? 0 : list.findIndex(isCurlName);
  if (first < 0) return list;
  const out = [...list];
  const items = list.map((item, i) => (i >= first && typeof item === "string" ? item : ""));
  for (const [i, at] of passwordPlaces(items, wider)) out[i] = `${items[i].slice(0, at)}[REDACTED]`;
  return out;
}

/** Whether an object names curl as its command, alone or in a list, by the keys that the same object as text is read by. */
export function namesCurl(fields: Record<string, unknown>, wider = false): boolean {
  return Object.entries(fields).some(([key, value]) =>
    wider ? pairRunsCurl(key, value) : (COMMAND_KEY.test(key) || FILE_KEY.test(key)) && [value].flat().some(isCurlName),
  );
}

/**
 * The passwords of curl's `-u` in lists of arguments that stand before their command, as ranges to hide, or what else
 * `read` finds in them.
 */
export function curlListFirstSpans(text: string, wider = false, read: ItemsReader = itemSpans): [number, number][] {
  if (!HAS_ARGS_KEY.test(text)) return [];
  const spans: [number, number][] = [];
  let done = 0;
  for (const m of text.matchAll(ARGS_KEY)) {
    if (m.index < done) continue;
    const list = readList(text, m.index + m[0].length);
    done = list.end;
    // One by one: a long list has more spans than one call takes arguments.
    if (list.closed && namesCurlNext(text, list.end, wider)) for (const span of read(text, list.items)) spans.push(span);
  }
  return spans;
}

/** What `read` finds, by default passwords, in the lists of arguments beside a command line in `text` that runs curl. */
export function commandLineSpans(text: string, read: ItemsReader = itemSpans): [number, number][] {
  if (!/curl/i.test(text) || !HAS_ARGS_KEY.test(text)) return [];
  const spans = curlListFirstSpans(text, true, read);
  for (const m of text.matchAll(COMMAND_PAIR)) {
    const value = readScalar(text, m.index + m[0].length);
    if (!value || !runsCurl(unwritten(text, value.from, value.to))) continue;
    for (const span of argsAfterSpans(text, value.end, read)) spans.push(span);
  }
  return spans;
}

/** The passwords of curl's `-u` in the lists of arguments of `text`, as ranges to hide, in order. */
export function curlListSpans(text: string): [number, number][] {
  const curl = CURL_ITEM.exec(text)?.index;
  if (curl === undefined) return [];
  const spans: [number, number][] = [];
  const add = (pattern: RegExp, slashes: number, quote: number): void => {
    for (const m of text.matchAll(pattern)) {
      if (m.index < curl) continue;
      const span = valueSpan(text, m.index + m[0].length, m[quote], m[slashes].length);
      if (span) spans.push(span);
    }
  };
  add(USER_ITEM, 3, 4);
  add(GLUED_ITEM, 1, 2);
  return spans.sort((a, b) => a[0] - b[0]);
}
