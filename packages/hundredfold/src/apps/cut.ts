import { asNode, type Node } from "./ast.js";
import { AppLoadError } from "./load-error.js";
import type { ExportEntry, ModuleTable } from "./module-table.js";
import { refuse } from "./server-members.js";
import { locate, type Stripped } from "./strip.js";

/** One replacement of `[start, end)` of the stripped source. The splice builds every cut as an edit and applies them once,
 *  so two cuts cannot read each other's shifted offsets. */
export interface Edit {
  start: number;
  end: number;
  text: string;
}

/** Refuses edits that overlap. Applying both would write one over text the other had already moved, and what survives
 *  then is luck: the app must not load on it. */
export function applyEdits(stripped: Stripped, edits: Edit[]): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const edit of ordered) {
    if (edit.start < at) throw new AppLoadError("cannot be split into a page and a gateway half: two exports to cut share the same text. Declare each in its own statement.", locate(stripped, edit.start));
    out += stripped.code.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + stripped.code.slice(at);
}

/** `export const a = 1` and `export function f() {}`: the declaration is part of the export statement. */
function isInline(entry: ExportEntry): boolean {
  return entry.specifier === null && entry.statement.type === "ExportNamedDeclaration" && Boolean(entry.statement.declaration);
}

/** Take `entries` out of the export clauses and whole export statements they are written in. A clause that loses only
 *  some specifiers is rewritten from the ones it keeps, once, so several removals from one clause cannot overlap. An
 *  inline declaration is left to the caller, since its fate depends on whether the declaration goes too. */
export function cutExportStatements(code: string, entries: ExportEntry[]): Edit[] {
  const edits: Edit[] = [];
  const clauses = new Map<Node, Set<Node>>();
  const whole = new Set<Node>();
  for (const entry of entries) {
    if (entry.specifier) clauses.set(entry.statement, (clauses.get(entry.statement) ?? new Set()).add(entry.specifier));
    else if (!isInline(entry)) whole.add(entry.statement);
  }
  for (const statement of whole) edits.push({ start: statement.start, end: statement.end, text: "" });
  for (const [statement, removed] of clauses) {
    const kept = (statement.specifiers as Node[]).filter((specifier) => !removed.has(specifier));
    const text = kept.length === 0 ? "" : `export { ${kept.map((specifier) => code.slice(specifier.start, specifier.end)).join(", ")} };`;
    edits.push({ start: statement.start, end: statement.end, text });
  }
  return edits;
}

/** Keep the declarations behind inline exports and drop only the `export`. Names the same statement exports that are not
 *  in `entries` are exported again from a clause after it, so one statement is edited once however many names it has. */
export function unexportDeclarations(table: ModuleTable, entries: ExportEntry[]): Edit[] {
  const gone = new Set(entries);
  const edits: Edit[] = [];
  for (const statement of new Set(entries.filter(isInline).map((entry) => entry.statement))) {
    const stays = table.exports.filter((entry) => entry.statement === statement && !gone.has(entry));
    edits.push({ start: statement.start, end: (statement.declaration as Node).start, text: "" });
    if (stays.length > 0) edits.push({ start: statement.end, end: statement.end, text: `\nexport { ${stays.map((entry) => entry.local).join(", ")} };` });
  }
  return edits;
}

interface Group {
  statement: Node;
  declaration: Node;
  gone: Set<Node>;
}

function refusePattern(stripped: Stripped, declarator: Node, name: string): never {
  return refuse(stripped, declarator, `\`${name}\` is declared inside a destructuring pattern. Declare it on its own, \`const ${name} = ...\`, so the browser build can cut it without its neighbours.`);
}

/** Remove some declarators of a declaration. A kept one is left where it stands, not written again: `server` may be among
 *  them, and has an edit of its own inside. */
function declarationEdits(group: Group): Edit[] {
  const all = group.declaration.declarations as Node[];
  const lastKept = all.reduce((last, declarator, index) => (group.gone.has(declarator) ? last : index), -1);
  if (lastKept === -1) return [{ start: group.statement.start, end: group.statement.end, text: "" }];
  const edits: Edit[] = [];
  all.forEach((declarator, index) => {
    // Up to the next declarator, which takes the comma along.
    if (index < lastKept && group.gone.has(declarator)) edits.push({ start: declarator.start, end: all[index + 1]!.start, text: "" });
  });
  if (lastKept < all.length - 1) edits.push({ start: all[lastKept]!.end, end: all[all.length - 1]!.end, text: "" });
  return edits;
}

/** Cut the declaration of each name from the code, wherever it is written: `export const a`, `const a; export { a }`,
 *  one declarator of several. The names' export clauses are cut by `cutExportStatements`. Imports are not declarations
 *  of the file and stay; a class is refused by the caller. */
export function cutDeclarations(stripped: Stripped, table: ModuleTable, names: Iterable<string>): Edit[] {
  const edits: Edit[] = [];
  const groups = new Map<Node, Group>();
  for (const name of names) {
    const binding = table.bindings.get(name);
    if (binding?.kind === "function") edits.push({ start: binding.statement.start, end: binding.statement.end, text: "" });
    if (binding?.kind !== "var") continue;
    if (asNode(binding.declarator.id)?.type !== "Identifier") refusePattern(stripped, binding.declarator, name);
    const group = groups.get(binding.declaration) ?? { statement: binding.statement, declaration: binding.declaration, gone: new Set<Node>() };
    group.gone.add(binding.declarator);
    groups.set(binding.declaration, group);
  }
  for (const group of groups.values()) edits.push(...declarationEdits(group));
  return edits;
}
