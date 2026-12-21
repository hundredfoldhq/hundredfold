import { wireHeader } from "../shared/wire-names.js";
import { walk, type Node } from "./ast.js";
import type { ExportEntry, ModuleTable } from "./module-table.js";
import { isMarkerCall, readServer, refuse, requireDeclaredHere } from "./server-members.js";
import type { Stripped } from "./strip.js";

/**
 * The two halves of an app, cut from one stripped entry by node offsets (research R1). The browser half has the
 * function bodies of everything that runs in the gateway removed before esbuild sees the file; the gateway half has the
 * page removed. Cutting the source, not wrapping it, is the point: a page that calls `server.x()` calls the stub because
 * the real object is no longer there to call.
 */

/** Exports the browser half loses entirely. The page reading one is a load error (the build's output check). */
export const REMOVED_FROM_BROWSER = ["settings", "skill", "search", "webhooks", "background"] as const;
/** Exports the gateway half loses: the page. */
const REMOVED_FROM_GATEWAY = ["default", "Panel", "commands"];

export const BROWSER_RUNTIME = "hundredfold-app-browser-runtime";
export const REMOVED_PREFIX = "removed:";

interface Edit {
  start: number;
  end: number;
  text: string;
}

function applyEdits(code: string, edits: Edit[]): string {
  let out = code;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
  return out;
}

/** Take `entries` out of the export lists. A clause that loses only some specifiers is rewritten from the ones it keeps,
 *  once, so several removals from one clause cannot overlap. An inline `export const x` is the whole statement, or with
 *  `keepDeclaration` only its `export` keyword. */
function removeExports(code: string, entries: ExportEntry[], keepDeclaration: boolean): Edit[] {
  const edits: Edit[] = [];
  const clauses = new Map<Node, Set<Node>>();
  for (const entry of entries) {
    const declaration = entry.statement.declaration as Node | null | undefined;
    if (entry.specifier) clauses.set(entry.statement, (clauses.get(entry.statement) ?? new Set()).add(entry.specifier));
    else if (keepDeclaration && declaration && entry.statement.type === "ExportNamedDeclaration") edits.push({ start: entry.statement.start, end: declaration.start, text: "" });
    else edits.push({ start: entry.statement.start, end: entry.statement.end, text: "" });
  }
  for (const [statement, removed] of clauses) {
    const kept = (statement.specifiers as Node[]).filter((specifier) => !removed.has(specifier));
    const text = kept.length === 0 ? "" : `export { ${kept.map((specifier) => code.slice(specifier.start, specifier.end)).join(", ")} };`;
    edits.push({ start: statement.start, end: statement.end, text });
  }
  return edits;
}

/** A declarator's range inside a multi-declarator `const a = 1, b = 2`, taking one comma. */
function declaratorRange(declaration: Node, declarator: Node): { start: number; end: number } {
  const all = declaration.declarations as Node[];
  const at = all.indexOf(declarator);
  return at < all.length - 1 ? { start: declarator.start, end: all[at + 1]!.start } : { start: all[at - 1]!.end, end: declarator.end };
}

/** The declaration behind a removed export. `export function f` and `export const f` are covered by `removeExport`; a
 *  clause-exported name leaves its declaration behind, and it goes too, so no body of it reaches esbuild. */
function removeDeclaration(table: ModuleTable, name: string): Edit[] {
  const binding = table.bindings.get(name);
  if (!binding || binding.kind === "import" || binding.kind === "class") return [];
  const entry = table.exports.find((candidate) => candidate.name === name);
  if (entry && !entry.specifier && entry.statement.declaration) return [];
  if (binding.kind === "function") return [{ start: binding.statement.start, end: binding.statement.end, text: "" }];
  const siblings = binding.declaration.declarations as Node[];
  if (siblings.length === 1) return [{ start: binding.statement.start, end: binding.statement.end, text: "" }];
  return [{ ...declaratorRange(binding.declaration, binding.declarator), text: "" }];
}

function browserRuntimeImport(): string {
  return `import { serverStubs as __hundredfoldServerStubs } from ${JSON.stringify(BROWSER_RUNTIME)};\n`;
}

function stubObject(names: string[]): string {
  return `__hundredfoldServerStubs(${JSON.stringify(names)})`;
}

