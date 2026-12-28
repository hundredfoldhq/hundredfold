/**
 * Tells whether a flag is `curl`'s, by what stands between it and the `curl` before it. An operator there starts
 * another command, unless the quotes or brackets around it close again before the flag, or do not pair up from it to
 * the flag. Where the two cannot be told apart, the flag is taken as curl's, so that its password is hidden.
 */

/** Curl's short flags that take no value, before a `u`: what follows is still `-u`'s. */
export const FLAGS_BEFORE_USER = "[#0-46:aBfgGiIjJklLMnNOpqRsSvVZ]";
const BUNDLED_USER = new RegExp(String.raw`(?<=\s|\\t)-${FLAGS_BEFORE_USER}{1,24}u`, "g");
/** A line break or tab as a string writes it, right before `-u` or `--user`: the option starts its line with no indent. */
const WRITTEN_BEFORE_USER = new RegExp(String.raw`(?<!\\)\\+[nrt](?=-(?:${FLAGS_BEFORE_USER}{0,24}u|-user(?![\w-])))`, "g");

/** What is read between a `curl` and a flag. */
const TOKEN = new RegExp(
  [
    String.raw`(?<curl>(?<=^|[^\w.-]|\\[nrt])curl(?:\.exe)?(?![\w.-]))`,
    // A line continuation, also PowerShell's and cmd's.
    String.raw`(?<!\\)(?:\\\\)*\\\r?\n|(?<=\s)[\x60^](?:\r?\n|\\{1,2}(?:r\\{1,2})?n)|(?<!\\)\\{3,}(?:r\\+)?n`,
    // An operator that is escaped, or in an expansion as `${A:-b;c}`.
    String.raw`(?<!\\)\\+[;|&()]|\$\{[^\s{}]{0,256}\}`,
    // Between two strings of a list or an object: the command's own string has ended, and another starts.
    String.raw`(?<!\\)\\*["']\s{0,8}[,:]\s{0,8}(?<field>\\*["'])`,
    // How a quote is written inside a `'...'` string.
    String.raw`(?<splice>'\\+''|'\\*"'\\*"')`,
    // An escaped apostrophe of a word, as `it\'s`.
    String.raw`(?<=[a-z])\\+'(?=(?:s|t|d|m|re|ve|ll)(?!\w))`,
    String.raw`(?<!\\)(?<quote>\\*["'])`,
    String.raw`(?<written>(?<!\\)\\{1,2}(?:r\\{1,2})?n)`,
    // Not a redirect's `&`.
    String.raw`(?<operator>[\n;|]|&&|(?<=\s)&(?!>)|(?<!>)&(?=\s))`,
    String.raw`(?<bracket>[()\x60])`,
  ].join("|"),
  "gi",
);

