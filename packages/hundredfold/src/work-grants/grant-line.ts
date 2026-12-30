/**
 * Recognising `hundredfold grant …` in the words of a command, and the command
 * it is asked to run: `grant run [options] -- <cmd> [args]` or
 * `grant run [options] --shell '<line>'`. Words are as written, quotes included.
 */
import { nameAliases } from "../shared/codename.js";
import { ASSIGNMENT } from "./shell-line.js";

const PROGRAMS: ReadonlySet<string> = new Set(nameAliases((n) => n.codename).flatMap((name) => [name, `${name}.js`]));
/** Programs that run the one named after them, with their own options and values in between. */
const LAUNCHERS: ReadonlySet<string> = new Set([
  "node", "npx", "npm", "pnpm", "yarn", "bun", "bunx", "exec", "env", "nice", "ionice", "time", "timeout", "sudo",
  "nohup", "setsid", "stdbuf", "command", "xargs",
]);
/** `grant run` options that take the next word. */
const TAKES_VALUE: ReadonlySet<string> = new Set(["--cpus", "--time", "--wait", "--shell"]);

const fileName = (word: string): string => word.replace(/^.*\//, "");
/** `hundredfold`, its script, or the package at a version, as `npx` takes it. */
const isProgram = (word: string): boolean => PROGRAMS.has(fileName(word).replace(/(?<=.)@[^@]*$/, ""));

/** `$$`, which quotes nothing after it, then `$'…'`, `'…'`, `"…"` or `$"…"`, an escape, or plain text. */
const QUOTED_PIECE = /(\$\$)|\$'((?:\\[\s\S]|[^'\\])*)'?|'([^']*)'?|\$?"((?:\\[\s\S]|[^"\\])*)"?|\\([\s\S])|([^'"\\$]+|\$)/g;
const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

