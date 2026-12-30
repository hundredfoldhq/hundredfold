/** The words a command line puts in front of the command it is about: launchers, and package managers with their options. */
import { ASSIGNMENT } from "./shell-line.js";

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

export const fileName = (word: string): string => word.replace(/^.*\//, "");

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
export function withoutManagerOptions(words: string[]): string[] {
  const name = fileName(words[0] ?? "");
  if (name === "cargo") return words[1]?.startsWith("+") ? [words[0]!, ...words.slice(2)] : words;
  const known = MANAGERS.get(name);
  const at = known ? pastOptions(words, 1, known) : null;
  if (!known || at === null) return words;
  const command = words.slice(at);
  return [words[0]!, ...afterRun(name === "yarn" ? inWorkspace(command) : command, known)];
}

/** `words` with one leading launcher, its options and its settings removed, or null when there is none. */
export function withoutLauncher(words: readonly string[]): string[] | null {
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
