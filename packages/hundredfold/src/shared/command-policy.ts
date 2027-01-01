import path from "node:path";
import { isUnderRoot, LEGACY_REMOTE_STAGE_DIR_NAME, REMOTE_STAGE_DIR_NAME } from "./remote-target.js";
import { nameAliases } from "./codename.js";
import { grantRunIn, pastKeywords } from "../work-grants/grant-line.js";
import { DELETES, findOpens, mayBeNamed, readFind, runsReached, selectsByName, type FindCommand, type PrintedFile } from "./command-policy-find.js";
import { withoutHeredocs } from "./command-policy-heredoc.js";
import { sshLocalPart, type SshLocalPart } from "./command-policy-ssh.js";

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
/** The options of `runuser` that take a value. */
const RUNUSER_OPTIONS: ReadonlySet<string> = new Set(["-u", "-g", "-G", "-s", "-w", "-c", "--user", "--group", "--supp-group", "--shell", "--whitelist-environment", "--command", "--session-command"]);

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

/** Whether the options of a `runuser`, from `words[from]`, name a user: the words after them are then the command itself, not a script. */
function runsAsUser(words: readonly string[], from: number): boolean {
  return words.slice(from, afterOptions(words, from, RUNUSER_OPTIONS)).some((word) => /^(?:-[flmpP]*u|--us[a-z]*(?:=|$))/.test(unquoted(word)));
}

/** The value-taking options of the prefix `name`, whose own start at `words[from]`, if it is one. */
function prefixOptions(name: string, words: readonly string[], from: number, asUser: boolean | undefined): ReadonlySet<string> | undefined {
  return asUser && name === "runuser" && runsAsUser(words, from) ? RUNUSER_OPTIONS : COMMAND_PREFIXES.get(name);
}

/**
 * One command's words, with any redirection, `VAR=value`, `sudo`/`env`/`timeout`…
 * prefix and its own arguments removed, and the scripts a prefix hands on. With `asUser`, `runuser -u <user>` is one too:
 * the destructive rules and the scripts look past it, while what the remote rules take for the command stays `runuser`.
 */
