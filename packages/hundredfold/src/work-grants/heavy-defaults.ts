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
