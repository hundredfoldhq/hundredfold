import { asNode, nameOf, type Node } from "./ast.js";
import { AppLoadError } from "./load-error.js";
import type { ModuleTable } from "./module-table.js";
import { locate, type Stripped } from "./strip.js";

/** CLI words that come after an app id: a server function of the same name could never be reached from the command line. */
const RESERVED_FUNCTION_NAMES = new Set(["help", "state", "timers", "webhooks", "purge"]);
const FUNCTION_NAME = /^[A-Za-z_$][\w$]*$/;

export interface ServerMember {
  name: string;
  /** Declared with `internal(...)`: timers, callbacks and other server functions may call it, no request may. */
  internal: boolean;
  property: Node;
}

/** The gateway-only names an entry file must declare itself, so the browser build can cut them by offset. */
export function refuse(stripped: Stripped, node: Node | null, reason: string): never {
  throw new AppLoadError(reason, node ? locate(stripped, node.start) : { file: stripped.file });
}

function isFunction(node: Node | null): boolean {
  return node?.type === "FunctionExpression" || node?.type === "ArrowFunctionExpression";
}

/** `internal(...)`, `mark(...)` for an aliased import, or `sdk.internal(...)` for a namespace import. */
export function isMarkerCall(table: ModuleTable, node: Node | null): boolean {
  if (node?.type !== "CallExpression") return false;
  const callee = asNode(node.callee);
  if (callee?.type === "Identifier") return table.sdk.internal.has(callee.name as string);
  if (callee?.type !== "MemberExpression" || callee.computed) return false;
  const object = nameOf(callee.object);
  return object !== null && table.sdk.namespaces.has(object) && nameOf(callee.property) === "internal";
}

/** Whether a member that names a binding is marked internal, or null when the binding is not a function we can read. */
function internalByBinding(table: ModuleTable, identifier: Node): boolean | null {
  const binding = table.bindings.get(identifier.name as string);
  if (binding?.kind === "function" || binding?.kind === "import") return false;
  if (binding?.kind !== "var") return null;
  if (isFunction(binding.init)) return false;
  return isMarkerCall(table, binding.init) ? true : null;
}

/** Whether a member's value is a function, and whether it is marked internal. Refuses what it cannot tell. */
function classify(stripped: Stripped, table: ModuleTable, property: Node, name: string): boolean {
  const value = asNode(property.value);
  if (isFunction(value)) return false;
  if (isMarkerCall(table, value)) return true;
  const byBinding = value?.type === "Identifier" ? internalByBinding(table, value) : null;
  if (byBinding !== null) return byBinding;
  return refuse(stripped, property, `\`server.${name}\` must be a function or internal(function), written as a literal`);
}

function readMember(stripped: Stripped, table: ModuleTable, property: Node): ServerMember {
  if (property.type !== "Property") return refuse(stripped, property, "`server` cannot contain a spread: every function must be named in the literal");
  if (property.computed || property.kind !== "init") return refuse(stripped, property, "`server` functions need plain names: no getters, setters or computed keys");
  const name = nameOf(property.key);
  if (!name || !FUNCTION_NAME.test(name)) return refuse(stripped, property, `\`server\` has a function name that is not an identifier: ${String(name)}`);
  if (RESERVED_FUNCTION_NAMES.has(name)) return refuse(stripped, property, `\`server\` has a function called "${name}", which the command line reserves`);
  return { name, internal: classify(stripped, table, property, name), property };
}

/** The entry's gateway-only export `name` must be written in the entry file under its own name. */
export function requireDeclaredHere(stripped: Stripped, table: ModuleTable, name: string): void {
  const entry = table.exports.find((candidate) => candidate.name === name);
  if (!entry) return;
  if (entry.from) refuse(stripped, entry.statement, `\`${name}\` is re-exported from "${entry.from}". Declare it in the entry file, so the browser build can cut it.`);
  if (entry.local !== name) refuse(stripped, entry.statement, `\`${name}\` is exported under another name. Write \`export const ${name} = ...\` in the entry file.`);
  const binding = table.bindings.get(name);
  if (!binding || binding.kind === "import") refuse(stripped, entry.statement, `\`${name}\` is imported. Declare it in the entry file, so the browser build can cut it.`);
  if (binding?.kind === "class") refuse(stripped, entry.statement, `\`${name}\` must be a const or a function`);
}

/** The members of `export const server = { ... }`, or null when the entry exports no `server`. */
export function readServer(stripped: Stripped, table: ModuleTable): ServerMember[] | null {
  if (!table.exports.some((entry) => entry.name === "server")) return null;
  requireDeclaredHere(stripped, table, "server");
  const binding = table.bindings.get("server");
  const declarator = binding?.kind === "var" ? binding.declarator : null;
  const init = binding?.kind === "var" ? binding.init : null;
  if (init?.type !== "ObjectExpression") return refuse(stripped, declarator, "`server` must be an object literal written in the entry file, so its functions can be listed");
  return (init.properties as Node[]).map((property) => readMember(stripped, table, property));
}