/** The browser half's text. `removed:<name>` stands in for each removed export, so a page that still reads one keeps an
 *  import that survives bundling and fails the load, while a page that never reads it, or shadows it, loses the import. */
export function spliceBrowser(stripped: Stripped, table: ModuleTable): string {
  const edits: Edit[] = [];
  const imports: string[] = [];
  const removed: ExportEntry[] = [];
  for (const name of REMOVED_FROM_BROWSER) {
    const entry = table.exports.find((candidate) => candidate.name === name);
    if (!entry) continue;
    requireDeclaredHere(stripped, table, name);
    removed.push(entry);
    edits.push(...removeDeclaration(table, name));
    imports.push(`import { ${name} } from ${JSON.stringify(REMOVED_PREFIX + name)};\n`);
  }
  const stubs = serverStubEdits(stripped, table);
  edits.push(...removeExports(stripped.code, removed, false), ...stubs, ...pureMarkerEdits(stripped, table, stubs));
  refuseReexportedPage(stripped, table);
  return browserRuntimeImport() + imports.join("") + applyEdits(stripped.code, edits);
}

/** esbuild keeps an unreferenced `const done = internal(async ...)` with its body, because a call may have effects and
 *  `internal` is an import it cannot see into. Annotating the marker call as pure lets it drop when nothing reads it. */
function pureMarkerEdits(stripped: Stripped, table: ModuleTable, replaced: Edit[]): Edit[] {
  const edits: Edit[] = [];
  walk(stripped.program, (node) => {
    if (!isMarkerCall(table, node)) return;
    if (replaced.some((edit) => node.start >= edit.start && node.end <= edit.end)) return;
    edits.push({ start: node.start, end: node.start, text: "/* @__PURE__ */ " });
  });
  return edits;
}

/** esbuild writes `export { default } from "./view"` as an import and a clause, so a re-export shows up here as a default
 *  export whose local name is an import. */
function refuseReexportedPage(stripped: Stripped, table: ModuleTable): void {
  const entry = table.exports.find((candidate) => candidate.name === "default");
  const binding = entry?.local ? table.bindings.get(entry.local) : undefined;
  if (entry && (entry.from || binding?.kind === "import")) refuse(stripped, entry.statement, "the page is re-exported from another file. Declare it in the entry file.");
}

function serverStubEdits(stripped: Stripped, table: ModuleTable): Edit[] {
  const members = readServer(stripped, table);
  if (!members) return [];
  const binding = table.bindings.get("server");
  const init = binding?.kind === "var" ? binding.init : null;
  if (!init) return [];
  return [{ start: init.start, end: init.end, text: stubObject(members.filter((member) => !member.internal).map((member) => member.name)) }];
}

/** The gateway half's text: the entry without its page. */
export function spliceGateway(stripped: Stripped, table: ModuleTable): string {
  readServer(stripped, table);
  const page = table.exports.filter((entry) => REMOVED_FROM_GATEWAY.includes(entry.name) && !entry.from);
  return applyEdits(stripped.code, removeExports(stripped.code, page, true));
}

/** The header the page's stubs send, so a call says it came from the page. */
export function browserRuntimeSource(appId: string): string {
  const callerHeader = wireHeader("caller-kind");
  return `
export class AppCallError extends Error {
  constructor(app, fn, message, code) { super(message); this.name = "AppCallError"; this.app = app; this.fn = fn; this.code = code; }
}
export function serverStubs(names) {
  const out = {};
  for (const fn of names) {
    out[fn] = async (input) => {
      const res = await fetch("/api/apps/" + ${JSON.stringify(encodeURIComponent(appId))} + "/call/" + encodeURIComponent(fn), {
        method: "POST",
        headers: { "Content-Type": "application/json", ${JSON.stringify(callerHeader)}: "page" },
        body: JSON.stringify(input === undefined ? {} : input),
      });
      let body = null;
      try { body = await res.json(); } catch {}
      if (!res.ok) {
        const e = body && body.error;
        throw new AppCallError(${JSON.stringify(appId)}, fn, (e && e.message) || "call failed (" + res.status + ")", (e && e.code) || "failed");
      }
      return body.result;
    };
  }
  return out;
}
`;
}
