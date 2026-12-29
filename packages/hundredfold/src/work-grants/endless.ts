/**
 * Commands that do not end by themselves: servers and watches (the work grants gateway contract, "Heavy commands"). A
 * grant would hold its CPUs for nothing and then kill them, so a line with one in it is left as typed.
 *
 * A word such as `dev` or `start` counts only where it is the script, target or subcommand of a program that runs such
 * things: it is also a branch, a folder and what `systemctl` does.
 */
import type { HeavyRule } from "./heavy-defaults.js";
import { fileName, withoutLauncher, withoutManagerOptions } from "./launchers.js";
import { ASSIGNMENT } from "./shell-line.js";

const SERVES: ReadonlySet<string> = new Set(["dev", "serve", "start", "up", "bootRun", "spring-boot:run"]);
const setOf = (words: string): ReadonlySet<string> => new Set(words.split(" "));

const MANAGERS = setOf("pnpm npm yarn bun");
/** `pnpm up` updates packages; `pnpm run up` is a script. */
const UPDATES = setOf("pnpm npm yarn");

/** Programs that take several targets in any order, and the options of each that take the next word. */
const TARGETS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["make", setOf("-C --directory -f --file --makefile -I --include-dir -j --jobs -l --load-average -o --old-file --assume-old -W --what-if --new-file --assume-new -E --eval")],
  ["ninja", setOf("-C -f -j -k -l -t -d -w")],
  ["turbo", setOf("-F --filter --concurrency --cache-dir --cwd --env-mode --log-order --log-prefix --output-logs --team --token --api --ui --profile --graph")],
  ["gradle", setOf("-p --project-dir -b --build-file -c --settings-file -x --exclude-task -g --gradle-user-home -I --init-script --tests --console --max-workers -M --write-verification-metadata -F --dependency-verification --include-build --priority --warning-mode --args")],
  ["mvn", setOf("-f --file -pl --projects -P --activate-profiles -s --settings -t --toolchains -T --threads -rf --resume-from -l --log-file -b --builder -gs --global-settings -gt --global-toolchains")],
]);
/** `make -j dev` builds `dev`: these take a number, or nothing. */
const COUNT_MAY_FOLLOW = setOf("-j --jobs -l --load-average");
const NAMED_LIKE: ReadonlyMap<string, string> = new Map([["gmake", "make"], ["gradlew", "gradle"], ["mvnw", "mvn"]]);
const NX_TARGETS = /^(?:-t|--targets?)$/;
const COMPOSE_VALUES = setOf("-f --file -p --project-name --profile --env-file --project-directory --ansi --progress --parallel");
/** With one of these, `docker compose up` returns once the containers run. */
const DETACHES = /^(?:-[dVy]*d[dVy]*|--detach(?:=true)?|--wait(?:=true)?)$/;

/**
 * Tools whose first word that is no option is a file, a folder, a pattern or a program: `eslint dev` checks a folder.
 * `docker start` returns at once; `docker compose` is read on its own.
 */
const TAKES_PATHS = setOf(
  "jest mocha ava tsc vue-tsc eslint oxlint rollup tsup pytest py.test tox nox mypy pyright ruff flake8 pylint go ctest cmake golangci-lint docker python python3 node uv poetry",
);
/** Programs with a `watch` subcommand that no rule may name. */
const ALSO_WATCH = setOf("cargo gulp tsx vitest");
/** Where `-w` is `--watch`. Elsewhere it is a workspace, or a number of workers. */
const SHORT_WATCH = setOf("tsc vue-tsc rollup webpack vitest mocha ava");

/** The words from `at` that are neither options nor the values of those in `values`. After `--` they are another program's. */
function positionals(words: readonly string[], at: number, values: ReadonlySet<string>): string[] {
  const found: string[] = [];
  for (; at < words.length && words[at] !== "--"; at++) {
    if (values.has(words[at]!)) at += COUNT_MAY_FOLLOW.has(words[at]!) && !/^\d/.test(words[at + 1] ?? "") ? 0 : 1;
    else if (!words[at]!.startsWith("-") && !ASSIGNMENT.test(words[at]!)) found.push(words[at]!);
  }
  return found;
}

/** The options of each tool that stand alone. Any other is taken to have the word after it as its value. */
const FLAGS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["webpack", setOf("--color --hot --merge --watch -w --progress --analyze --bail --cache --profile --fail-on-warnings --disable-interpret")],
  ["vite", setOf("--cors --strictPort --force --experimentalBundle --clearScreen --emptyOutDir --app --watch -w")],
  ["vitest", setOf(
    "--watch -w --ui --open --hideSkippedTests --coverage --isolate --globals --dom --fileParallelism --passWithNoTests --logHeapUsage --detectAsyncLeaks --allowOnly --dangerouslyIgnoreUnhandledErrors --expandSnapshotDiff --disableConsoleIntercept --typecheck --cache --expect --printConsoleTrace --includeTaskLocation --run --clearScreen --standalone --clearCache --strictTags",
  )],
  ["nx", setOf("--verbose --skip-nx-cache --skipNxCache --skip-remote-cache --skipRemoteCache")],
  ["cargo", setOf("-q --quiet -v -vv --verbose --offline --locked --frozen")],
]);

