import fs from "node:fs/promises";
import path from "node:path";
import { asNode, childrenOf, nameOf, type Node } from "./ast.js";
import { patternNames, readModule, type ModuleTable } from "./module-table.js";
import { refuse } from "./server-members.js";
import { strip, type Stripped } from "./strip.js";

/**
 * A `shared.*` handle is what the gateway describes an app's data by, and the store takes writes for described keys only.
 * So one that would be left out of the description is a load error rather than data that quietly never appears: a handle
 * the entry does not export, or one in another file (contract §2).
 */

/** `shared.list('k')`, or `sdk.shared.list('k')` for a namespace import: the handle's kind, else null. */
function isSharedObject(table: ModuleTable, object: Node | null): boolean {
  if (object?.type === "Identifier") return table.sdk.shared.has(object.name as string);
  if (object?.type !== "MemberExpression" || object.computed) return false;
  return nameOf(object.property) === "shared" && table.sdk.namespaces.has(nameOf(object.object) ?? "");
}

export function sharedKind(table: ModuleTable, call: Node): "value" | "list" | "map" | null {
  const callee = asNode(call.callee);
  if (callee?.type !== "MemberExpression" || callee.computed) return null;
  const kind = nameOf(callee.property);
  if (!isSharedObject(table, asNode(callee.object))) return null;
  return kind === "value" || kind === "list" || kind === "map" ? kind : null;
}

interface SharedCall {
  node: Node;
  kind: "value" | "list" | "map";
  key: string;
}

/** The names a declaration binds: `const a = 1, { b } = x`, `function c() {}`, `class D {}`. */
function declaredBy(statement: Node | null): string[] {
  if (statement?.type === "VariableDeclaration") return (statement.declarations as Node[]).flatMap((declarator) => patternNames(declarator.id));
  const name = statement?.type === "FunctionDeclaration" || statement?.type === "ClassDeclaration" ? nameOf(statement.id) : null;
  return name === null ? [] : [name];
}

/** The names a node binds for what is inside it. */
function boundBy(node: Node): string[] {
  if (node.type === "BlockStatement") return (node.body as Node[]).flatMap(declaredBy);
  if (node.type === "CatchClause") return patternNames(node.param);
  if (node.type.startsWith("For")) return declaredBy(asNode(node.init) ?? asNode(node.left));
  if (!node.type.includes("Function")) return [];
  return [...(node.params as unknown[]).flatMap(patternNames), ...(node.type === "FunctionExpression" ? [nameOf(node.id) ?? ""] : [])];
}

/** The SDK's names as they stand inside `node`: a parameter or a variable called `shared` is not the SDK's. */
function within(table: ModuleTable, node: Node): ModuleTable {
  const bound = new Set(boundBy(node));
  const { shared, namespaces } = table.sdk;
  if (![...shared, ...namespaces].some((name) => bound.has(name))) return table;
  const left = (names: Set<string>) => new Set([...names].filter((name) => !bound.has(name)));
  return { ...table, sdk: { ...table.sdk, shared: left(shared), namespaces: left(namespaces) } };
}

/** The key as written, for the message: the string, or the name it is read from. */
function writtenKey(node: Node | null): string {
  if (node?.type === "TemplateLiteral" && (node.expressions as unknown[]).length === 0) return JSON.stringify(((node.quasis as Node[])[0]!.value as { cooked: string }).cooked);
  if (node?.type === "Literal") return JSON.stringify(node.value);
  return nameOf(node) ?? "...";
}

function sharedCall(table: ModuleTable, node: Node): SharedCall | null {
  const kind = node.type === "CallExpression" ? sharedKind(table, node) : null;
  if (!kind) return null;
  const first = asNode((node.arguments as unknown[])[0]);
  // A key is never a function: that is `map` over some array.
  if (kind === "map" && first?.type.includes("Function")) return null;
  return { node, kind, key: writtenKey(first) };
}

function sharedCalls(stripped: Stripped, table: ModuleTable): SharedCall[] {
  const calls: SharedCall[] = [];
  const visit = (value: unknown, outer: ModuleTable) => {
    const node = asNode(value);
    if (!node) return;
    const inner = within(outer, node);
    const call = sharedCall(inner, node);
    if (call) calls.push(call);
    for (const child of childrenOf(node)) visit(child, inner);
  };
  visit(stripped.program, table);
  return calls;
}

const quoted = ({ kind, key }: SharedCall) => `shared.${kind}(${key})`;

/** Every call in the entry has to be what an export is initialised with. */
export function checkEntryHandles(stripped: Stripped, table: ModuleTable, exported: ReadonlySet<Node>): void {
  const stray = sharedCalls(stripped, table).find((call) => !exported.has(call.node));
  if (stray) refuse(stripped, stray.node, `${quoted(stray)} is not exported, so its data would be left out of the app. Write it as \`export const name = ${quoted(stray)}\` at the top of the entry file.`);
}

const SOURCE_FILE = /\.[cm]?[jt]sx?$/;

/** A file of the app's own, or one beside it the gateway half imports; not a package's and not a generated module. */
function isAuthored(dir: string, entryName: string, input: string): boolean {
  if (/^[a-z][\w-]*:/.test(input) || !SOURCE_FILE.test(input)) return false;
  const relative = path.relative(dir, path.resolve(dir, input));
  return relative !== entryName && !relative.split(path.sep).includes("node_modules");
}

/** `inputs` are the files either half was bundled from, as the bundler names them. */
export async function checkOtherFiles(dir: string, entryName: string, inputs: Iterable<string>): Promise<void> {
  for (const input of new Set(inputs)) {
    if (!isAuthored(dir, entryName, input)) continue;
    const text = await fs.readFile(path.resolve(dir, input), "utf-8");
    if (!text.includes("@hundredfold/app")) continue;
    const stripped = await strip(text, input);
    const [call] = sharedCalls(stripped, readModule(stripped.program));
    if (call) refuse(stripped, call.node, `${quoted(call)} is declared outside the entry file, so its data would be left out of the app. Write it as \`export const name = ${quoted(call)}\` in ${entryName}.`);
  }
}
