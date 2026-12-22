import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import * as acorn from "acorn";
import type { Metafile } from "esbuild";
import { asNode, nameOf, walk, type Node } from "./ast.js";
import { BROWSER_IMPORTS, BUILTINS, bundleBrowser, bundleGateway, isBare, isServerFile, resolveAsBundled, SERVER_FILE, type BuildTarget } from "./bundle.js";
import { isContainedIn, resolveContainedPath } from "./contain.js";
import { describeApp, type AppDescription } from "./describe.js";
import { AppLoadError } from "./load-error.js";
import { readModule, type ModuleTable } from "./module-table.js";
import { checkOtherFiles } from "./shared-declared.js";
import { followFunction, followLocal, gatewayMembers, refuse, serverProperties, type GatewayMember } from "./server-members.js";
import { REMOVED_FROM_BROWSER, REMOVED_PREFIX, spliceBrowser, spliceGateway } from "./splice.js";
import { folderStamp, pathsStamp, recordedStamp, type Reads } from "./stamp.js";
import { strip, type Stripped } from "./strip.js";

export type { BuildTarget };

/**
 * An app is bundled twice from one entry file (research R1): a browser half with the server code cut out and a gateway
 * half with the page cut out. What matters is one-directional, server code must not reach a browser, so the browser
 * build is judged by what it produced, not by what the cut intended.
 */

const GATEWAY_ONLY: string[] = [...REMOVED_FROM_BROWSER, "server"];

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
  /** Paths the build read or looked in that the folder stamp does not cover (the app's own `node_modules`, and files
   *  outside the folder the gateway half imports), whose stamps join the cache key. */
  outsideInputs: string[];
  /** Their stamps, each taken before the build read the path, so an edit made during the build reads as a change. */
  outsideStamp: string;
}

/** Why a build failed: the one-line message, and its parts for a tool that prints them in its own format. */
export interface BuildProblem {
  file: string;
  line?: number;
  column?: number;
  reason: string;
}

export type BuildOutcome = { ok: true; app: BuiltApp } | { ok: false; error: string; problem: BuildProblem; /** As on a built app: what to watch for the fix. */ outsideInputs: string[]; outsideStamp: string };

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

/** The shortest chain of contributing inputs from the entry to `target`, not taking the `skip` edge out of the entry. */
function pathTo(metafile: Metafile, target: string, entryKey: string, skip?: string): string[] | null {
  const live = contributing(metafile);
  const queue: string[][] = [[entryKey]];
  const seen = new Set<string>([entryKey]);
  while (queue.length > 0) {
    const chain = queue.shift()!;
    const node = chain[chain.length - 1]!;
    for (const edge of metafile.inputs[node]?.imports ?? []) {
      if (node === entryKey && edge.path === skip) continue;
      if (edge.path === target) return [...chain, target];
      if (seen.has(edge.path) || !live.has(edge.path)) continue;
      seen.add(edge.path);
      queue.push([...chain, edge.path]);
    }
  }
  return null;
}

/** The chain to name in an error. The entry's own import of a `.server` file is usually for gateway code, which the
 *  page's build has cut, and the metafile still lists it: a way through another file is the one that reaches the page. */
function chainTo(metafile: Metafile, target: string, entryKey: string): string[] {
  const through = SERVER_FILE.test(target) ? pathTo(metafile, target, entryKey, target) : null;
  return through ?? pathTo(metafile, target, entryKey) ?? [entryKey, target];
}

/** A chain through another file may not be the only way in: whether the entry's own import was cut cannot be told, so
 *  it is named as well. */
function alsoImported(metafile: Metafile, chain: string[]): string {
  const entry = chain[0]!;
  const target = chain[chain.length - 1]!;
  if (chain.length === 2 || !metafile.inputs[entry]?.imports.some((edge) => edge.path === target)) return "";
  return ` (${entry} imports it directly too: only its gateway code may use it there)`;
}

function reasonFor(specifier: string): string {
  if (specifier.startsWith(REMOVED_PREFIX)) return `reads \`${specifier.slice(REMOVED_PREFIX.length)}\`, which runs in the gateway and is not in the page`;
  if (SERVER_FILE.test(specifier)) return "is a gateway-only file";
  if (BUILTINS.has(specifier)) return "is a Node module, which only the gateway may use";
  return "is not available in the page: it may import only @hundredfold/app, react, react/jsx-runtime and the app's own files";
}

/** Inputs that carry an esbuild plugin's namespace (`hundredfold-runtime:...`) rather than a file. */
const NAMESPACED_INPUT = /^[a-z][\w-]*:/;

/** Why a file that put bytes in the page may not be there, or null. Judged on the output because a glob import
 *  (`import(`./lib/${name}`)`) bundles every file it matches without ever asking the resolver. */
function inputProblem(dir: string, input: string): string | null {
  const absolute = path.resolve(dir, input);
  if (!isContainedIn(dir, absolute)) return "is outside the app folder";
  const relative = path.relative(dir, absolute);
  if (isServerFile(dir, absolute)) return "is a gateway-only file";
  if (relative.split(path.sep).includes("node_modules")) return "is in node_modules, which the page may not bundle";
  return null;
}

