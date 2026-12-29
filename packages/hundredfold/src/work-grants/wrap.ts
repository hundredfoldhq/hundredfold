/**
 * Which commands are heavy, and the line that runs one through a grant.
 *
 * Pure, and used three ways: the gateway's Claude hook and the OpenCode plugin
 * rewrite a line with {@link wrap}, and `grant run` sizes a request from the
 * same rules with {@link heavyRulesIn} and {@link heavyRuleFor}.
 */
import { grantAt } from "./grant-line.js";
import { ASSIGNMENT, readShellLine, shellQuoteWord } from "./shell-line.js";

import type { HeavyRule } from "./heavy-defaults.js";

export type { HeavyRule } from "./heavy-defaults.js";

/** Shell builtins that share a name with a command: as typed, they are never heavy. */
const BUILTINS: ReadonlySet<string> = new Set(["test", "[", "time"]);
/** An invocation that only asks a tool about itself is not a run of it. */
const ABOUT_ITSELF = /^(?:--help|--version|-h|-v|-V|help|version)$/;

/** Words that only start another command, and the options of each that take a value. */
const LAUNCHERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["npx", new Set(["-p", "--package", "-c", "--call"])],
  ["yarn", new Set<string>()],
  ["nice", new Set(["-n", "--adjustment"])],
  ["time", new Set(["-f", "-o", "--format", "--output"])],
  ["env", new Set(["-u", "-C", "--unset", "--chdir"])],
  ["timeout", new Set(["-k", "-s", "--kill-after", "--signal"])],
]);

interface ManagerOptions {
  flags: ReadonlySet<string>;
  values: ReadonlySet<string>;
}

const managerOptions = (flags: string, values: string): ManagerOptions => ({ flags: new Set(flags.split(" ")), values: new Set(values.split(" ")) });

/** What each package manager takes before its command. One not listed could take the next word, so nothing is skipped past it. */
const MANAGERS: ReadonlyMap<string, ManagerOptions> = new Map([
  ["pnpm", managerOptions(
    "-r --recursive -w --workspace-root -s --silent --if-present --parallel --no-bail --aggregate-output --stream --sequential --offline --prefer-offline --color --no-color",
    "-F --filter --filter-prod -C --dir --reporter --loglevel --workspace-concurrency --resume-from",
  )],
  ["npm", managerOptions(
    "-s --silent -q --quiet -d --if-present -ws --workspaces --include-workspace-root --ignore-scripts --foreground-scripts --offline --prefer-offline --color --no-color",
    "-w --workspace -C --prefix --loglevel",
  )],
  ["yarn", managerOptions("-s --silent --offline --prefer-offline --immutable", "--cwd")],
  ["bun", managerOptions("-b --bun --silent --if-present --smol", "-F --filter --cwd")],
]);

/** `words` without the options a package manager takes before its command; unchanged when one is not known. */
function withoutManagerOptions(words: string[]): string[] {
  const options = MANAGERS.get(fileName(words[0] ?? ""));
  if (!options) return words;
  let at = 1;
  while (at < words.length && words[at]!.startsWith("-")) {
    const [name, inline] = words[at]!.split("=", 2) as [string, string?];
    if (options.values.has(name)) at += inline === undefined ? 2 : 1;
    else if (options.flags.has(name) && inline === undefined) at += 1;
    else return words;
  }
  return at === 1 ? words : [words[0]!, ...words.slice(at)];
}

const fileName = (word: string): string => word.replace(/^.*\//, "");

/** `words` with one leading launcher, its options and its settings removed, or null when there is none. */
function withoutLauncher(words: readonly string[]): string[] | null {
  const name = fileName(words[0] ?? "");
  if (name === "pnpm" && words[1] === "exec") return words.slice(words[2] === "--" ? 3 : 2);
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
  const bare = withoutManagerOptions(command);
  return longestMatch(command, rules) ?? (bare === command ? undefined : longestMatch(bare, rules));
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

/**
 * The line that runs `line` through a grant, or null to leave it as typed: it is
 * not heavy, already asks for a grant, or is not one `sh -c` would run with the
 * same meaning. `cli` is the absolute words that start `hundredfold` on the host.
 */
export function wrap(line: string, rules: readonly HeavyRule[], cli: readonly string[]): { line: string } | null {
  const commands = readShellLine(line) ?? [];
  if (cli.length === 0 || commands.some((words) => grantAt(words) >= 0) || heavyRulesIn(line, rules).length === 0) return null;
  return { line: `${cli.map(shellQuoteWord).join(" ")} grant run --auto --shell ${shellQuoteWord(line)}` };
}
