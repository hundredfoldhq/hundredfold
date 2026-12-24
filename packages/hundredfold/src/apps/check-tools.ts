import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { loadConfig } from "../shared/config.js";
import type { AppDescription } from "./describe.js";
import type { WrappedEntry } from "../../app-sdk/wrap-server.js";

/**
 * The two optional parts of `hundredfold app check` (research R4): strict type-checking against the shipped types of
 * `@hundredfold/app`, and linting with the `hundredfold-app` rules on oxlint. Both run as the installed tool's own
 * program on files outside the app folder, and either one reports itself skipped when its tool is not installed.
 */

const run = promisify(execFile);
const require = createRequire(import.meta.url);

export interface Problem {
  file: string;
  line: number;
  column: number;
  rule: string;
  message: string;
}

/** What one part came to: the problems it found, or why it did not run. */
export type PartResult = { problems: Problem[]; /** A part that ran with less than it should have: said in one line, never silently. */ notes?: string[] } | { skipped: string };

export const TYPE_CHECK = "type-check";
export const LINT = "lint";
const TOOL_RULE = "hundredfold-app/tool";
const PARSE_RULE = "hundredfold-app/parse";
const SERVER_FILE = /\.server\.[cm]?[jt]sx?$/;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const COPIED_FILE = /\.(?:[cm]?[jt]sx?|json)$/;
const MAX_OUTPUT = 64 * 1024 * 1024;
/** A tool that has not answered by now is stuck; it is killed and reported, not waited for. */
const TOOL_TIMEOUT_MS = 120_000;

/** A part that threw while setting up (a missing SDK folder, a full disk) is a failed check, never an escaping rejection. */
export async function guarded(tool: string, part: () => Promise<PartResult>): Promise<PartResult> {
  try {
    return await part();
  } catch (error) {
    return toolFailure(tool, (error as Error).message);
  }
}

// --- Where things are ------------------------------------------------------------------------------------------------

function findUp(from: string, relative: string): string | null {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, relative);
    if (fs.existsSync(candidate)) return candidate;
    if (path.dirname(dir) === dir) return null;
  }
}

/** The shipped `app-sdk/` folder, found from here whether this runs from `src/` or from `dist/src/`. */
function sdkDir(): string {
  const found = findUp(path.dirname(fileURLToPath(import.meta.url)), path.join("app-sdk", "index.d.ts"));
  if (!found) throw new Error("the app-sdk folder is missing from this install");
  return path.dirname(found);
}

/** Where an installed package's folder is, or null. Taken as a parameter so a test can say a tool is missing. */
export type ToolFinder = (name: string) => string | null;

export const findTool: ToolFinder = (name) => {
  try {
    return path.dirname(require.resolve(`${name}/package.json`));
  } catch {
    return null;
  }
};

/** `app-sdk/wrap-server.js`, the one rewrite the type test and `check` share. */
async function loadWrap(): Promise<typeof import("../../app-sdk/wrap-server.js")> {
  return import(pathToFileURL(path.join(sdkDir(), "wrap-server.js")).href);
}

interface LintPlugin {
  default: { rules: Record<string, unknown> };
}

async function loadPlugin(): Promise<{ file: string; rules: string[] }> {
  const file = path.join(sdkDir(), "lint", "index.js");
  const plugin = (await import(pathToFileURL(file).href)) as LintPlugin;
  return { file, rules: Object.keys(plugin.default.rules) };
}

// --- The app's files ---------------------------------------------------------------------------------------------------

/** Every source file of the app, relative to its folder: not `node_modules`, not hidden folders, no links. */
function appFiles(dir: string, relative = ""): string[] {
  return fs.readdirSync(path.join(dir, relative), { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : appFiles(dir, name);
    return entry.isFile() && COPIED_FILE.test(entry.name) ? [name] : [];
  });
}

function oneLine(text: string): string {
  return text.trim().split("\n")[0]!.trim();
}

function toolFailure(what: string, detail: string): PartResult {
  return { problems: [{ file: what, line: 1, column: 1, rule: TOOL_RULE, message: `${what} failed to run: ${oneLine(detail) || "no output"}` }] };
}

// --- Type-check ------------------------------------------------------------------------------------------------------

