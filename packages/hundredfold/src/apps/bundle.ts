import { builtinModules } from "node:module";
import path from "node:path";
import { build as esbuild, type Metafile, type Plugin } from "esbuild";
import { isContainedIn } from "./contain.js";
import { BROWSER_RUNTIME, browserRuntimeSource, REMOVED_PREFIX } from "./splice.js";
import { isStamped, noteRead, type Reads } from "./stamp.js";

/** The two esbuild runs of an app, and what each does with an import. */

export interface BuildTarget {
  id: string;
  /** Absolute app folder. */
  dir: string;
  /** Absolute entry file. */
  entry: string;
}

export interface Bundle {
  code: string;
  metafile: Metafile;
}

/** The only imports a browser half may keep: the page loader supplies these. */
export const BROWSER_IMPORTS = new Set(["@hundredfold/app", "react", "react/jsx-runtime"]);
export const BUILTINS = new Set([...builtinModules, ...builtinModules.map((name) => `node:${name}`)]);
/** `*.server.*` whatever the extension, and a folder called `*.server`. For a path relative to the app folder: the
 *  folders above it are not the app's, and may be called anything. */
export const SERVER_FILE = /\.server(\.|[\\/]|$)/;
const RUNTIME_NAMESPACE = "hundredfold-runtime";
const SKIP_CHECK = { skipImportCheck: true };

export function isServerFile(dir: string, absolute: string): boolean {
  return SERVER_FILE.test(path.relative(dir, absolute));
}

export function isBare(specifier: string): boolean {
  return !specifier.startsWith(".") && !path.isAbsolute(specifier);
}

/** External and free of side effects, so an import only removed code used drops out and nothing is refused at resolve
 *  time. What is left is judged on the output. */
function external(importPath: string) {
  return { path: importPath, external: true, sideEffects: false };
}

/** What the browser build does with a specifier that needs no file lookup, or null when it has to be resolved. */
function resolveBySpecifier(specifier: string) {
  if (specifier === BROWSER_RUNTIME) return { path: specifier, namespace: RUNTIME_NAMESPACE };
  if (specifier.startsWith(REMOVED_PREFIX)) return external(specifier);
  if (BROWSER_IMPORTS.has(specifier)) return { path: specifier, external: true };
  if (BUILTINS.has(specifier) || isBare(specifier)) return external(specifier);
  return null;
}

function browserPlugin(dir: string, appId: string): Plugin {
  return {
    name: "hundredfold-app-browser",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData?.skipImportCheck) return null;
        const decided = resolveBySpecifier(args.path);
        if (decided) return decided;
        const resolved = await build.resolve(args.path, { importer: args.importer, resolveDir: args.resolveDir, kind: args.kind, pluginData: SKIP_CHECK });
        if (resolved.errors.length > 0) return { errors: resolved.errors };
        // A relative path may still leave the app folder.
        if (isServerFile(dir, resolved.path) || !isContainedIn(dir, resolved.path)) return external(path.relative(dir, resolved.path) || resolved.path);
        return resolved;
      });
      build.onLoad({ filter: /.*/, namespace: RUNTIME_NAMESPACE }, () => ({ contents: browserRuntimeSource(appId), loader: "js" }));
    },
  };
}

/** The gateway half keeps the SDK and React as imports: the page's side is dropped, and the worker supplies the SDK. */
function gatewayPlugin(): Plugin {
  return {
    name: "hundredfold-app-gateway",
    setup(build) {
      build.onResolve({ filter: /^(@hundredfold\/app|react|react\/jsx-runtime)$/ }, (args) => external(args.path));
    },
  };
}

/** The entry is its spliced text wherever it is loaded from: as the entry point, and by a file that imports it back
 *  (`import { server } from "../app"`, however that is spelled). The text on disk still holds both halves. */
function entryPlugin(entry: string, contents: string): Plugin {
  return {
    name: "hundredfold-app-entry",
    setup(build) {
      // Not left to esbuild: a `browser` map in the app's package.json could name another file.
      build.onResolve({ filter: /.*/ }, (args) => (args.kind === "entry-point" ? { path: entry } : null));
      build.onLoad({ filter: /.*/, namespace: "file" }, (args) => (args.path === entry ? { contents, loader: "js", resolveDir: path.dirname(entry) } : null));
    },
  };
}

