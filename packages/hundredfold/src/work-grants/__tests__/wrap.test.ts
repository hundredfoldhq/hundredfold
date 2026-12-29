import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_HEAVY_RULES } from "../heavy-defaults.js";
import { heavyRuleFor, heavyRulesIn, wrap, type HeavyRule } from "../wrap.js";

const CLI = ["/usr/bin/node", "/opt/app/bin/hundredfold.js"];
const PREFIX = "/usr/bin/node /opt/app/bin/hundredfold.js grant run --auto --shell ";
const rule = (match: string, cpus: number | null = null): HeavyRule => ({ match, cpus, runMinutes: null });
const wrapped = (line: string) => wrap(line, DEFAULT_HEAVY_RULES, CLI)?.line ?? null;

describe("wrap", () => {
  it.each([
    "pnpm test",
    "yarn test",
    "npm run build",
    "pnpm -r test",
    "pnpm --filter web test",
    "pnpm --filter=web -C app run lint",
    "npm -w web test",
    "pnpm -C dir test",
    "npm --prefix x test",
    "timeout -k 5 600 npm test",
    "yarn --cwd web vitest",
    "timeout 600 npm test",
    "timeout -k 5 --signal=INT 10m pytest",
    "cargo test --workspace",
    "pnpm test 2>&1 | tail -n 50",
    "pnpm build > build.log 2>&1",
    "pnpm test >>out.log",
    "pytest < cases.txt",
    "CI=1 NODE_OPTIONS='--max-old-space-size=4096' pnpm test",
    "export CI=1; pnpm test",
    'pnpm test -- -t "it\'s quoted"',
    "pnpm test -- -t 'a && b; c | d'",
    'echo "start" && pnpm lint || echo "failed: $?"',
    "set -e\npnpm typecheck\npnpm lint # then lint",
    "pnpm test &&\n  pnpm build",
    "npx vitest run src/one.test.ts",
    "pnpm exec tsc --noEmit",
    "nice -n 10 pnpm exec eslint .",
    "env CI=1 pytest -q",
    "./node_modules/.bin/vitest run",
    'pytest "${TEST_DIR:-tests}"',
    "make -j8",
    "docker build -t app .",
    "./gradlew test",
    "./gradlew clean build",
    "./gradlew :app:test",
    "mvn -B verify",
    "mvn clean install",
    "pnpm -w turbo run typecheck",
    "pnpm vite build",
    "pnpm oxlint -c x src",
    "python -m mypy .",
    "uv run mypy src",
    "npm run type-check",
    "pytest -v",
    "go test -v ./...",
    "ctest -V",
    "npm run -w web test",
    "npm run --workspace=web build",
    "pnpm run -r build",
    "pnpm run --filter web test",
    "yarn run -T build",
    "yarn workspace web test",
    "yarn workspaces foreach -A run build",
    "yarn workspaces foreach -Apt -j 4 run test",
    "bun run --filter web test",
    "cargo +nightly test",
    "bunx vitest",
    "bun x vitest",
    "bun vitest",
    "npm exec vitest",
    "npm exec -- vitest",
    "pnpm dlx vitest",
    "echo 'done' && pnpm test",
    "pnpm test -- --grep '{a,b}'",
    "[ -v CI ] && pnpm test",
    "export PATH+=:x && pnpm test",
  ])("runs %j through a grant, the line unchanged inside", (line) => {
    const out = wrapped(line);
    expect(out?.startsWith(PREFIX)).toBe(true);
    const word = out!.slice(PREFIX.length);
    expect(execFileSync("sh", ["-c", `printf %s ${word}`], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })).toBe(line);
  });

  it.each([
    // Not heavy.
    "ls -la",
    "git status && git diff",
    "test -f package.json",
    "[ -d dist ] && echo built",
    "echo pnpm test",
    "grep -rn 'pnpm test' docs",
    "vitest --version",
    "pnpm dev",
    "turbo run dev",
    "yarn workspaces foreach --unheard-of run build",
    // Moves the shell anywhere but at the start.
    "cd web; pnpm test",
    "cd web\npnpm test",
    "cd web >/dev/null && pnpm test",
    "cd -P web && pnpm test",
    "cd && pnpm test",
    "cd web && cd app && pnpm test",
    "pnpm build && cd web && pnpm test",
    "FOO=1 cd web && pnpm test",
    "command cd web && pnpm test",
    "cd web && ls",
    // What follows would be skipped with a `cd` that fails.
    "cd web && pnpm test || true",
    "cd web && pnpm test; echo next",
    "cd web && pnpm test\necho next",
    "cd web && pnpm test | tail && pnpm lint || echo fallback",
    // The way out for a command that is a shell function.
    "bash -ic 'pnpm test'",
    "cd web && bash -ic 'make'",
    // Already asks for a grant, however it is started.
    "timeout -s INT 60 hundredfold grant run -- pnpm test && pnpm build",
    "bun /opt/app/bin/hundredfold.js grant run --shell 'x' && pnpm test",
    "docker compose up -d",
    // An option the list does not know could take the next word.
    "pnpm --unknown test",
    "pnpm --filter test",
    "timeout 600 ls",
    // Already asks for a grant.
    "hundredfold grant run -- pnpm test",
    "pnpm lint && hundredfold grant run --shell 'pnpm test'",
    "/usr/bin/node /opt/app/bin/hundredfold.js grant run -- pnpm test",
    // Background jobs.
    "pnpm test &",
    "pnpm dev & sleep 2; pnpm test",
    "nohup pnpm build",
    // Heredocs, substitutions and anything else that is not read in full.
    "cat <<EOF > x\npnpm test\nEOF\npnpm test",
    "pytest <<< 'x'",
    "pnpm test $(git diff --name-only)",
    "pnpm test `cat files`",
    'pnpm test "$(cat files)"',
    "(cd web && pnpm test)",
    "{ pnpm test; }",
    "for d in a b; do pnpm test; done",
    "if true; then pnpm test; fi",
    "pnpm test &> log",
    "pnpm test |& tail",
    "pnpm test >& log",
    "diff <(pnpm test) out",
    "pnpm test 'unclosed",
    'pnpm test "unclosed',
    "pnpm test \\",
    "pnpm test &&",
    "&& pnpm test",
    "pnpm test ; ; pnpm lint",
    "pnpm test >",
    // Means something else to sh.
    "source .venv/bin/activate && pytest",
    ". ./env.sh; pnpm test",
    "[[ -f x ]] && pnpm test",
    "time pnpm test",
    "nvm use && pnpm test",
    "pnpm test ${FILES[@]}",
    "pnpm test ${DIR/a/b}",
    "pnpm test $'a\\tb'",
    "pnpm test\r\n",
    // A new shell finds fewer files by it.
    'pnpm lint "src"/**/*.ts',
    "eslint src/**/*.ts",
    "make && ls src/** | wc -l",
  ])("leaves %j as typed", (line) => {
    expect(wrapped(line)).toBeNull();
  });

  it.each([
    // The word is a branch, a unit, a folder, a file or a package here.
    "git checkout dev && pnpm test",
    "systemctl start postgresql && make test",
    "docker start db && pnpm test",
    "mkdir -p watch && pnpm test",
    "eslint dev",
    "pytest start",
    "vitest run dev",
    // Behind an option, the word is its value.
    "webpack --env dev --mode production",
    "webpack --env dev",
    "webpack --config-name dev",
    "vitest -t watch",
    "vitest --project dev run",
    "vitest --coverage run dev",
    "vite --mode dev build && vite build",
    "nx --projects dev run-many -t build && nx build web",
    "cargo --config watch build && cargo test",
    "turbo run build --profile dev",
    "mvn -gs dev package",
    "jest watch",
    "tox -e dev",
    "make -C dev test",
    "make -j 4 test MODE=dev",
    "turbo run build --filter dev",
    "turbo run test -- dev",
    "nx build dev",
    "nx run dev:build && nx build web",
    "nx run-many -t build test --projects dev",
    "mvn -P dev package",
    "gradle -p dev build",
    "pnpm --filter dev test",
    "pnpm up && pnpm test",
    "yarn up lodash && yarn build",
    // It returns by itself.
    "docker compose up -d && pnpm test",
    "docker compose -f dev.yml up --detach db && pnpm test",
    "docker compose up --wait && pnpm test",
    "docker-compose up -d && pnpm test",
    // Watching is off, or `-w` is something else.
    "vitest run --watch=false",
    "vitest --watch false",
    "jest --watchAll=false",
    "vitest --watch --no-watch",
    "jest -w 4",
    "jest --watchman=false",
    "pnpm -w test",
    "pnpm build -w",
    "npm test -w web",
  ])("queues %j, which ends", (line) => {
    expect(wrapped(line)).toBe(`${PREFIX}'${line}'`);
  });

  it.each([
    "make dev",
    "make -j dev",
    "make -j4 build watch",
    "gmake -C web clean serve && make test",
    "pnpm build && pnpm start",
    "pnpm build && pnpm run --filter web dev",
    "npm run build && npm start",
    "yarn build && yarn workspace web start",
    "bun run build && bun run --filter web dev",
    "pnpm build && pnpm run up",
    "webpack serve",
    "npx webpack --config dev.js serve",
    "webpack --color serve",
    "webpack --env dev serve",
    "webpack --no-color --mode=development serve",
    "vitest --project dev watch",
    "vitest --coverage watch",
    "vite build && vite --mode dev serve",
    "nx build web && nx --verbose serve web",
    "cargo build && cargo -q watch",
    "pnpm webpack serve",
    "vite build && vite serve",
    "next build && next start",
    "ng build && ng serve",
    "turbo run build dev",
    "pnpm turbo run test --filter web && pnpm turbo dev",
    "nx build web && nx serve web",
    "nx run web:build && nx run web:serve:production",
    "nx run-many -t build serve",
    "nx affected --target=build,serve",
    "./gradlew bootRun",
    "gradle clean :app:bootRun",
    "./mvnw -pl web spring-boot:run",
    "docker compose build && docker compose up",
    "docker compose build && docker compose -p x up web",
    "docker compose build && docker compose watch",
    "docker-compose up && pnpm test",
    "tsc -w",
    "tsc --watch",
    "npx tsc -b -w",
    "pnpm exec vue-tsc --noEmit --watch",
    "pnpm tsc -w",
    "rollup -w",
    "rollup -c -w",
    "webpack -w",
    "vite build -w",
    "pnpm vite build -w",
    "pnpm vitest --watch",
    "vitest -w",
    "vitest watch",
    "vitest dev",
    "mocha --watch",
    "jest --watchAll",
    "pnpm test --watch",
    "npm test -- --watch",
    "vitest --watch=true",
    "cargo build && cargo watch -x test",
    "pnpm build && CI=1 nice -n 10 pnpm start",
    "cd web && pnpm build && pnpm start",
  ])("leaves %j as typed: it does not end", (line) => {
    expect(wrapped(line)).toBeNull();
  });

  it("wraps a server or a watch that a rule of the operator's names", () => {
    const rules = [...DEFAULT_HEAVY_RULES, rule("make dev"), rule("tsc --watch"), rule("docker compose up")];
    const wrapsWith = (line: string) => wrap(line, rules, CLI)?.line ?? null;
    for (const line of ["make dev", "tsc --watch --noEmit", "docker compose up web"]) expect(wrapsWith(line)).toBe(`${PREFIX}'${line}'`);
    for (const line of ["make serve", "make dev && pnpm start", "tsc -w"]) expect(wrapsWith(line)).toBeNull();
  });

  // These mean something else to `sh`, and the line runs in the session's own shell.
  it.each([
    'rm -rf "$D"/{dist,build} && pnpm build',
    "printf '%s ' 'x'{1,2} && pnpm test",
    'echo "a\\tb" > .env && pnpm test',
    "echo 'a\\nb' && pnpm test",
    "echo -n -e x && pnpm test",
    "set -o pipefail; pnpm test | tee log",
    "set -euo pipefail && pnpm test",
    "[ $CI == 1 ] && pnpm test",
    "eslint 'src/**/*.ts' src/*/*.ts",
    'eslint "src/**" \\*\\* *\\* "*"*',
    "vitest run src/{a,b}.test.ts",
    "echo $RANDOM && pnpm test",
    "echo -e 'a\\nb' && pnpm test",
  ])("wraps %j whole", (line) => {
    expect(wrapped(line)).toBe(`${PREFIX}'${line.replace(/'/g, `'\\''`)}'`);
  });

  it.each([
    ["cd web && pnpm test", "cd web && ", "pnpm test"],
    ['  cd "my app" &&\n  pnpm test | tail -20', '  cd "my app" &&\n  ', "pnpm test | tail -20"],
    ["cd ~/src/it\\ here && pnpm build && pnpm test", "cd ~/src/it\\ here && ", "pnpm build && pnpm test"],
    ["cd \"$ROOT\"/web && pnpm test", 'cd "$ROOT"/web && ', "pnpm test"],
  ])("keeps a leading cd of %j with the agent's shell", (line, kept, run) => {
    expect(wrapped(line)).toBe(`${kept}${PREFIX}'${run}'`);
  });

  it("leaves a line as typed when the host gave no command to run", () => {
    expect(wrap("pnpm test", DEFAULT_HEAVY_RULES, [])).toBeNull();
  });

  it("quotes the words that start the command line", () => {
    expect(wrap("pnpm test", DEFAULT_HEAVY_RULES, ["/opt/my app/node", "/opt/my app/it's.js"])!.line)
      .toBe(`'/opt/my app/node' '/opt/my app/it'\\''s.js' grant run --auto --shell 'pnpm test'`);
  });
});

