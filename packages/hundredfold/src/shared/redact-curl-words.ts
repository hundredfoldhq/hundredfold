/**
 * Tells whether a flag is `curl`'s, by what stands between it and the `curl` before it. An operator there starts
 * another command only if the quotes and brackets from it to the flag pair up: one with an unpaired quote after it
 * stands inside a quoted argument. Where the two cannot be told apart, the flag is taken as curl's, so that its
 * password is hidden.
 */

/** Curl's short flags that take no value, before a `u`: what follows is still `-u`'s. */
const BUNDLED_USER = /(?<=\s|\\t)-[#0-46:aBfgGiIjJklLMnNOpqRsSvVZ]{1,24}u/g;

/** What is read between a `curl` and a flag. A redirect's `&` and a line continuation, also PowerShell's and cmd's, are no operator. */
const TOKEN = new RegExp(
  [
    String.raw`(?<curl>(?<=^|[^\w.-]|\\[nrt])curl(?:\.exe)?(?![\w.-]))`,
    String.raw`(?<skip>(?<!\\)(?:\\\\)*\\\r?\n|(?<=\s)[\x60^](?:\r?\n|\\{1,2}(?:r\\{1,2})?n)|(?<!\\)\\{3,}(?:r\\+)?n)`,
    // Between two strings of a list or an object: the command's own string has ended.
    String.raw`(?<field>(?<!\\)\\*["']\s{0,8}[,:]\s{0,8}\\*["'])`,
    String.raw`(?<!\\)(?<quote>\\*["']|\x60)`,
    String.raw`(?<written>(?<!\\)\\{1,2}(?:r\\{1,2})?n)`,
    String.raw`(?<operator>[\n;|]|&&|(?<=\s)&(?!>)|(?<!>)&(?=\s))`,
    String.raw`(?<bracket>[()])`,
  ].join("|"),
  "gi",
);

/** A Windows path up to one of its backslashes: `C:\new` holds no line break. */
const IN_WINDOWS_PATH = /(?:^|[^A-Za-z]|\\[nrt])[A-Za-z]:(?:\\+[^\s\\"']+)*$/;
const PATH_REACH = 256;

/** What a command starts with: no option. */
const AT_COMMAND_NAME = /\s*[^\s-]/y;

/** How many tokens before a flag are read. */
const TOKEN_REACH = 1024;

type Kind = "curl" | "quote" | "operator" | "(" | ")";

interface Token {
  kind: Kind;
  end: number;
  /** For a quote, which of its kind: by its character and the backslashes before it. A backtick is one too. */
  key: string;
}

function tokenKind(text: string, m: RegExpExecArray): Kind | undefined {
  const { curl, quote, field, written, operator, bracket } = m.groups ?? {};
  if (curl) return "curl";
  if (quote) return "quote";
  if (field || operator) return "operator";
  if (written) return IN_WINDOWS_PATH.test(text.slice(Math.max(0, m.index - PATH_REACH), m.index)) ? undefined : "operator";
  return bracket as Kind | undefined;
}

function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const kind = tokenKind(text, m);
    if (kind) tokens.push({ kind, end: m.index + m[0].length, key: kind === "quote" ? m[0] : "" });
  }
  return tokens;
}

/** Whether the command that starts at `from` has a name before the flag at `at`. */
function hasName(text: string, from: number, at: number): boolean {
  AT_COMMAND_NAME.lastIndex = from;
  return AT_COMMAND_NAME.test(text) && AT_COMMAND_NAME.lastIndex <= at;
}

/** What stands unpaired between a place and the flag after it. */
interface Unpaired {
  quotes: Set<string>;
  closing: number;
}

/** Counts a quote or a bracket. Says whether it is a `(` that nothing closes, which starts a command as an operator does. */
function pairUp(unpaired: Unpaired, { kind, key }: Token): boolean {
  if (kind === "quote" && !unpaired.quotes.delete(key)) unpaired.quotes.add(key);
  if (kind === ")") unpaired.closing += 1;
  if (kind !== "(") return false;
  if (unpaired.closing === 0) return true;
  unpaired.closing -= 1;
  return false;
}

/** Whether the flag at `at`, with `count` of the `tokens` before it, is a curl's. */
function followsCurl(text: string, tokens: readonly Token[], count: number, at: number): boolean {
  const unpaired: Unpaired = { quotes: new Set(), closing: 0 };
  for (let i = count - 1; i >= Math.max(0, count - TOKEN_REACH); i -= 1) {
    const token = tokens[i];
    // An unpaired backtick opens a command of its own after this curl.
    if (token.kind === "curl") return !unpaired.quotes.has("`");
    const startsCommand = pairUp(unpaired, token) || token.kind === "operator";
    if (startsCommand && unpaired.closing === 0 && unpaired.quotes.size === 0 && hasName(text, token.end, at)) return false;
  }
  return false;
}

/** Tells for any place in `text` whether it is in a curl's command. */
export function curlCommands(text: string): (at: number) => boolean {
  let tokens: Token[] | undefined;
  let known: { count: number; isCurls: boolean } | undefined;
  return (at) => {
    tokens ??= tokensOf(text);
    let low = 0;
    let high = tokens.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tokens[middle].end <= at) low = middle + 1;
      else high = middle;
    }
    // Flags with nothing between them are one command's.
    if (known?.count !== low) known = { count: low, isCurls: followsCurl(text, tokens, low, at) };
    return known.isCurls;
  };
}

/** After a flag: a word that the string around it ends in, as in `"curl -su admin","time":"10:11"`. No password follows. */
const AT_ENDED_WORD = /\s{0,8}(?:(\\*["'])[^\s"':\\]{0,128}\1)?[^\s"':\\]{0,128}\\*["'](?=[\s,})\]]|$|:\\*["'])/y;

/** `text` with the flags that curl has bundled before a `u` blanked, so that `-sSu` reads as `-u`, and where each is. */
export function unbundled(text: string): { view: string; options: number[] } {
  const isCurls = curlCommands(text);
  const options: number[] = [];
  const view = text.replace(BUNDLED_USER, (flags, at: number) => {
    AT_ENDED_WORD.lastIndex = at + flags.length;
    if (!isCurls(at) || AT_ENDED_WORD.test(text)) return flags;
    options.push(at);
    return `${" ".repeat(flags.length - 2)}-u`;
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
