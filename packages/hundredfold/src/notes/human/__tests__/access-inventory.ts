import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as acorn from "acorn";
import { transformSync } from "esbuild";
import { childrenOf, type Node } from "../../../apps/ast.js";

/**
 * What the gateway answers, read from its own source (specs/025-notes-canvas, T070): every path it names, every regular
 * expression it matches a path with, and every decision it takes on a part of one.
 */

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** A path of this gateway, as a literal writes it. */
const PATH = /^\/(api|ws|mcp|hooks|\.well-known)(\/|$)/;
/** The same, inside a regular expression's source. */
const PATH_PATTERN = /\\\/(api|ws|mcp|hooks|\\\.well-known)(\\\/|\$|\)|$)/;
/** Names that hold the path of a request. */
const PATH_NAMES = new Set(["pathname", "reqUrl", "requestUrl", "requestPath"]);

export interface Named { value: string; file: string }
export interface Decision { file: string; text: string }
export interface Inventory {
  literals: Named[];
  patterns: Array<Named & { flags: string }>;
  /** Comparisons of a part of a path with something that is not itself one of the paths above. */
  decisions: Decision[];
}

export function sourceFiles(dir: string = SRC): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") && !/\.(test|d)\.ts$/.test(entry.name) ? [full] : [];
  });
}

const parse = (source: string): acorn.Program =>
  acorn.parse(transformSync(source, { loader: "ts", format: "esm", target: "es2022" }).code, { ecmaVersion: "latest", sourceType: "module" });

const stringOf = (node: Node | undefined): string | null => {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type !== "TemplateLiteral") return null;
  // What is interpolated into a path is a segment of it.
  return (node.quasis as Node[]).map((quasi) => (quasi.value as { cooked: string }).cooked).join(":x");
};

/** The code of a node, short enough to name it. */
function print(node: Node): string {
  if (node.type === "Identifier") return node.name as string;
  if (node.type === "Literal") return (node.raw as string) ?? String(node.value);
  if (node.type === "TemplateLiteral") return "`" + stringOf(node) + "`";
  if (node.type === "MemberExpression") {
    const property = print(node.property as Node);
    return `${print(node.object as Node)}${node.computed ? `[${property}]` : `.${property}`}`;
  }
  if (node.type === "CallExpression" || node.type === "NewExpression") return `${print(node.callee as Node)}(${(node.arguments as Node[]).map(print).join(", ")})`;
  if (node.type === "BinaryExpression" || node.type === "LogicalExpression") return `${print(node.left as Node)} ${node.operator} ${print(node.right as Node)}`;
  if (node.type === "UnaryExpression") return `${node.operator} ${print(node.argument as Node)}`;
  if (node.type === "ChainExpression") return print(node.expression as Node);
  if (node.type === "ArrayExpression") return `[${(node.elements as Node[]).map(print).join(", ")}]`;
  return node.type;
}

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const COMPARES = new Set(["===", "!==", "==", "!="]);
const TESTS = new Set(["startsWith", "endsWith", "includes", "indexOf", "match", "matchAll", "search", "localeCompare"]);
/** Array methods whose callback is handed one of the array's own values. */
const EACH = new Set(["some", "every", "find", "findIndex", "findLast", "filter", "map", "flatMap", "forEach", "reduce"]);

/** The names a pattern binds. */
function bound(pattern: Node | null | undefined): string[] {
  if (!pattern) return [];
  if (pattern.type === "Identifier") return [pattern.name as string];
  if (pattern.type === "AssignmentPattern") return bound(pattern.left as Node);
  if (pattern.type === "RestElement") return bound(pattern.argument as Node);
  if (pattern.type === "ArrayPattern") return (pattern.elements as Node[]).flatMap(bound);
  if (pattern.type === "ObjectPattern") return (pattern.properties as Node[]).flatMap((property) => bound((property.value ?? property.argument) as Node));
  return [];
}

