import type * as acorn from "acorn";
import { asNode, bodyOf, nameOf, type Node } from "./ast.js";

/**
 * What a stripped module declares and exports, read once: the splice needs to find declarations and export clauses by
 * offset, and the description needs to resolve an exported name to the expression behind it.
 *
 * esbuild writes every export as a clause (`export { a as b }`), whatever the source spelled, so a source that wrote
 * `export const server` and one that wrote `const server = ...; export { server }` are the same thing here. A clause
 * whose local name differs from its exported name (`export { impl as server }`) is not.
 */

export type Binding =
  | { kind: "var"; statement: Node; declaration: Node; declarator: Node; init: Node | null }
  | { kind: "function"; statement: Node }
  | { kind: "class"; statement: Node }
  | { kind: "import"; source: string; /** The name it has in the other file; "default" for a default import, null for a namespace. */ imported: string | null };

export interface ExportEntry {
  name: string;
  /** The local binding it names; null for a re-export from another file. */
  local: string | null;
  /** The module a re-export comes from. */
  from: string | null;
  /** The `export` statement it is written in, and which specifier (null for an inline `export const x`). */
  statement: Node;
  specifier: Node | null;
}

/** Local names that mean the SDK's `internal` and `shared`, so a function that happens to be called `internal` is not
 *  mistaken for the marker. */
export interface SdkNames {
  internal: Set<string>;
  shared: Set<string>;
  /** `import * as sdk`: `sdk.internal(...)` and `sdk.shared.list(...)`. */
  namespaces: Set<string>;
}

export interface ModuleTable {
  exports: ExportEntry[];
  /** Specifiers of `export * from`. */
  stars: string[];
  bindings: Map<string, Binding>;
  sdk: SdkNames;
  /** For `server` members that come from a `.server` file, by local name: whether the function is marked internal where it
   *  is declared. Filled by the build, which can read the other file; a member from an import not listed is refused. */
  importedMembers: Map<string, { internal: boolean }>;
}

const SDK = "@hundredfold/app";

function importedName(spec: Node): string | null {
  if (spec.type === "ImportDefaultSpecifier") return "default";
  return spec.type === "ImportSpecifier" ? nameOf(spec.imported) : null;
}

function readImport(statement: Node, table: ModuleTable): void {
  const fromSdk = (statement.source as Node).value === SDK;
  for (const spec of statement.specifiers as Node[]) {
    const local = nameOf(spec.local);
    if (!local) continue;
    table.bindings.set(local, { kind: "import", source: (statement.source as Node).value as string, imported: importedName(spec) });
    if (!fromSdk) continue;
    if (spec.type === "ImportNamespaceSpecifier") table.sdk.namespaces.add(local);
    if (spec.type !== "ImportSpecifier") continue;
    const imported = nameOf(spec.imported);
    if (imported === "internal") table.sdk.internal.add(local);
    if (imported === "shared") table.sdk.shared.add(local);
  }
}

/** The parts of each kind of pattern that hold the names it declares. */
const PATTERN_PARTS: Record<string, (pattern: Node) => unknown[]> = {
  ObjectPattern: (pattern) => pattern.properties as unknown[],
  Property: (pattern) => [pattern.value],
  ArrayPattern: (pattern) => pattern.elements as unknown[],
  AssignmentPattern: (pattern) => [pattern.left],
  RestElement: (pattern) => [pattern.argument],
};

/** The names a pattern declares. Its property keys and default values are not among them: `{ hit: h, limit = helper }`
 *  declares `h` and `limit`, and `hit` and `helper` stay whatever they were. */
export function patternNames(pattern: unknown): string[] {
  const node = asNode(pattern);
  if (!node) return [];
  if (node.type === "Identifier") return [node.name as string];
  return PATTERN_PARTS[node.type]?.(node).flatMap(patternNames) ?? [];
}

/** `var hit = ...; var hit;`: a repeat without a value says nothing about what `hit` is, so the first one stays. */
function bindVariable(table: ModuleTable, name: string, binding: Extract<Binding, { kind: "var" }>): void {
  if (binding.init || !table.bindings.has(name)) table.bindings.set(name, binding);
}

function readDeclaration(statement: Node, declaration: Node, table: ModuleTable): string[] {
  if (declaration.type === "VariableDeclaration") {
    const names: string[] = [];
    for (const declarator of declaration.declarations as Node[]) {
      const init = asNode(declarator.init);
      for (const name of patternNames(declarator.id)) {
        bindVariable(table, name, { kind: "var", statement, declaration, declarator, init });
        names.push(name);
      }
    }
    return names;
  }
  const name = nameOf(declaration.id);
  if (!name) return [];
  table.bindings.set(name, { kind: declaration.type === "ClassDeclaration" ? "class" : "function", statement });
  return [name];
}

function readExportClause(statement: Node, table: ModuleTable): void {
  const from = statement.source ? ((statement.source as Node).value as string) : null;
  for (const specifier of statement.specifiers as Node[]) {
    const name = nameOf(specifier.exported);
    if (!name) continue;
    table.exports.push({ name, local: from ? null : nameOf(specifier.local), from, statement, specifier });
  }
}

function readStatement(statement: Node, table: ModuleTable): void {
  if (statement.type === "ImportDeclaration") return readImport(statement, table);
  if (statement.type === "ExportDefaultDeclaration") {
    table.exports.push({ name: "default", local: null, from: null, statement, specifier: null });
    return;
  }
  if (statement.type === "ExportAllDeclaration") {
    const exported = nameOf(statement.exported);
    const source = (statement.source as Node).value as string;
    if (exported) table.exports.push({ name: exported, local: null, from: source, statement, specifier: null });
    else table.stars.push(source);
    return;
  }
  if (statement.type === "ExportNamedDeclaration") {
    const declaration = asNode(statement.declaration);
    if (!declaration) return readExportClause(statement, table);
    for (const name of readDeclaration(statement, declaration, table)) {
      table.exports.push({ name, local: name, from: null, statement, specifier: null });
    }
    return;
  }
  readDeclaration(statement, statement, table);
}

export function readModule(program: acorn.Program): ModuleTable {
  const table: ModuleTable = { exports: [], stars: [], bindings: new Map(), sdk: { internal: new Set(), shared: new Set(), namespaces: new Set() }, importedMembers: new Map() };
  for (const statement of bodyOf(program)) readStatement(statement, table);
  return table;
}

/** The expression a `const` export is initialised with, or null for a function, a class or anything not a plain const. */
export function initOf(table: ModuleTable, exportName: string): Node | null {
  const entry = table.exports.find((candidate) => candidate.name === exportName);
  const binding = entry?.local ? table.bindings.get(entry.local) : undefined;
  return binding?.kind === "var" ? binding.init : null;
}
