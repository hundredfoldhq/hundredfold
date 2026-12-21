import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { builtinModules } from "node:module";
import path from "node:path";
import * as acorn from "acorn";
import { build as esbuild, type Metafile, type Plugin } from "esbuild";
import { asNode, nameOf, walk, type Node } from "./ast.js";
import { isContainedIn } from "./contain.js";
import { describeApp, type AppDescription } from "./describe.js";
import { AppLoadError } from "./load-error.js";
import { readModule, type ModuleTable } from "./module-table.js";
import { localFunctionKind, refuse, serverProperties } from "./server-members.js";
import { BROWSER_RUNTIME, browserRuntimeSource, REMOVED_FROM_BROWSER, REMOVED_PREFIX, spliceBrowser, spliceGateway } from "./splice.js";
import { strip, type Stripped } from "./strip.js";

/**
 * An app is bundled twice from one entry file (research R1): a browser half with the server code cut out and a gateway
 * half with the page cut out. What matters is one-directional, server code must not reach a browser, so the browser
 * build is judged by what it produced, not by what the cut intended.
 */

/** The only imports a browser half may keep: the page loader supplies these. */
const BROWSER_IMPORTS = new Set(["@hundredfold/app", "react", "react/jsx-runtime"]);
/** `*.server.*` whatever the extension, and a folder called `*.server`. */
const SERVER_FILE = /\.server(\.|[\\/]|$)/;
const RUNTIME_NAMESPACE = "hundredfold-runtime";
const SKIP_CHECK = { skipImportCheck: true };
const GATEWAY_ONLY: string[] = [...REMOVED_FROM_BROWSER, "server"];

const BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);

export interface BuildTarget {
  id: string;
  /** Absolute app folder. */
  dir: string;
  /** Absolute entry file. */
  entry: string;
}

export interface BuiltApp {
  id: string;
  stamp: string;
  /** A hash of the browser half: the dashboard re-imports the page when it changes. */
  build: string;
  /** ES module text for the page. */
  browser: string;
  /** ES module text for the worker. */
  gateway: string;
  description: AppDescription;
  /** Every exported name of the entry, `default` included. */
  exports: string[];
  /** Files the build read that the folder stamp does not cover (the app's own `node_modules`, and files outside the
   *  folder the gateway half imports), whose stamps join the cache key. */
  outsideInputs: string[];
}

/** Why a build failed: the one-line message, and its parts for a tool that prints them in its own format. */
export interface BuildProblem {
  file: string;
  line?: number;
  column?: number;
  reason: string;
}

export type BuildOutcome = { ok: true; app: BuiltApp } | { ok: false; error: string; problem: BuildProblem };

// --- Resolve rules -------------------------------------------------------------------------------------------------

/** External and free of side effects, so an import only removed code used drops out and nothing is refused at resolve
 *  time. What is left is judged on the output. */
function external(importPath: string) {
  return { path: importPath, external: true, sideEffects: false };
}

function isBare(specifier: string): boolean {
  return !specifier.startsWith(".") && !path.isAbsolute(specifier);
}

/** What the browser build does with a specifier that needs no file lookup, or null when it has to be resolved. */
function resolveBySpecifier(specifier: string) {
  if (specifier === BROWSER_RUNTIME) return { path: specifier, namespace: RUNTIME_NAMESPACE };
  if (specifier.startsWith(REMOVED_PREFIX)) return external(specifier);
  if (BROWSER_IMPORTS.has(specifier)) return { path: specifier, external: true };
  if (BUILTINS.has(specifier) || isBare(specifier)) return external(specifier);
  return null;
}

function browserPlugin(dir: string, appId: string): Plugin {
  return {
    name: "hundredfold-app-browser",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === "entry-point" || args.pluginData?.skipImportCheck) return null;
        const decided = resolveBySpecifier(args.path);
        if (decided) return decided;
        const resolved = await build.resolve(args.path, { importer: args.importer, resolveDir: args.resolveDir, kind: args.kind, pluginData: SKIP_CHECK });
        if (resolved.errors.length > 0) return { errors: resolved.errors };
        // A relative path may still leave the app folder.
        if (SERVER_FILE.test(resolved.path) || !isContainedIn(dir, resolved.path)) return external(path.relative(dir, resolved.path) || resolved.path);
        return resolved;
      });
      build.onLoad({ filter: /.*/, namespace: RUNTIME_NAMESPACE }, () => ({ contents: browserRuntimeSource(appId), loader: "js" }));
    },
  };
}

