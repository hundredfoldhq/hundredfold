import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { unwrapDiagnostic, wrapServerForCheck } from "../wrap-server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sdk = path.resolve(here, "..");
const webTypes = path.resolve(sdk, "../../web/node_modules/@types/react");
const guide = path.resolve(sdk, "../../../docs/apps.md");
const skill = path.resolve(sdk, "../template/skills/create-app/SKILL.md");
const tsc = path.join(path.dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");
const fixture = (name: string) => fs.readFileSync(path.join(here, "fixtures", name), "utf8");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "app-types-"));

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

interface Diagnostic {
  file: string;
  line: number;
  column: number;
  message: string;
}

/** Strict TypeScript over the given files, against the shipped types of `@hundredfold/app`. */
function typecheck(files: Record<string, string>): Diagnostic[] {
  const dir = fs.mkdtempSync(path.join(scratch, "case-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true,
      noEmit: true,
      allowJs: true,
      checkJs: true,
      target: "ES2022",
      lib: ["ES2022", "DOM"],
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "react-jsx",
      types: [],
      paths: {
        "@hundredfold/app": [path.join(sdk, "index.d.ts")],
        react: [path.join(webTypes, "index.d.ts")],
        "react/jsx-runtime": [path.join(webTypes, "jsx-runtime.d.ts")],
      },
    },
    include: Object.keys(files),
  }));
  const run = spawnSync(process.execPath, [tsc, "-p", "tsconfig.json", "--pretty", "false"], {
    cwd: dir,
    encoding: "utf8",
    stdio: "pipe",
  });
  const found = [...run.stdout.matchAll(/^(.+?)\((\d+),(\d+)\): error (.*)$/gm)].map((match) => ({
    file: match[1]!,
    line: Number(match[2]),
    column: Number(match[3]),
    message: match[4]!,
  }));
  // A config or launch failure prints no located diagnostic, and must not read as a clean check.
  if (run.status !== 0 && found.length === 0) throw new Error(`tsc failed: ${run.stdout}${run.stderr}`);
  return found;
}

/** An entry file as `check` type-checks it: rewritten, with diagnostics mapped back to the author's lines. */
function checkEntry(source: string, entry = "app.tsx"): Diagnostic[] {
  const wrapped = wrapServerForCheck(source, entry);
  if (!wrapped) return typecheck({ [entry]: source });
  const files = { [entry]: wrapped.source, [wrapped.declarations.fileName]: wrapped.declarations.source };
  return typecheck(files).map((diagnostic) => unwrapDiagnostic(diagnostic, wrapped));
}

const codeBlocks = (file: string) =>
  [...fs.readFileSync(file, "utf8").matchAll(/```tsx?\n([\s\S]*?)```/g)].map((match) => match[1]!);

const lineOf = (source: string, needle: string) => source.split("\n").findIndex((line) => line.includes(needle)) + 1;

/** Where `token` sits, on the first line holding `needle`. */
function position(source: string, needle: string, token: string) {
  const line = lineOf(source, needle);
  return { line, column: source.split("\n")[line - 1]!.indexOf(token) + 1 };
}

const SYNC_APP = `import type { AppServerContext } from '@hundredfold/app'
export const server = {
  count(input: { n: number }) { return input.n },
  ping() { return 'pong' },
  optional(input?: { n: number }) { return input?.n ?? 0 },
  plus(input: { n: number }, ctx: AppServerContext) { return input.n + (ctx.caller.kind === 'page' ? 1 : 0) },
  async viaServer(_input: {}, ctx: AppServerContext): Promise<void> {
    const counted: Promise<number> = ctx.server.count({ n: 1 })
    const pinged: Promise<string> = ctx.server.ping()
    const maybe: Promise<number> = ctx.server.optional()
    const added: Promise<number> = ctx.server.plus({ n: 1 })
    await Promise.all([counted, pinged, maybe, added])
  },
}
export const page: Promise<number>[] = [server.count({ n: 1 }), server.optional(), server.optional({ n: 1 }), server.plus({ n: 1 })]
export const pong: Promise<string> = server.ping()
export function gatewayCode(ctx: AppServerContext): number {
  return server.plus({ n: 1 }, ctx)
}
`;

