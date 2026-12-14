import path from "node:path";
import { isUnderRoot, LEGACY_REMOTE_STAGE_DIR_NAME, REMOTE_STAGE_DIR_NAME } from "./remote-target.js";
import { nameAliases } from "./codename.js";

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

/** Words that start a command line without being its command, and the options of each that take a value. */
const COMMAND_PREFIXES: ReadonlyMap<string, ReadonlySet<string>> = new Map(Object.entries({
  sudo: new Set(["-u", "-g", "-C", "-D", "-h", "-p", "-r", "-t", "-U", "-T"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "-C", "-S"]),
  nice: new Set(["-n"]),
  ionice: new Set(["-c", "-n", "-p"]),
  nohup: new Set(), exec: new Set(), command: new Set(), builtin: new Set(), time: new Set(), stdbuf: new Set(),
  // Shell keywords that precede a command on the same line.
  then: new Set(), do: new Set(), else: new Set(), elif: new Set(), if: new Set(), while: new Set(), until: new Set(), "!": new Set(), "{": new Set(),
}));
const ELEVATING_PREFIXES = new Set(["sudo", "doas"]);

/**
 * A command word as the shell would run it: quotes and backslashes (`\rm`,
 * `r\m`) dropped and a directory (`/bin/rm`) removed. Lower-cased, since on a
 * case-insensitive filesystem (macOS by default) `RM` runs `rm`.
 */