/** The gateway half keeps the SDK and React as imports: the page's side is dropped, and the worker supplies the SDK. */
function gatewayPlugin(): Plugin {
  return {
    name: "hundredfold-app-gateway",
    setup(build) {
      build.onResolve({ filter: /^(@hundredfold\/app|react|react\/jsx-runtime)$/ }, (args) => external(args.path));
    },
  };
}

// --- The output check ----------------------------------------------------------------------------------------------

function importsOf(metafile: Metafile): Array<{ path: string; kind: string }> {
  return Object.values(metafile.outputs).flatMap((output) => output.imports);
}

/** Inputs that put bytes in the output: `metafile.inputs` also lists imports tree shaking dropped. */
function contributing(metafile: Metafile): Set<string> {
  const files = new Set<string>();
  for (const output of Object.values(metafile.outputs)) {
    for (const [input, detail] of Object.entries(output.inputs)) if (detail.bytesInOutput > 0) files.add(input);
  }
  return files;
}

/** The shortest chain of contributing inputs from the entry to `target`. */
function chainTo(metafile: Metafile, target: string, entryKey: string): string[] {
  const live = contributing(metafile);
  const queue: string[][] = [[entryKey]];
  const seen = new Set<string>([entryKey]);
  while (queue.length > 0) {
    const chain = queue.shift()!;
    const node = chain[chain.length - 1]!;
    for (const edge of metafile.inputs[node]?.imports ?? []) {
      if (edge.path === target) return [...chain, target];
      if (seen.has(edge.path) || !live.has(edge.path)) continue;
      seen.add(edge.path);
      queue.push([...chain, edge.path]);
    }
  }
  return [entryKey, target];
}

function reasonFor(specifier: string): string {
  if (specifier.startsWith(REMOVED_PREFIX)) return `reads \`${specifier.slice(REMOVED_PREFIX.length)}\`, which runs in the gateway and is not in the page`;
  if (SERVER_FILE.test(specifier)) return "is a gateway-only file";
  if (BUILTINS.has(specifier)) return "is a Node module, which only the gateway may use";
  return "is not available in the page: it may import only @hundredfold/app, react, react/jsx-runtime and the app's own files";
}

/** Inputs that carry a plugin namespace (`hundredfold-runtime:...`) rather than a file. */
const NAMESPACED_INPUT = /^[a-z][\w-]*:/;

/** Why a file that put bytes in the page may not be there, or null. Judged on the output because a glob import
 *  (`import(`./lib/${name}`)`) bundles every file it matches without ever asking the resolver. */
function inputProblem(dir: string, input: string): string | null {
  const absolute = path.resolve(dir, input);
  if (!isContainedIn(dir, absolute)) return "is outside the app folder";
  const relative = path.relative(dir, absolute);
  if (SERVER_FILE.test(relative)) return "is a gateway-only file";
  if (relative.split(path.sep).includes("node_modules")) return "is in node_modules, which the page may not bundle";
  return null;
}

function checkBrowserInputs(metafile: Metafile, dir: string, entryName: string): void {
  for (const input of contributing(metafile)) {
    const problem = NAMESPACED_INPUT.test(input) ? null : inputProblem(dir, input);
    if (problem) throw new AppLoadError(`${chainTo(metafile, input, entryName).join(" imports ")}, which ${problem}`);
  }
}

const COMPUTED_LOADERS = new Set(["require", "__require"]);

/** A load whose path is built at run time: esbuild cannot say what it reaches, so neither can this check. `import(name)`
 *  stays as written in the output, and a path with a pattern in it (`import(`./lib/${name}`)`) becomes a `__glob` lookup. */
function isComputedLoad(node: Node): boolean {
  if (node.type === "ImportExpression") return asNode(node.source)?.type !== "Literal";
  if (node.type !== "CallExpression") return false;
  const callee = nameOf(node.callee);
  if (callee === "__glob") return true;
  return callee !== null && COMPUTED_LOADERS.has(callee) && asNode((node.arguments as unknown[])[0])?.type !== "Literal";
}