const TYPED_ENTRY = `import type { AppServerContext } from '@hundredfold/app'
export const server = {
  double(input: { n: number }) { return input.n * 2 },
  async twice(input: { n: number }, ctx: AppServerContext): Promise<number> { return ctx.server.double(input) },
}
export const commands = [{ id: 'go', title: 'Go', run: () => server.double({ n: 1 }).then((n) => n.toFixed()) }]
`;

const PLAIN_ENTRY = `// @ts-check
export const server = {
  /** @param {{ n: number }} input */
  double(input) { return input.n * 2 },
  /**
   * @param {{ n: number }} input
   * @param {import('@hundredfold/app').AppServerContext} ctx
   * @returns {Promise<number>}
   */
  async twice(input, ctx) { return ctx.server.double(input) },
}
export const commands = [{ id: 'go', title: 'Go', run: () => server.double({ n: 1 }).then((n) => n.toFixed()) }]
`;

const ZERO_ARG_INTERNAL = `import { internal, type AppServerContext } from '@hundredfold/app'
export const server = {
  tick: internal(async () => 1),
  async run(_input: null, ctx: AppServerContext): Promise<number> { return ctx.server.tick() },
}
`;

const MARKUP = "export default function Page() { return <div>hello</div> }\n";

describe("@hundredfold/app types", { timeout: 60_000 }, () => {
  const mealPrep = fixture("meal-prep.tsx");

  it("compile the whole example app", () => {
    expect(checkEntry(mealPrep)).toEqual([]);
  });

  it("hold the contracted shapes, and refuse what falls outside them", () => {
    expect(typecheck({ "contract.ts": fixture("contract.ts") })).toEqual([]);
  });

  it("need the rewrite for one-argument calls from the page", () => {
    const messages = typecheck({ "app.tsx": mealPrep }).map((diagnostic) => diagnostic.message);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((message) => message.startsWith("TS2554"))).toBe(true);
  });

  it("make every stub call a promise, of synchronous functions too", () => {
    expect(checkEntry(SYNC_APP)).toEqual([]);
    const misused = SYNC_APP.replace("export const pong: Promise<string>", "export const pong: string");
    expect(checkEntry(misused)).toEqual([expect.objectContaining({ line: lineOf(misused, "const pong") })]);
  });

  it("call an internal function that takes no input from ctx.server", () => {
    expect(checkEntry(ZERO_ARG_INTERNAL)).toEqual([]);
  });

  it("type ctx.server from the app's own server", () => {
    const broken = mealPrep
      .replace("ctx.server.startStep({ id: next.id })", "ctx.server.startStep({ id: 1 })")
      .replace("await ctx.timers.cancel(`step:${id}`)", "await ctx.server.missing({})");
    const found = checkEntry(broken).map((diagnostic) => diagnostic.line);
    expect(found.sort((a, b) => a - b)).toEqual(
      [lineOf(broken, "ctx.server.startStep("), lineOf(broken, "ctx.server.missing(")].sort((a, b) => a - b),
    );
  });

  it.each([
    ["a timer", "'stepDone', { id }", "'stepDon', { id }"],
    ["a callback", "callback: 'swapReady'", "callback: 'swapReday'"],
  ])("refuse %s naming no server function", (_what, from, to) => {
    const broken = mealPrep.replace(from, to);
    expect(checkEntry(broken)).toEqual([expect.objectContaining({ line: lineOf(broken, to) })]);
  });

  it.each([
    ["app.ts", TYPED_ENTRY],
    ["app.tsx", TYPED_ENTRY + MARKUP],
    ["app.js", PLAIN_ENTRY],
    ["app.jsx", PLAIN_ENTRY + MARKUP],
  ])("check an %s entry, and report its errors on the author's lines", (entry, source) => {
    expect(checkEntry(source, entry)).toEqual([]);
    const broken = source.replace("server.double({ n: 1 })", "server.double({ n: 'one' })");
    expect(checkEntry(broken, entry)).toEqual([
      expect.objectContaining({ file: entry, ...position(broken, "n: 'one'", "n: 'one'") }),
    ]);
  });

  it.each([
    ["on the renamed line", "export const server = {", "export const server: Nowhere = {", "Nowhere"],
    ["in a page call", "server.finishStep({ id: step.id })", "server.finishStep({ id: 1 })", "id: 1"],
  ])("report the author's own line and column %s", (_where, from, to, token) => {
    const broken = mealPrep.replace(from, to);
    expect(checkEntry(broken)).toEqual([expect.objectContaining(position(broken, to, token))]);
  });

  it("report the author's own column on the server name itself", () => {
    const found = checkEntry("export const server = { x: server.x, y: () => 1 }\n");
    expect(found).toContainEqual(expect.objectContaining({ line: 1, column: "export const ".length + 1 }));
    expect(found.every((diagnostic) => diagnostic.line === 1 && !diagnostic.message.includes("__srv"))).toBe(true);
  });

  it("compile the guide's app with its webhook and background task", () => {
    const blocks = codeBlocks(guide);
    const pick = (start: string) => blocks.find((block) => block.includes(start))!;
    const source = [
      "import type { AppBackgroundContext, WebhookRequest } from '@hundredfold/app'",
      pick("export default function MealPrep"),
      pick("export const webhooks"),
      pick("export const background"),
    ].join("\n");
    expect(checkEntry(source)).toEqual([]);
  });

  // The skill is all an agent reads before writing an app, so its app has to pass as written.
  it("compile the skill's app", () => {
    const [app] = codeBlocks(skill);
    expect(app).toContain("export const server");
    expect(checkEntry(app!)).toEqual([]);
  });
});

