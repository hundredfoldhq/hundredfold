/**
 * Reading the app's other files, for the one rule that has to judge the app as a whole: a shared data key must be unique
 * in the app, and a handle may be declared in any file the page or the gateway loads.
 *
 * Each file is stripped of its types with esbuild and parsed with acorn, once per run. A file that does not parse is
 * left out: the build and the type-check say so.
 */
import fs from "node:fs";
import path from "node:path";
import * as acorn from "acorn";
import { transformSync } from "esbuild";
import { SDK, optionsOf } from "./helpers.js";

const SOURCE = /\.([cm]?[jt]sx?)$/;
const KINDS = new Set(["list", "map", "value"]);
const LOADERS = { ts: "ts", mts: "ts", cts: "ts", tsx: "tsx", js: "jsx", mjs: "jsx", cjs: "jsx", jsx: "jsx" };

/** @type {Map<string, { mtimeMs: number, keys: string[] }>} */
const cache = new Map();

function sourceFiles(root, relative = "") {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    const name = path.join(relative, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : sourceFiles(root, name);
    return entry.isFile() && SOURCE.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name) ? [name] : [];
  });
}

/** The nodes under `node`, depth first. */
function* walk(node) {
  if (!node || typeof node.type !== "string") return;
  yield node;
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) for (const child of value) yield* walk(child);
    else if (value && typeof value === "object") yield* walk(value);
  }
}

/** The local names `shared` goes by in a program, and the namespaces `shared` is read from. */
function sharedBindings(program) {
  const names = new Set();
  const namespaces = new Set();
  let imports = false;
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.source.value !== SDK) continue;
    imports = true;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name);
      else if (specifier.type === "ImportSpecifier" && specifier.imported.name === "shared") names.add(specifier.local.name);
    }
  }
  if (!imports) names.add("shared");
  return { names, namespaces };
}

function keysOf(file) {
  const { mtimeMs } = fs.statSync(file);
  const cached = cache.get(file);
  if (cached?.mtimeMs === mtimeMs) return cached.keys;
  const keys = [];
  try {
    const { code } = transformSync(fs.readFileSync(file, "utf8"), { loader: LOADERS[SOURCE.exec(file)[1]], format: "esm", jsx: "automatic" });
    const program = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" });
    const { names, namespaces } = sharedBindings(program);
    for (const node of walk(program)) {
      const callee = node.type === "CallExpression" ? node.callee : null;
      if (callee?.type !== "MemberExpression" || callee.computed || !KINDS.has(callee.property.name)) continue;
      const { object } = callee;
      const isShared = object.type === "Identifier" ? names.has(object.name) : object.type === "MemberExpression" && !object.computed && object.property.name === "shared" && namespaces.has(object.object.name);
      const key = node.arguments[0];
      if (isShared && key?.type === "Literal" && typeof key.value === "string") keys.push(key.value);
    }
  } catch {
    // Not parseable: not this rule's to say.
  }
  cache.set(file, { mtimeMs, keys });
  return keys;
}

/**
 * The shared data keys used by the files that come before the one being linted, each with the file that uses it first.
 * The order is the entry file, then every other file by path, so that a key used twice is reported once, in the later
 * file. Empty when the entry is not known: the rule then judges the one file.
 *
 * @returns {Map<string, string>} key to the file (relative to the app folder) that uses it
 */
export function sharedKeysOfOtherFiles(context) {
  const { entry } = optionsOf(context);
  const found = new Map();
  if (typeof entry !== "string") return found;
  const root = path.dirname(path.resolve(entry));
  const here = path.relative(root, path.resolve(context.filename));
  if (here.startsWith("..")) return found;
  const entryName = path.basename(entry);
  const ordered = sourceFiles(root).sort((a, b) => Number(b === entryName) - Number(a === entryName) || a.localeCompare(b));
  for (const file of ordered) {
    if (file === here) break;
    for (const key of keysOf(path.join(root, file))) if (!found.has(key)) found.set(key, file.replaceAll("\\", "/"));
  }
  return found;
}