/**
 * Where a tool's subcommand stands: at the first word that is neither an option nor an option's value; -1 without one. A
 * subcommand mostly comes first, so a word behind an option that is not known is read as its value.
 */
function subcommandAt(words: readonly string[]): number {
  const flags = FLAGS.get(fileName(words[0]!));
  for (let at = 1; at < words.length; at++) {
    const word = words[at]!;
    if (!word.startsWith("-")) return at;
    const alone = word.includes("=") || word.startsWith("--no-") || flags?.has(word) || words[at + 1]?.startsWith("-");
    if (!alone) at += 1;
  }
  return -1;
}

function subcommand(words: readonly string[]): string[] {
  const at = subcommandAt(words);
  return at < 0 ? [] : [words[at]!];
}

/** The script a package manager is asked to run, its options already skipped. */
function script(manager: string, words: readonly string[]): string[] {
  if (words[1] === "run") return words.slice(2, 3);
  return words.slice(1, 2).filter((word) => !(word === "up" && UPDATES.has(manager)));
}

/** `nx serve app`, `nx run app:serve`, `nx run-many -t build,serve`. */
function nxTargets(words: readonly string[]): string[] {
  const at = subcommandAt(words);
  if (at < 0) return [];
  const [command = "", ...rest] = words.slice(at);
  if (command === "run") return rest.slice(0, 1).flatMap((word) => word.split(":").slice(1, 2));
  if (command !== "run-many" && command !== "affected") return [command];
  return rest.flatMap((word, index) => {
    const inline = /^(?:-t|--targets?)=(.*)$/.exec(word)?.[1];
    if (inline !== undefined) return inline.split(",");
    // `-t build serve` takes every word up to the next option.
    const option = rest.slice(0, index).reverse().find((before) => before.startsWith("-"));
    return !word.startsWith("-") && option !== undefined && NX_TARGETS.test(option) ? word.split(",") : [];
  });
}

function composeSubcommand(words: readonly string[]): string[] {
  const [subcommand] = positionals(words, 1, COMPOSE_VALUES);
  if (subcommand === undefined || (subcommand === "up" && words.some((word) => DETACHES.test(word)))) return [];
  return [subcommand];
}

/** The targets of a program that takes several, or null for another program. */
function targets(program: string, words: readonly string[]): string[] | null {
  const known = NAMED_LIKE.get(program) ?? program;
  const values = TARGETS.get(known);
  // Gradle names a project's own task by its path: `:app:bootRun`.
  return values ? positionals(words, 1, values).map((word) => (known === "gradle" ? word.replace(/^.*:/, "") : word)) : null;
}

/** The subcommand of a tool that has them. */
function toolSubcommand(program: string, words: readonly string[], tools: ReadonlySet<string>): string[] {
  if (ALSO_WATCH.has(program)) return subcommand(words).filter((word) => word === "watch" || (program === "vitest" && word === "dev"));
  return tools.has(program) && !TAKES_PATHS.has(program) ? subcommand(words) : [];
}

/** The scripts, targets or subcommands one command names, for a program that runs such things. */
function named(words: readonly string[], tools: ReadonlySet<string>): string[] {
  const program = fileName(words[0]!);
  if (MANAGERS.has(program)) return script(program, words);
  if (program === "nx") return nxTargets(words);
  if (program === "docker-compose") return composeSubcommand(words);
  if (program === "docker" && words[1] === "compose") return composeSubcommand(words.slice(1));
  return targets(program, words) ?? toolSubcommand(program, words, tools);
}

/** The flag that has the command watch, the last one said winning. */
function watchFlag(words: readonly string[]): string | undefined {
  const program = fileName(words[0]!);
  const short = SHORT_WATCH.has(program) || (program === "vite" && words.includes("build"));
  let on: string | undefined;
  words.forEach((word, at) => {
    const [name, value = words[at + 1]] = word.split("=", 2) as [string, string?];
    if (name === "--no-watch") on = undefined;
    else if (name === "--watch" || name === "--watchAll" || (short && name === "-w")) on = value === "false" ? undefined : name;
  });
  return on;
}

/** `command`, and what is left of it as each launcher and package manager in front is taken off. */
function* readings(command: readonly string[]): Generator<string[]> {
  let next: string[] | null = [...command];
  while (next && next.length > 0) {
    const words = withoutManagerOptions(next);
    yield words;
    // A launcher's options are skipped; `pnpm` and `npm` run a tool by its bare name.
    next = withoutLauncher(words) ?? (MANAGERS.has(fileName(words[0]!)) && words[1] !== "run" ? words.slice(1) : null);
  }
}

/**
 * Whether one command, as its words, is a server or a watch. `matched` is the rule it falls under, if any: one that
 * names the very word that says so was written for such a command, and wins.
 */
export function neverEnds(words: readonly string[], rules: readonly HeavyRule[], matched?: HeavyRule): boolean {
  const first = words.findIndex((word) => !ASSIGNMENT.test(word));
  if (first < 0) return false;
  const tools = new Set(rules.map((rule) => rule.match.trim().split(/\s+/)[0]!));
  const meant = new Set(matched?.match.trim().split(/\s+/));
  for (const command of readings(words.slice(first))) {
    const says = [watchFlag(command), ...named(command, tools).filter((word) => SERVES.has(word) || word === "watch")];
    if (says.some((word) => word !== undefined && !meant.has(word))) return true;
  }
  return false;
}