function checkComputedLoads(code: string, entryName: string): void {
  const program = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" });
  walk(program, (node) => {
    if (isComputedLoad(node)) throw new AppLoadError("loads a file by a path built at run time, which the build cannot check. Write the path as a string, `import(\"./view\")`.", { file: entryName });
  });
}

/** Every import left in the browser output must be one of the three the loader supplies, every file in it must be one of
 *  the app's own, and nothing in it may load a path built at run time. The message is the chain from the entry to the
 *  import: `app.tsx imports ui/Row.tsx imports printer.server.ts, which is a gateway-only file`. */
function checkBrowserOutput(browser: { code: string; metafile: Metafile }, dir: string, entryName: string): void {
  const stray = importsOf(browser.metafile).find((entry) => !BROWSER_IMPORTS.has(entry.path));
  if (stray) {
    const chain = chainTo(browser.metafile, stray.path, entryName);
    if (stray.path.startsWith(REMOVED_PREFIX)) throw new AppLoadError(`${chain.slice(0, -1).join(" imports ")} ${reasonFor(stray.path)}`);
    throw new AppLoadError(`${chain.join(" imports ")}, which ${reasonFor(stray.path)}`);
  }
  checkBrowserInputs(browser.metafile, dir, entryName);
  checkComputedLoads(browser.code, entryName);
}

// --- The two bundles -----------------------------------------------------------------------------------------------

const COMMON = {
  bundle: true,
  write: false,
  metafile: true,
  format: "esm",
  logLevel: "silent",
  jsx: "automatic",
  jsxDev: false,
  loader: { ".js": "jsx", ".mjs": "jsx" },
} as const;

async function bundleBrowser(target: BuildTarget, contents: string): Promise<{ code: string; metafile: Metafile }> {
  const result = await esbuild({
    ...COMMON,
    stdin: { contents, resolveDir: target.dir, sourcefile: target.entry, loader: "js" },
    absWorkingDir: target.dir,
    platform: "browser",
    target: "es2022",
    outfile: path.join(target.dir, "__browser.js"),
    plugins: [browserPlugin(target.dir, target.id)],
  });
  return { code: result.outputFiles[0]!.text, metafile: result.metafile };
}

async function bundleGateway(target: BuildTarget, contents: string): Promise<{ code: string; metafile: Metafile }> {
  const result = await esbuild({
    ...COMMON,
    stdin: { contents, resolveDir: target.dir, sourcefile: target.entry, loader: "js" },
    absWorkingDir: target.dir,
    platform: "node",
    target: "node22",
    outfile: path.join(target.dir, "__gateway.js"),
    plugins: [gatewayPlugin()],
  });
  return { code: result.outputFiles[0]!.text, metafile: result.metafile };
}

// --- Whole-app rules -----------------------------------------------------------------------------------------------

/** JavaScript extensions esbuild will also look for under a TypeScript name: `./lib.js` is `lib.ts` in a TypeScript app. */
const JS_TO_TS: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

/** The file a relative specifier names, found the way esbuild finds it: as written, then with a TypeScript extension in
 *  place of the JavaScript one, then with an extension added, then as a folder's index. */
async function resolveSourceFile(base: string): Promise<string | null> {
  const ext = path.extname(base);
  const swapped = (JS_TO_TS[ext] ?? []).map((next) => base.slice(0, -ext.length) + next);
  const added = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".json"].map((next) => base + next);
  const index = ["index.ts", "index.tsx", "index.js", "index.jsx"].map((name) => path.join(base, name));
  for (const candidate of [base, ...swapped, ...added, ...index]) {
    if (await fs.stat(candidate).then((stat) => stat.isFile(), () => false)) return candidate;
  }
  return null;
}

async function readSource(target: BuildTarget, file: string): Promise<{ stripped: Stripped; table: ModuleTable }> {
  const stripped = await strip(await fs.readFile(file, "utf-8"), path.relative(target.dir, file));
  return { stripped, table: readModule(stripped.program) };
}

/** An `export *` can bring a gateway-only name into the entry from another file, where the cut cannot reach it. A relative
 *  source that cannot be found is refused: skipping it would let a file the build cannot read export `server` unchecked. */
