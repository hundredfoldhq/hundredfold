import { asNode, nameOf, type Node } from "./ast.js";
import { initOf, type ModuleTable } from "./module-table.js";
import { readServer, refuse } from "./server-members.js";
import type { Stripped } from "./strip.js";
import { inputShape } from "./input-shape.js";
import { checkEntryHandles, sharedKind } from "./shared-declared.js";

/**
 * What the gateway says about an app without running it (research R1a): the rail, Settings, `help` and the palette are
 * all drawn from this. Every described export is read as a literal, and one that is not is a load error naming it, since
 * a description that guessed would be wrong in a way nobody could see.
 */

export type Literal = string | number | boolean | null | Literal[] | { [key: string]: Literal };

export interface FunctionDescription {
  name: string;
  internal: boolean;
  /** First line of the leading doc comment, or "". */
  help: string;
  /** The first parameter's type, printed; "" when it could not be read. Help text, not a schema. */
  input: string;
}

export interface SharedDescription {
  export: string;
  key: string;
  kind: "value" | "list" | "map";
  /** The initial value of a `shared.value`. */
  initial?: Literal;
}

export interface AppDescription {
  meta: { name?: string; version?: string; icon?: string };
  settings: Record<string, Record<string, Literal>> | null;
  skill: string | null;
  shared: SharedDescription[];
  commands: Array<{ id: string; title: string; keywords: string[] }>;
  webhooks: Array<{ name: string; help: string }>;
  /** Every `server` member, internal ones marked: callers list only the others. */
  functions: FunctionDescription[];
  has: { page: boolean; panel: boolean; search: boolean; background: boolean };
}

const SHARED_KEY = /^[A-Za-z0-9_-]{1,64}$/;
/** A webhook's name is a segment of its address and of the routes that manage it. */
const WEBHOOK_NAME = /^[A-Za-z0-9_-]{1,64}$/;

// --- Literals ------------------------------------------------------------------------------------------------------

function notLiteral(stripped: Stripped, node: Node | null, what: string): never {
  return refuse(stripped, node, `${what} must be written as a literal, so the gateway can describe the app without running it`);
}

function isSignedNumber(node: Node): boolean {
  const argument = asNode(node.argument);
  return node.type === "UnaryExpression" && (node.operator === "-" || node.operator === "+") && argument?.type === "Literal" && typeof argument.value === "number";
}

