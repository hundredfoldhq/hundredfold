/**
 * What the `hundredfold-app` rules share: reading the options `hundredfold app check` passes, and telling which half of
 * an app a piece of code runs in.
 *
 * The browser half is the page: the `default`, `Panel` and `commands` exports and every file that is not a `.server`
 * file. The gateway half is `server`, `search`, `webhooks` and `background`, and `.server` files. Anything else in the
 * entry file (a helper, a type) could be either, and no rule that needs a side judges it.
 */
import path from "node:path";

export const SDK = "@hundredfold/app";

const GATEWAY_EXPORTS = new Set(["server", "search", "webhooks", "background"]);
const BROWSER_EXPORTS = new Set(["default", "Panel", "commands"]);
const SERVER_FILE = /\.server\.[cm]?[jt]sx?$/;
const ENTRY_FILE = /^app\.[jt]sx?$/;
const WRAPPERS = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion", "ParenthesizedExpression"]);

/** Options every rule accepts. They come from `check`, which has built the app and so knows what a single file cannot:
 *  `entry` is the entry file's path, `functions` the names of every server function and `internal` the internal ones. */
export const OPTIONS_SCHEMA = [{ type: "object", additionalProperties: true }];

export function optionsOf(context) {
  return context.options[0] ?? {};
}

export function isServerFile(file) {
  return SERVER_FILE.test(path.basename(file));
}

export function isEntry(context) {
  const { entry } = optionsOf(context);
  if (typeof entry === "string") return path.resolve(entry) === path.resolve(context.filename);
  return ENTRY_FILE.test(path.basename(context.filename));
}

/** The expression under any parentheses, `as`, `satisfies` and `!`. */
export function unwrap(node) {
  while (node && WRAPPERS.has(node.type)) node = node.expression;
  return node;
}

/** The text of a string literal, or of a template literal with nothing in it to evaluate; otherwise null. */
export function stringValue(node) {
  node = unwrap(node);
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked ?? null;
  return null;
}

/** `name` or `"name"` as an object key, or null when it is computed. */
export function keyName(property) {
  if (property.computed) return null;
  const { key } = property;
  if (key.type === "Identifier") return key.name;
  return key.type === "Literal" ? String(key.value) : null;
}

/** The local names a program imports `imported` from the SDK as. A file that imports nothing from the SDK is a snippet
 *  without its imports, and is judged by the SDK's own names; a file that imports from it and not this name has none. */
export function sdkNames(program, imported) {
  const names = new Set();
  let imports = false;
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.source.value !== SDK) continue;
    imports = true;
    for (const specifier of statement.specifiers) {
      if (specifier.type === "ImportSpecifier" && (specifier.imported.name ?? specifier.imported.value) === imported) names.add(specifier.local.name);
    }
  }
  return imports || names.size > 0 ? names : new Set([imported]);
}

/** The local names the SDK is imported as a namespace under (`import * as sdk from '@hundredfold/app'`). */
export function sdkNamespaces(program) {
  const names = new Set();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.source.value !== SDK) continue;
    for (const specifier of statement.specifiers) if (specifier.type === "ImportNamespaceSpecifier") names.add(specifier.local.name);
  }
  return names;
}

/** Whether `object` is the SDK's export `name`: one of its local names, or `sdk.<name>` through a namespace import. */
export function isSdkMember(object, name, locals, namespaces) {
  if (object.type === "Identifier") return locals.has(object.name);
  return object.type === "MemberExpression" && !object.computed && object.object.type === "Identifier" && namespaces.has(object.object.name) && object.property.name === name;
}

/** Whether `name` at `node` is bound by a function or block around it, not at the top of the file: such a name is the
 *  author's own variable, whatever it is called. */
export function isLocallyBound(context, node, name) {
  for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
    if (scope.type === "module" || scope.type === "global") return false;
    if (scope.set?.has(name)) return true;
  }
  return false;
}

/** `export const server = { ... }` in the entry: the declarator, or null. */
export function serverDeclarator(program) {
  for (const statement of program.body) {
    if (statement.type !== "ExportNamedDeclaration" || statement.declaration?.type !== "VariableDeclaration") continue;
    const found = statement.declaration.declarations.find((declarator) => declarator.id.type === "Identifier" && declarator.id.name === "server");
    if (found) return found;
  }
  return null;
}

/** The functions this file's own `server` literal names, and which of them are `internal(...)`, merged with what `check`
 *  says about the whole app. `names` is null when neither knows. */
export function serverFunctions(context, program) {
  const options = optionsOf(context);
  const names = new Set(Array.isArray(options.functions) ? options.functions : []);
  const internal = new Set(Array.isArray(options.internal) ? options.internal : []);
  const wrap = sdkNames(program, "internal");
  const init = unwrap(serverDeclarator(program)?.init);
  let known = Array.isArray(options.functions);
  if (init?.type === "ObjectExpression") {
    known = true;
    for (const property of init.properties) {
      const name = property.type === "Property" ? keyName(property) : null;
      if (name === null) continue;
      names.add(name);
      const value = unwrap(property.value);
      if (value?.type === "CallExpression" && value.callee.type === "Identifier" && wrap.has(value.callee.name)) internal.add(name);
    }
  }
  return { names: known ? names : null, internal };
}

/** The exported name a top-level statement declares, for the ones that declare one. */
function exportedNames(statement) {
  if (statement.type === "ExportDefaultDeclaration") return ["default"];
  if (statement.type !== "ExportNamedDeclaration" || !statement.declaration) return [];
  const { declaration } = statement;
  if (declaration.type === "VariableDeclaration") return declaration.declarations.flatMap((declarator) => (declarator.id.type === "Identifier" ? [declarator.id.name] : []));
  return declaration.id?.name ? [declaration.id.name] : [];
}

/**
 * Which half the code at a position runs in: `"gateway"`, `"browser"` or `"unknown"`.
 * @returns {(node: { range: [number, number] }) => "gateway" | "browser" | "unknown"}
 */
export function regionFinder(context, program) {
  if (isServerFile(context.filename)) return () => "gateway";
  if (!isEntry(context)) return () => "browser";
  const spans = [];
  for (const statement of program.body) {
    const names = exportedNames(statement);
    const region = names.some((name) => GATEWAY_EXPORTS.has(name)) ? "gateway" : names.some((name) => BROWSER_EXPORTS.has(name)) ? "browser" : null;
    if (region) spans.push({ region, start: statement.range[0], end: statement.range[1] });
  }
  return (node) => spans.find((span) => node.range[0] >= span.start && node.range[1] <= span.end)?.region ?? "unknown";
}