/** The names an object pattern takes a `pathname` under: `const { pathname: p } = url`. */
function pathKeys(pattern: Node | null | undefined): string[] {
  if (pattern?.type !== "ObjectPattern") return [];
  return (pattern.properties as Node[]).flatMap((property) => (property.key && print(property.key as Node) === "pathname" ? bound(property.value as Node) : []));
}

/** Whether an expression is, or is cut from, the path of a request. */
function fromPath(node: Node | null | undefined, names: ReadonlySet<string>): boolean {
  if (!node || FUNCTIONS.has(node.type)) return false;
  if (node.type === "Identifier") return names.has(node.name as string);
  if (node.type === "MemberExpression") {
    const property = print(node.property as Node);
    if (property === "pathname") return true;
    if (property === "url" && /^(req|request)$/.test(print(node.object as Node))) return true;
    if (property === "length") return false;
    return fromPath(node.object as Node, names);
  }
  // A lookup or a parse of a path gives back something else: only what cuts or decodes it is still the path.
  if (node.type === "CallExpression") {
    const callee = node.callee as Node;
    if (callee.type === "MemberExpression") {
      const method = print(callee.property as Node);
      if (/^(slice|substring|split|replace|toLowerCase|toUpperCase|trim|at|shift|pop|filter|map|join)$/.test(method)) return fromPath(callee.object as Node, names);
      if (method === "exec") return (node.arguments as Node[]).some((argument) => fromPath(argument, names));
      if (method === "match") return fromPath(callee.object as Node, names);
      return false;
    }
    return /^(decodeURIComponent|decodeURI|String)$/.test(print(callee)) && (node.arguments as Node[]).some((argument) => fromPath(argument, names));
  }
  if (node.type === "NewExpression") return false;
  return childrenOf(node).some((child) => fromPath(child as Node, names));
}

