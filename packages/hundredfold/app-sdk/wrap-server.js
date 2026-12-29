/**
 * The one rewrite `hundredfold app check` makes before it type-checks an app.
 *
 * In the page, each member of `export const server` is a stub that takes the input alone and returns a promise, but the
 * author's object holds functions of `(input, ctx)`, so strict TypeScript would refuse every call from the page. This
 * renames the declaration in a COPY of the entry file and declares `server` again with the type its callers really see.
 * Never write the result over the app's own file.
 *
 * Every line and column of the original stays where it was: the new name is as long as `server`, `export` is blanked,
 * and what is added goes after the last line or into a file of its own.
 */
import { transformSync } from "esbuild";

const DECLARATION = /\bexport\s+const\s+server\b/g;
/** As long as `server`, so that nothing after it moves. */
const LOCAL = "__srv$";
const PROBE = "__probedServer";
const DECLARATIONS_FILE = "__app-server.d.ts";

const SERVER_TYPE = "import('@hundredfold/app').__BrowserCalls<typeof __srv$>";

/** A `.js` entry cannot hold a type annotation, so it says the same in JSDoc. */
const REDECLARED = {
  ts: `export declare const server: ${SERVER_TYPE}`,
  js: `/** @type {${SERVER_TYPE}} */\nexport var server = /** @type {any} */ (__srv$)`,
};

/** How each kind of entry is parsed, and the specifier that finds it again. */
const KINDS = {
  ts: { loader: "ts", language: "ts", specifier: "./app.js" },
  tsx: { loader: "tsx", language: "ts", specifier: "./app.js" },
  js: { loader: "jsx", language: "js", specifier: "./app.js" },
  jsx: { loader: "jsx", language: "js", specifier: "./app.jsx" },
};

/** Whether the match is a real export, not text inside a comment, a string or markup. */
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
 * @param {string} [entry] the entry file's name: `app.tsx`, `app.ts`, `app.jsx` or `app.js`
 * @returns {import("./wrap-server.js").WrappedEntry | null} null when the file declares no `server`
 */
export function wrapServerForCheck(source, entry = "app.tsx") {
  const kind = KINDS[entry.slice(entry.lastIndexOf(".") + 1)];
  if (!kind) throw new Error(`not an app entry file: ${entry}`);
  const match = [...source.matchAll(DECLARATION)].find((candidate) => isDeclaration(source, candidate, kind.loader));
  if (!match) return null;

  const renamed = match[0].replace(/^export/, "      ").replace(/server$/, () => LOCAL);
  const body = source.slice(0, match.index) + renamed + source.slice(match.index + match[0].length);
  return {
    entry,
    source: `${body}\n${REDECLARED[kind.language]}\nexport { ${LOCAL} }\n`,
    declarations: {
      fileName: DECLARATIONS_FILE,
      source: [
        `import type { ${LOCAL} } from '${kind.specifier}'`,
        `declare module '@hundredfold/app' { interface __AppServer { server: typeof ${LOCAL} } }`,
        "",
      ].join("\n"),
    },
    serverLine: source.slice(0, match.index).split("\n").length,
    lineCount: source.split("\n").length,
  };
}

/** Whether the diagnostic points at text the rewrite added. */
function isAdded({ file, line }, { entry, declarations, lineCount }) {
  if (file === declarations.fileName) return true;
  return (file === undefined || file === entry) && line > lineCount;
}

/**
 * A diagnostic on the copy, in the author's terms: one that lands in added text is reported on the `server` line of the
 * entry file, and the copy's own name never shows. Diagnostics in the app's other files keep their place.
 *
 * @template {{ file?: string, line: number, column: number, message: string }} D
 * @param {D} diagnostic `file` relative to the app folder
 * @param {import("./wrap-server.js").WrappedEntry} wrapped
 * @returns {D}
 */
export function unwrapDiagnostic(diagnostic, wrapped) {
  const message = diagnostic.message.replaceAll(LOCAL, "server");
  if (!isAdded(diagnostic, wrapped)) return { ...diagnostic, message };
  return { ...diagnostic, file: wrapped.entry, line: wrapped.serverLine, column: 1, message };
}