async function checkStarSources(target: BuildTarget, entry: Stripped, from: string, table: ModuleTable, seen = new Set<string>()): Promise<void> {
  for (const source of table.stars) {
    if (!source.startsWith(".")) continue;
    const file = await resolveSourceFile(path.resolve(path.dirname(from), source));
    if (!file) refuse(entry, null, `\`export * from "${source}"\` names a file the build cannot find`);
    if (seen.has(file)) continue;
    seen.add(file);
    const inner = await readSource(target, file);
    const clash = inner.table.exports.find((candidate) => GATEWAY_ONLY.includes(candidate.name));
    if (clash) refuse(entry, null, `\`${clash.name}\` arrives through \`export * from "${source}"\`. Declare it in the entry file, so the browser build can cut it.`);
    await checkStarSources(target, entry, file, inner.table, seen);
  }
}

/** What an imported function is, read where it is declared. Null when it cannot be told: a declaration the build cannot
 *  read, a re-export, a package. */
function exportedFunction(source: { stripped: Stripped; table: ModuleTable }, name: string): { internal: boolean } | null {
  const entry = source.table.exports.find((candidate) => candidate.name === name);
  const internal = entry?.local ? localFunctionKind(source.table, entry.local) : null;
  return internal === null ? null : { internal };
}

/** The local name a `server` member takes from a relative import, with the import it comes from, or null for any other member. */
function importedMemberOf(table: ModuleTable, property: Node): { local: string; source: string; imported: string } | null {
  const value = asNode(property.value);
  const binding = value?.type === "Identifier" ? table.bindings.get(value.name as string) : undefined;
  if (binding?.kind !== "import" || binding.imported === null || !binding.source.startsWith(".")) return null;
  return { local: value!.name as string, source: binding.source, imported: binding.imported };
}

/** `import { sweep } from "./jobs.server"; server = { sweep }`: whether `sweep` is internal is a fact of the other file.
 *  An internal function must be declared in a `.server` file or the entry: in any other file the page would bundle the
 *  call with its body. */
async function readImportedMembers(target: BuildTarget, entry: Stripped, table: ModuleTable): Promise<void> {
  for (const property of serverProperties(entry, table) ?? []) {
    const imported = importedMemberOf(table, property);
    if (!imported) continue;
    const label = `\`server.${nameOf(property.key) ?? "?"}\` is imported from "${imported.source}"`;
    const file = await resolveSourceFile(path.resolve(path.dirname(target.entry), imported.source));
    const found = file ? exportedFunction(await readSource(target, file), imported.imported) : null;
    if (!file || !found) refuse(entry, property, `${label}, where the build cannot read it as a function or internal(function)`);
    if (found.internal && !SERVER_FILE.test(path.relative(target.dir, file))) refuse(entry, property, `${label} and internal. Declare internal functions in the entry or in a .server file, so the page never carries them.`);
    table.importedMembers.set(imported.local, found);
  }
}

async function skillFile(dir: string, table: ModuleTable, stripped: Stripped): Promise<string | null> {
  const text = await fs.readFile(path.join(dir, "SKILL.md"), "utf-8").catch(() => null);
  if (text !== null && table.exports.some((entry) => entry.name === "skill")) refuse(stripped, null, "has both a `skill` export and a SKILL.md; keep one");
  return text;
}

/** Files the folder stamp does not cover: `node_modules` and `.git` are not walked, and a relative import may leave the folder. */
function outsideInputsOf(dir: string, ...metafiles: Metafile[]): string[] {
  const outside = new Set<string>();
  for (const metafile of metafiles) {
    for (const input of Object.keys(metafile.inputs)) {
      if (NAMESPACED_INPUT.test(input)) continue;
      const absolute = path.resolve(dir, input);
      const parts = path.relative(dir, absolute).split(path.sep);
      if (!isContainedIn(dir, absolute) || parts.some((part) => SKIPPED_DIRS.has(part))) outside.add(absolute);
    }
  }
  return [...outside].sort();
}

function problemOfLoadError(err: AppLoadError, entryName: string): BuildProblem {
  return { file: err.file ?? entryName, ...(err.line === null ? {} : { line: err.line }), ...(err.column === null ? {} : { column: err.column }), reason: err.reason };
}

/** A position in the entry is in the spliced text the bundler saw, not in the file the author wrote, so it is left out. */
function bundlerProblem(location: { file: string; line: number; column: number }, reason: string, entryName: string): BuildProblem {
  return location.file === entryName ? { file: entryName, reason } : { file: location.file, line: location.line, column: location.column, reason };
}