/** Without `@types/node` a `node:` import and the Node globals cannot resolve; those are the tool's gap, not the app's. */
const NODE_TYPES_GAP = /^TS(?:2307: Cannot find module 'node:|2580|2591|2503)/;
/** What an `any` from an unresolved module causes in a callback written against it: not the app's mistake either. */
const IMPLICIT_ANY = /^TS(?:7005|7006|7031|7034)$/;
const NODE_FALLBACK = "node-fallback.d.ts";
/** With no Node types, every `node:` module is `any`, so a `.server` file still compiles. */
const NODE_FALLBACK_SOURCE = 'declare module "node:*"\n';

function isNodeTypesGap(problem: Problem & { code: string }): boolean {
  return NODE_TYPES_GAP.test(`${problem.code}: ${problem.message}`) || (IMPLICIT_ANY.test(problem.code) && SERVER_FILE.test(problem.file));
}

function parseTsc(output: string): Array<Problem & { code: string }> {
  return [...output.matchAll(/^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/gm)].map((match) => ({
    file: match[1]!.replaceAll("\\", "/"),
    line: Number(match[2]),
    column: Number(match[3]),
    rule: match[4]!,
    code: match[4]!,
    message: match[5]!,
  }));
}

/** The app's source files copied into `copy`, its entry file replaced by the rewritten one when there is a `server`, and the
 *  app's own `node_modules` linked in so the gateway half's imports resolve. */
function stageCopy(dir: string, entryName: string, copy: string, wrapped: WrappedEntry | null): void {
  for (const file of appFiles(dir)) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    fs.copyFileSync(path.join(dir, file), path.join(copy, file));
  }
  if (wrapped) {
    fs.writeFileSync(path.join(copy, entryName), wrapped.source);
    fs.writeFileSync(path.join(copy, wrapped.declarations.fileName), wrapped.declarations.source);
  }
  if (fs.existsSync(path.join(dir, "node_modules"))) fs.symlinkSync(path.join(dir, "node_modules"), path.join(copy, "node_modules"), "dir");
}

interface TypeTools {
  sdk: string;
  reactTypes: string;
  nodeTypes: string | null;
}

/** Strict, no emit, `jsx: react-jsx`, with `@hundredfold/app` and React mapped to the shipped and installed types. */
function tsconfigFor({ sdk, reactTypes, nodeTypes }: TypeTools): object {
  return {
    compilerOptions: {
      strict: true,
      noEmit: true,
      allowJs: true,
      checkJs: true,
      skipLibCheck: true,
      resolveJsonModule: true,
      allowImportingTsExtensions: true,
      target: "ES2022",
      lib: ["ES2022", "DOM"],
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "react-jsx",
      types: nodeTypes ? ["node"] : [],
      ...(nodeTypes ? { typeRoots: [path.dirname(nodeTypes)] } : {}),
      paths: {
        "@hundredfold/app": [path.join(sdk, "index.d.ts")],
        react: [path.join(reactTypes, "index.d.ts")],
        "react/jsx-runtime": [path.join(reactTypes, "jsx-runtime.d.ts")],
      },
    },
    include: ["app", ...(nodeTypes ? [] : [NODE_FALLBACK])],
    exclude: ["app/node_modules"],
  };
}

/** `tsc`'s own output, or what it said when it failed to run. */
async function runTsc(typescript: string, cwd: string): Promise<{ stdout: string; failed: string }> {
  try {
    const { stdout } = await run(process.execPath, [path.join(typescript, "bin", "tsc"), "-p", "tsconfig.json", "--pretty", "false"], { cwd, maxBuffer: MAX_OUTPUT, timeout: TOOL_TIMEOUT_MS });
    return { stdout, failed: "" };
  } catch (error) {
    // Exit 2 is "found problems" and still prints them; a failure to run prints nothing located.
    const result = error as { stdout?: string; stderr?: string; message: string };
    return { stdout: result.stdout ?? "", failed: result.stderr || result.message };
  }
}

/**
 * Strict TypeScript over a copy of the app. The copy lives in a temporary folder with the `tsconfig.json`, so the app's
 * folder gets nothing, and the entry file in it has its `server` rewritten the way the type test does it (the page's
 * stubs and `ctx.server` calls then type-check). The rewrite moves no line, so an error keeps the author's file and line.
 */