describe("wrapServerForCheck", () => {
  it("leaves a file without a server alone, comments and strings included", () => {
    expect(wrapServerForCheck("// export const server = {}\nexport const skill = `export const server = {}`\n")).toBeNull();
  });

  it("rewrites the declaration, not an earlier mention of it, without moving anything", () => {
    const source = "export const skill = `export const server = {}`\nexport const server = { ping: () => 1 }\n";
    const wrapped = wrapServerForCheck(source)!;
    const [first, second] = wrapped.source.split("\n");
    expect(wrapped.serverLine).toBe(2);
    expect(first).toBe(source.split("\n")[0]);
    expect(second).toHaveLength(source.split("\n")[1]!.length);
    expect(second!.indexOf("{")).toBe(source.split("\n")[1]!.indexOf("{"));
  });

  it("refuses a file that is no entry", () => {
    expect(() => wrapServerForCheck("export const server = {}", "app.py")).toThrow("app.py");
  });

  it("maps what it added back to the server line, and leaves the app's other files alone", () => {
    const wrapped = wrapServerForCheck("export const server = { ping: () => 1 }\n")!;
    const diagnostic = (file: string) => ({ file, line: 9, column: 4, message: "'__srv$' is odd" });
    const onServerLine = { file: "app.tsx", line: 1, column: 1, message: "'server' is odd" };
    expect(unwrapDiagnostic(diagnostic("app.tsx"), wrapped)).toEqual(onServerLine);
    expect(unwrapDiagnostic(diagnostic(wrapped.declarations.fileName), wrapped)).toEqual(onServerLine);
    expect(unwrapDiagnostic(diagnostic("steps.ts"), wrapped)).toEqual({ ...diagnostic("steps.ts"), message: "'server' is odd" });
  });
});