/** A Windows path up to one of its backslashes: `C:\new` holds no line break. */
const IN_WINDOWS_PATH = /(?:^|[^A-Za-z]|\\[nrt])[A-Za-z]:(?:\\+[^\s\\"']+)*$/;
const PATH_REACH = 256;

/** What a command starts with: no option. A line break before it is read by itself. */
const AT_COMMAND_NAME = /[^\S\n]*[^\s-]/y;

/** A bit for each kind of quote: by its character and the backslashes before it, of which more than 13 are read as 13. */
function quoteBit(quote: string): number {
  return 1 << (2 * Math.min(quote.length - 1, 13) + (quote.endsWith('"') ? 1 : 0));
}
const SPLICE_BIT = 1 << 28;
const BACKTICK_BIT = 1 << 29;

/** The text after a `curl`, up to the place that is read. */
interface Command {
  /** The quotes and backticks read an odd number of times. */
  unpaired: number;
  /** For each operator that may have started another command, what was unpaired there. */
  starts: number[];
  /** How many of `starts` have each value. */
  counts: Map<number, number>;
  /** The quote that is open, and how many `starts` there were before it. */
  quote: number;
  beforeQuote: number;
  beforeBacktick: number;
  /** How many `starts` there were before each open bracket. */
  brackets: number[];
  /** The quote of a later string that is open: `", "`. */
  field: number;
}

const newCommand = (): Command => ({ unpaired: 0, starts: [], counts: new Map(), quote: 0, beforeQuote: 0, beforeBacktick: 0, brackets: [], field: 0 });

function addStart(command: Command, text: string, end: number): void {
  AT_COMMAND_NAME.lastIndex = end;
  if (!AT_COMMAND_NAME.test(text)) return;
  command.starts.push(command.unpaired);
  command.counts.set(command.unpaired, (command.counts.get(command.unpaired) ?? 0) + 1);
}

/** Drops the operators after the first `kept`: what they stand in has closed. */
function dropStarts({ starts, counts }: Command, kept: number): void {
  while (starts.length > kept) {
    const start = starts.pop() ?? 0;
    counts.set(start, (counts.get(start) ?? 1) - 1);
  }
}

function readQuote(command: Command, bit: number): void {
  command.unpaired ^= bit;
  if (command.field === bit) command.field = 0;
  if (command.quote === 0) {
    command.quote = bit;
    command.beforeQuote = command.starts.length;
  } else if (command.quote === bit) {
    command.quote = 0;
    dropStarts(command, command.beforeQuote);
  }
}

function readBracket(command: Command, bracket: string, text: string, end: number): void {
  if (bracket === ")") dropStarts(command, command.brackets.pop() ?? 0);
  else if (bracket === "(") {
    command.brackets.push(command.starts.length);
    addStart(command, text, end);
  } else {
    command.unpaired ^= BACKTICK_BIT;
    if (command.unpaired & BACKTICK_BIT) {
      command.beforeBacktick = command.starts.length;
      addStart(command, text, end);
    } else dropStarts(command, command.beforeBacktick);
  }
}

/** Whether a quote is an escaped one after a word, as in `5\" disk`: with no string open there is none for it to close. */
function isInchMark({ quote }: Command, text: string, m: RegExpExecArray): boolean {
  return quote === 0 && m[0].startsWith("\\") && /\w/.test(text.charAt(m.index - 1)) && /[\s\\]/.test(text.charAt(m.index + m[0].length));
}

/** A splice is an apostrophe of the string that is open, or else a quote of a command that a string holds. */
function readSplice(command: Command): void {
  if (command.quote === 0 || command.quote === SPLICE_BIT) readQuote(command, SPLICE_BIT);
}

/** Whether a written break is one: it stands in a string, and not in a path. */
function isBreak(text: string, at: number, inString: boolean): boolean {
  return inString && !IN_WINDOWS_PATH.test(text.slice(Math.max(0, at - PATH_REACH), at));
}

function readToken(command: Command, m: RegExpExecArray, text: string, inString: boolean): void {
  const { quote, splice, field, written, operator, bracket } = m.groups ?? {};
  const end = m.index + m[0].length;
  if (quote) {
    if (!isInchMark(command, text, m)) readQuote(command, quoteBit(quote));
  } else if (splice) readSplice(command);
  else if (field) command.field = quoteBit(field);
  else if (bracket) readBracket(command, bracket, text, end);
  else if (operator || (written && isBreak(text, m.index, inString))) addStart(command, text, end);
}

/** Tells for a place in a text whether it is in a curl's command. */
export type CurlCommands = (at: number) => boolean;

/** Where the answer changes: at each of `places` it turns, from `false`. */
function turningPlaces(text: string): number[] {
  const places: number[] = [];
  let command: Command | undefined;
  let last = false;
  /** Whether the line has a quote before the command. Without one it stands in no string. */
  let quoted = false;
  let inString = false;
  for (const m of text.matchAll(TOKEN)) {
    if (m[0] === "\n") quoted = false;
    else quoted ||= /["']/.test(m[0]);
    if (m.groups?.curl) {
      command = newCommand();
      inString = quoted;
    } else if (command) readToken(command, m, text, inString);
    const isCurls = command !== undefined && command.field === 0 && !command.counts.get(command.unpaired);
    if (isCurls !== last) places.push(m.index + m[0].length);
    last = isCurls;
  }
  return places;
}

/** Reads `text` once, when it is first asked. */
export function curlCommands(text: string): CurlCommands {
  let places: number[] | undefined;
  return (at) => {
    places ??= /curl/i.test(text) ? turningPlaces(text) : [];
    let low = 0;
    let high = places.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (places[middle] <= at) low = middle + 1;
      else high = middle;
    }
    return low % 2 === 1;
  };
}

/** After a flag: a word that the string around it ends in, as in `"curl -su admin","time":"10:11"`. No password follows. */
const AT_ENDED_WORD = /\s{0,8}(?:(\\*["'])[^\s"':\\]{0,128}\1)?[^\s"':\\]{0,128}\\*["'](?=[\s,})\]]|$|:\\*["'])/y;

/** `text` with the flags that curl has bundled before a `u` blanked, so that `-sSu` reads as `-u`, and where each is. */
export function unbundled(text: string, isCurls: CurlCommands): { view: string; options: number[] } {
  const options: number[] = [];
  const view = text.replace(BUNDLED_USER, (flags, at: number) => {
    AT_ENDED_WORD.lastIndex = at + flags.length;
    if (!isCurls(at) || AT_ENDED_WORD.test(text)) return flags;
    options.push(at);
    return `${" ".repeat(flags.length - 2)}-u`;
  });
  return { view, options };
}

/**
 * `text` with each written line break or tab right before a `-u` blanked, so that the rules for a `-u` after a space
 * read it, and where each such option is. Read besides the text as it is, which other rules go by the breaks of.
 */
export function unindented(text: string): { view: string; options: number[] } {
  const options: number[] = [];
  const view = text.replace(WRITTEN_BEFORE_USER, (written, at: number) => {
    options.push(at + written.length);
    return " ".repeat(written.length);
  });
  return { view, options };
}

/** The end of a string and the next key of its object: `","time":`. */
const NEXT_KEY = /["']\s{0,8},\s{0,8}\\*["'][\w.-]{1,64}\\*["']\s{0,8}:/g;

/** Tells, asked in order, whether a place is past the string that holds the option before it, in a later field. */
export function pastNextKey(text: string, options: readonly number[]): (at: number) => boolean {
  const keys = [...text.matchAll(NEXT_KEY)].map((m) => m.index);
  let option = 0;
  let key = 0;
  return (at) => {
    while (option + 1 < options.length && options[option + 1] < at) option += 1;
    while (key < keys.length && keys[key] < options[option]) key += 1;
    return key < keys.length && keys[key] < at;
  };
}