/** A word as the shell hands it to the program: quoting and escapes removed. */
export function unquote(word: string): string {
  // Most words hold no quoting, and the policy asks about the first word of every command.
  if (!/['"\\$]/.test(word)) return word;
  return [...word.matchAll(QUOTED_PIECE)].map(([, pid, ansi, single, double, escaped, plain]) => {
    if (pid !== undefined) return pid;
    if (ansi !== undefined) return ansi.replace(/\\([\s\S])/g, (_, c: string) => ANSI_ESCAPES[c] ?? c);
    if (double !== undefined) return double.replace(/\\(["\\$`\n])/g, "$1");
    return single ?? escaped ?? plain ?? "";
  }).join("");
}

/** Where `grant` follows the program at `program`: only the CLI's own options, `-i <name>` among them, come between. */
function subcommandAt(plain: readonly string[], program: number): number {
  for (let at = program + 1; at < plain.length; at++) {
    if (plain[at] === "grant") return at;
    if (plain[at] === "-i" || plain[at] === "--instance") at += 1;
    else if (!plain[at]!.startsWith("-")) break;
  }
  return -1;
}

/** The index of `grant` in a `hundredfold … grant` command, or -1. */
export function grantAt(words: readonly string[]): number {
  // What is named first decides: an `echo` or a `grep` of these words runs nothing, and the rest of them is not read.
  const start = words.findIndex((word) => !ASSIGNMENT.test(unquote(word)));
  if (start < 0) return -1;
  const first = unquote(words[start]!);
  if (!(isProgram(first) || LAUNCHERS.has(fileName(first)))) return -1;
  const plain = words.map(unquote);
  // A launcher's own words may bear the program's name too: a folder, or a package to fetch.
  for (let program = 0; program < plain.length; program++) {
    const at = isProgram(plain[program]!) ? subcommandAt(plain, program) : -1;
    if (at >= 0) return at;
  }
  return -1;
}

export interface GrantRun {
  /** The words after the options: the command of the `--` form. */
  command: string[];
  /** The line of the `--shell` form, unquoted. */
  script: string | null;
}

/** What a `hundredfold grant run` is asked to run, or undefined for any other command. */
export function grantRunIn(words: readonly string[]): GrantRun | undefined {
  const grant = grantAt(words);
  if (grant < 0 || unquote(words[grant + 1] ?? "") !== "run") return undefined;
  return afterOptions(words, grant + 2);
}

/** `grant run`'s options from `at`, up to `--` or the first word of the command. */
function afterOptions(words: readonly string[], at: number): GrantRun {
  let script: string | null = null;
  while (at < words.length) {
    const word = unquote(words[at]!);
    if (word === "--") return { command: words.slice(at + 1), script };
    if (!word.startsWith("-")) break;
    script = shellOption(word, words[at + 1]) ?? script;
    at += TAKES_VALUE.has(word) ? 2 : 1;
  }
  return { command: words.slice(at), script };
}

/** The line `--shell` names, in either spelling, or null for another option. */
function shellOption(word: string, next: string | undefined): string | null {
  if (word === "--shell") return unquote(next ?? "");
  return word.startsWith("--shell=") ? word.slice("--shell=".length) : null;
}

const CUTS: ReadonlySet<string> = new Set([";", "&", "|", "(", ")", "\n"]);
const BEFORE_A_COMMAND: ReadonlySet<string> = new Set(["{", "}", "!", "if", "then", "elif", "else", "while", "until", "do", "coproc"]);

/** `words` without the shell keywords in front, which say when a command runs and not what it is. */
export function pastKeywords(words: readonly string[]): string[] {
  const start = words.findIndex((word) => !BEFORE_A_COMMAND.has(word));
  return start < 0 ? [] : words.slice(start);
}

interface Cutting {
  commands: string[][];
  word: string;
  /** The quote in hand, and those a substitution inside double quotes set aside. */
  quote: string;
  aside: string[];
}

function endWord(cutting: Cutting): void {
  if (cutting.word) cutting.commands.at(-1)!.push(cutting.word);
  cutting.word = "";
}

function cut(cutting: Cutting): void {
  endWord(cutting);
  cutting.commands.push([]);
}

/** Reads the character at `at`, and says where the next one is. */
function cutAt(cutting: Cutting, line: string, at: number): number {
  const char = line[at]!;
  if (cutting.quote === "'") {
    cutting.word += char;
    if (char === "'") cutting.quote = "";
  } else if (char === "\\") {
    cutting.word += line.slice(at, at + 2);
    return at + 2;
  } else if (char === "$" && line[at + 1] === "(") {
    cut(cutting);
    cutting.aside.push(cutting.quote);
    cutting.quote = "";
    return at + 2;
  } else if (char === "`") cut(cutting);
  else if (cutting.quote === '"') {
    cutting.word += char;
    if (char === '"') cutting.quote = "";
  } else unquotedAt(cutting, char);
  return at + 1;
}

function unquotedAt(cutting: Cutting, char: string): void {
  if (char === ")" && cutting.aside.length > 0) {
    cut(cutting);
    cutting.quote = cutting.aside.pop()!;
  } else if (CUTS.has(char)) cut(cutting);
  else if (char === " " || char === "\t") endWord(cutting);
  else {
    cutting.word += char;
    if (char === "'" || char === '"') cutting.quote = char;
  }
}

/**
 * The commands of any shell line, cut roughly: at every separator, bracket and substitution outside single quotes,
 * with the keywords in front of each dropped. Words are as written. Only for finding the grants in a line the reader
 * does not follow, where finding one too many costs nothing.
 */
export function roughCommands(line: string): string[][] {
  const cutting: Cutting = { commands: [[]], word: "", quote: "", aside: [] };
  for (let at = 0; at < line.length; ) at = cutAt(cutting, line, at);
  endWord(cutting);
  return cutting.commands.map(pastKeywords).filter((words) => words.length > 0);
}
