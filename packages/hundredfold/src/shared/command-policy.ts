import path from "node:path";
import { isUnderRoot, LEGACY_REMOTE_STAGE_DIR_NAME, REMOTE_STAGE_DIR_NAME } from "./remote-target.js";
import { nameAliases } from "./codename.js";
import { grantRunIn, pastKeywords } from "../work-grants/grant-line.js";

export type CommandPolicyAction = "allow" | "block";

export interface CommandPolicyDecision {
  action: CommandPolicyAction;
  reason?: string;
}

/**
 * Extra facts a caller can supply about *where* the session is running. Absent
 * (the local case) every rule below the destructive/exfil block is inert, so a
 * single-argument call behaves exactly as it did before these fields existed.
 */
export interface CommandPolicyOptions {
  /** Absolute POSIX path on the REMOTE host where the gateway's HUNDREDFOLD_HOME is
   *  sshfs-mounted. Set only for a remote session; its presence is what turns
   *  the containment rule on. */
  remoteMountRoot?: string;
  /** The gateway's own HUNDREDFOLD_HOME. A remote session naming this path verbatim is
   *  addressing a directory that does not exist on the remote host, so the
   *  write would silently create a local one. */
  gatewayHome?: string;
  /** `$HOME` on the remote host, when known. Only used to expand `$HOME`/`~`
   *  in a command's path tokens, so that `$HOME/.hundredfold/knowledge/x.md` is judged
   *  as the instance-home write it is rather than skipped as un-parseable. */
  remoteHome?: string;
}

/** Disk-destructive commands, matched at the start of one command (see {@link commandSegments}). */
const DISK_DESTRUCTIVE = /^(?:mkfs|dd\s+if=.*\sof=\/dev\/|diskutil\s+erase)/i;

const RM_REFUSAL = "Refusing destructive recursive removal of a home/root path";
const SUDO_RM_REFUSAL = "Refusing sudo destructive removal";
const DISK_REFUSAL = "Refusing disk-destructive command";
const UNREADABLE_REFUSAL = "Refusing a command the policy could not read, such as one too large for it";

/**
 * Top-level directories that a recursive remove must never take as a whole
 * (compared lower-case, so a case-insensitive filesystem cannot slip past).
 * `/tmp` and `/var/tmp` are deliberately NOT here: they are scratch space made
 * to be cleaned, and the root of the rule is "the system or somebody's data",
 * not "any absolute path". Anything deeper than a top-level directory, such as
 * `/srv/work/clone` or `/var/lib/app/data`, is a specific target and is allowed,
 * except below a {@link SYSTEM_TREES} directory (see there).
 */
const PROTECTED_TOP_LEVEL = new Set([
  "bin", "boot", "dev", "etc", "home", "lib", "lib32", "lib64", "libx32", "media", "mnt", "opt", "proc",
  "root", "run", "sbin", "srv", "sys", "usr", "var",
  "users", "library", "system", "applications", "volumes", "private",
]);
/**
 * Top-level directories that ARE the operating system: their children
 * (`/usr/lib`, `/etc/ssh`, `/boot/grub`, `/System/Library`) are as fatal to
 * remove as the directory itself, so they are protected one level down too.
 * Deeper (`/usr/local/share/x`) is a specific target again. `/srv`, `/opt`,
 * `/mnt`, `/media` and `/var` hold data and software, not the system, and are
 * protected only as a whole.
 */
const SYSTEM_TREES = new Set(["bin", "boot", "dev", "etc", "lib", "lib32", "lib64", "libx32", "proc", "run", "sbin", "sys", "usr", "system", "library"]);
/** The directories whose children are each one user's home: `/home/alice` is a home, `/home/alice/src` is not. */
const HOME_PARENTS = new Set(["home", "users"]);
/** A path component that is only a wildcard (`*`, `.*`, `**`): `rm -r /usr/*` empties `/usr`. */
const GLOB_ONLY = /^\.?[*?]+$/;
/** A wildcard or brace expansion: it can name any of several directories (`/us*`, `/{usr,etc}`, `/usr{,}`). */
const GLOB_CHARS = /[*?[{]/;
/** `~`, `~user`, `$HOME`, `${HOME}` (and any expansion of it, `${HOME:?}`, `${HOME:-x}`, `${HOME%/}`) at the start of a word. */
const HOME_WORD = /^(?:~[A-Za-z0-9_-]*|\$HOME|\$\{HOME(?:[^A-Za-z0-9_}][^}]*)?\})(?=\/|$)/;

/** The components of `tail` with `.` and `..` resolved, or undefined when a `..` climbs above its start (the root, or a home). */
function resolveComponents(tail: string): string[] | undefined {
  const stack: string[] = [];
  for (const part of tail.split("/")) {
    if (!part || part === ".") continue;
    if (part !== "..") stack.push(part);
    else if (stack.length === 0) return undefined;
    else stack.pop();
  }
  return stack;
}

/** Whether the resolved components below `/` name a protected directory. */
function isProtectedBelowRoot(stack: readonly string[]): boolean {
  if (stack.length === 0) return true;
  const top = stack[0]!;
  if (GLOB_CHARS.test(top)) return true;
  const lower = top.toLowerCase();
  if (!PROTECTED_TOP_LEVEL.has(lower)) return false;
  if (stack.length === 1) return true;
  // A wildcard right below a protected top-level directory (`/usr/l*`, `/var/[a-z]*`) can name any of its children.
  if (GLOB_CHARS.test(stack[1]!)) return true;
  return stack.length === 2 && (HOME_PARENTS.has(lower) || SYSTEM_TREES.has(lower));
}

