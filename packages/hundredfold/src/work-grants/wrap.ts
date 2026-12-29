/**
 * Which commands are heavy, and the line that runs one through a grant.
 *
 * Pure, and used three ways: the gateway's Claude hook and the OpenCode plugin
 * rewrite a line with {@link wrap}, and `grant run` sizes a request from the
 * same rules with {@link heavyRulesIn} and {@link heavyRuleFor}.
 */
import { grantAt } from "./grant-line.js";
import { ASSIGNMENT, hasRecursiveGlob, joinsOnlyByAndOrPipe, readShellLine, shellQuoteWord } from "./shell-line.js";

import type { HeavyRule } from "./heavy-defaults.js";

export type { HeavyRule } from "./heavy-defaults.js";

/** Shell builtins that share a name with a command: as typed, they are never heavy. */
const BUILTINS: ReadonlySet<string> = new Set(["test", "[", "time"]);
/** An invocation that only asks a tool about itself is not a run of it. `-v` is left out: it is often "verbose". */
const ABOUT_ITSELF = /^(?:--help|--version|-h|help|version)$/;

/** Words that only start another command, and the options of each that take a value. */
const LAUNCHERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["npx", new Set(["-p", "--package", "-c", "--call"])],
  ["bunx", new Set<string>()],
  ["yarn", new Set<string>()],
  ["bun", new Set<string>()],
  ["nice", new Set(["-n", "--adjustment"])],
  ["time", new Set(["-f", "-o", "--format", "--output"])],
  ["env", new Set(["-u", "-C", "--unset", "--chdir"])],
  ["timeout", new Set(["-k", "-s", "--kill-after", "--signal"])],
]);

/** A package manager's own way of running a program. */
const RUNNERS: ReadonlySet<string> = new Set(["pnpm exec", "pnpm dlx", "npm exec", "npm x", "bun x"]);

interface Options {
  flags: ReadonlySet<string>;
  values: ReadonlySet<string>;
}

const options = (flags: string, values: string): Options => ({ flags: new Set(flags.split(" ")), values: new Set(values.split(" ")) });

/** What each package manager takes before its command. One not listed could take the next word, so nothing is skipped past it. */
const MANAGERS: ReadonlyMap<string, Options> = new Map([
  ["pnpm", options(
    "-r --recursive -w --workspace-root -s --silent --if-present --parallel --no-bail --aggregate-output --stream --sequential --offline --prefer-offline --color --no-color",
    "-F --filter --filter-prod -C --dir --reporter --loglevel --workspace-concurrency --resume-from",
  )],
  ["npm", options(
    "-s --silent -q --quiet -d --if-present -ws --workspaces --include-workspace-root --ignore-scripts --foreground-scripts --offline --prefer-offline --color --no-color",
    "-w --workspace -C --prefix --loglevel",
  )],
  ["yarn", options("-s --silent -T --top-level --offline --prefer-offline --immutable", "--cwd")],
  ["bun", options("-b --bun --silent --if-present --smol", "-F --filter --cwd")],
]);

/** What `yarn workspaces foreach` takes, its short flags often written as one word. */
const FOREACH = options(
  "--all --recursive --parallel --topological --topological-dev --verbose --interlaced --worktree --no-private --since",
  "-j --jobs --include --exclude --from",
);
const FOREACH_SHORT_FLAGS = /^-[ARptivW]+$/;

