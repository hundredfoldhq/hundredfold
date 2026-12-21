/**
 * The one rewrite `hundredfold app check` makes before it type-checks an app's entry file.
 *
 * In the page, each member of `export const server` is a stub that takes the input alone, but the author's object holds
 * functions of `(input, ctx)`, so strict TypeScript would refuse every call from the page. This renames the declaration
 * in a COPY of the source and declares `server` again with the type the callers really see. Never write the result over
 * the app's own file.
 *
 * Every line and column of the original stays where it was: the new name fills the room `export` leaves, and what is
 * added goes after the last line.
 */
import { transformSync } from "esbuild";

const DECLARATION = /\bexport([ \t]+)const([ \t]+)server\b/g;
const LOCAL = "__appServer";
const PROBE = "__probedServer";

/** Whether the match is a real export, not text inside a comment or a string. */
function isDeclaration(source, match, loader) {
  const probed = source.slice(0, match.index) + match[0].replace(/server$/, PROBE) + source.slice(match.index + match[0].length);
  try {
    const { code } = transformSync(probed, { loader, format: "cjs", jsx: "preserve" });
    return code.includes(`${PROBE}: () => ${PROBE}`);
  } catch {
    return false;
  }
}

/**
 * @param {string} source the entry file's text
 * @param {"ts" | "tsx" | "js" | "jsx"} [loader] the entry file's kind
 * @returns {{ source: string, serverLine: number, lineCount: number } | null} null when the file declares no `server`
 */
export function wrapServerForCheck(source, loader = "tsx") {
  const match = [...source.matchAll(DECLARATION)].find((candidate) => isDeclaration(source, candidate, loader));
  if (!match) return null;

  const [text, beforeConst, beforeName] = match;
  const renamed = `const${beforeName}${LOCAL}`.padStart("export".length + beforeConst.length + `const${beforeName}server`.length);
  const added = [
    "export declare const server: import('@hundredfold/app').__BrowserCalls<typeof __appServer>",
    "declare module '@hundredfold/app' { interface __AppServer { server: typeof __appServer } }",
  ];
  return {
    source: `${source.slice(0, match.index)}${renamed}${source.slice(match.index + text.length)}\n${added.join("\n")}\n`,
    serverLine: source.slice(0, match.index).split("\n").length,
    lineCount: source.split("\n").length,
  };
}

/**
 * A diagnostic on the copy, in the author's terms: one that lands in the added lines is reported on the `server` line,
 * and the copy's own name never shows.
 *
 * @template {{ line: number, column: number, message: string }} D
 * @param {D} diagnostic
 * @param {{ serverLine: number, lineCount: number }} wrapped
 * @returns {D}
 */
export function unwrapDiagnostic(diagnostic, wrapped) {
  const added = diagnostic.line > wrapped.lineCount;
  return {
    ...diagnostic,
    line: added ? wrapped.serverLine : diagnostic.line,
    column: added ? 1 : diagnostic.column,
    message: diagnostic.message.replaceAll(LOCAL, "server"),
  };
}