describe("heavy rules", () => {
  const matched = (line: string, rules: readonly HeavyRule[]) => heavyRulesIn(line, rules).map((r) => r.match);

  it("takes the longest match", () => {
    expect(matched("make release", [rule("make"), rule("make release", 16)])).toEqual(["make release"]);
    expect(matched("make docs", [rule("make"), rule("make release", 16)])).toEqual(["make"]);
  });

  it("compares the words as typed before skipping a launcher", () => {
    expect(matched("yarn test", [rule("test"), rule("yarn test")])).toEqual(["yarn test"]);
    expect(matched("yarn test", [rule("test")])).toEqual(["test"]);
    expect(matched("test -d x", [rule("test")])).toEqual([]);
    expect(matched("time", [rule("time")])).toEqual([]);
  });

  it.each([
    "npx --yes vitest run",
    "npx -p vitest vitest",
    "pnpm exec vitest",
    "pnpm exec -- vitest",
    "yarn vitest",
    "nice -n10 vitest",
    "nice -n 10 pnpm exec vitest",
    "env -u CI A=1 vitest",
  ])("skips what only starts the command in %j", (line) => {
    expect(matched(line, [rule("vitest")])).toEqual(["vitest"]);
  });

  it("returns a rule for every heavy command of a line", () => {
    const rules = [rule("pnpm build", 8), rule("pnpm test", 4)];
    expect(heavyRulesIn("pnpm build && ls && pnpm test", rules)).toEqual(rules);
    expect(heavyRulesIn("(pnpm build)", rules)).toEqual([]);
  });

  it("sizes a command given as words", () => {
    expect(heavyRuleFor(["A=1", "/usr/local/bin/cargo", "test"], DEFAULT_HEAVY_RULES)?.match).toBe("cargo test");
    expect(heavyRuleFor([], DEFAULT_HEAVY_RULES)).toBeUndefined();
  });
});