function problemOf(err: unknown, entryName: string): BuildProblem {
  if (err instanceof AppLoadError) return problemOfLoadError(err, entryName);
  const first = (err as { errors?: Array<{ text: string; location?: { file: string; line: number; column: number } | null }> }).errors?.[0];
  if (first?.location) return bundlerProblem(first.location, first.text, entryName);
  return { file: entryName, reason: first?.text ?? (err instanceof Error ? err.message : String(err)) };
}

function messageOf(err: unknown, problem: BuildProblem): string {
  if (err instanceof AppLoadError) return err.message;
  const at = problem.line === undefined ? problem.file : `${problem.file}:${problem.line}:${problem.column ?? 0}`;
  return `${at}: ${problem.reason}`;
}

/** Compile one app, uncached. Never throws: a broken app is an outcome the inventory shows. */
export async function buildApp(target: BuildTarget): Promise<BuildOutcome> {
  const entryName = path.relative(target.dir, target.entry);
  try {
    const stamp = await folderStamp(target.dir);
    const stripped = await strip(await fs.readFile(target.entry, "utf-8"), entryName);
    const table = readModule(stripped.program);
    await checkStarSources(target, stripped, target.entry, table);
    await readImportedMembers(target, stripped, table);
    const skill = await skillFile(target.dir, table, stripped);
    const description = describeApp(stripped, table, skill);

    const browser = await bundleBrowser(target, spliceBrowser(stripped, table));
    checkBrowserOutput(browser, target.dir, entryName);
    const gateway = await bundleGateway(target, spliceGateway(stripped, table));
    const build = createHash("sha256").update(browser.code).digest("hex").slice(0, 12);
    return {
      ok: true,
      app: { id: target.id, stamp, build, browser: browser.code, gateway: gateway.code, description, exports: table.exports.map((entry) => entry.name), outsideInputs: outsideInputsOf(target.dir, gateway.metafile, browser.metafile) },
    };
  } catch (err) {
    const problem = problemOf(err, entryName);
    return { ok: false, error: messageOf(err, problem), problem };
  }
}

// --- Stamps and the cache ------------------------------------------------------------------------------------------

const SKIPPED_DIRS = new Set(["node_modules", ".git"]);
const MAX_STAMPED_FILES = 20_000;

async function stampEntries(dir: string, current: string, out: string[]): Promise<void> {
  const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length > MAX_STAMPED_FILES) return;
    const full = path.join(current, entry.name);
    const stat = await fs.stat(full).catch(() => null);
    if (!stat) continue;
    out.push(`${path.relative(dir, full)}:${stat.mtimeMs}:${stat.size}`);
    if (stat.isDirectory() && !SKIPPED_DIRS.has(entry.name)) await stampEntries(dir, full, out);
  }
}

/**
 * A stamp over every file of the app. Coarser than the files a build read, on purpose: a file added later can change
 * what an import resolves to, and no list of the files the last build touched would notice it.
 */
export async function folderStamp(dir: string): Promise<string> {
  const lines: string[] = [];
  await stampEntries(dir, dir, lines);
  return createHash("sha1").update(lines.join("\n")).digest("hex");
}

async function packageStamp(files: string[]): Promise<string> {
  const stats = await Promise.all(files.map((file) => fs.stat(file).then((stat) => `${file}:${stat.mtimeMs}:${stat.size}`, () => `${file}:gone`)));
  return stats.join("\n");
}

const cache = new Map<string, { stamp: string; packages: string; files: string[]; outcome: BuildOutcome }>();

/** The build for an app, recompiled only when a file of it changed since the last answer. Errors are cached too: an app
 *  that will not compile must not be rebuilt on every request until its author fixes it. */
export async function getBuild(target: BuildTarget): Promise<BuildOutcome> {
  const stamp = await folderStamp(target.dir);
  const cached = cache.get(target.id);
  if (cached && cached.stamp === stamp && cached.packages === (await packageStamp(cached.files))) return cached.outcome;
  const outcome = await buildApp(target);
  const files = outcome.ok ? outcome.app.outsideInputs : [];
  cache.set(target.id, { stamp, packages: await packageStamp(files), files, outcome });
  return outcome;
}

export function dropBuild(id: string): void {
  cache.delete(id);
}