function commandName(word: string): string {
  return word.replace(/['"\\]/g, "").replace(/^.*\//, "").toLowerCase();
}

/** One command's words, with any `VAR=value`, `sudo`/`env`/`nice`… prefix and its options removed. */
function stripCommandPrefix(words: readonly string[]): { words: string[]; elevated: boolean } {
  let i = 0;
  let elevated = false;
  while (i < words.length) {
    const word = words[i]!;
    if (ENV_ASSIGNMENT.test(word)) {
      i++;
      continue;
    }
    const name = commandName(word);
    const prefix = COMMAND_PREFIXES.get(name);
    if (!prefix) break;
    if (ELEVATING_PREFIXES.has(name)) elevated = true;
    i++;
    while (words[i]?.startsWith("-")) i += prefix.has(words[i]!) ? 2 : 1;
  }
  return { words: words.slice(i), elevated };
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

/** A redirection operator written as a word of its own (`>`, `2>>`, `<`, `>|`, `&>`): the word after it is a file, not an argument. */
const REDIRECTION = /^(?:\d*|&)(?:[<>]|>>|>\||<>|<<-?|<<<|[<>]&)$/;

/** `args` without redirection operators that stand alone and the file each names (`> /dev/null`). */
function withoutRedirections(args: readonly string[]): string[] {
  const kept: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (REDIRECTION.test(args[i]!)) i++;
    else kept.push(args[i]!);
  }
  return kept;
}

/** The reason `rm …` (its arguments) is refused, if it removes a protected target recursively. */
function recursiveRemovalReason(args: readonly string[], elevated: boolean): string | undefined {
  const { recursive, operands } = parseRmArgs(withoutRedirections(args));
  if (!recursive || !operands.some(isProtectedRemovalTarget)) return undefined;
  return elevated ? SUDO_RM_REFUSAL : RM_REFUSAL;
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
 * `&` or `|` (`>&2`, `2>&1`, `&>`, `>|`), a command separator (captured), or a
 * run of anything else.
 */
const SEPARATOR_SCAN = /'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|[<>]&\d*-?|&>>?|>\||([;&|\n`()])|[^'"\\;&|\n`()<>]+|[<>]/g;

/**
 * The commands of a shell text split as the shell splits them: a separator
 * inside quotes or after a backslash (`rm -rf "a;b" /`, `x\|y`) is part of a
 * word, and so is the `&` or `|` of a redirection. Judged alongside
 * {@link commandSegments}, which still finds a command written inside a quoted
 * string or a heredoc, so a removal is refused when either reading refuses it.
 */
function quotedCommandSegments(text: string): string[] {
  const segments = [""];
  for (const [piece, separator] of text.replace(/\\\n/g, " ").matchAll(SEPARATOR_SCAN)) {
    if (separator) segments.push("");
    else segments[segments.length - 1] += piece;
  }
  return segments;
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
const COMMENT_SCAN = /'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|((?:^|\s)#[\s\S]*)|[\s\S]/g;

/** `segment` without its trailing comment, if it has one. */
function withoutComment(segment: string): string {
  return segment.replace(COMMENT_SCAN, (piece, comment: string | undefined) => (comment ? "" : piece));
}

/** The reason `text` is refused as a destructive command, if any of its commands is. */
function destructiveCommandReason(text: string): string | undefined {
  const readings = [
    ...commandSegments(text).map((segment) => commandWords(segment, false)),
    ...quotedCommandSegments(text).map((segment) => commandWords(segment, true)),
  ];
  for (const raw of readings) {
    const { words, elevated } = stripCommandPrefix(raw);
    if (words.length === 0) continue;
    const name = commandName(words[0]!);
    if (name === "rm") {
      const reason = recursiveRemovalReason(words.slice(1), elevated);
      if (reason) return reason;
    }
    if (DISK_DESTRUCTIVE.test([name, ...words.slice(1)].join(" "))) return DISK_REFUSAL;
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

/** The remote session's staged `$HUNDREDFOLD_HOME` — a symlink farm over the mount.
 *  Escaped from the shared constant so the two can never drift apart. */
const STAGE_FARM_SEGMENT = new RegExp(
  `(?:^|/)(?:${[REMOTE_STAGE_DIR_NAME, LEGACY_REMOTE_STAGE_DIR_NAME].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?:/|$)`,
);

/** Commands that create or overwrite a file named in their arguments. Matched
 *  anywhere a word starts, by path too (`/bin/cp`), on purpose: a write this layer cannot place is
 *  judged as a write. Only {@link isReadOnlySegment} clears a match. */
const WRITE_COMMAND = /(?:^|[;&|(]\s*|\s)(?:[^\s;&|()]*\/)?(?:tee|cp|mv|install|mkdir|rmdir|touch|rsync|ln|dd|truncate|unlink|rm)\b/i;
/** Tools that write no file of their own, whatever words they are given. */
const READ_ONLY_TOOLS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "cat", "head", "tail", "ls", "wc", "stat", "du", "tree"]);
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
function isReadOnlySegment(segment: string): boolean {
  const words = segment.trim().split(/\s+/).filter(Boolean);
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
  return text.split(/[;&|()`\n]/).some((segment) => WRITE_COMMAND.test(segment) && !isReadOnlySegment(segment));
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
const HOME_VARIABLE = new RegExp(`^\\$\\{?(?:${nameAliases((n) => n.upper).join("|")})_HOME\\}?(?=/)`);
/** An assignment to that variable; the value is captured. */
const HOME_ASSIGNMENT = new RegExp(`^(?:${nameAliases((n) => n.upper).join("|")})_HOME=(.*)$`);
/** A value built from the variable itself, which leads nowhere new. */
const HOME_REFERENCE = new RegExp(`\\$\\{?(?:${nameAliases((n) => n.upper).join("|")})_HOME`);
/** `${VAR:-default}` and its kin: the variable's name and the default are captured. */
const PARAMETER_DEFAULT = /\$\{([A-Za-z_]\w*):?[-=?+]([^{}]*)\}/g;
/** A quoted string, an escape, a comment (captured, with the delimiter before
 *  it) or one other character, read across lines so that a quote inside a
 *  comment opens no string. An escaped space or `;` starts no comment. */
const SCRIPT_COMMENT_SCAN = /'[^']*'?|"(?:\\[\s\S]|[^"\\])*"?|\\[\s\S]?|((?:^|[\s;&|()])#[^\n]*)|[\s\S]/g;
/** Text whose every quote is closed. Each alternative starts differently, so a
 *  failing match cannot backtrack: this runs inside the gateway's hook handler. */
const QUOTES_CLOSED = /^(?:'[^']*'|"(?:\\[\s\S]|[^"\\])*"|\\[\s\S]|\\$|[^'"\\])*$/;
/** What separates a path from the shell or program text around it. */
const PATH_DELIMITERS = /[\s'"`;|&<>()=,:@]+/;
/** The start of a path this layer can place: absolute, or rooted at a home. */
const ROOTED_WORD = /^(?:\/|~|\$\{?[A-Za-z_])/;

/** What a database path is judged against. */
interface DatabaseRoots {
  mount: string;
  gatewayHome: string;
  remoteHome?: string;
  /** What `$HUNDREDFOLD_HOME` stands for in this command. */
  stagedHome: string;
}

function databaseRoots(mount: string, opts: CommandPolicyOptions): DatabaseRoots {
  return {
    mount: normalizeRemotePath(mount),
    gatewayHome: opts.gatewayHome ? normalizeRemotePath(opts.gatewayHome) : "",
    remoteHome: opts.remoteHome,
    stagedHome: `/${REMOTE_STAGE_DIR_NAME}`,
  };
}

/** Whether `raw` names a SQLite file that leads to the gateway's home. */
function namesLiveDatabase(raw: string, roots: DatabaseRoots): boolean {
  const expanded = raw.replace(HOME_VARIABLE, () => roots.stagedHome);
  const candidate = normalizeRemotePath(expanded, roots.remoteHome);
  if (!path.posix.isAbsolute(candidate) || !SQLITE_FILE.test(path.posix.basename(candidate))) return false;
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

/**
 * The paths one command names, quoted code (`python3 -c "…connect('/x.db')"`)
 * included. Read twice: split at quotes, to reach a path inside a string, and
 * with quotes removed, so `"$HOME"/x.db` stays one path. A `${VAR:-default}`
 * is read both as `$VAR` and as its default.
 */
function namedPaths(segment: string): string[] {
  const text = segment.replace(PARAMETER_DEFAULT, "$$$1");
  const defaults = [...segment.matchAll(PARAMETER_DEFAULT)].map((match) => match[2]!);
  return [text, text.replace(/['"]/g, ""), ...defaults]
    .flatMap((reading) => reading.split(PATH_DELIMITERS))
    .map((word) => word.replace(/\\/g, "").replace(/^[[{]+/, ""))
    .filter((word) => ROOTED_WORD.test(word));
}

/** Whether this command is an `ssh`, whose paths name files on its target: the
 *  supported way to query the registry is to run the query on the gateway.
 *  An unclosed quote may have swallowed local lines, so such a text is judged. */
function runsOverSsh(segment: string): boolean {
  if (!QUOTES_CLOSED.test(segment)) return false;
  const { words } = stripCommandPrefix(commandWords(segment, true));
  const skip = commandName(words[0] ?? "") === "timeout" ? words.findIndex((word, i) => i > 0 && /^\d/.test(word)) + 1 : 0;
  return commandName(words[skip] ?? "") === "ssh";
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
function remoteDatabaseReason(text: string, opts: CommandPolicyOptions | undefined): string | undefined {
  const mount = opts?.remoteMountRoot?.trim();
  if (!mount) return undefined;
  const roots = databaseRoots(mount, opts!);
  // Comments go first: a quote in one would otherwise join the next line to it.
  const script = text.replace(SCRIPT_COMMENT_SCAN, (piece, comment: string | undefined) => (comment ? comment.slice(0, comment.indexOf("#")) : piece));
  for (const segment of quotedCommandSegments(script)) {
    if (runsOverSsh(segment)) continue;
    const named = namedPaths(segment).find((word) => namesLiveDatabase(word, roots));
    if (named) return liveDatabaseReason(named);
    roots.stagedHome = homeAfter(segment, roots.stagedHome);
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

export function evaluateCommandPolicy(command: string, opts?: CommandPolicyOptions): CommandPolicyDecision {
  const text = String(command ?? "").trim();
  if (!text) return { action: "allow" };
  const destructive = destructiveCommandReason(text);
  if (destructive) return { action: "block", reason: destructive };
  if (SECRET_PATH.test(text) && EXFIL.test(text)) {
    return { action: "block", reason: "Refusing command that appears to exfiltrate secret files" };
  }
  const remote = remoteDatabaseReason(text, opts) ?? remoteContainmentReason(text, opts);
  if (remote) return { action: "block", reason: remote };
  return { action: "allow" };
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
