/**
 * A reader for the shell lines that are safe to hand to another shell whole.
 *
 * Automatic wrapping runs an agent's line through `bash -c`, or `sh -c` where a
 * host has no `bash`, while the engine would have run it in `bash` or `zsh`. So
 * this reads only what means the same to all of them: simple commands joined by
 * `&&`, `||`, `;`, `|` or newlines, with quotes, escapes, comments, plain
 * redirections and plain variables. Anything else (heredocs, substitutions,
 * background jobs, groups, keywords, `bash` syntax) is not read, and the caller
 * leaves such a line as typed.
 */

/** One simple command: its words with quoting removed, redirections left out. */
export type ShellCommand = string[];

interface Token {
  /** `word`, a command separator, or a redirection operator that takes a target. */
  kind: "word" | "separator" | "redirect";
  text: string;
  /** No part of the word was quoted or escaped. */
  bare: boolean;
  /** The word with everything quoted, escaped or expanded blanked out: what a pattern can act on. */
  plain: string;
}

interface Scan {
  line: string;
  at: number;
  tokens: Token[];
  word: string | null;
  bare: boolean;
  plain: string;
}

/** Thrown for anything this reader does not take on. */
class Unread extends Error {}

const BLANK = /[ \t]/;
const OPERATOR_START = /[;&|<>()\n]/;
/** Shell variables that only `bash` or `zsh` set. */
const SHELL_ONLY_VARIABLE = /^(?:BASH.*|PIPESTATUS|FUNCNAME|RANDOM|SECONDS|EPOCH.*|OSTYPE|HOSTNAME|HOSTTYPE|MACHTYPE|UID|EUID|GROUPS|SHLVL|DIRSTACK|pipestatus)$/;
/** `${NAME}` and the POSIX operators on it; `bash` has many more. */
const BRACED_VARIABLE = /^\$\{(#?)([A-Za-z_]\w*|\d+|[?#$!@*-])((?::?[-=?+]|##?|%%?)[^{}`$'"\\]*)?\}/;
const VARIABLE = /^\$([A-Za-z_]\w*)/;

function fail(): never {
  throw new Unread();
}

function add(scan: Scan, text: string, quoted = false, literal = !quoted): void {
  scan.word = (scan.word ?? "") + text;
  scan.plain += literal ? text : "\0";
  if (quoted) scan.bare = false;
}

function endWord(scan: Scan): void {
  if (scan.word !== null) scan.tokens.push({ kind: "word", text: scan.word, bare: scan.bare, plain: scan.plain });
  scan.word = null;
  scan.bare = true;
  scan.plain = "";
}

/** How much of `rest`, which starts with `$`, is an expansion that reads the same in every shell: 0 for none. */
function variableLength(rest: string): number {
  const braced = BRACED_VARIABLE.exec(rest);
  const [whole, name] = braced ? [braced[0], braced[2]] : (VARIABLE.exec(rest) ?? []);
  if (whole === undefined) return /^\$[\d?#$!@*-]/.test(rest) ? 2 : 0;
  if (SHELL_ONLY_VARIABLE.test(name!)) fail();
  return whole.length;
}

/** A `$` expansion, kept as written. */
function readVariable(scan: Scan, quoted: boolean): void {
  const rest = scan.line.slice(scan.at);
  const length = variableLength(rest);
  // `$(`, `${x/a/b}`, `$'…'`, `$"…"` and `$[…]` are not taken on; a `$` alone is itself.
  const opens = /^\$[({['"]/.test(rest) && !(quoted && rest[1] === '"');
  if (length === 0 && opens) fail();
  add(scan, rest.slice(0, length || 1), quoted, false);
  scan.at += length || 1;
}

function readSingleQuoted(scan: Scan): void {
  const end = scan.line.indexOf("'", scan.at + 1);
  if (end < 0) fail();
  add(scan, scan.line.slice(scan.at + 1, end), true);
  scan.at = end + 1;
}

function readDoubleQuoted(scan: Scan): void {
  add(scan, "", true);
  for (scan.at += 1; scan.at < scan.line.length; ) {
    const char = scan.line[scan.at]!;
    if (char === '"') {
      scan.at += 1;
      return;
    }
    if (char === "`") fail();
    else if (char === "$") readVariable(scan, true);
    else if (char === "\\") readEscape(scan, /["\\$`\n]/);
    else {
      add(scan, char, true);
      scan.at += 1;
    }
  }
  fail();
}

/** A backslash: it escapes the next character if `escapable`, and a newline is joined away. */
function readEscape(scan: Scan, escapable?: RegExp): void {
  const next = scan.line[scan.at + 1];
  if (next === undefined) fail();
  if (next !== "\n") add(scan, escapable && !escapable.test(next) ? `\\${next}` : next, true);
  scan.at += 2;
}

/** Heredocs, process substitution, `&>`, `|&`, `;;`, groups and `>&file` are not taken on. */
const REFUSED_OPERATOR = /^(?:<<|[<>]\(|&>|\|&|;;|[()]|[<>]&(?![\d-]))/;

/** `2>&1`, `>&-` and the like: they name no file. */
function duplicateAt(rest: string): string | undefined {
  const duplicate = /^[<>]&(?:\d+|-)(?=$|[\s;&|<>()])/.exec(rest)?.[0];
  if (!duplicate && /^[<>]&/.test(rest)) fail();
  return duplicate;
}

/** The redirection at the start of `rest`, if it is one, with whether it names a file. */
function redirectAt(rest: string): { text: string; named: boolean } | undefined {
  const duplicate = duplicateAt(rest);
  if (duplicate) return { text: duplicate, named: false };
  const text = /^(?:>>|>\||<>|>|<)/.exec(rest)?.[0];
  return text ? { text, named: true } : undefined;
}

/** A file descriptor number written against a redirection belongs to it, not to the command. */
function dropDescriptor(scan: Scan): void {
  if (scan.word === null || !scan.bare || !/^\d+$/.test(scan.word)) return;
  scan.word = null;
  scan.plain = "";
}

/** The separator or redirection at `scan.at`. */
function readOperator(scan: Scan): void {
  const rest = scan.line.slice(scan.at);
  if (REFUSED_OPERATOR.test(rest)) fail();
  const redirect = redirectAt(rest);
  if (redirect) dropDescriptor(scan);
  endWord(scan);
  // A single `&` starts a background job, and matches nothing here.
  const text = redirect?.text ?? /^(?:&&|\|\||[;|\n])/.exec(rest)?.[0] ?? fail();
  if (!redirect || redirect.named) scan.tokens.push({ kind: redirect ? "redirect" : "separator", text, bare: true, plain: text });
  scan.at += text.length;
}

/** What reads on from a character that is more than itself. */
const READERS: ReadonlyMap<string, (scan: Scan) => void> = new Map([
  ["'", readSingleQuoted],
  ['"', readDoubleQuoted],
  ["$", (scan: Scan) => readVariable(scan, false)],
  ["\\", (scan: Scan) => readEscape(scan)],
  ["`", () => fail()],
  ["\r", () => fail()],
]);

function readComment(scan: Scan): void {
  const end = scan.line.indexOf("\n", scan.at);
  scan.at = end < 0 ? scan.line.length : end;
}

function readNext(scan: Scan): void {
  const char = scan.line[scan.at]!;
  const reader = READERS.get(char);
  if (reader) reader(scan);
  else if (BLANK.test(char)) {
    endWord(scan);
    scan.at += 1;
  } else if (char === "#" && scan.word === null) readComment(scan);
  else if (OPERATOR_START.test(char)) readOperator(scan);
  else {
    add(scan, char);
    scan.at += 1;
  }
}

function tokenize(line: string): Token[] {
  const scan: Scan = { line, at: 0, tokens: [], word: null, bare: true, plain: "" };
  while (scan.at < line.length) readNext(scan);
  endWord(scan);
  return scan.tokens;
}

/** Brace expansion means something else to `dash`, and a recursive glob to `zsh`. */
const SHELL_ONLY_PATTERN = /\{[^}]*(?:,|\.\.)[^}]*\}|\*\*/;
/** Command words that are keywords, or act on the engine's own shell, or that `sh` does not have. */
const NOT_A_SIMPLE_COMMAND: ReadonlySet<string> = new Set([
  "if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "coproc",
  "time", "!", "{", "}", "[[", "((", ".", "source", "eval", "exec", "shopt", "declare", "typeset", "local", "let", "pushd",
  "popd", "alias", "unalias", "builtin", "trap", "mapfile", "readarray", "disown", "nohup", "setsid", "wait", "fg", "bg",
  "jobs", "nvm", "conda",
]);
/** An `echo` whose output depends on which shell's `echo` it is. */
function echoDiffers(args: readonly string[]): boolean {
  const end = args.findIndex((arg) => !/^-[neE]+$/.test(arg));
  const options = end < 0 ? args : args.slice(0, end);
  return options.some((option) => /[eE]/.test(option)) || args.some((arg) => arg.includes("\\"));
}

/** `NAME=value` in front of a command. */
export const ASSIGNMENT = /^[A-Za-z_]\w*=/;

function meansTheSameInSh(words: readonly string[]): boolean {
  const first = words.findIndex((word) => !ASSIGNMENT.test(word));
  if (first < 0) return !words.some((word) => /^[A-Za-z_]\w*\+=/.test(word));
  const [name, ...args] = words.slice(first) as [string, ...string[]];
  if (NOT_A_SIMPLE_COMMAND.has(name) || /^[A-Za-z_]\w*\+=/.test(name)) return false;
  if (name === "set") return !args.some((arg) => /^[-+][A-Za-z]*o/.test(arg));
  if (name === "[" || name === "test") return !args.includes("==") && !args.includes("=~");
  if (name === "echo") return !echoDiffers(args);
  return true;
}

interface Gathering {
  commands: ShellCommand[];
  words: string[];
  redirected: boolean;
  /** The last separator still wants a command after it. */
  open: boolean;
}

/** Ends the command in hand at a separator. False for an empty one that is not just a new line. */
function endCommand(gathering: Gathering, separator: string): boolean {
  // Blank lines, and a new line after `&&`, `||` or `|`, are nothing.
  if (gathering.words.length === 0 && !gathering.redirected) return separator === "\n";
  gathering.commands.push(gathering.words);
  gathering.words = [];
  gathering.redirected = false;
  gathering.open = separator === "&&" || separator === "||" || separator === "|";
  return true;
}

/** Adds `token` to the command in hand: how many tokens it used, or 0 when the line is not one to read. */
function gather(gathering: Gathering, token: Token, next: Token | undefined): number {
  if (token.kind === "separator") return endCommand(gathering, token.text) ? 1 : 0;
  if (token.kind === "redirect") {
    gathering.redirected = true;
    return next?.kind === "word" ? 2 : 0;
  }
  if (SHELL_ONLY_PATTERN.test(token.plain)) return 0;
  gathering.words.push(token.text);
  gathering.open = false;
  return 1;
}

function commandsOf(tokens: readonly Token[]): ShellCommand[] | null {
  const gathering: Gathering = { commands: [], words: [], redirected: false, open: false };
  for (let at = 0; at < tokens.length; ) {
    const used = gather(gathering, tokens[at]!, tokens[at + 1]);
    if (used === 0) return null;
    at += used;
  }
  if (gathering.words.length > 0 || gathering.redirected) gathering.commands.push(gathering.words);
  return gathering.open && gathering.words.length === 0 ? null : gathering.commands;
}

/** The simple commands of `line`, or null when it is not one this reader takes on. */
export function readShellLine(line: string): ShellCommand[] | null {
  let tokens: Token[];
  try {
    tokens = tokenize(line);
  } catch (error) {
    if (error instanceof Unread) return null;
    throw error;
  }
  const commands = commandsOf(tokens);
  return commands && commands.every(meansTheSameInSh) ? commands : null;
}

/**
 * Whether `&&` and `|` alone join the commands of a line that {@link readShellLine} reads, as what comes after them
 * is skipped with what comes before. A new line directly after one of them only carries the line on.
 */
export function joinsOnlyByAndOrPipe(line: string): boolean {
  // True at the start: the line may itself follow a `&&`.
  let carriesOn = true;
  let ended = false;
  for (const token of tokenize(line)) {
    if (token.kind !== "separator") {
      if (ended) return false;
      carriesOn = false;
    } else if (token.text === "&&" || token.text === "|") carriesOn = true;
    else if (token.text !== "\n" || !carriesOn) ended = true;
  }
  return true;
}

/** `word` as one word of a POSIX shell line. */
export function shellQuoteWord(word: string): string {
  return /^[\w\-./:@%+=,]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}