function checkBrowserInputs(metafile: Metafile, dir: string, entryName: string): void {
  for (const input of contributing(metafile)) {
    const problem = NAMESPACED_INPUT.test(input) ? null : inputProblem(dir, input);
    if (!problem) continue;
    const chain = chainTo(metafile, input, entryName);
    throw new AppLoadError(`${chain.join(" imports ")}, which ${problem}${alsoImported(metafile, chain)}`);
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
    throw new AppLoadError(`${chain.join(" imports ")}, which ${reasonFor(stray.path)}${alsoImported(browser.metafile, chain)}`);
  }
  checkBrowserInputs(browser.metafile, dir, entryName);
  checkComputedLoads(browser.code, entryName);
}

// --- Whole-app rules -----------------------------------------------------------------------------------------------

/** An `export *` can bring a gateway-only name in from another file, where the cut cannot reach it. Read from what esbuild
 *  says the bundle exports, so there is no second opinion here about which file a specifier names. A name the cut removed
 *  from this half counts as well: with the entry's own export gone, the other file's shows through. */
function checkStarExports(entry: Stripped, table: ModuleTable, metafile: Metafile, removed: readonly string[]): void {
  const exported = new Set(Object.values(metafile.outputs).flatMap((output) => output.exports));
  const own = new Set(table.exports.map((candidate) => candidate.name));
  const arrived = GATEWAY_ONLY.find((name) => exported.has(name) && (removed.includes(name) || !own.has(name)));
  if (!arrived) return;
  const sources = table.stars.map((source) => `\`export * from "${source}"\``).join(" or ");
  refuse(entry, null, `\`${arrived}\` arrives through ${sources}. Declare it in the entry file, so the browser build can cut it.`);
}

/** The import behind a `server` member, for a member that comes from another file of the app. */
function importBehind(table: ModuleTable, property: Node): { local: string; source: string; name: string } | null {
  const local = followFunction(table, asNode(property.value))?.imported ?? null;
  const binding = local === null ? undefined : table.bindings.get(local);
  if (local === null || binding?.kind !== "import" || binding.imported === null || isBare(binding.source)) return null;
  return { local, source: binding.source, name: binding.imported };
}

/** Whether the function a `.server` file exports as `name` is internal, or null when that cannot be told: a value that is
 *  not a function, a re-export. */
async function exportedFunction(target: BuildTarget, file: string, name: string): Promise<{ internal: boolean } | null> {
  const stripped = await strip(await fs.readFile(file, "utf-8"), path.relative(target.dir, file));
  const table = readModule(stripped.program);
  const local = table.exports.find((candidate) => candidate.name === name)?.local;
  const found = local ? followLocal(table, local) : null;
  if (!found || (found.imported !== null && !found.internal)) return null;
  return { internal: found.internal };
}

/** `import { sweep } from "./jobs.server"; server = { sweep }`: whether `sweep` is internal is a fact of the other file.
 *  That file must be a `.server` one. The page may import any other, and would then carry the body of a function its own
 *  `server` object only has a stub for. */
async function readImportedMembers(target: BuildTarget, entry: Stripped, table: ModuleTable, reads: Reads): Promise<void> {
  const members = (serverProperties(entry, table) ?? []).map((property) => ({ property, from: importBehind(table, property) }));
  const files = await resolveAsBundled(target, members.flatMap(({ from }) => (from ? [from.source] : [])), reads);
  for (const { property, from } of members) {
    if (!from) continue;
    const label = `\`server.${nameOf(property.key) ?? "?"}\` is imported from "${from.source}"`;
    const file = files.get(from.source);
    if (!file) refuse(entry, property, `${label}, which the build cannot find`);
    if (!isServerFile(target.dir, file)) refuse(entry, property, `${label}, a file the page may import. Declare server functions in the entry or in a .server file, so the page never carries them.`);
    const found = await exportedFunction(target, file, from.name);
    if (!found) refuse(entry, property, `${label}, where the build cannot read it as a function or internal(function)`);
    table.importedMembers.set(from.local, found);
  }
}

/** Why a `webhooks`, `background` or `search` member will not do, or null. A function of another file of the app is
 *  read there; a package's cannot be told. */
async function memberProblem(target: BuildTarget, table: ModuleTable, member: GatewayMember, reads: Reads): Promise<string | null> {
  const unreadable = `\`${member.label}\` must be a function, or the name of one declared with its body in the entry file or in a file of the app`;
  if (!member.found?.readable) return unreadable;
  if (member.found.imported === null) return null;
  const binding = table.bindings.get(member.found.imported);
  if (binding?.kind !== "import" || binding.imported === null || isBare(binding.source)) return unreadable;
  const file = (await resolveAsBundled(target, [binding.source], reads)).get(binding.source);
  return file && (await exportedFunction(target, file, binding.imported)) ? null : unreadable;
}

