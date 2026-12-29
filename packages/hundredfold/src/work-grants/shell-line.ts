/**
 * A reader for the shell lines that can be wrapped.
 *
 * A wrapped line is handed whole to a new shell: the session's own (`bash` or `zsh`; where it has neither, `bash`,
 * then `sh`), or `bash` on a host with the `command` backend. What the agent's shell was given in its start-up files
 * (options, functions, aliases) is not there. What this has to do is follow a line far enough to say which commands
 * it runs and whether it moves or changes the agent's shell: simple commands joined by `&&`, `||`, `;`, `|` or newlines,
 * with quotes, escapes, comments, plain redirections and plain variables. Anything else (heredocs, substitutions,
 * background jobs, groups, keywords, builtins that act on the shell) is not read, and the caller leaves such a
 * line as typed.
 */

/** One simple command: its words with quoting removed, redirections left out. */
export type ShellCommand = string[];

interface Token {
  /** `word`, a command separator, or a redirection operator that takes a target. */
  kind: "word" | "separator" | "redirect";
  text: string;
  /** No part of the word was quoted or escaped. */
  bare: boolean;
}

interface Scan {
  line: string;
  at: number;
  tokens: Token[];
  word: string | null;
  bare: boolean;
  /** Where the last unquoted `*` stands, and whether two of them have stood side by side. */
  star: number;
  recursive: boolean;
}

/** Thrown for anything this reader does not take on. */
class Unread extends Error {}

const BLANK = /[ \t]/;
const OPERATOR_START = /[;&|<>()\n]/;
/** `${NAME}` and the POSIX operators on it. The many more `bash` has are not followed. */
const BRACED_VARIABLE = /^\$\{(#?)([A-Za-z_]\w*|\d+|[?#$!@*-])((?::?[-=?+]|##?|%%?)[^{}`$'"\\]*)?\}/;
const VARIABLE = /^\$([A-Za-z_]\w*)/;

function fail(): never {
  throw new Unread();
}

function add(scan: Scan, text: string, quoted = false): void {
  scan.word = (scan.word ?? "") + text;
  if (quoted) scan.bare = false;
}

function endWord(scan: Scan): void {
  if (scan.word !== null) scan.tokens.push({ kind: "word", text: scan.word, bare: scan.bare });
  scan.word = null;
  scan.bare = true;
}

/** How much of `rest`, which starts with `$`, is an expansion this follows: 0 for none. */
function variableLength(rest: string): number {
  const braced = BRACED_VARIABLE.exec(rest);
  const whole = (braced ?? VARIABLE.exec(rest))?.[0];
  if (whole === undefined) return /^\$[\d?#$!@*-]/.test(rest) ? 2 : 0;
  return whole.length;
}

/** A `$` expansion, kept as written. */
function readVariable(scan: Scan, quoted: boolean): void {
  const rest = scan.line.slice(scan.at);
  const length = variableLength(rest);
  // `$(`, `${x/a/b}`, `$'…'`, `$"…"` and `$[…]` are not taken on; a `$` alone is itself.
  const opens = /^\$[({['"]/.test(rest) && !(quoted && rest[1] === '"');
  if (length === 0 && opens) fail();
  add(scan, rest.slice(0, length || 1), quoted);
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
  if (!redirect || redirect.named) scan.tokens.push({ kind: redirect ? "redirect" : "separator", text, bare: true });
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
    if (char === "*") {
      scan.recursive ||= scan.star === scan.at - 1;
      scan.star = scan.at;
    }
    add(scan, char);
    scan.at += 1;
  }
}

function scanned(line: string): Scan {
  const scan: Scan = { line, at: 0, tokens: [], word: null, bare: true, star: -2, recursive: false };
  while (scan.at < line.length) readNext(scan);
  endWord(scan);
  return scan;
}

const tokenize = (line: string): Token[] => scanned(line).tokens;

/**
 * Whether a line that {@link readShellLine} reads has an unquoted `**`. `zsh` matches folders of any depth by it;
 * `bash` does so only with an option (`globstar`) that a new shell does not have, and quietly finds fewer files without.
 */
export const hasRecursiveGlob = (line: string): boolean => scanned(line).recursive;

/** Command words that are keywords, act on the engine's own shell, or are its functions. */
const NOT_A_SIMPLE_COMMAND: ReadonlySet<string> = new Set([
  "if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "coproc",
  "time", "!", "{", "}", "[[", "((", ".", "source", "eval", "exec", "shopt", "declare", "typeset", "local", "let", "pushd",
  "popd", "alias", "unalias", "builtin", "trap", "mapfile", "readarray", "disown", "nohup", "setsid", "wait", "fg", "bg",
  "jobs", "nvm", "conda",
]);

/** `NAME=value` in front of a command. */
export const ASSIGNMENT = /^[A-Za-z_]\w*=/;

function followed(words: readonly string[]): boolean {
  const name = words.find((word) => !ASSIGNMENT.test(word));
  return name === undefined || !NOT_A_SIMPLE_COMMAND.has(name);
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
  return commands && commands.every(followed) ? commands : null;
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
