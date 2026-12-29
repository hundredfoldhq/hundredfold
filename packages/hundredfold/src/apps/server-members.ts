import { asNode, nameOf, walk, type Node } from "./ast.js";
import { AppLoadError } from "./load-error.js";
import type { Binding, ModuleTable } from "./module-table.js";
import { RESERVED_FUNCTION_NAMES } from "./reserved.js";
import { locate, type Stripped } from "./strip.js";

const FUNCTION_NAME = /^[A-Za-z_$][\w$]*$/;

export interface ServerMember {
  name: string;
  /** Declared with `internal(...)`: timers, callbacks and other server functions may call it, no request may. */
  internal: boolean;
  property: Node;
  /** The top-level declarations between the member and its body (`server = { done }`, `{ done: internal(impl) }`), which
   *  the browser half must cut as well: one the entry exports, or the page reads, would carry the body into the page.
   *  Empty for an inline function and for an import. */
  bindings: string[];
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

/** Where a value that should be a function leads, through `internal(...)` and the names it goes by. */
export interface FollowedFunction {
  internal: boolean;
  /** The local declarations passed on the way, the one with the body included. */
  bindings: string[];
  /** The local name of the import it ends in, or null when the body is in this file. */
  imported: string | null;
  /** Whether it ends in a function. False for `internal(...)` of anything else, whose body could be anywhere. */
  readable: boolean;
}

/** Follow a top-level name to the function it is. Null when it is not one, or is assigned by a pattern. */
export function followLocal(table: ModuleTable, local: string, seen: ReadonlySet<string> = new Set()): FollowedFunction | null {
  const binding = table.bindings.get(local);
  if (!binding || seen.has(local)) return null;
  if (binding.kind === "import") return { internal: false, bindings: [], imported: local, readable: true };
  if (binding.kind === "function") return { internal: false, bindings: [local], imported: null, readable: true };
  if (binding.kind !== "var" || asNode(binding.declarator.id)?.type !== "Identifier") return null;
  const inner = followFunction(table, binding.init, new Set([...seen, local]));
  return inner && { ...inner, bindings: [local, ...inner.bindings] };
}

export function followFunction(table: ModuleTable, value: Node | null, seen: ReadonlySet<string> = new Set()): FollowedFunction | null {
  if (isFunction(value)) return { internal: false, bindings: [], imported: null, readable: true };
  if (value?.type === "Identifier") return followLocal(table, value.name as string, seen);
  if (!value || !isMarkerCall(table, value)) return null;
  const inner = followFunction(table, asNode((value.arguments as unknown[])[0]), seen);
  return inner ? { ...inner, internal: true } : { internal: true, bindings: [], imported: null, readable: false };
}

/** The declarations of the functions another gateway export names (`webhooks = { hit }`, `search = find`), which the page
 *  must lose with it. Only functions: a plain value may be shared with the page. */
export function functionsNamedBy(table: ModuleTable, exportName: string): string[] {
  const initOf = (local: string) => {
    const binding = table.bindings.get(local);
    return binding?.kind === "var" && asNode(binding.declarator.id)?.type === "Identifier" ? binding.init : null;
  };
  const init = initOf(exportName);
  const alias = init?.type === "Identifier" ? (init.name as string) : null;
  const value = alias === null ? init : initOf(alias);
  if (value?.type !== "ObjectExpression") return followFunction(table, init)?.bindings ?? [];
  const named = (value.properties as Node[]).flatMap((property) => followFunction(table, asNode(property.value))?.bindings ?? []);
  return alias === null ? named : [alias, ...named];
}

/** One function another gateway export is, or names. */
export interface GatewayMember {
  /** How an error names it: `webhooks.printed`, `background.start`, `search`. */
  label: string;
  node: Node;
  /** Null when the value cannot be followed to a function. */
  found: FollowedFunction | null;
}

/** The object literal `webhooks` or `background` is written as, possibly under one other name. */
function objectBehind(table: ModuleTable, exportName: string): Node | null {
  const init = (local: string) => {
    const binding = table.bindings.get(local);
    return binding?.kind === "var" && asNode(binding.declarator.id)?.type === "Identifier" ? binding.init : null;
  };
  const value = init(exportName);
  const object = value?.type === "Identifier" ? init(value.name as string) : value;
  return object?.type === "ObjectExpression" ? object : null;
}

/** What a `const` of that name is written as; the value itself for anything that is not one. */
function constantBehind(table: ModuleTable, value: Node | null): Node | null {
  const binding = value?.type === "Identifier" ? table.bindings.get(value.name as string) : undefined;
  if (binding?.kind !== "var" || binding.declaration.kind !== "const") return value;
  return asNode(binding.declarator.id)?.type === "Identifier" ? binding.init : value;
}

/** A string, number or boolean, or the name of a `const` of one: data with no code in it to leak. */
function isPlainData(table: ModuleTable, value: Node | null): boolean {
  const written = constantBehind(table, value);
  if (written?.type === "TemplateLiteral") return (written.expressions as unknown[]).length === 0;
  return written?.type === "Literal";
}

function memberOf(stripped: Stripped, table: ModuleTable, exportName: string, property: Node): GatewayMember[] {
  const name = property.type === "Property" && !property.computed && property.kind === "init" ? nameOf(property.key) : null;
  if (name === null) return refuse(stripped, property, `\`${exportName}\` members need plain names: no spreads, getters, setters or computed keys`);
  // A background task may keep values of its own beside `start` and `stop`; a webhook is always a handler.
  if (exportName === "background" && isPlainData(table, asNode(property.value))) return [];
  return [{ label: `${exportName}.${name}`, node: property, found: followFunction(table, asNode(property.value)) }];
}

/**
 * The functions of `webhooks`, `background` and `search`. They leave the page with everything they name, so each has to
 * lead to a declaration the cut can find: `let hit; hit = async () => {}` names a binding whose body is written by a
 * statement the browser half keeps.
 */
export function gatewayMembers(stripped: Stripped, table: ModuleTable, exportName: "webhooks" | "background" | "search"): GatewayMember[] {
  const entry = table.exports.find((candidate) => candidate.name === exportName);
  if (!entry) return [];
  requireDeclaredHere(stripped, table, exportName);
  if (exportName === "search") {
    const binding = table.bindings.get(exportName);
    // One name of a destructuring pattern is refused by the cut, which says how to write it.
    if (binding?.kind === "var" && asNode(binding.declarator.id)?.type !== "Identifier") return [];
    return [{ label: "search", node: entry.statement, found: followLocal(table, exportName) }];
  }
  const object = objectBehind(table, exportName);
  if (!object) return refuse(stripped, entry.statement, `\`${exportName}\` must be an object literal written in the entry file`);
  return (object.properties as Node[]).flatMap((property) => memberOf(stripped, table, exportName, property));
}

/** Whether a member is marked internal, and the declarations it goes through. Refuses what it cannot tell. */
function classify(stripped: Stripped, table: ModuleTable, property: Node, name: string): { internal: boolean; bindings: string[] } {
  const found = followFunction(table, asNode(property.value));
  const origin = found?.imported ? table.importedMembers.get(found.imported) : { internal: false };
  if (!found?.readable || !origin) return refuse(stripped, property, `\`server.${name}\` must be a function or internal(function), written as a literal, or the name of one declared in the entry file or exported by a .server file`);
  return { internal: found.internal || origin.internal, bindings: found.bindings };
}

function readMember(stripped: Stripped, table: ModuleTable, property: Node): ServerMember {
  if (property.type !== "Property") return refuse(stripped, property, "`server` cannot contain a spread: every function must be named in the literal");
  if (property.computed || property.kind !== "init") return refuse(stripped, property, "`server` functions need plain names: no getters, setters or computed keys");
  const name = nameOf(property.key);
  if (!name || !FUNCTION_NAME.test(name)) return refuse(stripped, property, `\`server\` has a function name that is not an identifier: ${String(name)}`);
  if (RESERVED_FUNCTION_NAMES.has(name)) return refuse(stripped, property, `\`server\` has a function called "${name}", which the command line reserves`);
  return { name, ...classify(stripped, table, property, name), property };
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

function requireConst(stripped: Stripped, binding: Binding | undefined): void {
  if (binding?.kind === "var" && binding.declaration.kind !== "const") refuse(stripped, binding.declarator, "`server` must be a `const`: a later assignment could add a function the browser build cannot cut");
}

/** The properties of `export const server = { ... }`, or null when the entry exports no `server`. */
export function serverProperties(stripped: Stripped, table: ModuleTable): Node[] | null {
  if (!table.exports.some((entry) => entry.name === "server")) return null;
  requireDeclaredHere(stripped, table, "server");
  const binding = table.bindings.get("server");
  const declarator = binding?.kind === "var" ? binding.declarator : null;
  const init = binding?.kind === "var" ? binding.init : null;
  if (init?.type !== "ObjectExpression") return refuse(stripped, declarator, "`server` must be an object literal written in the entry file, so its functions can be listed");
  requireConst(stripped, binding);
  refuseWrites(stripped);
  return init.properties as Node[];
}

/** The members of `export const server = { ... }`, or null when the entry exports no `server`. */
export function readServer(stripped: Stripped, table: ModuleTable): ServerMember[] | null {
  return serverProperties(stripped, table)?.map((property) => readMember(stripped, table, property)) ?? null;
}

/** The identifier a member chain starts from: `server.a.b` and `server["a"]` are rooted at `server`. */
function rootName(node: unknown): string | null {
  let current = asNode(node);
  while (current?.type === "MemberExpression") current = asNode(current.object);
  return current?.type === "Identifier" ? (current.name as string) : null;
}

const MUTATORS = new Set(["assign", "defineProperty", "defineProperties", "setPrototypeOf"]);

/** The expression a node writes to, or null for a node that writes nothing. */
function writtenBy(node: Node): unknown {
  if (node.type === "AssignmentExpression") return node.left;
  if (node.type === "UpdateExpression") return node.argument;
  if (node.type === "UnaryExpression" && node.operator === "delete") return node.argument;
  return null;
}

/** `Object.assign(server, ...)` and the other calls that add members to their first argument. */
function isMutatingCall(node: Node): boolean {
  if (node.type !== "CallExpression") return false;
  const callee = asNode(node.callee);
  const first = asNode((node.arguments as unknown[])[0]);
  return callee?.type === "MemberExpression" && nameOf(callee.object) === "Object" && MUTATORS.has(nameOf(callee.property) ?? "") && nameOf(first) === "server";
}

/** A write to `server` outside its literal: `server.x = ...`, `delete server.x`, `Object.assign(server, ...)`. The page's
 *  copy keeps every statement that is not a member of the literal, so a function written this way would ship whole. */
function isServerWrite(node: Node): boolean {
  return rootName(writtenBy(node)) === "server" || isMutatingCall(node);
}

function refuseWrites(stripped: Stripped): void {
  walk(stripped.program, (node) => {
    if (isServerWrite(node)) refuse(stripped, node, "`server` is written to outside its object literal. List every function in the literal, so the browser build can replace it.");
  });
}