function stripCommandPrefix(commandLine: readonly string[], asUser?: boolean): { words: string[]; elevated: boolean; scripts: string[] } {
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
    const prefix = prefixOptions(name, words, i + 1, asUser);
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

/** Where the script a shell's arguments give it with `-c` is: the first word that is not an option. */
function commandStringAt(args: readonly string[]): number | undefined {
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
  return wanted && i < args.length ? i : undefined;
}

/** That script, unquoted. */
function commandString(args: readonly string[]): string | undefined {
  const at = commandStringAt(args);
  return at === undefined ? undefined : unquoted(args[at]!);
}

/**
 * A `$0`, `$1`, `${1:?}`, `$@` or `$*` (the parameter captured), among the quotes and escapes of a script. `$$` is none,
 * nor is a form that may come to something else than the parameter (`${1:+x}`, `${1%.c}`).
 */
const PARAMETER_SCAN = /\$\$|\\[\s\S]|['"]|\$(?:([0-9@*])|\{([0-9]{1,3}|[@*])(?::?[-=?][^{}]*|%\/)?\})/g;
/** A parameter put into the script as it is: one that can end no quote and start no command there. */
const PLAIN_PARAMETER = /^[^'"`;&|()<>\n]*$/;

/** What a script's parameter, by its name, is filled with, in double quotes or not. */
function parameterValues(words: readonly string[]): (name: string, quoted: boolean) => string | undefined {
  const parameters = words.map((word) => (PLAIN_PARAMETER.test(word) ? word : undefined));
  const rest = parameters.slice(1).filter((word) => word !== undefined);
  // In double quotes each of `"$@"` stays a word of its own.
  const inQuotes = rest.join('" "');
  const bare = rest.join(" ");
  return (name, quoted) => {
    if (name !== "@" && name !== "*") return parameters[Number(name)];
    return quoted ? inQuotes : bare;
  };
}

/** The quote a script is inside after `token`, having been inside `quote` (`""` for none). */
function quoteAfter(quote: string, token: string): string {
  // A backslash is literal in single quotes, so `\'` closes them too.
  if (token === quote || (quote === "'" && token.endsWith("'"))) return "";
  return !quote && (token === "'" || token === '"') ? token : quote;
}

/** `script` with `valueOf` in place of its parameters, {@link MAX_EXPANSION} characters of them at most. */
function filledScript(script: string, valueOf: ReturnType<typeof parameterValues>): string {
  let quote = "";
  let room = MAX_EXPANSION;
  return script.replace(PARAMETER_SCAN, (token, plain?: string, braced?: string) => {
    const name = plain ?? braced;
    if (name === undefined) quote = quoteAfter(quote, token);
    const value = name === undefined || quote === "'" ? undefined : valueOf(name, quote !== "");
    if (value === undefined || value.length > room) return token;
    room -= value.length;
    return value;
  });
}

/**
 * A shell's `-c` script with the words that follow it in place of its `$0`, `$1`, `$@`…, if it names any:
 * `sh -c 'rm -rf "$0"' /` removes `/`. Paid for out of the text that may be judged again, and left once that is spent.
 */
function scriptWithParameters(args: readonly string[], budget: FindBudget): string | undefined {
  const at = commandStringAt(args);
  if (at === undefined || at + 1 >= args.length) return undefined;
  const written = unquoted(args[at]!);
  if (!written.includes("$") || written.length > Math.min(MAX_EXPANSION, budget.text)) return undefined;
  // An apostrophe in a comment opens no string.
  const script = withoutComments(written);
  const filled = filledScript(script, parameterValues(args.slice(at + 1).map(unquoted)));
  if (filled === script) return undefined;
  budget.text -= filled.length;
  return filled;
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

/** Stands for the name of anything below a `find`'s starting point: no literal matches it, nor a run of `?` anyone would write. */
const ANY_NAME = "\u0002".repeat(64);
/** How far below a `find`'s starting points a `-mindepth` is followed. */
const MAX_FIND_DEPTH = 8;
/**
 * How much may be spent on trying the tests of one command's `find`s, in characters of a test times characters of a path
 * it is tried on: enough for over a hundred everyday ones, and well under a second of the hook handler's time.
 */
const MAX_FIND_WORK = 20_000_000;
/**
 * The same again for looking at what a test could pick, which takes nothing from {@link MAX_FIND_WORK}: a `find` from `/`
 * with a name test is tried below its starts as often as without the looking.
 */
const MAX_PICK_WORK = 20_000_000;
/** How many characters of the command lines `find`s run may be judged again with what is found in place of `{}`. */
const MAX_FIND_TEXT = 2_000_000;

/** What is left of the work and text bounds for one command: all its readings, scripts and grants. */
interface FindBudget {
  work: number;
  pick: number;
  text: number;
  /** Which {@link PLACE_NAMES} each wildcard in a starting point stands for, and what each `find` may pick: worked out once. */
  names: Map<string, ReadonlySet<string>>;
  picked: Map<string, Found[] | undefined>;
}

/** How a command is being judged as destructive. */
interface Judging {
  /** Whether `$'…'` strings are being read as bash reads them. */
  ansi: boolean;
  finds: FindBudget;
}

/** What stands for what is found in a command line of a `find`, as written. */
const FOUND = /\\?\{\\?\}/;

/** Something a `find` may come to from one of its starting points: how it prints it, and what a remove of it amounts to. */
interface Found extends PrintedFile {
  standsFor: string;
}

/** The lookbehind starts a match only at the head of a run of slashes, which keeps a long run linear. */
const withoutEndingSlashes = (path: string): string => path.replace(/(?<!\/)\/+$/, "");

/** The starting point itself, and any file or directory below it, hidden or not. */
function foundFrom(start: string, minDepth: number): Found[] {
  const top = withoutEndingSlashes(start);
  const depth = Math.min(Math.max(minDepth || 1, 1), MAX_FIND_DEPTH);
  const below = `${top}${"/x".repeat(depth - 1)}`;
  const self = { printed: top || "/", depth: 0, directory: true, standsFor: top || "/" };
  return [self, ...[true, false].flatMap((directory) => [
    { printed: `${below}/${ANY_NAME}`, depth, directory, standsFor: `${top}/*` },
    { printed: `${below}/.${ANY_NAME}`, depth, directory, standsFor: `${top}/.*` },
  ])];
}

/** A `find`'s starting points that no remove may take whole, or take everything from. */
function protectedStarts(find: FindCommand): string[] {
  const starts = [...new Set(find.starts.map(unquoted))];
  return starts.filter((start) => isProtectedRemovalTarget(start) || isProtectedRemovalTarget(`${withoutEndingSlashes(start)}/*`));
}

/**
 * Protected places below `/` that a name or path test can pick from a `find` that starts above them, each with its
 * components; `*` is a child of any name. Not every child of a system tree has its name here.
 */
const PICKABLE: readonly { parts: string[]; directory: boolean }[] = [
  ...[...PROTECTED_TOP_LEVEL, "Users", "Library", "System", "Applications", "Volumes"].flatMap((top) => [top, `${top}/*`]),
  ...["bin", "sbin", "lib", "lib32", "lib64", "libexec", "share", "include", "local", "src"].map((name) => `usr/${name}`),
  "etc/ssh", "etc/ssl", "etc/systemd", "etc/pam.d", "boot/grub", "lib/modules", "lib/firmware", "lib/systemd", "System/Library",
  "home/*/*", "Users/*/*",
].map((path) => ({ parts: path.split("/"), directory: true }))
  // A child of any name may be a file as well.
  .flatMap((place) => (place.parts.includes("*") ? [place, { ...place, directory: false }] : [place]))
  .concat(["passwd", "shadow", "group", "fstab", "sudoers"].map((name) => ({ parts: ["etc", name], directory: false })));

/** The names that make up the {@link PICKABLE} places, and their length together. */
const PLACE_NAMES = [...new Set(PICKABLE.flatMap(({ parts }) => parts))];
const PLACE_NAMES_LENGTH = PLACE_NAMES.join("").length;

/** Takes `work` out of what is left of one kind, unless there is not that much. */
function spend(budget: FindBudget, kind: "work" | "pick", work: number): boolean {
  if (work > budget[kind]) return false;
  budget[kind] -= work;
  return true;
}

/** Which {@link PLACE_NAMES} a part of a starting point stands for, or undefined when there is no work left to tell. */
function placeNames(part: string, budget: FindBudget): ReadonlySet<string> | undefined {
  if (!GLOB_OR_BRACE.test(part)) return new Set([part]);
  const known = budget.names.get(part);
  if (known) return known;
  // Every choice of a brace group is tried on every name, which costs more per character than a test does.
  if (!spend(budget, "pick", 4 * part.length * PLACE_NAMES_LENGTH)) return undefined;
  const names = new Set(PLACE_NAMES.filter((name) => expandsTo(part, name)));
  budget.names.set(part, names);
  return names;
}

/** The starting points near enough the root to be above a {@link PICKABLE} place, in components, each once. */
function startsNearRoot(starts: readonly string[]): string[][] {
  const rooted = starts.filter((start) => start.startsWith("/")).map((start) => resolveComponents(start));
  // By where they lead, so that one place spelled many ways is looked below once. No pickable place is over three deep.
  return [...new Map(rooted.flatMap((parts) => (parts && parts.length <= 3 ? [[parts.join("/"), parts] as const] : []))).values()];
}

/**
 * The {@link PICKABLE} places below `above`, and, where a wildcard there stands for one, that place itself
 * (`find /* -name etc`), as far down as `find` looks. Undefined when there is no work left to tell.
 */
function placesBelow(above: readonly string[], find: FindCommand, budget: FindBudget): Found[] | undefined {
  const named = above.map((part) => placeNames(part, budget));
  if (named.includes(undefined) || !spend(budget, "pick", PICKABLE.length)) return undefined;
  const least = above.some((part) => GLOB_OR_BRACE.test(part)) ? 0 : 1;
  return PICKABLE.flatMap(({ parts, directory }) => {
    const depth = parts.length - above.length;
    if (depth < least || depth > find.maxDepth || depth < find.minDepth || !named.every((names, i) => names!.has(parts[i]!))) return [];
    const standsFor = `/${parts.join("/")}`;
    return [{ printed: standsFor.replaceAll("*", ANY_NAME), depth, directory, standsFor }];
  });
}

/** Those of the places below `starts` that a name or path test of `find` may pick, or undefined when there is no work left to tell. */
function pickedFrom(starts: readonly string[], find: FindCommand, budget: FindBudget): Found[] | undefined {
  const all = new Map<string, Found>();
  for (const above of startsNearRoot(starts)) {
    const below = placesBelow(above, find, budget);
    if (!below) return undefined;
    for (const found of below) all.set(`${found.depth}${found.directory}${found.standsFor}`, found);
  }
  // A test with a wildcard is tried character by character; one without is a plain comparison.
  const patterns = find.nameTests.reduce((total, { pattern }) => total + (GLOB_OR_BRACE.test(pattern) ? pattern.length : 1), 0);
  if (!spend(budget, "pick", 8 * patterns * all.size)) return undefined;
  return [...all.values()].filter(({ printed }) => mayBeNamed(find, printed, matchesFromStart));
}

/** {@link pickedFrom}, worked out once for each `find` a command is read to have; none without a name or path test. */
function pickedOnce(args: readonly string[], starts: readonly string[], find: FindCommand, budget: FindBudget): Found[] | undefined {
  if (find.nameTests.length === 0) return [];
  const key = args.join("\n");
  if (!budget.picked.has(key)) budget.picked.set(key, pickedFrom(starts, find, budget));
  return budget.picked.get(key);
}

/** `word` with each `$HOME` and `${HOME…}` in it written `~`. */
function withPlainHome(word: string): string {
  // Only what a `}` still follows is searched for `${HOME…}`: each one unclosed would be read to the end of the word.
  const closed = word.lastIndexOf("}") + 1;
  const braced = word.slice(0, closed).replace(/\$\{HOME(?:[^A-Za-z0-9_}][^}]*)?\}/g, "~");
  return (braced + word.slice(closed)).replace(/\$HOME(?![A-Za-z0-9_])/g, "~");
}

/** A `find`'s arguments with the home written one way, and without the `--` that may stand before its starting points. */
function findArguments(words: readonly string[]): string[] {
  const args = words.slice(1).map(withPlainHome);
  const first = args.findIndex((word) => !/^-(?:[HLP]|O\d*)$/.test(word));
  return args.filter((word, i) => i !== first || word !== "--");
}

/** What a path or a pattern for one starts from, as `find`'s tests compare them (`\u0001` is `/`): a home, the root, or neither. */
const startsFrom = (text: string): string | undefined => /^[~\u0001]/.exec(text)?.[0];

/**
 * Whether a `find` test's pattern holds of a name. Where a home is, is not known here, so a `-path` written from the root
 * may or may not hold of a path written from a home, and the other way round.
 */
function matchesFromStart(written: string, name: string): boolean | undefined {
  // An escaped character stands for itself. No name tried here has one of a pattern's own, so an escaped one matches nothing.
  const pattern = written.replace(/\\([\s\S])/g, (_escape, char: string) => (/[*?[\]\\]/.test(char) ? "\u0003" : char));
  // A `]` that comes first in a class is one of its characters, which the matcher does not know.
  if (/\[[!^]?\]/.test(pattern)) return undefined;
  // `find` takes a brace as itself, and nothing tried here has one in its name. In a class it may be what is not to match.
  const brace = pattern.indexOf("{");
  if (brace >= 0) return pattern.lastIndexOf("[", brace) >= 0 ? undefined : false;
  const [from, at] = [startsFrom(pattern), startsFrom(name)];
  return from && at && from !== at ? undefined : expandsTo(pattern, name);
}

/**
 * The command lines a `find` runs on a protected starting point, or on all that is in it, with that in place of `{}`:
 * `find ~ -exec rm -rf {} +` removes `~`, and `find ~ -delete` is read as the same. A name test that not every name
 * passes leaves out what is below, as the remove is then of what it picks, which may itself be a {@link PICKABLE} place.
 * Judged by the destructive rules as well as the command lines as written, so only those that may destroy what they are
 * given are of interest: what is found makes no other one to refuse.
 */
function findRunsFromStarts(words: readonly string[], budget: FindBudget): string[][] {
  if (!/^g?find$/.test(commandName(words[0] ?? "")) || !words.some((word) => word.includes("{") || MAY_DELETE.test(word.replace(/['"\\\n]/g, "")))) return [];
  const args = findArguments(words);
  const find = readFind(args);
  const runs = runsOnFound(find);
  if (runs.size === 0) return [];
  // Deeper than is followed, what is found is taken as at the deepest place that is.
  if (find.minDepth > MAX_FIND_DEPTH) find.minDepth = MAX_FIND_DEPTH;
  return linesOnFound(find, runs, args, budget);
}

/** The command lines of `runs` on all that is below the protected starts of `find`, and on what its tests can pick there. */
function linesOnFound(find: FindCommand, runs: ReadonlyMap<readonly string[], FoundRun>, args: readonly string[], budget: FindBudget): string[][] {
  const starts = protectedStarts(find);
  const below = starts.flatMap((start) => foundFrom(start, find.minDepth));
  const picked = pickedOnce(args, starts, find, budget);
  const tests = testsLength(args, find);
  const lines: string[][] = [];
  // Where what could be picked cannot be told, the tests are not read at all.
  const read = picked !== undefined && spend(budget, "work", trialWork(tests, below));
  if (!addRunsOn(lines, runs, below, read ? { find, itself: false } : undefined, budget) || !picked) return lines;
  const tried = spend(budget, "pick", trialWork(tests, picked));
  addRunsOn(lines, runs, picked, tried ? { find, itself: true } : undefined, budget);
  return lines;
}

/**
 * Adds to `lines` the command lines of `runs` that `find` reaches for each of `all`, or, with no `trial` there is work
 * for, every one of them. False once there is no text left to judge them again in.
 */
function addRunsOn(lines: string[][], runs: ReadonlyMap<readonly string[], FoundRun>, all: readonly Found[], trial: { find: FindCommand; itself: boolean } | undefined, budget: FindBudget): boolean {
  if (!trial) {
    const every = new Set(runs.values());
    // Many starts may lead to one place, which is gone through once.
    return [...new Set(all.map(({ standsFor }) => standsFor))].every((place) => [...every].every((run) => addRunOn(lines, run, place, budget)));
  }
  return all.every((found) => {
    const reached = runsReached(trial.find, found, matchesFromStart, trial.itself);
    return [...new Set(reached.map((words) => runs.get(words)))].every((run) => !run || addRunOn(lines, run, found.standsFor, budget));
  });
}

/** How long `words` are, with a space after each. */
const wordsLength = (words: readonly string[]): number => words.reduce((total, word) => total + word.length + 1, 0);

/** How long the words of a `find` are that are neither its starting points nor the commands it runs. */
function testsLength(args: readonly string[], find: FindCommand): number {
  return wordsLength(args) - wordsLength(find.starts) - find.runs.reduce((total, run) => total + wordsLength(run), 0);
}

/** The work of trying tests of this length on all that is `found`, each with the directories on the way to it. */
const trialWork = (tests: number, all: readonly Found[]): number => all.reduce((total, { printed, depth }) => total + tests * printed.length * (depth + 1), 0);

/** A command line of a `find` that is judged with what is found in place of its `{}`, and what it was judged with already. */
interface FoundRun {
  words: readonly string[];
  length: number;
  /** How many `{}` it has. */
  places: number;
  judgedWith: Set<string>;
}

/** Those of the command lines a `find` has, by its words there. Ones of the same text share an entry, so each is judged once. */
function runsOnFound(find: FindCommand): Map<readonly string[], FoundRun> {
  const byText = new Map<string, FoundRun>();
  const runs = new Map<readonly string[], FoundRun>();
  for (const run of find.runs) {
    // A `find` run by a `find` is read on its own, so a command line stops where the next one starts.
    const nested = run.findIndex((word) => FIND_EXEC.test(unquoted(word)));
    const words = nested < 0 ? run : run.slice(0, nested);
    // Without a `{}` it is judged as written.
    if (!words.some((word) => FOUND.test(word)) || !mayDestroy(words)) continue;
    const text = words.join(" ");
    const known = byText.get(text) ?? { words, length: text.length, places: text.split(FOUND).length - 1, judgedWith: new Set() };
    byText.set(text, known);
    runs.set(run, known);
  }
  if (find.deletes) runs.set(DELETES, { words: DELETES, length: wordsLength(DELETES), places: 1, judgedWith: new Set() });
  return runs;
}

/**
 * Adds to `lines` the command line `run` with `found` in place of `{}`, unless it is there already. One too long to judge
 * again is taken to remove what is found, which is refused, so false then: no other line need be added.
 */
function addRunOn(lines: string[][], { words, length, places, judgedWith }: FoundRun, found: string, budget: FindBudget): boolean {
  if (judgedWith.has(found)) return true;
  judgedWith.add(found);
  // Measured before it is filled: a long path in many places would use up the memory, which nothing can catch.
  const tooLong = length + places * found.length > budget.text;
  const line = tooLong ? ["rm", "-r", found] : words.map((word) => word.split(FOUND).join(found));
  budget.text -= wordsLength(line);
  lines.push(line);
  return !tooLong;
}

/** A word that may hold a `find`'s `-delete`. */
const MAY_DELETE = /-delete/;
/** Whether a command line may be or hold one that is refused for what it is given (`rm`, `dd`, a `find -delete`), however its words are quoted. */
const mayDestroy = (run: readonly string[]): boolean => run.some((word) => MAY_HOLD_ANSI_STRING.test(word) || /rm|dd|-delete/i.test(word.replace(/['"\\\n]/g, "")));

/** The command lines the destructive rules judge for a `find`. */
function destructiveRuns(words: readonly string[], judging: Judging): string[][] {
  return findCommands(words).concat(findRunsFromStarts(words, judging.finds));
}

/** The scripts one command hands to a shell as text, to be judged as if typed, and the command lines it runs itself. */
function handedScripts(commandLine: readonly string[], judging: Judging): { scripts: string[]; runs: string[][]; elevated: boolean } {
  const stripped = stripCommandPrefix(commandLine, true);
  const granted = pastGrants(stripped.words);
  const { words } = granted;
  let scripts = [...stripped.scripts, ...granted.scripts];
  const name = commandName(words[0] ?? "");
  const args = words.slice(1);
  if (name === "eval") scripts.push(evalScript(args));
  else if (SU_COMMANDS.has(name)) scripts.push(suScript(args) ?? "");
  // Not spread into a call: a line can hold more here-strings than a call takes arguments.
  else if (SHELLS.has(name)) scripts = scripts.concat(commandString(args) ?? "", scriptWithParameters(args, judging.finds) ?? "", hereStrings(commandLine));
  // A `--shell` line reads the grant's own stdin, so a shell in it is given each here-string.
  if (granted.shellLine) scripts = scripts.concat(hereStrings(commandLine));
  return { scripts: scripts.filter(Boolean), runs: destructiveRuns(words, judging), elevated: stripped.elevated || granted.elevated };
}

/** The reason one command (its words) is refused as destructive, if it is. */
function refusedCommandReason(commandLine: readonly string[], elevatedOutside: boolean, judging: Judging): string | undefined {
  const stripped = stripCommandPrefix(commandLine, true);
  const { words, elevated } = pastGrants(stripped.words);
  if (words.length === 0) return undefined;
  if (grantRunIn(words)?.command.length) return GRANT_DEPTH_REFUSAL;
  const name = commandName(words[0]!);
  const sudo = stripped.elevated || elevated || elevatedOutside;
  const reason = name === "rm" ? recursiveRemovalReason(words.slice(1), sudo) : undefined;
  if (reason) return reason;
  if (DISK_DESTRUCTIVE.test([name, ...words.slice(1)].join(" "))) return DISK_REFUSAL;
  return refusedRunReason(destructiveRuns(words, judging), sudo, judging);
}

/** The reason one of the command lines a `find` runs is refused, if one is. */
function refusedRunReason(runs: readonly string[][], elevated: boolean, judging: Judging): string | undefined {
  for (const run of runs) {
    const reason = refusedCommandReason(run, elevated, judging);
    if (reason) return reason;
  }
  return undefined;
}

/** The reason a command of this one script is refused; what the script hands on to a shell is added to `inner`. */
function scriptReason(script: string, elevated: boolean, inner: Map<string, boolean>, judging: Judging): string | undefined {
  const { commands, segments, substitutions } = destructiveReadings(script);
  for (const body of substitutions) handOn(inner, body, elevated);
  for (const command of commands) {
    const reason = refusedCommandReason(command, elevated, judging);
    if (reason) return reason;
  }
  for (const segment of segments) {
    const reason = segmentReason(segment, elevated, inner, judging);
    if (reason) return reason;
  }
  return undefined;
}

/** {@link scriptReason} for one command as written: the scripts it hands on, and, rewritten on its own, the command itself. */
function segmentReason(segment: string, elevated: boolean, inner: Map<string, boolean>, judging: Judging): string | undefined {
  const [written, ...rewritten] = quotingReadings(segment, judging.ansi);
  addHandedScripts(commandWords(written!, true), elevated, inner, judging);
  // The segment as written is among the commands already judged; a rewriting of it is not (`"$(rm -rf $'\x2f')"`). It
  // is split again: a separator that a misread quote had swallowed may stand outside quotes now.
  for (const command of new Set(rewritten.flatMap(quotedCommandSegments))) {
    const words = commandWords(command, true);
    const reason = refusedCommandReason(words, elevated, judging);
    if (reason) return reason;
    addHandedScripts(words, elevated, inner, judging);
  }
  return undefined;
}

/** Adds `script` to those still to be judged, with whether it runs under `sudo`. */
function handOn(inner: Map<string, boolean>, script: string, elevated: boolean): void {
  inner.set(script, elevated || (inner.get(script) ?? false));
}

/** Adds the scripts one command hands to a shell, or one it runs does, to `inner`. */
function addHandedScripts(words: readonly string[], elevatedOutside: boolean, inner: Map<string, boolean>, judging: Judging): void {
  const { scripts, runs, elevated } = handedScripts(words, judging);
  for (const script of scripts) handOn(inner, script, elevatedOutside || elevated);
  for (const run of runs) addHandedScripts(run, elevatedOutside || elevated, inner, judging);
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
function destructiveCommandReason(text: string, judging: Judging): string | undefined {
  // Each script with whether it runs under `sudo`.
  let pending = new Map([[text, false]]);
  for (let depth = 0; depth <= MAX_SCRIPT_DEPTH && pending.size > 0; depth++) {
    const inner = new Map<string, boolean>();
    const readings = [...pending].flatMap(([script, elevated]) => quotingReadings(script, judging.ansi).map((reading) => [reading, elevated] as const));
    for (const [script, elevated] of readings) {
      const reason = scriptReason(script, elevated, inner, judging);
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
/** The nesting that stands for a heredoc's text: as in double quotes, but nothing in it closes it. */
const HEREDOC = "<<";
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
/** How many variables are followed, how many values of each, and how much text their values may add to one command. */
const MAX_VARIABLES = 100;
const MAX_VALUES = 4;
const MAX_EXPANSION = 10_000;
/** How many characters of further readings any text may have, however short it is. */
const MIN_FURTHER = 20_000;
/** Shells whose `-c` argument is a script of its own. */
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
/** Commands whose `-c` argument goes to another user's shell. */
const SU_COMMANDS = new Set(["su", "runuser"]);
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
  /** What each variable the text sets may hold. */
  variables: ReadonlyMap<string, readonly string[]>;
  /** Whether `$'…'` strings are being read as bash reads them (see {@link withPlainStrings}). */
  ansi: boolean;
  /** The scripts judged already, each with where it was judged from. */
  judged: Set<string>;
  /** How many characters may still be read in a further way (see {@link affords}). */
  further: { left: number };
  /** Whether this is the exact pass over the scripts handed to a shell (see {@link shellScripts}). */
  exact: boolean;
  /** Set once the exact pass would read something this one does not. */
  differs: { found: boolean };
}

function databaseRoots(mount: string, opts: CommandPolicyOptions, text: string, ansi = false): DatabaseRoots {
  const root = normalizeRemotePath(mount);
  const gatewayHome = opts.gatewayHome ? normalizeRemotePath(opts.gatewayHome) : "";
  return {
    mount: root,
    gatewayHome,
    registryPaths: [root, gatewayHome].filter(Boolean).flatMap((home) => REGISTRY_FILES.map((file) => home + file)),
    remoteHome: opts.remoteHome,
    stagedHome: `/${REMOTE_STAGE_DIR_NAME}/sessions/current`,
    directories: [],
    variables: new Map(),
    ansi,
    judged: new Set(),
    further: { left: 4 * text.length + MIN_FURTHER },
    exact: false,
    differs: { found: false },
  };
}

/**
 * Whether `text` may still be read in one more way than the first. Such readings
 * hold others, so a text of thousands of unclosed quotes would stall the hook
 * handler; the first reading of everything is never given up.
 */
function affords(roots: DatabaseRoots, text: string): boolean {
  if (roots.further.left < text.length) return false;
  roots.further.left -= text.length;
  return true;
}

/** `roots` without the gateway's own path, which on this host is not the live database. */
function mountRoots(roots: DatabaseRoots): DatabaseRoots {
  return { ...roots, gatewayHome: "", registryPaths: roots.registryPaths.filter((file) => isUnderRoot(file, roots.mount)) };
}

/** `raw` with its home prefix expanded and its traversal resolved. */
function placedPath(raw: string, roots: DatabaseRoots): string {
  return normalizeRemotePath(raw.replace(HOME_VARIABLE, () => roots.stagedHome), roots.remoteHome);
}

/** Where a `*` matched at each of `starts` can end: anywhere up to the next `/`. Each offset is passed once, however many starts lead to it. */
function starEnds(name: string, starts: ReadonlySet<number>): ReadonlySet<number> {
  const ends = new Set<number>();
  for (const start of starts) {
    for (let at = start; !ends.has(at); at++) {
      ends.add(at);
      if (at === name.length || name[at] === "/") break;
    }
  }
  return ends;
}

/** Where one other piece of a pattern, matched at `start` of `name`, can end. Nothing but a literal matches a `/`. */
function pieceEnds(piece: string, name: string, start: number): number[] {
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
    if (group?.includes(",")) offsets = new Set(group.split(",").flatMap((choice) => [...globOffsets(choice, name, from)]));
    else if (pattern.startsWith("*")) offsets = starEnds(name, from);
    else offsets = new Set([...from].flatMap((start) => pieceEnds(pattern, name, start)));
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
    // The last choice of a brace group keeps its closing brace: `{-readonly,/x.db}`.
    .map((word) => (word.includes("{") ? word : word.replace(/(?<!\})\}+$/, "")))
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

/** One command of a script, and the parts of it the policy reads on their own. */
interface ScriptCommand {
  segment: string;
  /** All of its text: `segment`, unless that is a reading with the substitutions blanked. */
  whole: string;
  /** `segment` without the substitutions in {@link substitutions}. */
  rest: string;
  /** The scripts inside its double quotes. */
  substitutions: readonly string[];
}

/**
 * The live database a command that runs here names, if any. What it hands on (a
 * quoted `$( )`, the line of a `grant run --shell`) is judged as a script of its
 * own, where an `ssh` may name the gateway's path. That path is not looked for
 * twice, but the mount is: an `ssh` may print a path for this command to open.
 */
function liveDatabaseNamedHere({ segment, whole, rest }: ScriptCommand, roots: DatabaseRoots): string | undefined {
  const command = commandName(pastGrants(launchedWords(segment)).words[0] ?? "");
  const line = grantRunOf(commandWords(rest, true))?.script;
  const own = line ? withoutRedirections(commandWords(rest, true)).filter((word) => ![line, `--shell=${line}`].includes(unquoted(word))).join(" ") : rest;
  if (own === whole) return liveDatabaseNamed(whole, roots, command);
  return liveDatabaseNamed(whole, mountRoots(roots), command) ?? liveDatabaseNamed(own, roots, command);
}

/**
 * The live database one command opens from this host, if any. The local shell
 * opens what a command redirects, and a wrapper runs here, whatever the command
 * is, so their files are judged even where its words are not: an `ssh`'s name
 * files on its target, and a search tool's are text to look for.
 */
function liveDatabaseOpened(command: ScriptCommand, roots: DatabaseRoots, ssh: SshLocalPart | undefined): string | undefined {
  const { segment, whole } = command;
  const plain = whole.replace(/['"\\]/g, "");
  const found = !ssh && /find/i.test(plain) ? liveDatabaseFound(segment, roots) : undefined;
  // Every word looked at below is a piece of this text without its quotes, so most commands are settled here.
  if (found || !DATABASE_OR_PATTERN.test(plain)) return found;
  const here = [...redirectionTargets(commandWords(segment, true)), ...wrapperWords(segment)];
  const named = liveDatabaseNamed(here.join(" "), roots, "");
  if (named) return named;
  // In `ssh $HOST ls -l <path>` the shell may leave no host, and `-l` is then read as an option of the `ssh`. The
  // gateway's own path is far more likely to be the remote command's, and is not the live database here.
  return ssh ? liveDatabaseNamed(ssh.files.join(" "), mountRoots(roots), "") : liveDatabaseNamedHere(command, roots);
}

/** Commands that open none of the files they are given. */
const NAME_ONLY_TOOLS = new Set(["echo", "printf", "basename", "dirname", "realpath", "readlink"]);

/** Whether a command line `find` runs opens the files it is given. Unless they are picked by name, reading them as plain bytes is no open. */
function opensFound(run: readonly string[], byName: boolean): boolean {
  if (!run.some((word) => word.includes("{}"))) return false;
  const { words } = stripCommandPrefix(run);
  return byName || !(isReadOnlyCommand(words) || NAME_ONLY_TOOLS.has(commandName(words[0] ?? "")));
}

/** The registry file that a `find` in this command opens by finding it, if any. */
function liveDatabaseFound(segment: string, roots: DatabaseRoots): string | undefined {
  const words = pastGrants(launchedWords(segment)).words;
  if (!/^g?find$/.test(commandName(words[0] ?? ""))) return undefined;
  const find = readFind(words.slice(1));
  const byName = selectsByName(find.expression);
  const opens = (run: readonly string[]) => opensFound(run, byName);
  if (!find.deletes && !find.runs.some(opens)) return undefined;
  for (const start of find.starts) {
    for (const place of placesOf(start, roots)) {
      const found = registryFilesBelow(place, roots).find(({ below, depth }) => findOpens(find, start.replace(/\/+$/, "") + below, depth, { matches: expandsTo, opens }));
      if (found) return found.file;
    }
  }
  return undefined;
}

/** The registry's files at or below `place`, which may be a pattern, each with its path from there. */
function registryFilesBelow(place: string, roots: DatabaseRoots): { file: string; below: string; depth: number }[] {
  const top = place.replace(/\/+$/, "");
  const stage = STAGED_HOME.exec(`${top}/`)?.[0];
  const files = stage === undefined ? roots.registryPaths : REGISTRY_FILES.map((file) => stage + file);
  return files.flatMap((file) => {
    const parts = file.split("/");
    const at = parts.findIndex((_part, i) => expandsTo(top, parts.slice(0, i + 1).join("/")));
    // The gateway's own path is only looked for from inside it: `find ~` is no search of that home.
    if (at < 0 || (!isUnderRoot(file, roots.mount) && stage === undefined && !isUnderRoot(parts.slice(0, at + 1).join("/") || "/", roots.gatewayHome))) return [];
    return [{ file, below: parts.slice(at + 1).map((part) => `/${part}`).join(""), depth: parts.length - at - 1 }];
  });
}

/** `NAME=value`, both captured, and the commands that take several of them. */
const VARIABLE_ASSIGNMENT = /^([A-Za-z_]\w*)=([\s\S]*)$/;
const DECLARING_COMMANDS = new Set(["export", "declare", "typeset", "local", "readonly"]);
/** Variables that {@link placedPath} and {@link placesOf} expand themselves. */
const PLACED_VARIABLE = new RegExp(`^(?:HOME|PWD|(?:${nameAliases((n) => n.upper).join("|")})_HOME)$`);
/** A value that stays one word and holds no more to expand than those variables at its start. */
const PLAIN_VALUE = new RegExp(`^(?:\\$\\{?(?:HOME|PWD|(?:${nameAliases((n) => n.upper).join("|")})_HOME)\\}?(?=/|$))?[^\\s$\`'"\\\\;&|()<>]{1,1000}$`);
/** What a variable's `$name` or `${name}` (captured) is read among: escapes and quotes. */
const VARIABLE_SCAN = /\\[\s\S]|['"]|\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g;

/**
 * `segment` with the variables the text has set in place of their names, one
 * reading for each value they may have. None when it uses no such variable.
 */
function expandedReadings(segment: string, variables: DatabaseRoots["variables"]): string[] {
  if (variables.size === 0 || !segment.includes("$")) return [];
  const readings: string[] = [];
  let choices = 1;
  for (let choice = 0; choice < choices; choice++) {
    let quote = "";
    let room = MAX_EXPANSION;
    const reading = segment.replace(VARIABLE_SCAN, (token, plain?: string, braced?: string) => {
      if (token === "'" || token === '"') quote = quote === token ? "" : quote || token;
      const values = quote === "'" ? undefined : variables.get(plain ?? braced ?? "");
      if (!values || room <= 0) return token;
      choices = Math.max(choices, values.length);
      const value = values[Math.min(choice, values.length - 1)]!;
      room -= value.length;
      return value;
    });
    if (reading !== segment) readings.push(reading);
  }
  return readings;
}

/** `variables` once `assignments` are made. With `either`, what they held before stays possible. A value not plain here is not known. */
function assigned(variables: DatabaseRoots["variables"], assignments: readonly string[], either: boolean): DatabaseRoots["variables"] {
  const after = new Map(variables);
  for (const assignment of assignments) {
    const [, name, raw] = VARIABLE_ASSIGNMENT.exec(assignment) ?? [];
    if (name === undefined || PLACED_VARIABLE.test(name)) continue;
    const readings = expandedReadings(raw!, after);
    const values = (readings.length > 0 ? readings : [raw!]).map(unquoted).filter((value) => PLAIN_VALUE.test(value));
    const kept = either ? (after.get(name) ?? []) : [];
    after.delete(name);
    const possible = [...new Set([...values, ...kept])].slice(0, MAX_VALUES);
    if (possible.length > 0 && after.size < MAX_VARIABLES) after.set(name, possible);
  }
  return after;
}

/** What the shell's variables hold after this command: only one that does nothing but assign changes them. */
function variablesAfter(segment: string, separator: string, roots: DatabaseRoots): DatabaseRoots["variables"] {
  if (!segment.includes("=")) return roots.variables;
  const words = pastKeywords(withoutRedirections(commandWords(segment, true)));
  const declares = DECLARING_COMMANDS.has(words[0] ?? "");
  const assignments = declares ? words.slice(1).filter((word) => !word.startsWith("-")) : words;
  if (!declares && !assignments.every((word) => VARIABLE_ASSIGNMENT.test(word))) return roots.variables;
  return assigned(roots.variables, assignments, separator === "||" || separator === "&&");
}

/** `roots` for a script this command starts, which also has the variables set in front of the command. */
function rootsInside(segment: string, roots: DatabaseRoots): DatabaseRoots {
  if (!segment.includes("=")) return roots;
  const words = withoutRedirections(commandWords(segment, true));
  const set = words.slice(0, words.length - launchedWords(segment).length).filter((word) => VARIABLE_ASSIGNMENT.test(word));
  return set.length > 0 ? { ...roots, variables: assigned(roots.variables, set, false) } : roots;
}

/**
 * The script a `bash -c '…'` or `grant run --shell '…'` runs, which starts in
 * the directory the shell is in. A command is judged in two passes, never mixed,
 * as either's misreading would refuse what neither does alone. The loose one
 * strips a script's outer quotes. The exact one unquotes it as the shell does,
 * which follows quotes of its own (`'\''`, `\"`), and also reaches what an `eval`
 * runs and the shells a `find` starts.
 */
function shellScripts(segment: string, roots: DatabaseRoots): string[] {
  const granted = grantRunOf(commandWords(segment, true))?.script;
  if (granted) return [granted];
  const line = commandWords(segment, true);
  const own = launchedCommand(line);
  const found = findCommands(own.words).map((run) => launchedCommand(run));
  if (found.length > 0) roots.differs.found = true;
  const scripts = (roots.exact ? [own, ...found] : [own]).flatMap((command) => launchedScripts(command, roots));
  return scripts.concat(inputScripts(launchedCommand(line, true).words, line, roots));
}

/** The command a command line starts, past its prefixes and grants, and the scripts those hand to a shell (`flock -c`, `env -S`). */
function launchedCommand(commandLine: readonly string[], asUser = false): { words: string[]; scripts: string[] } {
  const stripped = stripCommandPrefix(commandLine, asUser);
  const { words, scripts } = pastGrants(stripped.words);
  return { words, scripts: [...stripped.scripts, ...scripts] };
}

/** The scripts one launched command runs. */
function launchedScripts({ words, scripts }: { words: string[]; scripts: string[] }, roots: DatabaseRoots): string[] {
  const handed = scripts.flatMap((script) => exactScripts(script, roots));
  const name = commandName(words[0] ?? "");
  if (name === "eval") {
    roots.differs.found = true;
    return roots.exact ? [...handed, evalScript(withoutRedirections(words.slice(1)))] : [];
  }
  if (name === "runuser" && runsAsUser(words, 1)) {
    roots.differs.found = true;
    return roots.exact ? handed.concat(launchedScripts(launchedCommand(words, true), roots)) : [];
  }
  // Followed by the exact pass alone, as `eval` is: the loose one may hand on text with an outer script's quoting
  // still in it, in which an `ssh` query passes for a local open.
  if (SU_COMMANDS.has(name)) return handed.concat(exactScripts(suScript(withoutRedirections(words.slice(1))), roots));
  return SHELLS.has(name) ? handed.concat(shellsOwnScripts(words, roots)) : handed;
}

/** The here-strings a shell reads its script from, if `words` are a shell given none other. `line` holds the redirections. */
function inputScripts(words: readonly string[], line: readonly string[], roots: DatabaseRoots): string[] {
  if (!SHELLS.has(commandName(words[0] ?? "")) || !readsItsInput(words.slice(1))) return [];
  return hereStrings(line).flatMap((script) => exactScripts(script, roots));
}

/** Whether a shell with these arguments reads its script from its input: no `-c`, and `-s` or no script file. */
function readsItsInput(args: readonly string[]): boolean {
  let told = false;
  let i = 0;
  for (; i < args.length; i++) {
    const arg = unquoted(args[i]!);
    if (arg === "--" || arg === "-") {
      i++;
      break;
    }
    if (!/^[-+]./.test(arg)) break;
    if (/^-[^-]*c/.test(arg)) return false;
    told ||= /^-[^-]*s/.test(arg);
    i += shellOptionValues(arg);
  }
  return told || i >= args.length;
}

/** `script`, already unquoted, for the exact pass, which this makes sure is taken. */
function exactScripts(script: string | undefined, roots: DatabaseRoots): string[] {
  if (!script) return [];
  roots.differs.found = true;
  return roots.exact ? [script] : [];
}

/**
 * The readings of a shell's script: the word after `-c`, and, where the shell takes another one (`bash -c -e '…'`,
 * `bash -ce '…'`), that one too.
 */
function shellsOwnScripts(words: readonly string[], roots: DatabaseRoots): string[] {
  const option = words.findIndex((word) => /^-[a-z]*c$/i.test(word));
  const after = option < 0 ? undefined : words[option + 1];
  const at = commandStringAt(words.slice(1));
  const taken = at === undefined ? undefined : words[at + 1];
  const readings = after ? scriptReadings(after, roots) : [];
  return taken && taken !== after ? readings.concat(exactScripts(unquoted(taken), roots)) : readings;
}

/**
 * A shell's script as {@link shellScripts} reads it. With `ansi` the loose pass takes both readings: the stripped one
 * may be all that refuses what a runner not followed here is given (`su -c '…'`, `echo '…' | bash`), or a script in
 * backticks or a heredoc, where the shell removes one more level of escapes than either reading does.
 */
function scriptReadings(script: string, roots: DatabaseRoots): string[] {
  const exact = unquoted(script);
  if (roots.exact) return [exact];
  const stripped = script.replace(/^(['"])([\s\S]*)\1$/, "$2");
  if (!roots.ansi) {
    if (exact !== stripped) roots.differs.found = true;
    return [stripped];
  }
  return quotesOnlySsh(exact) ? [exact] : [...new Set([stripped, exact])];
}

/** Whether `script` runs a {@link PLAIN_SSH} and has no quotes but in its words: stripped, that query looks like a local one. */
function quotesOnlySsh(script: string): boolean {
  if (/[$`]|<</.test(script) || !namesOnlyPlainSsh(script)) return false;
  const segments = quotedCommandSegments(script);
  return segments.some(runsOverSsh) && segments.every((segment) => !/['"\\]/.test(segment) || runsOverSsh(segment));
}

/** Whether this command is an `ssh`, whose paths name files on its target: the
 *  supported way to query the registry is to run the query on the gateway.
 *  An unclosed quote may have swallowed local lines, so such a text is judged. */
function runsOverSsh(segment: string): boolean {
  return QUOTES_CLOSED.test(segment) && commandName(pastGrants(launchedWords(segment)).words[0] ?? "") === "ssh";
}

/** What this command does on this host if it is an `ssh`, or undefined if all of it runs here. */
function sshHere(segment: string): SshLocalPart | undefined {
  if (!/s['"\\]*s['"\\]*h/i.test(segment) || !runsOverSsh(segment)) return undefined;
  const part = sshLocalPart(pastGrants(launchedWords(segment)).words.slice(1));
  return part.unsure ? undefined : part;
}

/** The tokens that open a nesting inside double quotes, and those that do outside them. */
const OPENS_IN_QUOTES = new Set(["$("]);
const OPENS_OUTSIDE = new Set(["$(", "(", "'", '"']);
/** Every substitution double quotes may hold: backticks and bash's `${ command; }` as well. */
const SUBSTITUTIONS_IN_QUOTES = new Set(["$(", "`", "${"]);
const NO_OPENERS: ReadonlySet<string> = new Set();
/** What closes each nesting that its own opening does not. */
const CLOSERS: Record<string, string> = { "(": ")", "{": "}", [HEREDOC]: "" };
/** What a nesting is kept as, where that is not the token itself. */
const NESTINGS: Record<string, string> = { "$(": "(", "${": "{" };

/** Update `open`, the quotes and parentheses a shell reader is inside, for the next `token`. */
function trackNesting(open: string[], token: string, inQuotes = OPENS_IN_QUOTES): void {
  const inside = open[open.length - 1] ?? "";
  // A backslash is literal in single quotes, so `\'` closes them too.
  if (token === (CLOSERS[inside] ?? inside) || (inside === "'" && token.endsWith("'"))) open.pop();
  else if (openersIn(inside, inQuotes).has(token)) open.push(NESTINGS[token] ?? token);
}

/** The tokens that open a nesting in `inside`: none in single quotes or backticks. */
function openersIn(inside: string, inQuotes: ReadonlySet<string>): ReadonlySet<string> {
  if (inside === "'" || inside === "`") return NO_OPENERS;
  return inside === '"' || inside === HEREDOC ? inQuotes : OPENS_OUTSIDE;
}

/** Whether `token` opens a substitution in `inside`, which has to be double quotes or a heredoc's text. */
function opensSubstitution(inside: string | undefined, token: string, inQuotes: ReadonlySet<string>): boolean {
  return (inside === '"' || inside === HEREDOC) && inQuotes.has(token);
}

/** A script inside double quotes, where it stands there and whether its end was found. */
interface Substitution {
  start: number;
  end: number;
  body: string;
  closed: boolean;
  /** Whether it was found in double quotes, so that the quotes in it are its own (see {@link withoutSubstitutions}). */
  quoted: boolean;
}

/**
 * The scripts inside double quotes (`"$(cd x && …)"`), outermost only.
 * {@link separatedCommands} reads a quoted string as one word, so a `cd` in one
 * would go unseen. One left open runs to the end. `inQuotes` says what opens one,
 * and `open` what `text` is already inside.
 */
function quotedSubstitutions(text: string, inQuotes = OPENS_IN_QUOTES, open: string[] = []): Substitution[] {
  const found: Substitution[] = [];
  const add = (end: number, closed: boolean): void => {
    const body = text.slice(start, end);
    found.push({ start, end, closed, quoted: true, body: backticked ? body.replace(/\\([$`"\\])/g, "$1") : body });
  };
  let start = -1;
  let depth = 0;
  let backticked = false;
  for (const { 0: token, index } of text.matchAll(/\\[\s\S]|\$\(|\$\{(?=[\s|])|['"()`}]/g)) {
    const inside = open[open.length - 1];
    trackNesting(open, token, inQuotes);
    if (start < 0 && opensSubstitution(inside, token, inQuotes)) {
      start = index + token.length;
      depth = open.length;
      backticked = token === "`";
    } else if (start >= 0 && open.length < depth) {
      add(index, true);
      start = -1;
    }
  }
  if (start >= 0) add(text.length, false);
  return found;
}

/**
 * The same, backticks and `${ command; }` included. Read apart from the `$( )`
 * alone and never instead of it: a stray backtick in quoted text would hide those
 * after it.
 */
function allQuotedSubstitutions(text: string, roots: DatabaseRoots): Substitution[] {
  const plain = quotedSubstitutions(text);
  if (!/`|\$\{[\s|]/.test(text)) return plain;
  const known = new Set(plain.map(({ body }) => body));
  const further = [...quotedSubstitutions(text, SUBSTITUTIONS_IN_QUOTES), ...escapedBackticks(text)];
  return [...plain, ...further.filter(({ body }) => !known.has(body) && affords(roots, body))].sort((a, b) => a.start - b.start);
}

/**
 * The backtick substitutions outside quotes that hold an escape. Their commands
 * are split out of the text like any other, but with a backslash too many: the
 * shell takes one off (`\$d`, a nested `` \` ``) before it reads them.
 */
function escapedBackticks(text: string): Substitution[] {
  const found: Substitution[] = [];
  let start = -1;
  for (const { 0: token, index } of text.matchAll(/'[^'`]*'|\\[\s\S]|`/g)) {
    if (token !== "`") continue;
    if (start >= 0) {
      const body = text.slice(start, index);
      if (/\\[$`\\]/.test(body)) found.push({ start, end: index, closed: true, quoted: false, body: body.replace(/\\([$`\\])/g, "$1") });
    }
    start = start < 0 ? index + 1 : -1;
  }
  return found;
}

/** What the shell runs of an unquoted heredoc's `body`, as subshells: its substitutions, for which quotes in it mean nothing. */
function heredocExpansions(body: string): string {
  const found = quotedSubstitutions(body, SUBSTITUTIONS_IN_QUOTES, [HEREDOC]);
  return found.filter(({ closed }) => closed).map(({ body: script }) => `(${script}\n)\n`).join("");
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
  const roots = databaseRoots(mount, opts!, text, ansi);
  const reason = scriptDatabaseReason(text, roots);
  // With a `$'…'` not rewritten the scanners misread its quotes, so the exact pass is left to the call that rewrites it.
  if (reason || !roots.differs.found || (!ansi && MAY_HOLD_ANSI_STRING.test(text))) return reason;
  // A pass of its own: what the loose one has judged already is judged again.
  return scriptDatabaseReason(text, { ...databaseRoots(mount, opts!, text, ansi), exact: true });
}

/** `text` without its comments and with its `\`-continued lines joined. Comments
 *  go first: a quote in one would otherwise join the next line to it. With `ansi`,
 *  each script's `$'…'` strings are rewritten on its own: one inside `"$( )"` or
 *  handed to a shell has its own quotes to follow. */
function scriptText(text: string, ansi: boolean): string {
  return withoutComments(ansi ? withPlainStrings(text) : text).replace(/\\\n/g, " ");
}

/** The reason one command is refused: for a database it names, or for one that
 *  a script inside it does. An `ssh` still runs its `"$( )"` on this host, and
 *  the programs its options name. */
function commandDatabaseReason(command: ScriptCommand, roots: DatabaseRoots, depth: number): string | undefined {
  const ssh = sshHere(command.segment);
  const named = liveDatabaseOpened(command, roots, ssh);
  if (named) return liveDatabaseReason(named);
  if (depth === MAX_SCRIPT_DEPTH) return undefined;
  const inside = rootsInside(command.segment, roots);
  for (const inner of new Set([...command.substitutions, ...(ssh ? ssh.scripts : shellScripts(command.segment, roots))])) {
    const reason = scriptDatabaseReason(inner, inside, depth + 1);
    if (reason) return reason;
  }
  return undefined;
}

/** {@link remoteDatabaseReason} for one script, starting from what `initial` says
 *  the shell knows. It is read with its heredocs' text as commands, which it may
 *  be, and without: a quote in that text opens no string on the lines after it. */
function scriptDatabaseReason(text: string, initial: DatabaseRoots, depth = 0): string | undefined {
  const from = JSON.stringify([depth, initial.stagedHome, initial.directories, [...initial.variables], text]);
  if (initial.judged.has(from)) return undefined;
  initial.judged.add(from);
  const reason = textDatabaseReason(text, initial, depth);
  if (reason) return reason;
  const outside = withoutHeredocs(text, heredocExpansions);
  return outside !== undefined && affords(initial, outside) ? textDatabaseReason(outside, initial, depth) : undefined;
}

/** `script` with the substitutions found in it blanked, so that every offset stays. */
function withoutSubstitutions(script: string, substitutions: readonly Substitution[]): string {
  let blanked = "";
  for (const { start, end } of substitutions) {
    if (end > blanked.length) blanked = (blanked + script.slice(blanked.length, start)).padEnd(end);
  }
  return blanked + script.slice(blanked.length);
}

/**
 * {@link scriptDatabaseReason} for one text. Its commands are split with each
 * quoted string ending at the next quote, and, where that differs, as the shell
 * splits them: the quotes inside `"$(ssh host "it's")"` are its own, and the
 * apostrophe opens no string on the commands after it.
 */
function textDatabaseReason(text: string, initial: DatabaseRoots, depth: number): string | undefined {
  const script = scriptText(text, initial.ansi);
  const substitutions = allQuotedSubstitutions(script, initial);
  const blanked = depth < MAX_SCRIPT_DEPTH ? withoutSubstitutions(script, substitutions) : script;
  const commands = separatedCommands(script);
  const reason = commandsDatabaseReason(scriptCommands(script, script, blanked, commands, substitutions), initial, depth);
  if (reason || blanked === script) return reason;
  // One found outside double quotes may stand in a single-quoted script (`sh -c '…'`), which blanking it hides from
  // the reading of that script. So the split is also taken with those left as they are.
  const quotedBlanked = withoutSubstitutions(script, substitutions.filter(({ quoted }) => quoted));
  for (const read of new Set([blanked, quotedBlanked])) {
    const nested = separatedCommands(read);
    const same = nested.length === commands.length && nested.every(({ start }, i) => start === commands[i]!.start);
    if (read === script || same || !affords(initial, read)) continue;
    const found = commandsDatabaseReason(scriptCommands(script, read, blanked, nested, substitutions), initial, depth);
    if (found) return found;
  }
  return undefined;
}

/** `commands`, the ones `read` is split into, each with its text in `script`, what is left of it in `blanked` and the substitutions it holds. */
function scriptCommands(script: string, read: string, blanked: string, commands: ReturnType<typeof separatedCommands>, substitutions: readonly Substitution[]): (ScriptCommand & { separator: string })[] {
  let next = 0;
  return commands.map(({ segment, separator, start }, i) => {
    const end = i + 1 < commands.length ? commands[i + 1]!.start : script.length;
    const inside: string[] = [];
    for (; substitutions[next] && substitutions[next]!.start <= end; next++) inside.push(substitutions[next]!.body);
    const from = start + separator.length;
    return { segment, separator, whole: read === script ? segment : script.slice(from, end), rest: blanked.slice(from, end), substitutions: inside };
  });
}

/** The reason one of a script's commands is refused. A subshell's changes to what the shell knows end with its parenthesis. */
function commandsDatabaseReason(commands: readonly (ScriptCommand & { separator: string })[], initial: DatabaseRoots, depth: number): string | undefined {
  let roots = initial;
  const outer: DatabaseRoots[] = [];
  for (const { separator, ...command } of commands) {
    if (separator === "(") outer.push(roots);
    else if (separator === ")") roots = outer.pop() ?? roots;
    const rests = expandedReadings(command.rest, roots.variables);
    const readings = expandedReadings(command.segment, roots.variables).map((segment, i) => ({ segment, whole: segment, rest: rests[i] ?? command.rest, substitutions: [] }));
    for (const reading of [command, ...readings]) {
      const reason = commandDatabaseReason(reading, roots, depth);
      if (reason) return reason;
    }
    roots = rootsAfter([command.segment, ...readings.map(({ segment }) => segment)], separator, roots);
  }
  return undefined;
}

/** What the shell knows after a command, given each reading of it: as written, and with its variables expanded. */
function rootsAfter(readings: readonly string[], separator: string, roots: DatabaseRoots): DatabaseRoots {
  const segment = readings[0]!;
  const places = readings.map((reading) => directoriesAfter(reading, separator, roots));
  // A `cd` with nothing to expand moves nowhere else, so its one reading is all there is.
  const directories = places.length === 1 ? places[0]! : [...new Set(places.flat())].slice(0, MAX_DIRECTORIES);
  return { ...roots, stagedHome: homeAfter(segment, roots.stagedHome), directories, variables: variablesAfter(segment, separator, roots) };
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
  const reason = namesLiveDatabase(raw, databaseRoots(mount, opts!, raw))
    ? liveDatabaseReason(raw)
    : offendingHomePath(raw, mount, opts!);
  return reason ? { action: "block", reason } : { action: "allow" };
}

/** The reason one command is refused, any grant in it aside. With `ansi`, its `$'…'` strings are read as bash reads them. */
function refusalReason(text: string, opts: CommandPolicyOptions | undefined, judging: Judging): string | undefined {
  const { ansi } = judging;
  const destructive = destructiveCommandReason(text, judging);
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
function typedRefusalReason(text: string, opts: CommandPolicyOptions | undefined, judging: Judging): string | undefined {
  let pending = new Set([text]);
  for (let depth = 0; pending.size > 0; depth++) {
    if (depth > MAX_GRANT_DEPTH) return GRANT_DEPTH_REFUSAL;
    const inner = new Set<string>();
    for (const command of pending) {
      const reason = refusalReason(command, opts, judging);
      if (reason) return reason;
      for (const granted of grantedCommands(command, judging.ansi)) inner.add(granted.trim());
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
  const finds: FindBudget = { work: MAX_FIND_WORK, pick: MAX_PICK_WORK, text: MAX_FIND_TEXT, names: new Map(), picked: new Map() };
  const judged = (ansi: boolean) => typedRefusalReason(text, opts, { ansi, finds });
  let reason: string | undefined;
  try {
    reason = judged(false) ?? (MAY_HOLD_ANSI_STRING.test(text) ? judged(true) : undefined);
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