// What a wrapped line does must be what the typed one does, whether or not its leading `cd` works.
describe.skipIf(process.platform === "win32")("a wrapped line, run by bash", () => {
  let root = "";

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "hf-wrap-"));
    fs.mkdirSync(path.join(root, "web"));
    fs.mkdirSync(path.join(root, "bin"));
    fs.writeFileSync(path.join(root, "bin", "make"), "#!/bin/sh\necho \"made in ${PWD##*/}\"\nexit 3\n", { mode: 0o755 });
    // Stands in for `hundredfold grant run --auto --shell <line>`: the line is its fifth argument.
    fs.writeFileSync(path.join(root, "grant.sh"), 'exec bash -c "$5"\n');
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const run = (line: string) => {
    const env = { ...process.env, PATH: `${path.join(root, "bin")}${path.delimiter}${process.env.PATH}` };
    const done = spawnSync("bash", ["-c", line], { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: done.status, stdout: done.stdout };
  };

  it.each([
    ["make || true", false],
    ["make || echo fallback", false],
    ["make; echo next", false],
    ["make\necho next", false],
    ["make && echo next", true],
    ["make | cat", true],
    ["make |\n  cat && echo next", true],
    ["make;", true],
  ])("does the same as typed: cd and then %j", (rest, isWrapped) => {
    for (const directory of ["web", "nowhere"]) {
      const line = `cd ${directory} && ${rest}`;
      const wrappedLine = wrap(line, DEFAULT_HEAVY_RULES, ["bash", path.join(root, "grant.sh")])?.line;
      expect(wrappedLine !== undefined).toBe(isWrapped);
      expect(run(wrappedLine ?? line)).toEqual(run(line));
    }
  });
});