/** Whether one operand of a recursive remove names the filesystem root, a home directory, or a protected top-level directory (or all of the contents of one). */
function isProtectedRemovalTarget(operand: string): boolean {
  const word = operand.replace(/['"]/g, "");
  const home = HOME_WORD.exec(word);
  if (!home && !word.startsWith("/")) return false;
  // `~/..` is above the home and `/..` above the root: both stay judged, never cleared.
  const stack = resolveComponents(home ? word.slice(home[0].length) : word);
  if (!stack) return true;
  // `dir/*` removes what `dir` holds, so it is judged as `dir`.
  if (stack.length > 0 && GLOB_ONLY.test(stack[stack.length - 1]!)) stack.pop();
  // A wildcard straight below a home (`~/.[a-z]*`, `$HOME/*/*`) can name any of its entries.
  return home ? stack.length === 0 || (stack.length === 1 && GLOB_CHARS.test(stack[0]!)) : isProtectedBelowRoot(stack);
}

/**
 * Words that start a command line without being its command, and the options of
 * each that take a value. A wrapper that only changes how a command runs belongs
 * here, or the policy judges the wrapper and never sees the command.
 */
const COMMAND_PREFIXES: ReadonlyMap<string, ReadonlySet<string>> = new Map(Object.entries({
  sudo: new Set([
    "-u", "-g", "-C", "-D", "-h", "-p", "-r", "-R", "-t", "-U", "-T", "--user", "--group", "--close-from", "--chdir",
    "--host", "--prompt", "--role", "--chroot", "--type", "--other-user", "--command-timeout",
  ]),
  doas: new Set(["-u", "-C", "-a"]),
  env: new Set(["-u", "-C", "-S", "-a", "--unset", "--chdir", "--argv0"]),
  nice: new Set(["-n", "--adjustment"]),
  ionice: new Set(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata", "--pid", "--pgid", "--uid"]),
  time: new Set(["-f", "-o", "--format", "--output"]),
  exec: new Set(["-a"]),
  timeout: new Set(["-k", "-s", "--kill-after", "--signal"]),
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
  chrt: new Set(["-T", "-P", "-D", "--sched-runtime", "--sched-period", "--sched-deadline"]),
  flock: new Set(["-w", "-E", "--timeout", "--wait", "--conflict-exit-code"]),
  setsid: new Set(), taskset: new Set(), nohup: new Set(), command: new Set(), builtin: new Set(),
  // Shell keywords that precede a command on the same line.
  then: new Set(), do: new Set(), else: new Set(), elif: new Set(), if: new Set(), while: new Set(), until: new Set(), "!": new Set(), "{": new Set(),
}));
/** Wrappers with one argument of their own between their options and the command: a duration, a priority, a CPU mask, a lock file. */
const PREFIXES_WITH_AN_OPERAND = new Set(["timeout", "chrt", "taskset", "flock"]);
const ELEVATING_PREFIXES = new Set(["sudo", "doas"]);

/**
 * A command word as the shell would run it: quotes and backslashes (`\rm`,
 * `r\m`) dropped and a directory (`/bin/rm`) removed. Lower-cased, since on a
 * case-insensitive filesystem (macOS by default) `RM` runs `rm`.
 */
function commandName(word: string): string {
  return word.replace(/['"\\]/g, "").replace(/^.*\//, "").toLowerCase();
}

/** How many words `option` takes up: two when its value is the word after it. */
function optionWidth(option: string, valueOptions: ReadonlySet<string>): number {
  // GNU tools take any unambiguous prefix of a long option; `--name=value` is one word, and `--` ends the options.
  if (option.startsWith("--")) return option.length > 2 && [...valueOptions].some((name) => name.startsWith(option)) ? 2 : 1;
  // In a cluster (`-vk 5`), the first letter that takes a value takes the rest of the word, or else the next one.
  // Not `S` there: what `env -iS` splits is the command itself.
  const value = [...option].findIndex((letter, i) => i > 0 && (letter !== "S" || option === "-S") && valueOptions.has(`-${letter}`));
  return value === option.length - 1 ? 2 : 1;
}

/** Quoting in one word: `$'…'`, `'…'`, `"…"` (or `$"…"`) and a backslash escape, each with its inside captured. `$$` is none. */
const QUOTING = /\$\$|\$'((?:\\[\s\S]|[^'\\])*)'?|'([^']*)'?|\$?"((?:\\[\s\S]|[^"\\])*)"?|\\([\s\S]?)/g;
const ANSI_ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

/** A word as the shell hands it to the command: its quotes and escapes removed. */
function unquoted(word: string): string {
  return word.replace(QUOTING, (match, ansi?: string, single?: string, double?: string, escaped?: string) => {
    if (match === "$$") return match;
    if (ansi !== undefined) return ansi.replace(/\\([\s\S])/g, (_escape, letter: string) => ANSI_ESCAPES[letter] ?? letter);
    if (single !== undefined) return single;
    if (double !== undefined) return double.replace(/\\([$`"\\\n])/g, (_escape, letter: string) => (letter === "\n" ? "" : letter));
    return escaped === "\n" ? "" : escaped!;
  });
}

/** A `$'…'` string, its inside and closing quote captured, or else something in which a `$'` is only text: `$$`, another string, an escape. */
const ANSI_STRING = /\$\$|\$'((?:\\[\s\S]|[^'\\])*)('?)|'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?/g;
/** The same, a comment (after a delimiter) among what a `$'` is only text in: an apostrophe there opens no string. */
const ANSI_STRING_OR_COMMENT = new RegExp(`${ANSI_STRING.source}|(?:^|[\\s;&|()])#[^\\n]*`, "g");
/** Every `$'…'`, wherever it stands. Only one can be left unclosed (the quote of a later `$'` would close it), which keeps this linear. */
const ANY_ANSI_STRING = /\$'((?:\\[\s\S]|[^'\\])*)(')/g;
/** An escape inside `$'…'`: a character by its code (hex, Unicode, octal or control), or one letter or mark. */
const ANSI_CODE = /\\(?:x\{[0-9a-fA-F]*\}?|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|c(?:\\\\|[\s\S])|[\s\S])/g;

/** The number an escape gives a character by (its text after the backslash). */
function ansiCode(body: string): number {
  // An octal code or a `\x{…}` is one byte: bash keeps the low one. The latter takes no digits as a NUL and needs no closing brace.
  if (body.startsWith("x{")) return parseInt(body.replace(/[x{}]/g, "").slice(-2) || "0", 16);
  return /^[xuU]/.test(body) ? parseInt(body.slice(1), 16) : parseInt(body, 8) & 0xff;
}

/** A `$'`, or one that a script gets once its own quoting is removed (`eval "… \$'…'"`, `eval … \$\'…\'`). */
const MAY_HOLD_ANSI_STRING = /\$["\\]*'/;

/** What bash reads for one escape; one not read here stays as written. */
function ansiCharacter(escape: string): string {
  const body = escape.slice(1);
  if (`\\'"?`.includes(body)) return body;
  if (body.length > 1 && body.startsWith("c")) return String.fromCharCode(body === "c?" ? 127 : body.toUpperCase().charCodeAt(1) & 31);
  if (!/^(?:[xuU].|[0-7])/.test(body)) return ANSI_ESCAPES[body] ?? escape;
  const code = ansiCode(body);
  // Past the last code point `fromCodePoint` throws, and a throw in the hook lets the command run.
  return code <= 0x10ffff ? String.fromCodePoint(code) : escape;
}

/** One `$'…'` as a plain single-quoted string, its own quotes as `'\''`. An unclosed one stays as written. */
function plainQuoted(match: string, inside?: string, close?: string): string {
  if (!close) return match;
  // Bash ends the string at a NUL.
  const value = inside!.replace(ANSI_CODE, ansiCharacter).split("\0", 1)[0]!;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * `text` with each `$'…'` as a plain quoted string, its quotes followed as the
 * shell follows them, past comments. The one rewriting the remote rules take:
 * they let an `ssh` name a live database, so a quote read in the wrong place
 * would refuse the very route their refusal recommends.
 */
function withPlainStrings(text: string): string {
  return text.includes("$'") ? text.replace(ANSI_STRING_OR_COMMENT, plainQuoted) : text;
}

/**
 * How the destructive rules read `text`: as written and, where it holds a
 * `$'…'`, with those rewritten as plain quotes, since the scanners below end a
 * single-quoted string at its first `'` and `\'` ends no `$'…'`. No one rewriting
 * follows every quote, so several are taken: whole, with and without comments
 * read as such; line by line, so that an apostrophe in a heredoc hides none on a
 * later line; and every `$'…'` wherever it stands, which also reaches one over
 * several lines behind such an apostrophe or inside `"$( )"`. That last one takes
 * the end of an earlier string (`'x$'`) for an opener, so there it can still miss
 * a later one the others do not reach. All are judged as well as the text, never
 * instead of it, and only when `ansi` asks for them (see {@link evaluateCommandPolicy}).
 */
function quotingReadings(text: string, ansi: boolean): string[] {
  if (!ansi || !text.includes("$'")) return [text];
  const whole = text.replace(ANSI_STRING, plainQuoted);
  const lines = text.split("\n").map((line) => line.replace(ANSI_STRING, plainQuoted)).join("\n");
  return [...new Set([text, whole, withPlainStrings(text), lines, text.replace(ANY_ANSI_STRING, plainQuoted)])];
}

/** What `env -S` splits into a command line, if `words[i]` is that option. It is read as `env`'s own arguments, the words after it included. */
function envSplitScript(words: readonly string[], i: number): string | undefined {
  const option = unquoted(words[i]!);
  const long = /^(--s[a-z-]*)(?:=([\s\S]*))?$/.exec(option);
  const short = /^-[i0v]*S([\s\S]*)$/.exec(option);
  if (!short && !(long && "--split-string".startsWith(long[1]!))) return undefined;
  const attached = short ? short[1] : long![2];
  const rest = words.slice(i + (attached ? 1 : 2));
  return ["env", attached || unquoted(words[i + 1] ?? ""), ...rest].join(" ");
}

/** What `flock <file> -c '…'` hands to a shell, if `words[i]` is that `-c`. */
function flockScript(words: readonly string[], i: number): string | undefined {
  return words[i] === "-c" || words[i] === "--command" ? unquoted(words[i + 1] ?? "") : undefined;
}

/** Where the options of a prefix that start at `words[i]` end. */
function afterOptions(words: readonly string[], i: number, valueOptions: ReadonlySet<string>): number {
  while (i < words.length) {
    const option = words[i]!.replace(/['"\\]/g, "");
    if (!option.startsWith("-")) break;
    i += optionWidth(option, valueOptions);
  }
  return i;
}

/** The script a prefix hands on: by `env -S` among its options (`words[from]` to `words[to]`), or `flock -c` after them. */
function prefixScript(name: string, words: readonly string[], from: number, to: number): string | undefined {
  if (name === "flock") return flockScript(words, to);
  if (name !== "env") return undefined;
  for (let i = from; i < Math.min(to, words.length); i++) {
    const script = envSplitScript(words, i);
    if (script !== undefined) return script;
  }
  return undefined;
}

/**
 * One command's words, with any redirection, `VAR=value`, `sudo`/`env`/`timeout`…
 * prefix and its own arguments removed, and the scripts a prefix hands on.
 */
function stripCommandPrefix(commandLine: readonly string[]): { words: string[]; elevated: boolean; scripts: string[] } {
  // A redirection may stand anywhere, before the command too (`2>/dev/null rm …`).
  const words = withoutRedirections(commandLine);
  const scripts: string[] = [];
  let i = 0;
  let elevated = false;
  while (i < words.length) {
    const word = words[i]!;
    if (ENV_ASSIGNMENT.test(word)) {
      i++;
      continue;
    }
    // Homebrew installs the coreutils wrappers with a `g` in front.
    const name = commandName(word).replace(/^g(?=(?:nice|stdbuf|timeout)$)/, "");
    const prefix = COMMAND_PREFIXES.get(name);
    if (!prefix) break;
    if (ELEVATING_PREFIXES.has(name)) elevated = true;
    const from = i + 1;
    i = afterOptions(words, from, prefix);
    if (PREFIXES_WITH_AN_OPERAND.has(name)) i++;
    // `chrt` alone of these also takes a `--` between its priority and the command.
    if (name === "chrt" && words[i] === "--") i++;
    // The first script holds every word after it, so a later one is found inside
    // it, and looking no further keeps a long line of them linear.
    if (scripts.length > 0) continue;
    const script = prefixScript(name, words, from, i);
    if (script) scripts.push(script);
  }
  return { words: words.slice(i), elevated, scripts };
}

/** What `rm`'s arguments ask for: whether it recurses, and the paths it names (`--` ends the options; GNU `rm` takes options after paths too). */
function parseRmArgs(args: readonly string[]): { recursive: boolean; operands: string[] } {
  let recursive = false;
  const operands: string[] = [];
  let optionsEnded = false;
  for (const raw of args) {
    // The shell drops quotes and backslashes before `rm` sees a word: `'-rf'`, `\-rf` and `\/` are `-rf` and `/`.
    const arg = raw.replace(/['"]/g, "").replace(/\\(.)/g, "$1");
    if (optionsEnded || !arg.startsWith("-") || arg === "-") operands.push(arg);
    else if (arg === "--") optionsEnded = true;
    // GNU `rm` takes any unambiguous prefix of a long option; only `--recursive` starts with `--r`.
    else if (arg.startsWith("--")) recursive ||= "--recursive".startsWith(arg);
    else recursive ||= /[rR]/.test(arg);
  }
  return { recursive, operands };
}

/** A redirection operator standing alone (`>`, `2>>`, `<`, `>|`, `&>`, `{fd}>`): the word after it is a file, not an argument. */
const REDIRECTION = /^(?:\d*|&|\{[A-Za-z_]\w*\})(?:[<>]|>>|>\||<>|<<-?|<<<|[<>]&)$/;

/** The pieces of a shell word: a redirection operator (captured), or a run up to the next unquoted `<` or `>`. */
const REDIRECTION_SPLIT = /(<<-|[<>]+[&|]?)|(?:\$\$|\$'(?:\\[\s\S]|[^'\\])*'?|'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|\$\{[^{}]*\}|\$|[^'"\\<>$]+)+/g;
/** What, alone in front of an operator, is part of it: `2>`, `&>`, `{fd}>`. */
const DESCRIPTOR = /^(?:\d+|&|\{[A-Za-z_]\w*\})$/;

/** A word's parts. The shell ends a word at an unquoted `<` or `>`: `'a b'>log` is `'a b'`, `>` and `log`. */
function splitAtRedirections(word: string): string[] {
  if (!/[<>]/.test(word)) return [word];
  const parts: string[] = [];
  for (const [piece, operator] of word.matchAll(REDIRECTION_SPLIT)) {
    if (operator && parts.length === 1 && DESCRIPTOR.test(parts[0]!)) parts[0] += piece;
    else parts.push(piece);
  }
  return parts;
}

/** `args` without redirections and the files they name, written apart (`> /dev/null`) or together (`2>/dev/null`). */
function withoutRedirections(args: readonly string[]): string[] {
  const parts = args.flatMap(splitAtRedirections);
  const kept: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (REDIRECTION.test(parts[i]!)) i++;
    else kept.push(parts[i]!);
  }
  return kept;
}

/** The files `words` redirect to or from. A here-document's delimiter and a here-string's text are none. */
function redirectionTargets(words: readonly string[]): string[] {
  const parts = words.flatMap(splitAtRedirections);
  return parts.filter((_part, i) => i > 0 && REDIRECTION.test(parts[i - 1]!) && !parts[i - 1]!.includes("<<"));
}

/** The reason `rm …` (its arguments) is refused, if it removes a protected target recursively. */
function recursiveRemovalReason(args: readonly string[], elevated: boolean): string | undefined {
  const { recursive, operands } = parseRmArgs(withoutRedirections(args));
  if (!recursive || !operands.some(isProtectedRemovalTarget)) return undefined;
  return elevated ? SUDO_RM_REFUSAL : RM_REFUSAL;
}

/** A quoted string, `$$` (so that a quote after it is not read as `$'…'`), an
 *  escape, a comment (captured, with the delimiter before it) or one other
 *  character, read across lines so that a quote inside a comment opens no
 *  string. An escaped space or `;` starts no comment. */
const SCRIPT_COMMENT_SCAN = /\$\$|\$'(?:\\[\s\S]|[^'\\])*'?|'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|((?:^|[\s;&|()])#[^\n]*)|[\s\S]/g;

/** The offsets in `text` at which a comment ends. */
function commentEnds(text: string): number[] {
  return [...text.matchAll(SCRIPT_COMMENT_SCAN)].filter((match) => match[1]).map((match) => match.index + match[0].length);
}

/** `text` without its comments, its quotes followed across lines. */
function withoutComments(text: string): string {
  return text.replace(SCRIPT_COMMENT_SCAN, (piece, comment: string | undefined) => (comment ? comment.slice(0, comment.indexOf("#")) : piece));
}

/**
 * `text` with its continued lines joined only where the shell joins them: a line
 * that ends in an odd number of backslashes runs into the next one, unless it
 * ends in a comment. Any other backslash ending a line is set off from the
 * newline, so that no later reading joins there. A comment is looked for across
 * the whole text and in the line alone, and either finding one is enough: an
 * apostrophe in a heredoc cannot then hide it.
 */
function joinContinuedLines(text: string): string {
  if (!text.includes("\\\n")) return text;
  const ends = new Set(commentEnds(text));
  // The lookbehind starts a match only at the head of a run, which keeps a long run linear.
  return text.replace(/(?<!\\)\\+\n/g, (run: string, offset: number) => {
    // An even number of backslashes: they escape each other, and continue nothing.
    if (run.length % 2 === 1) return `${run.slice(0, -1)} \n`;
    const newline = offset + run.length - 1;
    const line = text.slice(text.lastIndexOf("\n", newline - 1) + 1, newline);
    const comment = ends.has(newline) || commentEnds(line).length > 0;
    return run.slice(0, -2) + (comment ? " \n" : " ");
  });
}

/**
 * The commands of a shell text, one string each: split at `;`, `&`, `|`,
 * newlines, backticks and parentheses, after joining `\`-continued lines. The
 * text is read as text, not parsed, so a command inside quotes or a heredoc
 * body is split out like any other, and is judged like one. That is accepted:
 * an example `rm -rf /` in a heredoc that is only data is refused, the safe
 * side of a layer that cannot tell a heredoc fed to `cat` from one fed to `sh`.
 */
function commandSegments(text: string): string[] {
  return text.replace(/\\\n/g, " ").split(/[;&|\n`()]/);
}

/**
 * One piece of shell text at a time: a quoted string (to its closing quote, or
 * the end when unclosed), a backslash escape, a redirection operator holding
 * `&` or `|` (`>&2`, `2>&1`, `&>`, `>|`), a command separator (captured, `&&`
 * and `||` whole), or a run of anything else.
 */
const SEPARATOR_SCAN = /'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|[<>]&\d*-?|&>>?|>\||(&&|\|\||[;&|\n`()])|[^'"\\;&|\n`()<>]+|[<>]/g;

/**
 * The commands of a shell text split as the shell splits them: a separator
 * inside quotes or after a backslash (`rm -rf "a;b" /`, `x\|y`) is part of a
 * word, and so is the `&` or `|` of a redirection. Judged alongside
 * {@link commandSegments}, which still finds a command written inside a quoted
 * string or a heredoc, so a removal is refused when either reading refuses it.
 */
function quotedCommandSegments(text: string): string[] {
  return separatedCommands(text).map(({ segment }) => segment);
}

/** Those same commands, each with the separator in front of it (`""` for the
 *  first) and the offset where it starts once `\`-continued lines are joined. */
function separatedCommands(text: string): { segment: string; separator: string; start: number }[] {
  const commands = [{ segment: "", separator: "", start: 0 }];
  for (const { 0: piece, 1: separator, index } of text.replace(/\\\n/g, " ").matchAll(SEPARATOR_SCAN)) {
    if (separator) commands.push({ segment: "", separator, start: index });
    else commands[commands.length - 1]!.segment += piece;
  }
  return commands;
}

/** One shell word: quoted strings and escapes are part of it, so `"a b"` is one word. */
const SHELL_WORD = /(?:'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|[^\s'"\\])+/g;

/** A command's words split on whitespace (the text reading), or on whitespace outside quotes (the shell's reading). */
function commandWords(segment: string, shellReading: boolean): string[] {
  const text = withoutComment(segment);
  return shellReading ? (text.match(SHELL_WORD) ?? []) : text.trim().split(/\s+/).filter(Boolean);
}

/**
 * One piece of a command at a time, in the order the shell reads it: a quoted
 * string (to its closing quote, or the end when unclosed), a backslash escape,
 * a comment (captured), or any other single character. Only a `#` that starts
 * a word outside quotes begins a comment, so `"a #b"` and `x\ #y` are words.
 */
const COMMENT_SCAN = /\$\$|\$'(?:\\[\s\S]|[^'\\])*'?|'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|((?:^|\s)#[\s\S]*)|[\s\S]/g;

/** `segment` without its trailing comment, if it has one. */
function withoutComment(segment: string): string {
  return segment.replace(COMMENT_SCAN, (piece, comment: string | undefined) => (comment ? "" : piece));
}

/**
 * Every way the destructive rules read `text`. Both the text's and the shell's
 * reading are taken with every ending backslash joined, and again joined as the
 * shell joins. Over several lines the shell's reading is also taken without
 * comments (an apostrophe in one opens no string) and of each line alone (nor
 * does one in a heredoc swallow the rest). A removal that any reading finds is
 * refused, so a further reading can only refuse more. `commands` are the words
 * to judge; `segments` are the same commands as written, to find scripts in.
 */
function destructiveReadings(text: string): { commands: string[][]; segments: Set<string>; substitutions: Set<string> } {
  const shell = joinContinuedLines(text);
  const texts = shell === text ? [text] : [text, shell];
  const quoted = shell.includes("\n") ? [...texts, withoutComments(shell), ...shell.split("\n")] : texts;
  const asText = texts.flatMap((read) => commandSegments(read));
  const asShell = quoted.flatMap((read) => quotedCommandSegments(read));
  // A command repeated thousands of times gets the same answer every time, so each is judged once.
  return {
    commands: [...[...new Set(asText)].map((segment) => commandWords(segment, false)), ...[...new Set(asShell)].map((segment) => commandWords(segment, true))],
    segments: new Set([...asText, ...asShell]),
    substitutions: new Set(quoted.flatMap(substitutedScripts)),
  };
}

/** How many words after a shell option are its value: `-o pipefail`, `-euo pipefail`, `--rcfile x`. */
function shellOptionValues(option: string): number {
  if (option.startsWith("--")) return option === "--rcfile" || option === "--init-file" ? 1 : 0;
  return option.match(/[oO]/g)?.length ?? 0;
}

/** The script a shell's arguments give it with `-c`: its first word that is not an option. */
function commandString(args: readonly string[]): string | undefined {
  let wanted = false;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = unquoted(args[i]!);
    if (arg === "--" || arg === "-") {
      i++;
      break;
    }
    if (!/^[-+]./.test(arg)) break;
    wanted ||= /^-[^-]*c/.test(arg);
    i += shellOptionValues(arg);
  }
  return wanted ? unquoted(args[i] ?? "") : undefined;
}

/** The text of each here-string (`<<< '…'`) among `words`. */
function hereStrings(words: readonly string[]): string[] {
  const parts = words.flatMap(splitAtRedirections);
  return parts.flatMap((part, i) => (/^\d*<<<$/.test(part) ? [unquoted(parts[i + 1] ?? "")] : []));
}

/** What `eval` runs: its arguments joined by spaces. */
function evalScript(args: readonly string[]): string {
  return (args[0] === "--" ? args.slice(1) : args).map(unquoted).join(" ");
}

/** What `su -c '…'` hands to the user's shell. */
function suScript(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const match = /^(?:-[flmpP]*c|--(?:session-)?command(?:=|$))([\s\S]*)$/.exec(unquoted(args[i]!));
    if (match) return match[1] || unquoted(args[i + 1] ?? "");
  }
  return undefined;
}

/**
 * The command lines a `find` runs for what it finds, if `words` are one: the words after `-exec` and its kin, up to
 * `;` or `{} +`. One ends at the next such action too, so a `find` run by a `find` is read in one pass over the words.
 */
function findCommands(words: readonly string[]): string[][] {
  if (!/^g?find$/.test(commandName(words[0] ?? ""))) return [];
  const commands: string[][] = [];
  let current: string[] | undefined;
  for (let i = 1; i < words.length; i++) {
    const word = unquoted(words[i]!);
    if (FIND_EXEC.test(word)) commands.push((current = []));
    else if (word === ";" || (word === "+" && unquoted(words[i - 1]!) === "{}")) current = undefined;
    else current?.push(words[i]!);
  }
  return commands;
}

/** The scripts one command hands to a shell as text, to be judged as if typed, and the command lines it runs itself. */
function handedScripts(commandLine: readonly string[]): { scripts: string[]; runs: string[][]; elevated: boolean } {
  const stripped = stripCommandPrefix(commandLine);
  const granted = pastGrants(stripped.words);
  const { words } = granted;
  let scripts = [...stripped.scripts, ...granted.scripts];
  const name = commandName(words[0] ?? "");
  const args = words.slice(1);
  if (name === "eval") scripts.push(evalScript(args));
  else if (name === "su") scripts.push(suScript(args) ?? "");
  // Not spread into a call: a line can hold more here-strings than a call takes arguments.
  else if (SHELLS.has(name)) scripts = scripts.concat(commandString(args) ?? "", hereStrings(commandLine));
  // A `--shell` line reads the grant's own stdin, so a shell in it is given each here-string.
  if (granted.shellLine) scripts = scripts.concat(hereStrings(commandLine));
  return { scripts: scripts.filter(Boolean), runs: findCommands(words), elevated: stripped.elevated || granted.elevated };
}

/** The reason one command (its words) is refused as destructive, if it is. */
function refusedCommandReason(commandLine: readonly string[], elevatedOutside: boolean): string | undefined {
  const stripped = stripCommandPrefix(commandLine);
  const { words, elevated } = pastGrants(stripped.words);
  if (words.length === 0) return undefined;
  if (grantRunIn(words)?.command.length) return GRANT_DEPTH_REFUSAL;
  const name = commandName(words[0]!);
  const sudo = stripped.elevated || elevated || elevatedOutside;
  const reason = name === "rm" ? recursiveRemovalReason(words.slice(1), sudo) : undefined;
  if (reason) return reason;
  if (DISK_DESTRUCTIVE.test([name, ...words.slice(1)].join(" "))) return DISK_REFUSAL;
  return refusedRunReason(findCommands(words), sudo);
}

/** The reason one of the command lines a `find` runs is refused, if one is. */
function refusedRunReason(runs: readonly string[][], elevated: boolean): string | undefined {
  for (const run of runs) {
    const reason = refusedCommandReason(run, elevated);
    if (reason) return reason;
  }
  return undefined;
}

/** The reason a command of this one script is refused; what the script hands on to a shell is added to `inner`. */
function scriptReason(script: string, elevated: boolean, inner: Map<string, boolean>, ansi: boolean): string | undefined {
  const { commands, segments, substitutions } = destructiveReadings(script);
  for (const body of substitutions) handOn(inner, body, elevated);
  for (const command of commands) {
    const reason = refusedCommandReason(command, elevated);
    if (reason) return reason;
  }
  for (const segment of segments) {
    const reason = segmentReason(segment, elevated, inner, ansi);
    if (reason) return reason;
  }
  return undefined;
}

/** {@link scriptReason} for one command as written: the scripts it hands on, and, rewritten on its own, the command itself. */
function segmentReason(segment: string, elevated: boolean, inner: Map<string, boolean>, ansi: boolean): string | undefined {
  const [written, ...rewritten] = quotingReadings(segment, ansi);
  addHandedScripts(commandWords(written!, true), elevated, inner);
  // The segment as written is among the commands already judged; a rewriting of it is not (`"$(rm -rf $'\x2f')"`). It
  // is split again: a separator that a misread quote had swallowed may stand outside quotes now.
  for (const command of new Set(rewritten.flatMap(quotedCommandSegments))) {
    const words = commandWords(command, true);
    const reason = refusedCommandReason(words, elevated);
    if (reason) return reason;
    addHandedScripts(words, elevated, inner);
  }
  return undefined;
}

/** Adds `script` to those still to be judged, with whether it runs under `sudo`. */
function handOn(inner: Map<string, boolean>, script: string, elevated: boolean): void {
  inner.set(script, elevated || (inner.get(script) ?? false));
}

/** Adds the scripts one command hands to a shell, or one it runs does, to `inner`. */
function addHandedScripts(words: readonly string[], elevatedOutside: boolean, inner: Map<string, boolean>): void {
  const { scripts, runs, elevated } = handedScripts(words);
  for (const script of scripts) handOn(inner, script, elevatedOutside || elevated);
  for (const run of runs) addHandedScripts(run, elevatedOutside || elevated, inner);
}

/** The escapes bash removes from a backtick substitution, and those it removes from one inside double quotes. */
const BACKTICK_ESCAPES = /\\([$`\\])/g;
const QUOTED_BACKTICK_ESCAPES = /\\([$`\\"])/g;

/** The backtick substitutions of `text` as bash pairs them: a single-quoted or escaped backtick opens none. */
function backtickSubstitutions(text: string): string[] {
  const found: string[] = [];
  const open: string[] = [];
  let start = -1;
  let escapes = BACKTICK_ESCAPES;
  const body = (end?: number) => text.slice(start, end).replace(escapes, "$1");
  for (const { 0: token, index } of text.matchAll(/\\[\s\S]|\$\(|['"()`]/g)) {
    if (start >= 0) {
      if (token !== "`") continue;
      found.push(body(index));
      start = -1;
    } else if (token === "`" && open[open.length - 1] !== "'") {
      start = index + 1;
      escapes = open[open.length - 1] === '"' ? QUOTED_BACKTICK_ESCAPES : BACKTICK_ESCAPES;
    } else trackNesting(open, token);
  }
  return start < 0 ? found : [...found, body()];
}

/**
 * The commands of each substitution a quoted string may hold, `"$( )"` or in backticks. Unquoted ones are split out as
 * commands already, but that split cuts a quoted script inside one short, so each is also read as a script of its own.
 * Backticks are paired twice, every unescaped one and as bash pairs them, since either can misread where the other does not.
 */
function substitutedScripts(text: string): string[] {
  const paired = text.split(/(?<!\\)`/).filter((_part, i) => i % 2 === 1).map((part) => part.replace(BACKTICK_ESCAPES, "$1"));
  return [...quotedSubstitutions(text).map(({ body }) => body), ...paired, ...backtickSubstitutions(text)];
}

/**
 * The reason `text` is refused as a destructive command, if any of its commands
 * is, or any command of a script one of them hands to a shell (`bash -c`,
 * `eval`…), {@link MAX_SCRIPT_DEPTH} deep. Each script is judged once however
 * many readings find it, which keeps nesting from multiplying the work.
 */
function destructiveCommandReason(text: string, ansi: boolean): string | undefined {
  // Each script with whether it runs under `sudo`.
  let pending = new Map([[text, false]]);
  for (let depth = 0; depth <= MAX_SCRIPT_DEPTH && pending.size > 0; depth++) {
    const inner = new Map<string, boolean>();
    const readings = [...pending].flatMap(([script, elevated]) => quotingReadings(script, ansi).map((reading) => [reading, elevated] as const));
    for (const [script, elevated] of readings) {
      const reason = scriptReason(script, elevated, inner, ansi);
      if (reason) return reason;
    }
    pending = inner;
  }
  return undefined;
}

/** Both codenames, as a regex alternation: a home an older build created, or a symlink left at its old path, is as secret as the current one. */
const CODENAME_ALTERNATION = nameAliases((n) => n.codename).join("|");
/**
 * A dotenv file is a path component that IS `.env` (or `.env.<suffix>`, `.envrc`,
 * `.env_prod`, `.env2`): not preceded by a word character, so `process.env` and
 * `sim.env` are not files, and not followed by a letter, so `os.environ` is not
 * either (digits, `_` and `-` after it still count as a dotenv name).
 *
 * Known limits, accepted: `<name>.env` (`prod.env`, `secrets.env`) is no longer
 * a secret path, because it cannot be told apart from `sim.env`; `$VAR.env`
 * slips past the lookbehind; and `f().env.X` or `a[0].env.X` is still refused.
 * Like the rest of this layer it reads text, not shell semantics, and is
 * trivially evaded (`.e""nv`).
 */
const DOTENV_FILE = "(?<!\\w)\\.env(?:rc|\\.[\\w.-]+)?(?![a-z])";
const SECRET_PATH = new RegExp(
  `(?:~/\\.ssh|\\$HOME/\\.ssh|\\.ssh/id_[a-z0-9]+|~/\\.(?:${CODENAME_ALTERNATION})/secrets|\\$HOME/\\.(?:${CODENAME_ALTERNATION})/secrets|${DOTENV_FILE}|auth\\.json)`,
  "i",
);
const EXFIL = /\b(?:curl|wget|nc|ncat|netcat|scp|rsync|ftp|sftp|python\s+-m\s+http\.server)\b/i;

/**
 * An instance home's shared trees, addressed through a dotted instance-home
 * segment (`.hundredfold`, or `.hundredfold-<instance>` for a second instance on one box).
 *
 * Deliberately narrower than "any path under a `.hundredfold` directory": these three
 * subtrees are the ones the sshfs mount exists to share, so a write landing
 * outside the mount is the divergence this rule is here to catch. A `.hundredfold/logs`
 * or `.hundredfold/sessions.db` on the remote is that host's own local state and is
 * none of this rule's business — blocking it would wedge a real turn for
 * nothing.
 */
const SHARED_TREE = new RegExp(`(?:^|/)\\.(?:${CODENAME_ALTERNATION})(?:-[A-Za-z0-9._-]+)?/(?:knowledge|docs|org)(?:/|$)`);

/** The directory that holds the staged homes, by either name. Escaped from the
 *  shared constants so the two can never drift apart. */
const STAGE_DIR_ALTERNATION = [REMOTE_STAGE_DIR_NAME, LEGACY_REMOTE_STAGE_DIR_NAME].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
/** The remote session's staged `$HUNDREDFOLD_HOME` — a symlink farm over the mount. */
const STAGE_FARM_SEGMENT = new RegExp(`(?:^|/)(?:${STAGE_DIR_ALTERNATION})(?:/|$)`);
/** One session's staged home, as the start of a path below it. */
const STAGED_HOME = new RegExp(`^.*/(?:${STAGE_DIR_ALTERNATION})/sessions/[^/]+(?=/)`);

/** Commands that create or overwrite a file named in their arguments. Matched
 *  anywhere a word starts, by path too (`/bin/cp`), on purpose: a write this layer cannot place is
 *  judged as a write. Only {@link isReadOnlySegment} clears a match. */
const WRITE_COMMAND = /(?:^|[;&|(]\s*|\s)(?:[^\s;&|()]*\/)?(?:tee|cp|mv|install|mkdir|rmdir|touch|rsync|ln|dd|truncate|unlink|rm)\b/i;
/** Tools that write no file of their own, whatever words they are given. */
const READ_ONLY_TOOLS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "cat", "head", "tail", "ls", "wc", "stat", "du", "tree"]);
/** `find` actions that run the words after them as a command. */
const FIND_EXEC = /^-(?:exec|execdir|ok|okdir)$/;
/** `find` actions that run a command or write a file. */
const FIND_ACTION = /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/;
/** Options by which a read-only tool runs a command or writes a file after all. */
const READER_ESCAPE: Record<string, RegExp> = {
  rg: /^--pre(?:=|$)/,
  ag: /^--pager(?:=|$)/,
  tree: /^-o/,
};
/** `git` options by which a reading subcommand writes a file or runs a command. */
const GIT_ESCAPE = /^(?:--output(?:=|$)|-O|--open-files-in-pager(?:=|$))/;
/** `git` subcommands that only read the repository. */
const GIT_READ_SUBCOMMANDS = new Set(["log", "show", "diff", "grep", "status", "blame", "ls-files", "rev-parse"]);
/** `git` options that take the next word as their value. */
const GIT_VALUE_OPTIONS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
/** `VAR=value` before a command. */
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** The subcommand of a `git` invocation, its global options skipped. */
function gitSubcommand(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (GIT_VALUE_OPTIONS.has(arg)) i++;
    else if (!arg.startsWith("-")) return arg;
  }
  return undefined;
}

/**
 * Whether a pipeline segment is a known read: its command (by basename, after
 * any `VAR=value`) is a read-only tool, `find` with no action that writes or runs
 * anything, or a reading `git` subcommand. Anything else, a command this does not
 * know included, is not cleared, so the broad write match still judges it.
 */
function isReadOnlySegment(segment: string, judged: readonly string[]): boolean {
  const run = grantRunOf(commandWords(segment, true));
  // A `--shell` line is cleared only where it is judged on its own (a segment cut inside its quotes holds its start);
  // the `--` form reads as the command it runs.
  if (run?.script) return judged.some((command) => command.startsWith(run.script!));
  return isReadOnlyCommand(run?.command ?? segment.trim().split(/\s+/).filter(Boolean));
}

function isReadOnlyCommand(words: readonly string[]): boolean {
  const start = words.findIndex((word) => !ENV_ASSIGNMENT.test(word));
  if (start < 0) return false;
  const tool = words[start]!.replace(/^.*\//, "");
  const args = words.slice(start + 1);
  if (READ_ONLY_TOOLS.has(tool)) return !args.some((arg) => READER_ESCAPE[tool]?.test(arg));
  if (tool === "find") return !args.some((arg) => FIND_ACTION.test(arg));
  if (tool === "git") return GIT_READ_SUBCOMMANDS.has(gitSubcommand(args) ?? "") && !args.some((arg) => GIT_ESCAPE.test(arg));
  return false;
}

/**
 * Whether `text` may run a write command: the broad match in any pipeline
 * segment that is not a known read. `grep -rn install docs` is a read; `ls x |
 * xargs rm`, `if cp …`, `git mv …` and every command this does not know are not.
 */
function runsWriteCommand(text: string): boolean {
  const judged = grantedCommands(text);
  return text.split(/[;&|()`\n]/).some((segment) => WRITE_COMMAND.test(segment) && !isReadOnlySegment(segment, judged));
}
/** `> path` / `>> path`, where the target is absolute or home-relative.
 *  `$HOME`/`${HOME}` count as home-relative: without them a plain
 *  `echo x > $HOME/.hundredfold/knowledge/y.md` never even reached the containment
 *  check, because nothing in the line looked like a write to a path. */
const WRITE_REDIRECT = />>?\|?\s*['"]?(?:[~/]|\$\{?HOME\}?\/)/;
/** The target of each `>`/`>>`/`>|` redirect (an `&>` or `2>` one included). */
const REDIRECT_TARGET = />>?\|?\s*((?:['"])?(?:~|\$HOME|\$\{HOME\})?\/[^\s'"();|&]*)/g;
/** A device such as `/dev/null` or `/dev/stderr`: writing to it writes no file. */
const DEVICE_PATH = /^\/dev\//;
/** In-place edit: the file is both the input and the output. */
const SED_IN_PLACE = /\bsed\b[^|;&]*\s-i\b/i;

/**
 * Absolute (`/…`), home-relative (`~/…`) and `$HOME`-rooted tokens in a shell
 * command, taken as plain strings. This is a lexer's job done with a regex on
 * purpose: the policy has to stay pure and total, and a token it mis-splits can
 * only ever cause it to look at a path that is not there — the destructive and
 * exfil rules above do not depend on it.
 *
 * What this DOESN'T reach is stated plainly because it bounds the whole rule:
 * a path assembled at runtime, one built inside `python -c`, or one reached
 * through a relative `cd` is invisible here. That is why this layer is
 * explicitly defence in depth and the MOUNT SENTINEL is the primary guard —
 * the sentinel is checked before every spawn and cannot be talked around,
 * because it does not read the command at all.
 */
function absolutePathTokens(text: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[\s='":><(])((?:~|\$HOME|\$\{HOME\})?\/[^\s'"();|&]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[1]) out.push(m[1]);
  }
  return out;
}

/** Strip quoting and a leading `~`, then normalize traversal away. POSIX
 *  explicitly: the paths judged here live on the remote (Linux) host, so a
 *  Windows gateway must not apply Windows path semantics to them. */
function normalizeRemotePath(raw: string, remoteHome?: string): string {
  let s = raw.trim().replace(/^['"]/, "").replace(/['"]$/, "");
  // `~` and `$HOME` both mean the remote user's home. Expanding to it when we
  // know it keeps `$HOME/.hundredfold/knowledge/x.md` inside the rule; falling back to
  // stripping the prefix keeps the old behaviour when we don't.
  const homePrefix = s.startsWith("$HOME") ? "$HOME" : s.startsWith("${HOME}") ? "${HOME}" : s.startsWith("~") ? "~" : "";
  if (homePrefix) {
    const rest = s.slice(homePrefix.length);
    s = remoteHome && path.posix.isAbsolute(remoteHome) ? path.posix.join(remoteHome, rest) : rest || "/";
  }
  if (!s) return "";
  return path.posix.normalize(s);
}

/**
 * Normalize `raw` and decide whether it is even a candidate for the containment
 * rules — i.e. an absolute path that does NOT already reach the gateway.
 * Returns the normalized path when it still needs judging, or `undefined` when
 * it is fine as it stands.
 */
function reachesGatewayHome(raw: string, mount: string, remoteHome?: string): string | undefined {
  const candidate = normalizeRemotePath(raw, remoteHome);
  // A relative path is resolved against the session's remoteCwd, which
  // validateRemoteTarget already bounds to remote.root. Nothing to add here.
  if (!candidate || !path.posix.isAbsolute(candidate)) return undefined;
  const root = normalizeRemotePath(mount);
  if (!path.posix.isAbsolute(root)) return undefined;
  if (isUnderRoot(candidate, root)) return undefined;
  // The remote session's own $HUNDREDFOLD_HOME is a symlink farm whose entries resolve
  // THROUGH the mount, so a write there does reach the gateway — but its path is
  // instance-home-shaped and is not string-wise under the mount, so the rules
  // below would otherwise refuse it. That would block the single operation this
  // whole mount exists to permit (`$HUNDREDFOLD_HOME/knowledge/x.md`), and a pure
  // policy cannot resolve a symlink to tell the two apart. Recognise the farm by
  // its one reserved name instead.
  if (STAGE_FARM_SEGMENT.test(candidate)) return undefined;
  return candidate;
}

/**
 * The one containment decision, shared by the command and the file-path entry
 * points: does `raw` name an instance home that is NOT the verified mount?
 * Returns the operator-facing reason, or undefined when the path is fine.
 */
function offendingHomePath(raw: string, mount: string, opts: CommandPolicyOptions): string | undefined {
  const candidate = reachesGatewayHome(raw, mount, opts.remoteHome);
  if (candidate === undefined) return undefined;
  const root = normalizeRemotePath(mount);
  // The remote session's own $HUNDREDFOLD_HOME is a symlink farm whose entries resolve
  // THROUGH the mount, so a write there does reach the gateway — but its path is
  // instance-home-shaped and is not string-wise under the mount, so every rule
  // below would otherwise refuse it. That would block the single operation this
  // whole mount exists to permit (`$HUNDREDFOLD_HOME/knowledge/x.md`), and a pure
  // policy cannot resolve a symlink to tell the two apart. Recognise the farm by
  // its one reserved name instead.
  if (STAGE_FARM_SEGMENT.test(candidate)) return undefined;

  const home = opts.gatewayHome ? normalizeRemotePath(opts.gatewayHome) : "";
  if (home && path.posix.isAbsolute(home) && isUnderRoot(candidate, home)) {
    return `Refusing a remote write to "${candidate}": that is the gateway's own HUNDREDFOLD_HOME path, which on this host is not the verified mount "${root}"`;
  }
  if (SHARED_TREE.test(candidate)) {
    return `Refusing a remote write to "${candidate}": shared knowledge/docs/org must land under the verified HUNDREDFOLD_HOME mount "${root}"`;
  }
  return undefined;
}

/** A SQLite database by file name, or the WAL, shared-memory or journal file
 *  beside it: written out, globbed (`x.db*`, `x.db{,-wal}`) or as a `file:`
 *  URI with a query (`x.db?mode=ro`). */
const SQLITE_FILE = /\.db(?:-(?:wal|shm|journal))?(?:$|[?*#[{])|\.db-[*?[{]/i;
/** `$HUNDREDFOLD_HOME` (either codename's) at the start of a path: on a remote host, the session's staged home. */
const HOME_VARIABLE = new RegExp(`^\\$\\{?(?:${nameAliases((n) => n.upper).join("|")})_HOME\\}?(?=/|$)`);
/** An assignment to that variable; the value is captured. */
const HOME_ASSIGNMENT = new RegExp(`^(?:${nameAliases((n) => n.upper).join("|")})_HOME=(.*)$`);
/** A value built from the variable itself, which leads nowhere new. */
const HOME_REFERENCE = new RegExp(`\\$\\{?(?:${nameAliases((n) => n.upper).join("|")})_HOME`);
/** `${VAR:-default}` and its kin: the variable's name and the default are captured. */
const PARAMETER_DEFAULT = /\$\{([A-Za-z_]\w*):?[-=?+]([^{}]*)\}/g;
/** Text whose every quote is closed. Each alternative starts differently, so a
 *  failing match cannot backtrack: this runs inside the gateway's hook handler. */
const QUOTES_CLOSED = /^(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|\\$|[^'"\\])*$/;
/** What separates a path from the shell or program text around it. */
const PATH_DELIMITERS = /[\s'"`;|&<>()=,:@]+/;
/** The start of a path this layer can place: absolute, or rooted at a home. */
const ROOTED_WORD = /^(?:\/|~|\$\{?[A-Za-z_])/;

/** The live registry and the files SQLite keeps beside it, below an instance home. */
const REGISTRY_FILES = ["", "-wal", "-shm", "-journal"].map((suffix) => `/sessions/registry.db${suffix}`);
/** A character that can make the shell read a word as a pattern. */
const GLOB_OR_BRACE = /[*?[{]/;
/** One piece of a shell pattern: `*`, `?`, a class, a brace group (its inside
 *  captured) or one literal character. The bound on a class keeps a run of
 *  `[` linear. A group inside a group is read as literal text. */
const GLOB_PIECE = /\*+|\?|\[(?:\[:\w{1,12}:\]|[^\]/]){1,64}\]|\{([^{}]*)\}|[\s\S]/g;
/** The query of a `file:` URI after a database name (`registry.db?mode=ro`), which is not a glob. */
const URI_QUERY = /(?<=\.db)\?\w.*$/;
/** What a word must hold to name a database or a pattern for one. Most words of
 *  a heredoc do not, and this spares each of them a path join per directory. */
const DATABASE_OR_PATTERN = /[*?[{]|\.db/i;
/** `$PWD` at the start of a path: the directory the command is in. */
const PWD_VARIABLE = /^\$(?:PWD|\{PWD\})(?=\/|$)/;
/** Tools whose words are mostly text to look for. They read a file as plain
 *  bytes and take no SQLite lock, so a relative name given to one is no open. */
const SEARCH_TOOLS = new Set(["grep", "egrep", "fgrep", "rg", "ag"]);
/** Commands that change the directory later relative paths start from. */
const DIRECTORY_COMMANDS = new Set(["cd", "chdir", "pushd", "popd"]);
/** How many `cd A || cd B || …` alternatives are kept. Every relative word is
 *  judged from each, so an unbounded chain would stall the hook handler. */
const MAX_DIRECTORIES = 8;
/** Shells whose `-c` argument is a script of its own. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
/** How deep scripts within scripts (`bash -c`, a quoted `$( )`) are followed. */
const MAX_SCRIPT_DEPTH = 5;
/** How many grants inside grants are followed before the whole line is refused. */
const MAX_GRANT_DEPTH = 8;
const GRANT_DEPTH_REFUSAL = "Refusing a command wrapped in this many grants";

/** What a database path is judged against. */
interface DatabaseRoots {
  mount: string;
  gatewayHome: string;
  /** The registry's files in both of those homes. */
  registryPaths: readonly string[];
  remoteHome?: string;
  /** What `$HUNDREDFOLD_HOME` stands for in this command. */
  stagedHome: string;
  /** Where this command may be running, as far as its own text says. Empty until a `cd` names a directory this can place. */
  directories: readonly string[];
  /** Whether `$'…'` strings are being read as bash reads them (see {@link withPlainStrings}). */
  ansi: boolean;
  /** Whether a script handed to a shell is read as the shell unquotes it (see {@link shellScripts}). */
  exact: boolean;
  /** Set once a script would be read differently that way. */
  differs: { found: boolean };
  /** Whether this script, or one it is in, holds a backtick or a heredoc (see {@link UNESCAPING}). */
  unescaped: boolean;
}

/**
 * A backtick or a heredoc. The shell removes a level of escapes from what is in one before it reads the quotes there,
 * and no reading here does, so a script inside, however deep, is not certain to be what {@link unquoted} makes of it.
 */
const UNESCAPING = /`|<</;

/**
 * `roots` for a script, given as written and as read: a `$'…'` code can spell an {@link UNESCAPING}, and a misread
 * comment hide one.
 */
function rootsWithin(roots: DatabaseRoots, ...readings: string[]): DatabaseRoots {
  return { ...roots, unescaped: roots.unescaped || readings.some((reading) => UNESCAPING.test(reading)) };
}

function databaseRoots(mount: string, opts: CommandPolicyOptions, ansi = false): DatabaseRoots {
  const root = normalizeRemotePath(mount);
  const gatewayHome = opts.gatewayHome ? normalizeRemotePath(opts.gatewayHome) : "";
  return {
    mount: root,
    gatewayHome,
    registryPaths: [root, gatewayHome].filter(Boolean).flatMap((home) => REGISTRY_FILES.map((file) => home + file)),
    remoteHome: opts.remoteHome,
    stagedHome: `/${REMOTE_STAGE_DIR_NAME}/sessions/current`,
    directories: [],
    ansi,
    exact: ansi,
    differs: { found: false },
    unescaped: false,
  };
}

/** `raw` with its home prefix expanded and its traversal resolved. */
function placedPath(raw: string, roots: DatabaseRoots): string {
  return normalizeRemotePath(raw.replace(HOME_VARIABLE, () => roots.stagedHome), roots.remoteHome);
}

/** Where one piece of a pattern, matched at `start` of `name`, can end. Nothing but a literal matches a `/`. */
function pieceEnds(piece: string, name: string, start: number): number[] {
  if (piece.startsWith("*")) {
    const slash = name.indexOf("/", start);
    const last = slash < 0 ? name.length : slash;
    return Array.from({ length: last - start + 1 }, (_, i) => start + i);
  }
  if (piece === "?" || /^\[./.test(piece)) return start < name.length && name[start] !== "/" ? [start + 1] : [];
  return name.startsWith(piece, start) ? [start + piece.length] : [];
}

/**
 * The offsets in `name` that `glob` can reach from `starts`. Every offset is
 * carried at once instead of backtracking, so a pattern of many stars stays
 * cheap: this runs inside the gateway's hook handler. A class counts as any
 * one character, which can only refuse more.
 */
function globOffsets(glob: string, name: string, starts: ReadonlySet<number>): ReadonlySet<number> {
  let offsets = starts;
  for (const [piece, group] of glob.matchAll(GLOB_PIECE)) {
    if (offsets.size === 0) break;
    const from = offsets;
    const pattern = group?.includes("..") ? "*" : piece; // `{a..c}` is a range of unknown width.
    const ends = group?.includes(",")
      ? group.split(",").flatMap((choice) => [...globOffsets(choice, name, from)])
      : [...from].flatMap((start) => pieceEnds(pattern, name, start));
    offsets = new Set(ends);
  }
  return offsets;
}

/** Whether the shell can expand `pattern` to `name`. The literal text in front of
 *  the first wildcard settles most words before any matching. */
function expandsTo(pattern: string, name: string): boolean {
  const wildcard = pattern.search(GLOB_OR_BRACE);
  if (wildcard < 0) return pattern === name;
  return name.startsWith(pattern.slice(0, wildcard)) && globOffsets(pattern, name, new Set([0])).has(name.length);
}

/** Whether `candidate` (a placed path) is a live registry file, or a pattern the shell can expand to one. */
function reachesRegistry(candidate: string, roots: DatabaseRoots): boolean {
  const named = candidate.replace(URI_QUERY, "");
  const belowStage = named.replace(STAGED_HOME, "");
  return roots.registryPaths.some((file) => expandsTo(named, file))
    || (belowStage !== named && REGISTRY_FILES.some((file) => expandsTo(belowStage, file)));
}

/**
 * Whether `raw` names a SQLite file that leads to the gateway's home, or is a
 * pattern the shell can expand to the registry there. A pattern is held to the
 * registry's own place, so `ls <home>/knowledge/*` is not one.
 */
function namesLiveDatabase(raw: string, roots: DatabaseRoots): boolean {
  const candidate = placedPath(raw, roots);
  if (!path.posix.isAbsolute(candidate)) return false;
  if (reachesRegistry(candidate, roots)) return true;
  if (!SQLITE_FILE.test(path.posix.basename(candidate))) return false;
  return isUnderRoot(candidate, roots.mount) || isUnderRoot(candidate, roots.gatewayHome) || STAGE_FARM_SEGMENT.test(candidate);
}

/**
 * What `$HUNDREDFOLD_HOME` stands for after this command. Only a bare or
 * exported assignment changes it: one in front of a command does not change
 * what that command's own words expand to.
 */
function homeAfter(segment: string, current: string): string {
  const words = commandWords(segment, true);
  const assignments = words[0] === "export" ? words.slice(1) : words;
  if (!assignments.every((word) => ENV_ASSIGNMENT.test(word))) return current;
  const values = assignments.map((word) => HOME_ASSIGNMENT.exec(word)?.[1]?.replace(/['"]/g, ""));
  return values.filter((value) => value && !HOME_REFERENCE.test(value)).pop() ?? current;
}

/** A command's words after its prefixes. */
function launchedWords(segment: string): string[] {
  return stripCommandPrefix(commandWords(segment, true)).words;
}

/** The words in front of the command a segment launches: its wrappers and what they were given, such as the file
 *  `flock` locks or `time -o` writes. Assignments are left out: they open nothing. */
function wrapperWords(segment: string): string[] {
  // Without redirections, as `launchedWords` is, so that the two line up.
  const words = withoutRedirections(commandWords(segment, true));
  return words.slice(0, words.length - launchedWords(segment).length).filter((word) => !ENV_ASSIGNMENT.test(word));
}

/**
 * `words` with any `grant run … --` in front removed, {@link MAX_GRANT_DEPTH} deep: the program the shell is really
 * starting. With it, what was found on the way: the scripts handed to a shell, whether one is a `--shell` line, and `sudo`.
 */
function pastGrants(words: string[]): { words: string[]; scripts: string[]; shellLine: boolean; elevated: boolean } {
  const past = { words, scripts: [] as string[], shellLine: false, elevated: false };
  for (let depth = 0; depth < MAX_GRANT_DEPTH; depth++) {
    const run = grantRunIn(past.words);
    if (!run) break;
    if (run.script) {
      past.scripts.push(run.script);
      past.shellLine = true;
    }
    if (run.command.length === 0) break;
    const next = stripCommandPrefix(run.command);
    past.words = next.words;
    past.scripts = past.scripts.concat(next.scripts);
    past.elevated ||= next.elevated;
  }
  return past;
}

/**
 * The `grant run` one command's words are, however it is started. The shell takes redirections away wherever they
 * stand, so they are not read here. Every part of the policy that looks for one asks here.
 */
function grantRunOf(commandLine: readonly string[]): ReturnType<typeof grantRunIn> {
  const words = withoutRedirections(commandLine);
  return grantRunIn(pastKeywords(words)) ?? grantRunIn(stripCommandPrefix(words).words);
}

/** `ssh` as a program's name, wherever it stands and whatever quotes are in it. In `x""ssh` it is part of another word. */
const SSH_NAMED = /(?<![\w.-]['"\\]*)s['"\\]*s['"\\]*h(?!['"\\]*[\w./-])/gi;

/**
 * An `ssh`, its host and the first word it sends there, with only options that
 * neither run a program nor open a named file on this host. Others do
 * (`ProxyCommand`, `LocalCommand`, `-E`, `-F`, `-i`), so none is assumed safe.
 * Nor is that first word, since ssh takes options after the host up to it: it is
 * read to its end, and is not one that may be an option, a redirection, empty, or
 * something else once the shell expands it (`zz*`, `~`).
 */
const PLAIN_SSH =
  /ssh(?:[ \t]+(?:-[46AaCfKkNnqsTtVvXxYy]+|-[lp][ \t]*[\w.-]+|-o[ \t]*(?:BatchMode|ConnectTimeout|ServerAliveCountMax|ServerAliveInterval|StrictHostKeyChecking)=[\w-]+))*[ \t]+\w[\w.@-]*[ \t]+(?:(?!\d+[<>])[\w./][\w./:=,+-]*|'(?![\s"'-])[^']+'|"(?![\s"'-])(?:\\[\s\S]|[^"\\])+")(?=[\s;&|()<>]|$)/y;

/** Whether every `ssh` in `text` is a {@link PLAIN_SSH}, each judged where it stands. */
function namesOnlyPlainSsh(text: string): boolean {
  return [...text.matchAll(SSH_NAMED)].every(({ index }) => {
    PLAIN_SSH.lastIndex = index;
    return PLAIN_SSH.test(text);
  });
}

/**
 * What {@link separatedCommands} is certain to split as the shell does: plain
 * characters, `$( )`, and quoted strings the shell expands nothing in. A heredoc,
 * a comment, an escape, a backtick or a variable ends it. A quote after one of
 * those may be data, or close a string this file takes it to open, and what looks
 * quoted, or names nothing here, may then open a file on this host.
 */
const PLAINLY_READ =
  /^(?:[\w \t\n!%&()*+,./:;=>?@[\]^{|}~-]+|<(?!<)|\$(?=\()|'(?:[^'\\]|\\(?!\n))*'|"(?:[^"\\$`]|\\[^\n])*")*/;

/**
 * The offsets at which the shell's reading starts a command, if all of `text` is
 * {@link PLAINLY_READ} and every `ssh` in it a {@link PLAIN_SSH}. The other
 * commands matter too: refusing a half may be all that stops what one of them
 * does on this host and no rule sees.
 */
function plainlyReadStarts(text: string): Set<number> {
  if (PLAINLY_READ.exec(text)![0].length < text.length || !namesOnlyPlainSsh(text)) return new Set();
  return new Set(separatedCommands(text).map(({ separator, start }) => start + separator.length));
}

/**
 * What one command asks `grant run` to run: the `--shell` line, and the words of
 * the `--` form. With `readWhole`, the shell's reading has the same command to its
 * end, and an `ssh` cut inside its script (`ssh host "a` of `ssh host "a; b"`) is
 * left out: judged alone, the unclosed quote would make it a local command.
 */
function grantedBy(segment: string, readWhole = false): string[] {
  const run = grantRunOf(commandWords(segment, true));
  if (!run) return [];
  const command = run.command.join(" ");
  const cutShort = readWhole && commandName(run.command[0] ?? "") === "ssh" && !QUOTES_CLOSED.test(command);
  return [run.script ?? "", cutShort ? "" : command].filter(Boolean);
}

/**
 * The commands `text` asks `hundredfold grant run` to run, from both readings of
 * it. A grant is never a way past this policy, so each is judged on its own, as
 * if it had been typed alone. The text's reading cuts inside quotes, so it also
 * finds halves of commands; one is left out only where it starts at the same
 * offset as a command the shell's reading surely has whole. A half is never
 * matched by its words: the same ones may stand elsewhere and mean something else.
 * With `ansi` only the shell's reading is taken, or the halves of an `ssh` would
 * be judged as local.
 */
function grantedCommands(text: string, ansi = false): string[] {
  const asShell = quotedCommandSegments(ansi ? withPlainStrings(text) : text).flatMap((segment) => grantedBy(segment));
  if (ansi) return [...new Set(asShell)];
  const whole = plainlyReadStarts(text);
  let next = 0;
  const asText = commandSegments(text).flatMap((segment) => {
    const from = next;
    next += segment.length + 1;
    return grantedBy(segment, whole.has(from));
  });
  return [...new Set([...asText, ...asShell])];
}

/** Where `word` leads: the one place it names, or one from each directory the command may be in. */
function placesOf(word: string, roots: DatabaseRoots): string[] {
  const relative = word.replace(PWD_VARIABLE, ".");
  if (ROOTED_WORD.test(relative)) return [placedPath(relative, roots)];
  return roots.directories.map((directory) => path.posix.join(directory, relative));
}

/**
 * Where the shell may be after this command. A `cd` is taken to succeed, so it
 * replaces what came before, except after `||`: there only one side ran, and
 * both are kept. One this cannot place (`cd -`, `popd`, `cd "$DIR"`) leaves
 * nowhere known. Following it, rather than refusing every later database, is
 * what lets `cd <home>/knowledge && ls; cd ~/app && sqlite3 dev.db` through.
 */
function directoriesAfter(segment: string, separator: string, roots: DatabaseRoots): readonly string[] {
  const words = launchedWords(segment.replace(PARAMETER_DEFAULT, "$$$1"));
  const name = commandName(words[0] ?? "");
  if (!DIRECTORY_COMMANDS.has(name)) return roots.directories;
  const args = withoutRedirections(words.slice(1)).map((word) => word.replace(/['"\\]/g, ""));
  const target = name === "popd" ? "-" : (args.find((word) => !/^-./.test(word)) ?? "~");
  const placed = target === "-" ? [] : placesOf(target, roots).filter((place) => path.posix.isAbsolute(place));
  const kept = separator === "||" ? roots.directories : [];
  return [...new Set([...kept, ...placed])].slice(0, MAX_DIRECTORIES);
}

/**
 * The words one command names paths with, quoted code (`python3 -c "…connect('/x.db')"`)
 * included. Read twice: split at quotes, to reach a path inside a string, and
 * with quotes removed, so `"$HOME"/x.db` stays one path. A `${VAR:-default}`
 * is read both as `$VAR` and as its default, and a word with a brace group or a
 * `[[:class:]]` also whole, since the first reading splits it at `,` and `:`.
 */
function namedWords(segment: string): string[] {
  const text = segment.replace(PARAMETER_DEFAULT, "$$$1");
  const defaults = [...segment.matchAll(PARAMETER_DEFAULT)].map((match) => match[2]!);
  const whole = commandWords(text, true).filter((word) => /\{|\[\[:/.test(word)).map((word) => word.replace(/['"\\]/g, ""));
  const words = [text, text.replace(/['"]/g, ""), ...defaults]
    .flatMap((reading) => reading.split(PATH_DELIMITERS))
    .map((word) => word.replace(/\\/g, "").replace(/^[[{]+(?=[/~$])/, ""))
    .concat(whole)
    .filter((word) => DATABASE_OR_PATTERN.test(word));
  return [...new Set(words)];
}

/**
 * The live database one command names, if any. A relative word is judged from
 * each directory the command may be in. There only a SQLite client is held to
 * every database; any other command is held to the registry itself, since in a
 * log line or a script `x.db` is more often a word than a file.
 */
function liveDatabaseNamed(segment: string, roots: DatabaseRoots, command: string): string | undefined {
  const named = (word: string): string | undefined => {
    if (ROOTED_WORD.test(word) && !PWD_VARIABLE.test(word)) return namesLiveDatabase(word, roots) ? word : undefined;
    if (SEARCH_TOOLS.has(command)) return undefined;
    return placesOf(word, roots).find((place) =>
      command.startsWith("sqlite") ? namesLiveDatabase(place, roots) : reachesRegistry(place, roots));
  };
  for (const word of namedWords(segment)) {
    const found = named(word);
    if (found) return found;
  }
  return undefined;
}

/**
 * The live database one command opens from this host, if any. The local shell
 * opens what a command redirects, and a wrapper runs here, whatever the command
 * is, so their files are judged even where its words are not: an `ssh`'s name
 * files on its target, and a search tool's are text to look for.
 */
function liveDatabaseOpened(segment: string, roots: DatabaseRoots, local: boolean): string | undefined {
  const here = [...redirectionTargets(commandWords(segment, true)), ...wrapperWords(segment)];
  const opened = liveDatabaseNamed(here.join(" "), roots, "");
  if (opened || !local) return opened;
  return liveDatabaseNamed(segment, roots, commandName(pastGrants(launchedWords(segment)).words[0] ?? ""));
}

/**
 * The script a `bash -c '…'` or `grant run --shell '…'` runs, which starts in
 * the directory the shell is in. A shell's is read with its outer quotes
 * stripped or, when `exact`, as the shell unquotes it, which follows quotes of
 * its own (`'\''`, `\"`) and reaches what an `eval` runs and the shells a
 * `find` starts. The two are never mixed, as unquoting a script that stripping
 * had misread refuses what neither reading does, except with `ansi` where the
 * command is `unescaped`: neither reading is certain there, so both are judged.
 */
function shellScripts(segment: string, roots: DatabaseRoots): string[] {
  const granted = grantRunOf(commandWords(segment, true))?.script;
  if (granted) return [granted];
  const launched = pastGrants(launchedWords(segment)).words;
  const found = findCommands(launched).map((run) => pastGrants(stripCommandPrefix(run).words).words);
  if (found.length > 0) roots.differs.found = true;
  return (roots.exact ? [launched, ...found] : [launched]).flatMap((words) => {
    const name = commandName(words[0] ?? "");
    if (name === "eval") {
      roots.differs.found = true;
      return roots.exact ? [evalScript(withoutRedirections(words.slice(1)))] : [];
    }
    if (!SHELLS.has(name)) return [];
    const option = words.findIndex((word) => /^-[a-z]*c$/i.test(word));
    const script = option < 0 ? undefined : words[option + 1];
    if (!script) return [];
    // Not for a `find`'s shell, which was never read stripped, so no refusal hangs on it.
    return scriptReadings(script, roots, words === launched);
  });
}

/** A shell's script as {@link shellScripts} reads it; `launched` says that the command runs that shell itself. */
function scriptReadings(script: string, roots: DatabaseRoots, launched: boolean): string[] {
  const stripped = script.replace(/^(['"])([\s\S]*)\1$/, "$2");
  const exact = unquoted(script);
  if (exact !== stripped) roots.differs.found = true;
  if (!roots.exact) return [stripped];
  return roots.ansi && launched && roots.unescaped ? [...new Set([stripped, exact])] : [exact];
}

/** Whether this command is an `ssh`, whose paths name files on its target: the
 *  supported way to query the registry is to run the query on the gateway.
 *  An unclosed quote may have swallowed local lines, so such a text is judged. */
function runsOverSsh(segment: string): boolean {
  return QUOTES_CLOSED.test(segment) && commandName(pastGrants(launchedWords(segment)).words[0] ?? "") === "ssh";
}

/** The tokens that open a nesting inside double quotes, and those that do outside them. */
const OPENS_IN_QUOTES = new Set(["$("]);
const OPENS_OUTSIDE = new Set(["$(", "(", "'", '"']);

/** Update `open`, the quotes and parentheses a shell reader is inside, for the next `token`. */
function trackNesting(open: string[], token: string): void {
  const inside = open[open.length - 1];
  if (inside === "'") {
    if (token.endsWith("'")) open.pop(); // A backslash is literal here, so `\'` closes too.
  } else if (token === (inside === "(" ? ")" : inside)) open.pop();
  else if ((inside === '"' ? OPENS_IN_QUOTES : OPENS_OUTSIDE).has(token)) open.push(token === "$(" ? "(" : token);
}

/**
 * The scripts inside double quotes (`"$(cd x && …)"`), outermost only, each
 * with its offset. {@link separatedCommands} reads a quoted string as one word,
 * so a `cd` in one would go unseen. One left open runs to the end.
 */
function quotedSubstitutions(text: string): { start: number; body: string }[] {
  const found: { start: number; body: string }[] = [];
  const open: string[] = [];
  let start = -1;
  let depth = 0;
  for (const { 0: token, index } of text.matchAll(/\\[\s\S]|\$\(|['"()]/g)) {
    const opens = start < 0 && token === "$(" && open[open.length - 1] === '"';
    trackNesting(open, token);
    if (opens) {
      start = index + token.length;
      depth = open.length;
    } else if (start >= 0 && open.length < depth) {
      found.push({ start, body: text.slice(start, index) });
      start = -1;
    }
  }
  return start < 0 ? found : [...found, { start, body: text.slice(start) }];
}

function liveDatabaseReason(named: string): string {
  return `Refusing "${named}": the gateway's live databases must not be opened from a remote host, not even read-only. `
    + `Use the gateway API, or run the query on the gateway host; see docs/remote-execution.md, "Querying the registry from a remote host"`;
}

/**
 * A SQLite open over the mount, a read included, writes the database's
 * shared-memory index from a second host and corrupts the live file. So a
 * remote session may not name one at all, whatever the command does with it.
 */
function remoteDatabaseReason(text: string, opts: CommandPolicyOptions | undefined, ansi: boolean): string | undefined {
  const mount = opts?.remoteMountRoot?.trim();
  if (!mount) return undefined;
  const roots = databaseRoots(mount, opts!, ansi);
  const reason = scriptDatabaseReason(text, roots);
  // With a `$'…'` the scanners misread this pass's quotes, and the one that rewrites them is exact already.
  if (reason || roots.exact || !roots.differs.found || MAY_HOLD_ANSI_STRING.test(text)) return reason;
  return scriptDatabaseReason(text, { ...roots, exact: true });
}

/** `text` without its comments and with its `\`-continued lines joined. Comments
 *  go first: a quote in one would otherwise join the next line to it. With `ansi`,
 *  each script's `$'…'` strings are rewritten on its own: one inside `"$( )"` or
 *  handed to a shell has its own quotes to follow. */
function scriptText(text: string, ansi: boolean): string {
  return withoutComments(ansi ? withPlainStrings(text) : text).replace(/\\\n/g, " ");
}

/** The reason one command is refused: for a database it names, or for one that
 *  a script inside it does. An `ssh` still runs its `"$( )"` on this host. */
function commandDatabaseReason(segment: string, substitutions: readonly string[], roots: DatabaseRoots, depth: number): string | undefined {
  const local = !runsOverSsh(segment);
  const named = liveDatabaseOpened(segment, roots, local);
  if (named) return liveDatabaseReason(named);
  if (depth === MAX_SCRIPT_DEPTH) return undefined;
  for (const inner of local ? [...substitutions, ...shellScripts(segment, roots)] : substitutions) {
    const reason = scriptDatabaseReason(inner, roots, depth + 1);
    if (reason) return reason;
  }
  return undefined;
}

/** {@link remoteDatabaseReason} for one script, starting from what `initial` says
 *  the shell knows. A subshell's changes to that end with its parenthesis. */
function scriptDatabaseReason(text: string, initial: DatabaseRoots, depth = 0): string | undefined {
  const script = scriptText(text, initial.ansi);
  let roots = rootsWithin(initial, text, script);
  const outer: DatabaseRoots[] = [];
  const substitutions = quotedSubstitutions(script);
  const commands = separatedCommands(script);
  let next = 0;
  for (const [i, { segment, separator }] of commands.entries()) {
    if (separator === "(") outer.push(roots);
    else if (separator === ")") roots = outer.pop() ?? roots;
    const end = i + 1 < commands.length ? commands[i + 1]!.start : script.length;
    const inside: string[] = [];
    for (; substitutions[next] && substitutions[next]!.start <= end; next++) inside.push(substitutions[next]!.body);
    const reason = commandDatabaseReason(segment, inside, roots, depth);
    if (reason) return reason;
    roots = { ...roots, stagedHome: homeAfter(segment, roots.stagedHome), directories: directoriesAfter(segment, separator, roots) };
  }
  return undefined;
}

/**
 * Judge a Write/Edit target. Separate from {@link evaluateCommandPolicy}
 * because the Write and Edit hooks hand over a path, not a command line, and
 * running a shell-command lexer over a path would only invent ways to be wrong.
 */
export function evaluateWritePathPolicy(filePath: string, opts?: CommandPolicyOptions): CommandPolicyDecision {
  const mount = opts?.remoteMountRoot?.trim();
  if (!mount) return { action: "allow" };
  const raw = String(filePath ?? "").trim();
  if (!raw) return { action: "allow" };
  const reason = namesLiveDatabase(raw, databaseRoots(mount, opts!))
    ? liveDatabaseReason(raw)
    : offendingHomePath(raw, mount, opts!);
  return reason ? { action: "block", reason } : { action: "allow" };
}

/** The reason one command is refused, any grant in it aside. With `ansi`, its `$'…'` strings are read as bash reads them. */
function refusalReason(text: string, opts: CommandPolicyOptions | undefined, ansi: boolean): string | undefined {
  const destructive = destructiveCommandReason(text, ansi);
  if (destructive) return destructive;
  if (quotingReadings(text, ansi).some((read) => SECRET_PATH.test(read) && EXFIL.test(read))) return "Refusing command that appears to exfiltrate secret files";
  return remoteDatabaseReason(text, opts, ansi) ?? remoteContainmentReason(ansi ? withPlainStrings(text) : text, opts);
}

/**
 * {@link refusalReason} for `text` and for every command it asks a grant to run,
 * each judged as if it had been typed alone, {@link MAX_GRANT_DEPTH} deep. Each
 * is judged once at a depth however many readings find it, which keeps nesting
 * from multiplying the work.
 */
function typedRefusalReason(text: string, opts: CommandPolicyOptions | undefined, ansi: boolean): string | undefined {
  let pending = new Set([text]);
  for (let depth = 0; pending.size > 0; depth++) {
    if (depth > MAX_GRANT_DEPTH) return GRANT_DEPTH_REFUSAL;
    const inner = new Set<string>();
    for (const command of pending) {
      const reason = refusalReason(command, opts, ansi);
      if (reason) return reason;
      for (const granted of grantedCommands(command, ansi)) inner.add(granted.trim());
    }
    inner.delete("");
    pending = inner;
  }
  return undefined;
}

export function evaluateCommandPolicy(command: string, opts?: CommandPolicyOptions): CommandPolicyDecision {
  const text = String(command ?? "").trim();
  // As written first, grants included, and only then with `$'…'` rewritten: the rewritings are longer and more work,
  // and nothing they do, a throw on a huge command included, can then undo a refusal of the text as written.
  let reason: string | undefined;
  try {
    reason = typedRefusalReason(text, opts, false) ?? (MAY_HOLD_ANSI_STRING.test(text) ? typedRefusalReason(text, opts, true) : undefined);
  } catch {
    // A scanner overflows on a huge enough command, and a caller that gets a throw may let the command run.
    reason = UNREADABLE_REFUSAL;
  }
  return reason ? { action: "block", reason } : { action: "allow" };
}

/**
 * The paths a command may write. A write command (`cp`, `tee`, `sed -i`…) can
 * write any path it names, so all of them are judged. When a redirect is the
 * only sign of a write, only its targets are: `grep x <home>/docs 2>/dev/null`
 * reads the home and writes nothing, and `cat <home>/x > /tmp/y` writes /tmp.
 */
function writeCandidateTokens(text: string): string[] {
  if (runsWriteCommand(text) || SED_IN_PLACE.test(text)) return absolutePathTokens(text);
  if (!WRITE_REDIRECT.test(text)) return [];
  return [...text.matchAll(REDIRECT_TARGET)]
    .map((match) => match[1]!.replace(/^['"]/, ""))
    .filter((target) => !DEVICE_PATH.test(path.posix.normalize(target)));
}

/** The remote half of {@link evaluateCommandPolicy}, split out because the
 *  combined function exceeds the complexity cap in oxlint.config.mts. */
function remoteContainmentReason(text: string, opts: CommandPolicyOptions | undefined): string | undefined {
  const mount = opts?.remoteMountRoot?.trim();
  if (!mount) return undefined;
  // Write intent is only the gate: a command still has to *name* an offending
  // path before it is refused, so `mkdir -p /srv/work/x` (a write command)
  // never blocks on its own.
  for (const token of writeCandidateTokens(text)) {
    const reason = offendingHomePath(token, mount, opts ?? {});
    if (reason) return reason;
  }
  return undefined;
}