/** Notes every path the build reads or looks in that the folder stamp does not cover, as it happens: a build that fails
 *  has no metafile, and must still be tried again once a file outside the folder is fixed or appears. */
function readsPlugin(dir: string, reads: Reads): Plugin {
  const note = async (absolute: string) => {
    if (!isStamped(dir, absolute)) await noteRead(reads, absolute);
  };
  return {
    name: "hundredfold-app-reads",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.kind === "entry-point" || isBare(args.path)) return null;
        const wanted = path.resolve(args.resolveDir, args.path);
        // The folder too: a file added beside the one that was found can take its place.
        await Promise.all([note(wanted), note(path.dirname(wanted))]);
        return null;
      });
      // Awaited, so the stamp is taken before esbuild reads the file.
      build.onLoad({ filter: /.*/, namespace: "file" }, async (args) => {
        await note(args.path);
        return null;
      });
    },
  };
}

const COMMON = {
  bundle: true,
  write: false,
  metafile: true,
  format: "esm",
  logLevel: "silent",
  jsx: "automatic",
  jsxDev: false,
  loader: { ".js": "jsx", ".mjs": "jsx" },
} as const;

const GATEWAY = { ...COMMON, platform: "node", target: "node22" } as const;

export async function bundleBrowser(target: BuildTarget, contents: string, reads: Reads): Promise<Bundle> {
  const result = await esbuild({
    ...COMMON,
    entryPoints: [target.entry],
    absWorkingDir: target.dir,
    platform: "browser",
    target: "es2022",
    outfile: path.join(target.dir, "__browser.js"),
    plugins: [readsPlugin(target.dir, reads), entryPlugin(target.entry, contents), browserPlugin(target.dir, target.id)],
  });
  return { code: result.outputFiles[0]!.text, metafile: result.metafile };
}

/** A CommonJS package calls `require("path")`, which an ES module does not have. Given from the entry's own path, so it works
 *  however the worker loads the text. */
function requireBanner(entry: string): string {
  return `import { createRequire as __hundredfoldCreateRequire } from "node:module";\nconst require = __hundredfoldCreateRequire(${JSON.stringify(entry)});`;
}

export async function bundleGateway(target: BuildTarget, contents: string, reads: Reads): Promise<Bundle> {
  const result = await esbuild({
    ...GATEWAY,
    entryPoints: [target.entry],
    absWorkingDir: target.dir,
    outfile: path.join(target.dir, "__gateway.js"),
    banner: { js: requireBanner(target.entry) },
    plugins: [readsPlugin(target.dir, reads), entryPlugin(target.entry, contents), gatewayPlugin()],
  });
  return { code: result.outputFiles[0]!.text, metafile: result.metafile };
}

/** The file each of the entry's specifiers names in the gateway half, asked of esbuild itself: its order of extensions,
 *  `index` files and package maps is its own, and a second implementation here would read a different file than the one
 *  that ships. A specifier it cannot resolve is absent. */
export async function resolveAsBundled(target: BuildTarget, specifiers: string[], reads: Reads): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (specifiers.length === 0) return found;
  const lookup: Plugin = {
    name: "hundredfold-app-lookup",
    setup(build) {
      build.onStart(async () => {
        for (const specifier of new Set(specifiers)) {
          const resolved = await build.resolve(specifier, { importer: target.entry, resolveDir: path.dirname(target.entry), kind: "import-statement" });
          if (resolved.errors.length > 0 || resolved.external) continue;
          found.set(specifier, resolved.path);
          if (!isStamped(target.dir, resolved.path)) await noteRead(reads, resolved.path);
        }
      });
    },
  };
  await esbuild({ ...GATEWAY, stdin: { contents: "", resolveDir: target.dir }, absWorkingDir: target.dir, plugins: [readsPlugin(target.dir, reads), lookup] });
  return found;
}