function scan(file: string, program: acorn.Program, into: Inventory): void {
  /** The callbacks that are handed a part of a path, one at a time. */
  const handedParts = new Set<Node>();
  /**
   * A function's own names: a parameter is the path where it is called one, or is what a part of a path is handed to, and
   * hides an outer one where it is not.
   */
  const within = (node: Node, names: Set<string>): Set<string> => {
    if (!FUNCTIONS.has(node.type)) return names;
    const scope = new Set(names);
    const params = node.params as Node[];
    const taken = new Set([...params.flatMap(pathKeys), ...(handedParts.has(node) ? params.flatMap(bound) : [])]);
    for (const name of params.flatMap(bound)) takes(scope, name, PATH_NAMES.has(name) || taken.has(name));
    return scope;
  };
  /** What a node does with the names that hold a path, before anything inside it is read. */
  const follow = (node: Node, scope: Set<string>): void => {
    // One with nothing given to it, a loop's variable among them, is left as whoever gives it something leaves it.
    if (node.type === "VariableDeclarator" && node.init) {
      const under = pathKeys(node.id as Node);
      for (const name of bound(node.id as Node)) takes(scope, name, PATH_NAMES.has(name) || under.includes(name) || fromPath(node.init as Node, scope));
    }
    if (node.type === "AssignmentExpression" && fromPath(node.right as Node, scope)) for (const name of bound(node.left as Node)) scope.add(name);
    if (node.type === "ForOfStatement" && fromPath(node.right as Node, scope)) {
      const left = node.left as Node;
      for (const one of left.type === "VariableDeclaration" ? (left.declarations as Node[]).map((each) => each.id as Node) : [left]) {
        for (const name of bound(one)) scope.add(name);
      }
    }
    const callee = node.type === "CallExpression" ? node.callee as Node : undefined;
    if (callee?.type === "MemberExpression" && EACH.has(print(callee.property as Node)) && fromPath(callee.object as Node, scope)) {
      for (const argument of node.arguments as Node[]) if (FUNCTIONS.has(argument.type)) handedParts.add(argument);
    }
  };
  const takes = (scope: Set<string>, name: string, path: boolean): void => {
    if (path) scope.add(name);
    else scope.delete(name);
  };

  const visit = (node: Node, names: Set<string>): void => {
    const scope = within(node, names);
    // A loop's variable is named before its `of`: both are followed before either is read.
    follow(node, scope);
    const text = stringOf(node);
    // A path has no space in it: what does is a sentence about one.
    if (text !== null && PATH.test(text) && !/\s/.test(text)) into.literals.push({ value: text, file });
    const regex = node.type === "Literal" ? (node.regex as { pattern: string; flags: string } | undefined) : undefined;
    if (regex && PATH_PATTERN.test(regex.pattern)) into.patterns.push({ value: regex.pattern, flags: regex.flags, file });
    decide(node, scope);
    for (const child of childrenOf(node)) if (child && typeof (child as Node).type === "string") visit(child as Node, scope);
  };

  const decide = (node: Node, names: ReadonlySet<string>): void => {
    const note = (): void => { into.decisions.push({ file, text: print(node) }); };
    /** Against a path or a path's pattern written there, the literal scan has it already. */
    const spelled = (other: Node): boolean => {
      const text = stringOf(other);
      const regex = other.type === "Literal" ? (other.regex as { pattern: string } | undefined) : undefined;
      return (text !== null && PATH.test(text)) || (!!regex && PATH_PATTERN.test(regex.pattern));
    };
    // What a function of the file's own makes of a path is compared as the path is: `tail(pathname) === "peek"`.
    const madeOfIt = (value: Node): boolean => value.type === "CallExpression" && (value.callee as Node).type === "Identifier"
      && (value.arguments as Node[]).some((argument) => fromPath(argument, names));
    if (node.type === "BinaryExpression" && COMPARES.has(node.operator as string)) {
      const [left, right] = [node.left as Node, node.right as Node];
      for (const [value, other] of [[left, right], [right, left]] as const) {
        const nothing = print(other) === "null" || print(other) === "undefined" || print(other) === '"undefined"';
        if ((fromPath(value, names) || madeOfIt(value)) && !nothing && !spelled(other) && value.type !== "UnaryExpression") { note(); return; }
      }
    }
    // TABLE[part]: a handler picked out of a table by a piece of the path.
    if (node.type === "MemberExpression" && node.computed && fromPath(node.property as Node, names) && !fromPath(node.object as Node, names)) note();
    if (node.type === "SwitchStatement" && fromPath(node.discriminant as Node, names)) {
      for (const one of node.cases as Node[]) if (one.test) into.decisions.push({ file, text: `case ${print(one.test as Node)} of ${print(node.discriminant as Node)}` });
    }
    if (node.type !== "CallExpression") return;
    const callee = node.callee as Node;
    const args = node.arguments as Node[];
    if (callee.type === "MemberExpression") {
      const method = print(callee.property as Node);
      const object = callee.object as Node;
      // part.startsWith("x"), or LIST.includes(part) / SET.has(part) / /x/.test(part).
      if (TESTS.has(method) && fromPath(object, names) && args[0] && !spelled(args[0])) note();
      else if (["test", "exec"].includes(method) && args[0] && fromPath(args[0], names) && !spelled(object)) note();
      else if (["includes", "has", "get", "indexOf"].includes(method) && args[0] && fromPath(args[0], names) && !fromPath(object, names)) note();
    }
    // matchRoute(pattern, path), where the pattern is not written there.
    if (print(callee) === "matchRoute" && args[0] && !spelled(args[0])) note();
  };

  visit(program as unknown as Node, new Set(PATH_NAMES));
}

export function inventory(files: string[] = sourceFiles()): Inventory {
  const into: Inventory = { literals: [], patterns: [], decisions: [] };
  for (const full of files) {
    const file = path.relative(SRC, full).split(path.sep).join("/");
    scan(file, parse(fs.readFileSync(full, "utf-8")), into);
  }
  return into;
}
