import fs from "node:fs";
import path from "node:path";
import * as acorn from "acorn";
import { asNode, nameOf, walk, type Node } from "../ast.js";
import { namesOf, SDK_SPECIFIERS, SDK_SYMBOL } from "./sdk.js";

/**
 * The gateway half keeps `@hundredfold/app`, `react` and `react/jsx-runtime` as imports, which no folder on disk can
 * resolve. Each is pointed at a generated module beside the app's, exporting exactly the names the app asks for, so an
 * import of a page name never fails to link.
 */

/** Which names each specifier is asked for, and where its specifier is written. */
interface Imports {
  names: Map<string, Set<string>>;
  sources: Array<{ start: number; end: number; specifier: string }>;
}

function askedFor(specifier: string, spec: Node): string[] {
  if (spec.type === "ImportDefaultSpecifier") return ["default"];
  if (spec.type === "ImportNamespaceSpecifier") return namesOf(specifier);
  const name = nameOf(spec.type === "ExportSpecifier" ? spec.local : spec.imported);
  return name === null ? [] : [name];
}

/** The specifiers of the names one node takes from a source; a dynamic import or `export *` takes them all. */
function namesTaken(node: Node, specifier: string): string[] {
  const specifiers = node.specifiers as Node[] | undefined;
  return specifiers ? specifiers.flatMap((spec) => askedFor(specifier, spec)) : namesOf(specifier);
}

const IMPORTING = new Set(["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression"]);

function readImports(code: string): Imports {
  const imports: Imports = { names: new Map(), sources: [] };
  walk(acorn.parse(code, { ecmaVersion: "latest", sourceType: "module" }), (node) => {
    const source = IMPORTING.has(node.type) ? asNode(node.source) : null;
    const specifier = source?.type === "Literal" ? String(source.value) : null;
    if (!source || specifier === null || !SDK_SPECIFIERS.has(specifier)) return;
    imports.sources.push({ start: source.start, end: source.end, specifier });
    const names = imports.names.get(specifier) ?? new Set<string>();
    for (const name of namesTaken(node, specifier)) names.add(name);
    imports.names.set(specifier, names);
  });
  return imports;
}

function shimSource(specifier: string, names: Iterable<string>): string {
  const lines = [`const { read } = globalThis[Symbol.for(${JSON.stringify(SDK_SYMBOL)})];`];
  let index = 0;
  for (const name of names) {
    const local = `__v${index++}`;
    lines.push(`const ${local} = read(${JSON.stringify(specifier)}, ${JSON.stringify(name)});`);
    lines.push(`export { ${local} as ${JSON.stringify(name)} };`);
  }
  return lines.join("\n");
}

/** Written beside and renamed into place: another worker of the same build may be importing it. */
function writeModule(file: string, text: string): void {
  const partial = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(partial, text, { mode: 0o600 });
  fs.renameSync(partial, file);
}

/** Write the app's module and the ones that stand for its SDK imports; returns the file to import. */
export function writeAppModules(code: string, dir: string, name: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const imports = readImports(code);
  const files = new Map<string, string>();
  [...imports.names].forEach(([specifier, names], index) => {
    const file = `${name}.sdk${index}.mjs`;
    writeModule(path.join(dir, file), shimSource(specifier, names));
    files.set(specifier, `./${file}`);
  });
  let out = "";
  let at = 0;
  for (const source of imports.sources.sort((a, b) => a.start - b.start)) {
    out += code.slice(at, source.start) + JSON.stringify(files.get(source.specifier));
    at = source.end;
  }
  const entry = path.join(dir, `${name}.mjs`);
  writeModule(entry, out + code.slice(at));
  return entry;
}
