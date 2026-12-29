import { wireHeader } from "../shared/wire-names.js";
import { walk } from "./ast.js";
import { applyEdits, cutDeclarations, cutExportStatements, unexportDeclarations, type Edit } from "./cut.js";
import type { ModuleTable } from "./module-table.js";
import { functionsNamedBy, isMarkerCall, readServer, refuse, requireDeclaredHere } from "./server-members.js";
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

function browserRuntimeImport(): string {
  return `import { serverStubs as __hundredfoldServerStubs } from ${JSON.stringify(BROWSER_RUNTIME)};\n`;
}

function stubObject(names: string[]): string {
  return `__hundredfoldServerStubs(${JSON.stringify(names)})`;
}

/** The names whose declarations the browser half loses, in the order the page would meet them: the removed exports, with
 *  the functions they name, then every declaration a `server` member goes through. A page that reads one fails the load,
 *  as it does for a removed export. */
function namesToCut(stripped: Stripped, table: ModuleTable): string[] {
  const names = new Set<string>();
  for (const name of REMOVED_FROM_BROWSER) {
    if (!table.exports.some((entry) => entry.name === name)) continue;
    requireDeclaredHere(stripped, table, name);
    names.add(name);
    for (const binding of functionsNamedBy(table, name)) names.add(binding);
  }
  for (const member of readServer(stripped, table) ?? []) for (const binding of member.bindings) names.add(binding);
  return [...names];
}

/** The browser half's text. `removed:<name>` stands in for each cut name, so a page that still reads one keeps an import
 *  that survives bundling and fails the load, while a page that never reads it, or shadows it, loses the import. */
export function spliceBrowser(stripped: Stripped, table: ModuleTable): string {
  const names = namesToCut(stripped, table);
  const cut = new Set(names);
  const exported = table.exports.filter((entry) => !entry.from && entry.local !== null && cut.has(entry.local));
  const cuts = [...cutDeclarations(stripped, table, names), ...cutExportStatements(stripped.code, exported), ...serverStubEdits(stripped, table)];
  const edits = [...cuts, ...pureMarkerEdits(stripped, table, cuts)];
  refuseReexportedPage(stripped, table);
  const imports = names.map((name) => `import { ${name} } from ${JSON.stringify(REMOVED_PREFIX + name)};\n`);
  return browserRuntimeImport() + imports.join("") + applyEdits(stripped, edits);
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
  return applyEdits(stripped, [...cutExportStatements(stripped.code, page), ...unexportDeclarations(table, page)]);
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
