/**
 * Which commands are heavy, and the line that runs one through a grant.
 *
 * Pure, and used three ways: the gateway's Claude hook and the OpenCode plugin
 * rewrite a line with {@link wrap}, and `grant run` sizes a request from the
 * same rules with {@link heavyRulesIn} and {@link heavyRuleFor}.
 */
import { grantAt } from "./grant-line.js";
import { ASSIGNMENT, readShellLine, shellQuoteWord } from "./shell-line.js";

export interface HeavyRule {
  /** One or more words; a command whose first words are these matches. */
  match: string;
  cpus: number | null;
  runMinutes: number | null;
}

/** The package managers' own spellings of a script run. */
const PACKAGE_RUNNERS = ["pnpm", "pnpm run", "yarn", "yarn run", "npm run", "bun run"];
const PACKAGE_SCRIPTS = ["test", "build", "typecheck", "lint"];

const DEFAULT_MATCHES = [
  ...PACKAGE_RUNNERS.flatMap((runner) => PACKAGE_SCRIPTS.map((script) => `${runner} ${script}`)),
  "npm test", "npm t", "pnpm t", "bun test", "node --test",
  "vitest", "pnpm vitest", "jest", "pnpm jest", "mocha", "ava", "playwright test", "pnpm playwright test", "cypress run",
  "tsc", "pnpm tsc", "vue-tsc", "eslint", "pnpm eslint", "oxlint", "biome check", "biome lint", "biome ci",
  "turbo run", "turbo build", "turbo test", "turbo lint", "turbo typecheck",
  "nx test", "nx build", "nx lint", "nx run-many", "nx affected",
  "next build", "vite build", "webpack", "rollup", "tsup", "ng build", "ng test",
  "pytest", "py.test", "python -m pytest", "python3 -m pytest", "python -m unittest", "python3 -m unittest",
  "python -m build", "python3 -m build", "uv run pytest", "poetry run pytest", "tox", "nox", "mypy", "pyright",
  "ruff check", "flake8", "pylint",
  "go test", "go build", "go vet", "golangci-lint run",
  "cargo test", "cargo build", "cargo check", "cargo clippy", "cargo bench", "cargo nextest",
  "make", "ninja", "cmake --build", "ctest",
  "gradle build", "gradle test", "gradle check", "gradle assemble",
  "gradlew build", "gradlew test", "gradlew check", "gradlew assemble",
  "mvn compile", "mvn test", "mvn package", "mvn verify", "mvn install",
  "mvnw compile", "mvnw test", "mvnw package", "mvnw verify", "mvnw install",
  "docker build", "docker buildx build", "docker compose build",
];

export const DEFAULT_HEAVY_RULES: readonly HeavyRule[] = DEFAULT_MATCHES.map((match) => ({ match, cpus: null, runMinutes: null }));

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
]);

const fileName = (word: string): string => word.replace(/^.*\//, "");

/** `words` with one leading launcher, its options and its settings removed, or null when there is none. */
function withoutLauncher(words: readonly string[]): string[] | null {
  const name = fileName(words[0] ?? "");
  if (name === "pnpm" && words[1] === "exec") return words.slice(words[2] === "--" ? 3 : 2);
  const takesValue = LAUNCHERS.get(name);
  if (!takesValue) return null;
  let at = 1;
  while (at < words.length && (words[at]!.startsWith("-") || ASSIGNMENT.test(words[at]!))) at += takesValue.has(words[at]!) ? 2 : 1;
  return words.slice(at);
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

/** The rule one command, as its words, falls under. */
export function heavyRuleFor(words: readonly string[], rules: readonly HeavyRule[]): HeavyRule | undefined {
  const first = words.findIndex((word) => !ASSIGNMENT.test(word));
  let command: string[] | null = first < 0 ? [] : words.slice(first);
  if (command.length === 0) return undefined;
  if (!BUILTINS.has(command[0]!)) {
    const typed = longestMatch(command, rules);
    if (typed) return typed;
  }
  let skipped = false;
  for (let inner = withoutLauncher(command); inner; inner = withoutLauncher(inner)) {
    command = inner;
    skipped = true;
  }
  return skipped && command.length > 0 ? longestMatch(command, rules) : undefined;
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