const fileName = (word: string): string => word.replace(/^.*\//, "");

/** The index of the first word from `at` that is not an option of `known`; null at an option it does not have. */
function pastOptions(words: readonly string[], at: number, known: Options, short?: RegExp): number | null {
  while (at < words.length && words[at]!.startsWith("-")) {
    const [name, inline] = words[at]!.split("=", 2) as [string, string?];
    if (known.values.has(name)) at += inline === undefined ? 2 : 1;
    else if (inline === undefined && (known.flags.has(name) || short?.test(name))) at += 1;
    else return null;
  }
  return at;
}

/** `yarn workspace <name> …` and `yarn workspaces foreach … …` as the command they run in each. */
function inWorkspace(command: string[]): string[] {
  if (command[0] === "workspace") return command.slice(2);
  if (command[0] !== "workspaces" || command[1] !== "foreach") return command;
  const at = pastOptions(command, 2, FOREACH, FOREACH_SHORT_FLAGS);
  return at === null ? command : command.slice(at);
}

/** `run` takes the manager's options too, before the name of the script. */
function afterRun(command: string[], known: Options): string[] {
  const at = command[0] === "run" ? pastOptions(command, 1, known) : null;
  return at === null ? command : ["run", ...command.slice(at)];
}

/** `words` without what a package manager, or `cargo`'s toolchain, puts between the program and its command. */
function withoutManagerOptions(words: string[]): string[] {
  const name = fileName(words[0] ?? "");
  if (name === "cargo") return words[1]?.startsWith("+") ? [words[0]!, ...words.slice(2)] : words;
  const known = MANAGERS.get(name);
  const at = known ? pastOptions(words, 1, known) : null;
  if (!known || at === null) return words;
  const command = words.slice(at);
  return [words[0]!, ...afterRun(name === "yarn" ? inWorkspace(command) : command, known)];
}

/** `words` with one leading launcher, its options and its settings removed, or null when there is none. */
function withoutLauncher(words: readonly string[]): string[] | null {
  const name = fileName(words[0] ?? "");
  // `npm exec` and its like take `npx`'s options.
  if (RUNNERS.has(`${name} ${words[1]}`)) return words.slice(1 + afterLauncherOptions(words.slice(1), LAUNCHERS.get("npx")!));
  const takesValue = LAUNCHERS.get(name);
  if (!takesValue) return null;
  const at = afterLauncherOptions(words, takesValue);
  // `timeout` has its duration before the command.
  return words.slice(name === "timeout" ? at + 1 : at);
}

/** The index past a launcher's options and settings. */
function afterLauncherOptions(words: readonly string[], takesValue: ReadonlySet<string>): number {
  let at = 1;
  while (at < words.length && (words[at]!.startsWith("-") || ASSIGNMENT.test(words[at]!))) at += takesValue.has(words[at]!) ? 2 : 1;
  return at;
}

/** The rule with the most words that `words` begins with, its program compared by file name. */
function longestMatch(words: readonly string[], rules: readonly HeavyRule[]): HeavyRule | undefined {
  if (words.length === 0) return undefined;
  let best: { rule: HeavyRule; length: number } | undefined;
  for (const rule of rules) {
    const wanted = rule.match.trim().split(/\s+/);
    const starts = wanted.every((word, i) => (i === 0 ? fileName(words[0]!) === word : words[i] === word));
    if (!starts || (best && best.length >= wanted.length)) continue;
    if (words.length === wanted.length + 1 && ABOUT_ITSELF.test(words[wanted.length]!)) continue;
    best = { rule, length: wanted.length };
  }
  return best?.rule;
}

/** The longest match of one command, as typed or with its package manager's options skipped. */
function matchCommand(command: string[], rules: readonly HeavyRule[]): HeavyRule | undefined {
  return longestMatch(command, rules) ?? longestMatch(withoutManagerOptions(command), rules);
}

/** The rule one command, as its words, falls under. */
export function heavyRuleFor(words: readonly string[], rules: readonly HeavyRule[]): HeavyRule | undefined {
  const first = words.findIndex((word) => !ASSIGNMENT.test(word));
  let command: string[] | null = first < 0 ? [] : words.slice(first);
  if (command.length === 0) return undefined;
  if (!BUILTINS.has(command[0]!)) {
    const typed = matchCommand(command, rules);
    if (typed) return typed;
  }
  let skipped = false;
  for (let inner = withoutLauncher(withoutManagerOptions(command)); inner; inner = withoutLauncher(withoutManagerOptions(inner))) {
    command = inner;
    skipped = true;
  }
  return skipped && command.length > 0 ? matchCommand(command, rules) : undefined;
}

/** The rules the commands of a shell line fall under: none for a line that cannot be read. */
export function heavyRulesIn(line: string, rules: readonly HeavyRule[]): HeavyRule[] {
  return (readShellLine(line) ?? []).flatMap((words) => heavyRuleFor(words, rules) ?? []);
}

/** `cd <directory> &&` at the very start, the directory one word however it is quoted. */
const LEADING_CD = /^\s*cd[ \t]+(?:[^\s;&|<>()'"`\\-]|\\.|'[^']*'|"(?:[^"\\`]|\\.)*")(?:[^\s;&|<>()'"`\\]|\\.|'[^']*'|"(?:[^"\\`]|\\.)*")*[ \t]*&&\s*/;

/** Whether one of a command's words moves the shell. */
function changesDirectory(words: readonly string[]): boolean {
  const command = words.filter((word) => !ASSIGNMENT.test(word));
  return command[command[0] === "command" || command[0] === "builtin" ? 1 : 0] === "cd";
}

/**
 * `line` as the part the agent's own shell keeps and the part to run through the grant. A shell keeps its
 * directory between commands, so a leading `cd` stays in front; null when the line moves it anywhere else, or when
 * anything after `;`, `||` or a new line would then be skipped with a `cd` that fails.
 */
function splitLeadingCd(line: string): { kept: string; run: string } | null {
  const kept = LEADING_CD.exec(line)?.[0] ?? "";
  const run = line.slice(kept.length);
  const commands = readShellLine(run);
  if (!commands || commands.some(changesDirectory)) return null;
  return kept === "" || joinsOnlyByAndOrPipe(run) ? { kept, run } : null;
}

/**
 * The line that runs `line` through a grant, or null to leave it as typed: it is
 * not heavy, already asks for a grant, moves the shell's directory, or is not one
 * a new shell would run with the same meaning. `cli` is the absolute words that
 * start `hundredfold` on the host.
 */
export function wrap(line: string, rules: readonly HeavyRule[], cli: readonly string[]): { line: string } | null {
  const commands = readShellLine(line);
  if (cli.length === 0 || !commands || commands.some((words) => grantAt(words) >= 0)) return null;
  const split = hasRecursiveGlob(line) ? null : splitLeadingCd(line);
  if (!split || heavyRulesIn(split.run, rules).length === 0) return null;
  return { line: `${split.kept}${cli.map(shellQuoteWord).join(" ")} grant run --auto --shell ${shellQuoteWord(split.run)}` };
}
