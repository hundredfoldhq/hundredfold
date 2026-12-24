import type { Node } from "./ast.js";
import { originalAt } from "./sourcemap.js";
import { positionOf, type Stripped } from "./strip.js";

/**
 * The printed input shape of a server function (research R1a): the text of its first parameter's type annotation, found
 * in the original source because the strip removed it. It is help text. Anything this cannot read prints nothing, and
 * nothing here ever fails a load.
 */

const OPEN = "([{<";
const CLOSE = ")]}>";

function originalOffset(stripped: Stripped, offset: number): number | null {
  const generated = positionOf(stripped, offset);
  const at = originalAt(stripped.map, generated.line - 1, generated.column);
  if (!at) return null;
  const lines = stripped.original.split("\n");
  let total = 0;
  for (let i = 0; i < at.line; i++) total += (lines[i]?.length ?? 0) + 1;
  return total + at.column;
}

/** Scan from `from` at bracket depth zero for the first of `stops`, skipping the arrow of a function type. */
function scanTop(text: string, from: number, stops: string): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "=" && text[i + 1] === ">") {
      i++;
      continue;
    }
    if (OPEN.includes(ch)) depth++;
    else if (CLOSE.includes(ch)) {
      if (depth === 0) return stops.includes(ch) ? i : -1;
      depth--;
    } else if (depth === 0 && stops.includes(ch)) return i;
  }
  return -1;
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

const CONTINUES = /[{;,|&([<]$/;
const OPENS_LINE = /^[}\])|&]/;

/** A type written over several lines, as one line: members separated by `;` and no comments. */
export function tidyType(text: string): string {
  const lines = stripComments(text).split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
  let out = "";
  for (const line of lines) {
    if (out === "") out = line;
    else out += CONTINUES.test(out) || OPENS_LINE.test(line) ? ` ${line}` : `; ${line}`;
  }
  return out.replace(/\s+/g, " ").replace(/;\s*}/g, " }").replace(/\{\s+/g, "{ ").trim();
}

/** The annotation after a parameter that starts at `at` in the original, or "". */
function annotationAt(original: string, at: number): string {
  const colon = scanTop(original, at, ":,)=");
  if (colon === -1 || original[colon] !== ":") return "";
  const end = scanTop(original, colon + 1, ",)=");
  return end === -1 ? "" : tidyType(original.slice(colon + 1, end));
}

function bodyOfDeclaration(original: string, name: string): string {
  const alias = new RegExp(`(?:^|\\n)[ \\t]*(?:export\\s+)?(?:declare\\s+)?type\\s+${name}\\s*(?:<[^>]*>)?\\s*=`).exec(original);
  if (alias) {
    const start = alias.index + alias[0].length;
    const end = scanTop(original, start, ";");
    return tidyType(original.slice(start, end === -1 ? undefined : end).split(/\n(?=[ \t]*(?:export|type|interface|const|function|let|var)\b)/)[0]!);
  }
  const iface = new RegExp(`(?:^|\\n)[ \\t]*(?:export\\s+)?(?:declare\\s+)?interface\\s+${name}\\b[^{]*\\{`).exec(original);
  if (!iface) return "";
  const open = iface.index + iface[0].length - 1;
  const close = scanTop(original, open + 1, "}");
  return close === -1 ? "" : tidyType(original.slice(open, close + 1));
}

/** One identifier that a same-file `type` or `interface` declares prints as its body; any other type prints as written. */
function expand(original: string, annotation: string): string {
  if (!/^[A-Za-z_$][\w$]*$/.test(annotation)) return annotation;
  return bodyOfDeclaration(original, annotation) || annotation;
}

export function inputShape(stripped: Stripped, fn: Node | null): string {
  const parameter = (fn?.params as Node[] | undefined)?.[0];
  if (!parameter) return "";
  const at = originalOffset(stripped, parameter.start);
  if (at === null) return "";
  const annotation = annotationAt(stripped.original, at);
  return annotation ? expand(stripped.original, annotation) : "";
}
