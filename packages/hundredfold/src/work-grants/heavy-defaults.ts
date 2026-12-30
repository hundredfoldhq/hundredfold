/**
 * The commands a host is told are heavy unless the operator says otherwise: test, build, typecheck and lint runs of the
 * common tools. A rule matches a command whose first words are its `match`; the work grants gateway contract,
 * "Heavy commands", says what is skipped on the way there. Nothing is imported here: an engine plugin loads this file.
 */

export interface HeavyRule {
  /** One or more words; a command whose first words are these matches. */
  match: string;
  cpus: number | null;
  runMinutes: number | null;
}

/** The package managers' own spellings of a script run. */
const PACKAGE_RUNNERS = ["pnpm", "pnpm run", "yarn", "yarn run", "npm run", "bun run"];
const PACKAGE_SCRIPTS = ["test", "build", "typecheck", "type-check", "lint"];

/** JavaScript tools, matched by their own name and as `pnpm` runs them; `yarn`, `npx` and `pnpm exec` are skipped over. */
const JS_TOOLS = [
  "vitest", "jest", "mocha", "ava", "playwright test", "cypress run",
  "tsc", "vue-tsc", "eslint", "oxlint", "biome check", "biome lint", "biome ci",
  // Tasks by name: `turbo run` alone would take in a dev server.
  "turbo run build", "turbo run test", "turbo run lint", "turbo run typecheck", "turbo run type-check",
  "turbo build", "turbo test", "turbo lint", "turbo typecheck",
  "nx test", "nx build", "nx lint", "nx run-many", "nx affected",
  "next build", "next lint", "vite build", "webpack", "rollup", "tsup", "ng build", "ng test", "ng lint",
];

const DEFAULT_MATCHES = [
  ...PACKAGE_RUNNERS.flatMap((runner) => PACKAGE_SCRIPTS.map((script) => `${runner} ${script}`)),
  "npm test", "npm t", "pnpm t", "bun test", "node --test",
  ...JS_TOOLS, ...JS_TOOLS.map((tool) => `pnpm ${tool}`),
  "pytest", "py.test", "tox", "nox", "mypy", "pyright", "ruff check", "flake8", "pylint",
  ...["python -m", "python3 -m"].flatMap((run) => ["pytest", "unittest", "build", "mypy", "ruff check"].map((tool) => `${run} ${tool}`)),
  ...["uv run", "poetry run"].flatMap((run) => ["pytest", "mypy", "ruff check"].map((tool) => `${run} ${tool}`)),
  "go test", "go build", "go vet", "golangci-lint run",
  "cargo test", "cargo build", "cargo check", "cargo clippy", "cargo bench", "cargo nextest",
  // Their targets and phases are the project's own, and come in any order.
  "make", "ninja", "gradle", "gradlew", "mvn", "mvnw",
  "cmake --build", "ctest",
  "docker build", "docker buildx build", "docker compose build",
];

export const DEFAULT_HEAVY_RULES: readonly HeavyRule[] = DEFAULT_MATCHES.map((match) => ({ match, cpus: null, runMinutes: null }));
