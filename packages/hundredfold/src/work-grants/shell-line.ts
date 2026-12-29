/**
 * A reader for the shell lines that are safe to hand to `sh -c` whole.
 *
 * Automatic wrapping runs an agent's line through `sh`, which on Linux is
 * usually `dash`, while the engine would have run it in `bash` or `zsh`. So this
 * reads only what means the same to all of them: simple commands joined by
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
}

interface Scan {
  line: string;
  at: number;
  tokens: Token[];
  word: string | null;
  bare: boolean;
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

function add(scan: Scan, text: string, quoted = false): void {
  scan.word = (scan.word ?? "") + text;
  if (quoted) scan.bare = false;
}

function endWord(scan: Scan): void {
  if (scan.word !== null) scan.tokens.push({ kind: "word", text: scan.word, bare: scan.bare });
  scan.word = null;
  scan.bare = true;
}

/** A `$` expansion that reads the same in every shell, kept as written. */
function readVariable(scan: Scan, quoted: boolean): void {
  const rest = scan.line.slice(scan.at);
  const braced = BRACED_VARIABLE.exec(rest);
  const named = VARIABLE.exec(rest);
  const name = braced?.[2] ?? named?.[1];
  if (name && SHELL_ONLY_VARIABLE.test(name)) fail();
  const length = braced?.[0].length ?? named?.[0].length ?? (/^\$[\d?#$!@*-]/.test(rest) ? 2 : 0);
  // `$(`, `${x/a/b}`, `$'…'`, `$"…"` and `$[…]` are not taken on; a `$` alone is itself.
  if (length === 0 && /^\$[({['"]/.test(rest) && !(quoted && rest[1] === '"')) fail();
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

/** The separator or redirection at `scan.at`. */
function readOperator(scan: Scan): void {
  const rest = scan.line.slice(scan.at);
  // Heredocs, process substitution, `&>`, `|&`, `;;`, groups and `>&file` are not taken on.
  if (/^(?:<<|[<>]\(|&>|\|&|;;|[()]|>&(?![\d-])|<&(?![\d-]))/.test(rest)) fail();
  const duplicate = /^[<>]&(?:\d+|-)(?=$|[\s;&|<>()])/.exec(rest)?.[0];
  if (!duplicate && /^[<>]&/.test(rest)) fail();
  // A file descriptor number written against the operator belongs to it, not to the command.
  const redirect = duplicate ?? /^(?:>>|>\||<>|>|<)/.exec(rest)?.[0];
  if (redirect && scan.word !== null && scan.bare && /^\d+$/.test(scan.word)) scan.word = null;
  endWord(scan);
  if (duplicate) {
    scan.at += duplicate.length;
    return;
  }
  const text = redirect ?? /^(?:&&|\|\||[;|\n])/.exec(rest)?.[0];
  // A single `&` starts a background job.
  if (!text) fail();
  scan.tokens.push({ kind: redirect ? "redirect" : "separator", text, bare: true });
  scan.at += text.length;
}

function readNext(scan: Scan): void {
  const char = scan.line[scan.at]!;
  if (BLANK.test(char)) {
    endWord(scan);
    scan.at += 1;
  } else if (char === "#" && scan.word === null) {
    const end = scan.line.indexOf("\n", scan.at);
    scan.at = end < 0 ? scan.line.length : end;
  } else if (OPERATOR_START.test(char)) readOperator(scan);
  else if (char === "'") readSingleQuoted(scan);
  else if (char === '"') readDoubleQuoted(scan);
  else if (char === "$") readVariable(scan, false);
  else if (char === "\\") readEscape(scan);
  else if (char === "`" || char === "\r") fail();
  else {
    add(scan, char);
    scan.at += 1;
  }
}

function tokenize(line: string): Token[] {
  const scan: Scan = { line, at: 0, tokens: [], word: null, bare: true };
  while (scan.at < line.length) readNext(scan);
  endWord(scan);
  return scan.tokens;
}

/** Brace expansion and recursive globs mean something else to `dash`. */
const SHELL_ONLY_PATTERN = /\{[^}]*(?:,|\.\.)[^}]*\}|\*\*/;
/** Command words that are keywords, or act on the engine's own shell, or that `sh` does not have. */
const NOT_A_SIMPLE_COMMAND: ReadonlySet<string> = new Set([
  "if", "then", "elif", "else", "fi", "for", "while", "until", "do", "done", "case", "esac", "function", "select", "coproc",
  "time", "!", "{", "}", "[[", "((", ".", "source", "eval", "exec", "shopt", "declare", "typeset", "local", "let", "pushd",
  "popd", "alias", "unalias", "builtin", "trap", "mapfile", "readarray", "disown", "nohup", "setsid", "wait", "fg", "bg",
  "jobs", "nvm", "conda",
]);
/** `NAME=value` in front of a command. */
export const ASSIGNMENT = /^[A-Za-z_]\w*=/;

function meansTheSameInSh(words: readonly string[]): boolean {
  const first = words.findIndex((word) => !ASSIGNMENT.test(word));
  if (first < 0) return !words.some((word) => /^[A-Za-z_]\w*\+=/.test(word));
  const [name, ...args] = words.slice(first) as [string, ...string[]];
  if (NOT_A_SIMPLE_COMMAND.has(name) || /^[A-Za-z_]\w*\+=/.test(name)) return false;
  if (name === "set") return !args.some((arg) => /^[-+][A-Za-z]*o/.test(arg));
  if (name === "[" || name === "test") return !args.includes("==") && !args.includes("=~");
  if (name === "echo") return !/^-[neE]*[eE]/.test(args[0] ?? "");
  return true;
}

function commandsOf(tokens: readonly Token[]): ShellCommand[] | null {
  const commands: ShellCommand[] = [];
  let words: string[] = [];
  let redirected = false;
  /** The last separator still wants a command after it. */
  let open = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind === "word") {
      if (token.bare && SHELL_ONLY_PATTERN.test(token.text)) return null;
      words.push(token.text);
      open = false;
    } else if (token.kind === "redirect") {
      if (tokens[i + 1]?.kind !== "word") return null;
      redirected = true;
      i += 1;
    } else if (words.length === 0 && !redirected) {
      // Blank lines, and a newline after `&&`, `||` or `|`, are nothing; any other empty command is a mistake.
      if (token.text !== "\n") return null;
    } else {
      commands.push(words);
      [words, redirected, open] = [[], false, token.text === "&&" || token.text === "||" || token.text === "|"];
    }
  }
  if (words.length > 0 || redirected) commands.push(words);
  return open && words.length === 0 ? null : commands;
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

/** `word` as one word of a POSIX shell line. */
export function shellQuoteWord(word: string): string {
  return /^[\w\-./:@%+=,]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}