export async function typeCheckApp(dir: string, entryName: string, find: ToolFinder = findTool): Promise<PartResult> {
  const typescript = find("typescript");
  if (!typescript) return { skipped: "typescript is not installed" };
  const reactTypes = find("@types/react");
  if (!reactTypes) return { skipped: "@types/react is not installed" };
  const nodeTypes = find("@types/node");
  const { wrapServerForCheck, unwrapDiagnostic } = await loadWrap();

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-check-"));
  try {
    const wrapped = wrapServerForCheck(fs.readFileSync(path.join(dir, entryName), "utf8"), entryName);
    stageCopy(dir, entryName, path.join(scratch, "app"), wrapped);
    fs.writeFileSync(path.join(scratch, "tsconfig.json"), JSON.stringify(tsconfigFor({ sdk: sdkDir(), reactTypes, nodeTypes })));
    if (!nodeTypes) fs.writeFileSync(path.join(scratch, NODE_FALLBACK), NODE_FALLBACK_SOURCE);

    const { stdout, failed } = await runTsc(typescript, scratch);
    const reported = parseTsc(stdout);
    // A launch or configuration failure prints nothing located, and must not read as a clean check.
    if (failed && reported.length === 0) return toolFailure("tsc", stdout || failed);
    const problems = reported
      .filter((problem) => nodeTypes || !isNodeTypesGap(problem))
      .map((problem): Problem => {
        const inApp = { ...problem, file: problem.file.replace(/^app\//, "") };
        const local = wrapped ? unwrapDiagnostic(inApp, wrapped) : inApp;
        return { file: local.file ?? entryName, line: local.line, column: local.column, rule: problem.code, message: local.message };
      });
    return { problems, ...(nodeTypes ? {} : { notes: ["@types/node is not installed: Node modules are not type-checked"] }) };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

// --- Lint ------------------------------------------------------------------------------------------------------------

/** What a rule cannot learn from one file, from the app that was just built. */
export interface LintOptions {
  /** The entry file's path. Without it a file named `app.*` is taken for the entry. */
  entry?: string;
  /** Every server function's name, and the internal ones. Without them a rule reads the file's own `server`. */
  functions?: string[];
  internal?: string[];
  /** The gateway's own port: a loopback address on it is the gateway, on any other port it is some other service. */
  gatewayPort?: number;
}

/** The port this instance's gateway listens on, or undefined when there is no readable config. */
function gatewayPort(): number | undefined {
  try {
    return loadConfig().gateway.port;
  } catch {
    return undefined;
  }
}

export function lintApp(dir: string, entryName: string, description: AppDescription, find: ToolFinder = findTool): Promise<PartResult> {
  return lintFiles(
    dir,
    {
      entry: path.join(dir, entryName),
      functions: description.functions.map((fn) => fn.name),
      internal: description.functions.filter((fn) => fn.internal).map((fn) => fn.name),
      gatewayPort: gatewayPort(),
    },
    find,
  );
}

/** The files under `dir` linted by oxlint with the `hundredfold-app` plugin and nothing else: no general rules, whatever
 *  the author's own configuration says. The configuration is written outside the folder. */
export async function lintFiles(dir: string, options: LintOptions, find: ToolFinder = findTool): Promise<PartResult> {
  const oxlint = find("oxlint");
  if (!oxlint) return { skipped: "oxlint is not installed" };
  const plugin = await loadPlugin();
  const files = appFiles(dir).filter((file) => SOURCE_FILE.test(file) && !/\.d\.[cm]?ts$/.test(file));
  if (files.length === 0) return { problems: [] };

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-lint-"));
  try {
    const config = path.join(scratch, "oxlintrc.json");
    fs.writeFileSync(
      config,
      JSON.stringify({
        categories: { correctness: "off" },
        plugins: [],
        jsPlugins: [plugin.file],
        rules: Object.fromEntries(plugin.rules.map((name) => [`hundredfold-app/${name}`, ["error", options]])),
      }),
    );
    let stdout = "";
    let failed = "";
    try {
      stdout = (await run(process.execPath, [path.join(oxlint, "bin", "oxlint"), "-c", config, "--format", "json", "--threads", "2", ...files], { cwd: dir, maxBuffer: MAX_OUTPUT, timeout: TOOL_TIMEOUT_MS })).stdout;
    } catch (error) {
      // Exit 1 is "found problems" and still prints the report; anything else without one is a failure to run.
      const result = error as { stdout?: string; stderr?: string; message: string };
      stdout = result.stdout ?? "";
      failed = result.stderr || result.message;
    }
    let report: { diagnostics?: OxlintDiagnostic[] };
    try {
      report = JSON.parse(stdout) as { diagnostics?: OxlintDiagnostic[] };
    } catch {
      return toolFailure("oxlint", failed || stdout);
    }
    return { problems: (report.diagnostics ?? []).map(lintProblem) };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

interface OxlintDiagnostic {
  message: string;
  code: string;
  filename: string;
  labels?: Array<{ span: { line: number; column: number } }>;
}

/** `hundredfold-app(no-server-import)` as `hundredfold-app/no-server-import`. */
function lintProblem(diagnostic: OxlintDiagnostic): Problem {
  const span = diagnostic.labels?.[0]?.span;
  const code = /^(.+)\((.+)\)$/.exec(diagnostic.code);
  return {
    file: diagnostic.filename.replaceAll("\\", "/"),
    line: span?.line ?? 1,
    column: span?.column ?? 1,
    // A syntax error has no rule code; it is the parser's, and gets one name so that every problem line has a rule.
    rule: code ? `${code[1]}/${code[2]}` : diagnostic.code || PARSE_RULE,
    message: diagnostic.message,
  };
}