/** A string, number, boolean or null. A `10n` or a `/re/` has a value that JSON cannot carry, so it is not a literal here. */
function plainLiteral(stripped: Stripped, node: Node, what: string): Literal {
  const value = node.value;
  if (node.regex || node.bigint || (value !== null && typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")) return notLiteral(stripped, node, what);
  return value as Literal;
}

function literalOf(stripped: Stripped, node: Node | null, what: string): Literal {
  if (!node) return notLiteral(stripped, node, what);
  if (node.type === "Literal") return plainLiteral(stripped, node, what);
  if (isSignedNumber(node)) return (node.operator === "-" ? -1 : 1) * ((asNode(node.argument)!.value as number) ?? 0);
  if (node.type === "TemplateLiteral" && (node.expressions as unknown[]).length === 0) return ((node.quasis as Node[])[0]!.value as { cooked: string }).cooked;
  if (node.type === "ArrayExpression") return (node.elements as Array<Node | null>).map((element) => literalOf(stripped, element, what));
  if (node.type === "ObjectExpression") return objectOf(stripped, node, what, (value) => literalOf(stripped, value, what));
  return notLiteral(stripped, node, what);
}

function objectOf<T>(stripped: Stripped, node: Node, what: string, read: (value: Node) => T): Record<string, T> {
  const out: Record<string, T> = {};
  for (const property of node.properties as Node[]) {
    const key = property.type === "Property" && !property.computed && property.kind === "init" ? nameOf(property.key) : null;
    if (key === null) return notLiteral(stripped, property, what);
    out[key] = read(property.value as Node);
  }
  return out;
}

function stringLiteral(stripped: Stripped, node: Node | null, what: string): string {
  const value = literalOf(stripped, node, what);
  if (typeof value !== "string") return refuse(stripped, node, `${what} must be a string literal`);
  return value;
}

function objectInit(stripped: Stripped, table: ModuleTable, name: string): Node | null {
  if (!table.exports.some((entry) => entry.name === name)) return null;
  const init = initOf(table, name);
  if (init?.type !== "ObjectExpression") return notLiteral(stripped, init, `\`${name}\``);
  return init;
}

// --- meta, settings, skill -----------------------------------------------------------------------------------------

function readMeta(stripped: Stripped, table: ModuleTable): AppDescription["meta"] {
  const init = objectInit(stripped, table, "meta");
  if (!init) return {};
  const fields = objectOf(stripped, init, "`meta`", (value) => stringLiteral(stripped, value, "`meta` values"));
  return { ...(fields.name === undefined ? {} : { name: fields.name }), ...(fields.version === undefined ? {} : { version: fields.version }), ...(fields.icon === undefined ? {} : { icon: fields.icon }) };
}

function readSettings(stripped: Stripped, table: ModuleTable): AppDescription["settings"] {
  const init = objectInit(stripped, table, "settings");
  if (!init) return null;
  return objectOf(stripped, init, "`settings`", (spec) => {
    if (spec.type !== "ObjectExpression") return notLiteral(stripped, spec, "each `settings` entry");
    return objectOf(stripped, spec, "`settings`", (value) => literalOf(stripped, value, "`settings` values"));
  });
}

function readSkill(stripped: Stripped, table: ModuleTable, fromFile: string | null): string | null {
  if (!table.exports.some((entry) => entry.name === "skill")) return fromFile;
  return stringLiteral(stripped, initOf(table, "skill"), "`skill`");
}

// --- Shared handles ------------------------------------------------------------------------------------------------

function readHandle(stripped: Stripped, table: ModuleTable, exportName: string): SharedDescription | null {
  const init = initOf(table, exportName);
  const kind = init?.type === "CallExpression" ? sharedKind(table, init) : null;
  if (!init || !kind) return null;
  const args = init.arguments as Node[];
  const key = stringLiteral(stripped, args[0] ?? null, `the key of \`${exportName}\``);
  if (!SHARED_KEY.test(key)) return refuse(stripped, init, `the key "${key}" of \`${exportName}\` must be 1 to 64 of A-Z a-z 0-9 _ -`);
  if (kind !== "value") return { export: exportName, key, kind };
  return { export: exportName, key, kind, initial: literalOf(stripped, args[1] ?? null, `the initial value of \`${exportName}\``) };
}

// --- commands, webhooks, server ------------------------------------------------------------------------------------

function readCommands(stripped: Stripped, table: ModuleTable): AppDescription["commands"] {
  if (!table.exports.some((entry) => entry.name === "commands")) return [];
  const init = initOf(table, "commands");
  if (init?.type !== "ArrayExpression") return notLiteral(stripped, init, "`commands`");
  return (init.elements as Array<Node | null>).map((element) => {
    if (element?.type !== "ObjectExpression") return notLiteral(stripped, element, "each `commands` entry");
    const fields = objectOf(stripped, element, "`commands`", (value) => value);
    const keywords = fields.keywords ? literalOf(stripped, fields.keywords, "`commands` keywords") : [];
    return {
      id: stringLiteral(stripped, fields.id ?? null, "a command's `id`"),
      title: stringLiteral(stripped, fields.title ?? null, "a command's `title`"),
      keywords: Array.isArray(keywords) ? keywords.map(String) : [],
    };
  });
}

/** The doc comment directly above a node: its first line, or "". Only a doc block (one that opens with two stars) with
 *  nothing but space between it and the node counts. */
export function helpFor(stripped: Stripped, node: Node): string {
  const comment = [...stripped.comments].reverse().find((candidate) => candidate.end <= node.start && /^\s*$/.test(stripped.code.slice(candidate.end, node.start)));
  if (!comment || comment.type !== "Block" || !comment.value.startsWith("*")) return "";
  const lines = comment.value.split("\n").map((line) => line.replace(/^\s*\*?\s?/, "").trim());
  return lines.find((line) => line.length > 0 && !line.startsWith("@")) ?? "";
}

function readWebhooks(stripped: Stripped, table: ModuleTable): AppDescription["webhooks"] {
  const init = objectInit(stripped, table, "webhooks");
  if (!init) return [];
  return (init.properties as Node[]).map((property) => {
    const key = property.type === "Property" && !property.computed ? nameOf(property.key) : null;
    if (key === null) return notLiteral(stripped, property, "`webhooks` names");
    if (!WEBHOOK_NAME.test(key)) return refuse(stripped, property, `the webhook name "${key}" must be 1 to 64 of A-Z a-z 0-9 _ -`);
    return { name: key, help: helpFor(stripped, property) };
  });
}

function functionOfBinding(table: ModuleTable, name: string): Node | null {
  const binding = table.bindings.get(name);
  if (binding?.kind === "function") return asNode(binding.statement.declaration) ?? binding.statement;
  return binding?.kind === "var" ? functionNode(table, binding.init) : null;
}

/** The function a server member is, looking through `internal(...)` and a binding it names. */
function functionNode(table: ModuleTable, value: Node | null): Node | null {
  if (!value) return null;
  if (value.type === "FunctionExpression" || value.type === "ArrowFunctionExpression") return value;
  if (value.type === "CallExpression") return functionNode(table, asNode((value.arguments as Node[])[0]));
  return value.type === "Identifier" ? functionOfBinding(table, value.name as string) : null;
}

function readFunctions(stripped: Stripped, table: ModuleTable): FunctionDescription[] {
  return (readServer(stripped, table) ?? []).map((member) => ({
    name: member.name,
    internal: member.internal,
    help: helpFor(stripped, member.property),
    input: inputShape(stripped, functionNode(table, asNode(member.property.value))),
  }));
}

/** The exported handles, one key each, in the order they are written: esbuild lists exports by name. The same handle
 *  exported under two names is one handle. */
function readShared(stripped: Stripped, table: ModuleTable): SharedDescription[] {
  const found = table.exports.flatMap(({ name }) => {
    const handle = readHandle(stripped, table, name);
    return handle ? [{ handle, call: initOf(table, name)! }] : [];
  });
  const handles = new Map<Node, SharedDescription>();
  const byKey = new Map<string, string>();
  for (const { handle, call } of [...found].sort((a, b) => a.call.start - b.call.start)) {
    if (handles.has(call)) continue;
    const first = byKey.get(handle.key);
    if (first !== undefined) return refuse(stripped, call, `the shared data key "${handle.key}" is declared twice, as \`${first}\` and \`${handle.export}\``);
    handles.set(call, handle);
    byKey.set(handle.key, handle.export);
  }
  checkEntryHandles(stripped, table, new Set(handles.keys()));
  return [...handles.values()];
}

export function describeApp(stripped: Stripped, table: ModuleTable, skillFile: string | null): AppDescription {
  const names = new Set(table.exports.map((entry) => entry.name));
  const shared = readShared(stripped, table);
  return {
    meta: readMeta(stripped, table),
    settings: readSettings(stripped, table),
    skill: readSkill(stripped, table, skillFile),
    shared,
    commands: readCommands(stripped, table),
    webhooks: readWebhooks(stripped, table),
    functions: readFunctions(stripped, table),
    has: { page: names.has("default"), panel: names.has("Panel"), search: names.has("search"), background: names.has("background") },
  };
}