async function checkGatewayMembers(target: BuildTarget, entry: Stripped, table: ModuleTable, reads: Reads): Promise<void> {
  const members = (["webhooks", "background", "search"] as const).flatMap((name) => gatewayMembers(entry, table, name));
  for (const member of members) {
    const problem = await memberProblem(target, table, member, reads);
    if (problem) refuse(entry, member.node, problem);
  }
}

async function skillFile(dir: string, table: ModuleTable, stripped: Stripped): Promise<string | null> {
  const text = await fs.readFile(path.join(dir, "SKILL.md"), "utf-8").catch(() => null);
  if (text !== null && table.exports.some((entry) => entry.name === "skill")) refuse(stripped, null, "has both a `skill` export and a SKILL.md; keep one");
  return text;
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

/** The folder and entry with links resolved, which is how esbuild names every file it reads. */
async function realTarget(target: BuildTarget): Promise<BuildTarget> {
  const dir = await fs.realpath(target.dir);
  const entry = await resolveContainedPath(dir, target.entry);
  if (!entry) throw new AppLoadError("is missing or resolves outside the app folder", { file: path.basename(target.entry) });
  return { id: target.id, dir, entry };
}

async function compile(given: BuildTarget, reads: Reads): Promise<Omit<BuiltApp, "outsideInputs" | "outsideStamp">> {
  const target = await realTarget(given);
  const entryName = path.relative(target.dir, target.entry);
  const stamp = await folderStamp(target.dir);
  const stripped = await strip(await fs.readFile(target.entry, "utf-8"), entryName);
  const table = readModule(stripped.program);
  await readImportedMembers(target, stripped, table, reads);
  await checkGatewayMembers(target, stripped, table, reads);
  const skill = await skillFile(target.dir, table, stripped);
  const description = describeApp(stripped, table, skill);

  const browser = await bundleBrowser(target, spliceBrowser(stripped, table), reads);
  checkStarExports(stripped, table, browser.metafile, REMOVED_FROM_BROWSER);
  checkBrowserOutput(browser, target.dir, entryName);
  const gateway = await bundleGateway(target, spliceGateway(stripped, table), reads);
  checkStarExports(stripped, table, gateway.metafile, []);
  await checkOtherFiles(target.dir, entryName, [browser.metafile, gateway.metafile].flatMap((metafile) => Object.keys(metafile.inputs)));
  const build = createHash("sha256").update(browser.code).digest("hex").slice(0, 12);
  return { id: target.id, stamp, build, browser: browser.code, gateway: gateway.code, description, exports: table.exports.map((entry) => entry.name) };
}

/** Compile one app, uncached. Never throws: a broken app is an outcome the inventory shows. */
export async function buildApp(target: BuildTarget): Promise<BuildOutcome> {
  const reads: Reads = new Map();
  const outside = async () => ({ outsideInputs: [...reads.keys()].sort(), outsideStamp: await recordedStamp(reads) });
  try {
    const app = await compile(target, reads);
    return { ok: true, app: { ...app, ...(await outside()) } };
  } catch (err) {
    const problem = problemOf(err, path.basename(target.entry));
    return { ok: false, error: messageOf(err, problem), problem, ...(await outside()) };
  }
}

// --- The cache ----------------------------------------------------------------------------------------------------------

/** How long a failed build stands before a request tries it again. A package installed in a `node_modules` above the app
 *  changes nothing the stamps cover, so an error cannot be kept until a file of the app changes. */
export const FAILED_BUILD_TTL_MS = 5_000;

interface Cached {
  stamp: string;
  outcome: BuildOutcome;
  at: number;
}

const cache = new Map<string, Cached>();
const building = new Map<string, Promise<BuildOutcome>>();

async function isFresh(cached: Cached, stamp: string): Promise<boolean> {
  if (cached.stamp !== stamp) return false;
  const { outcome } = cached;
  if (!outcome.ok && Date.now() - cached.at >= FAILED_BUILD_TTL_MS) return false;
  const inputs = outcome.ok ? outcome.app : outcome;
  return inputs.outsideStamp === (await pathsStamp(inputs.outsideInputs));
}

async function rebuild(target: BuildTarget, stamp: string): Promise<BuildOutcome> {
  const outcome = await buildApp(target);
  cache.set(target.id, { stamp, outcome, at: Date.now() });
  return outcome;
}

/** The build for an app, recompiled only when a file of it changed since the last answer. Errors are cached too, for a
 *  few seconds: an app that will not compile must not be rebuilt on every request. Callers that arrive while the same
 *  files are compiling share that build. */
export async function getBuild(target: BuildTarget): Promise<BuildOutcome> {
  const stamp = await folderStamp(target.dir);
  const cached = cache.get(target.id);
  if (cached && (await isFresh(cached, stamp))) return cached.outcome;
  const key = `${target.id}\n${stamp}`;
  let running = building.get(key);
  if (!running) {
    running = rebuild(target, stamp).finally(() => building.delete(key));
    building.set(key, running);
  }
  return running;
}

export function dropBuild(id: string): void {
  cache.delete(id);
}
