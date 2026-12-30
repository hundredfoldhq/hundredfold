/**
 * Fails the web build when something that may not ship has got into it: code from AFFiNE's commercially licensed
 * directories, the MPL-licensed `@toeverything/theme` (replaced by a module of ours), or AFFiNE's name or logo.
 *
 * It also refuses the addresses of AFFiNE's servers and of font hosts, which the editor must never call.
 *
 * It is a Vite plugin, because only the bundler knows which files a chunk was made from. The built files are then
 * read as well, for the name and the logo, which can arrive inside a package that is otherwise allowed.
 */
import fs from "node:fs";
import path from "node:path";

/**
 * Where a module came from, matched against its path with forward slashes.
 * @type {Array<[RegExp, string]>}
 */
const FORBIDDEN_SOURCES = [
  [/\/packages\/(backend\/server|backend\/native|common\/native)\//, "AFFiNE's commercially licensed source"],
  // Everything under AFFiNE's own npm scope is its app, server or native code, never the editor.
  [/\/node_modules\/(\.pnpm\/)?@affine[/+]/, "an AFFiNE application package"],
  [/\/node_modules\/(\.pnpm\/)?@toeverything[/+]theme[/@]/, "@toeverything/theme (MPL-2.0)"],
  // The hand-drawn style is left out: rough.js takes parts of its core from a library under the LGPL.
  [/\/node_modules\/(\.pnpm\/)?(roughjs|hachure-fill|points-on-curve|points-on-path|path-data-parser)[/@]/, "rough.js or a helper of its"],
  // The editor's own copy of the same. `rough/canvas` is where ours is swapped in, and the swap checks that.
  [/\/@blocksuite\/affine-block-surface\/(src|dist)\/utils\/(rough\/(?!canvas\.)|points-on-curve\/|points-on-path\/|path-data-parser\/)/, "the editor's copy of rough.js or a helper of its"],
  // What a note does not have. `swap-functions.mjs` puts a stand-in in place of each entry file, so nothing else of
  // these should be reached; a new import that goes deeper would bring the part back.
  [
    /\/@blocksuite\/(affine-block-database|affine-block-embed|affine-block-embed-doc|affine-block-bookmark|affine-block-edgeless-text)\/(src|dist)\/(?!index\.ts$)/,
    "a part a note does not have",
  ],
  [/\/@blocksuite\/data-view\/(src|dist)\/(?!effects\.ts$|view-presets\/index\.ts$)/, "a part a note does not have"],
  [/\/@blocksuite\/affine-gfx-text\/(src|dist)\/(commands\/|edgeless-text-editor|element-view|tool\.|dblclick-)/, "loose canvas text, which a note does not have"],
  [/\/@blocksuite\/affine-components\/(src|dist)\/linked-doc-title\/doc-title\./, "a part a note does not have"],
];

const LOGO_FILE = /affine[^/]*logo|logo[^/]*affine/i;

/** The opening of each path in the AFFiNE logo icons that `@blocksuite/icons` carries (`Logo1Icon` to `Logo4Icon`). */
const LOGO_PATHS = [
  "m21.602 18.535-1.456-2.523-.497-.86-.846",
  "M3.462 20.18c-.427 0-.824-.22-1.036-.573",
  "M5 0a5 5 0 0 0-5 5v14a5 5 0 0 0 5 5h14a5",
  "M12.003 4.5c.162 0 .31.07.41.19l.04.053c",
  "m20.371 17.543-1.27-2.199-.433-.75-.737-",
  "m12.82 15.076-.304.306.419.508-1.665.962",
];

/** The brand as AFFiNE writes it. Lower-case `affine` names elements and CSS variables all through the editor. */
const BRAND_NAME = /AFFiNE/;

/**
 * AFFiNE's servers and the font hosts the editor's defaults point at. Matched as addresses, so that the bare domain in
 * a list of sites to refuse stays harmless.
 */
const OUTSIDE_ADDRESS = /(https?:)?\/\/([a-z0-9-]+\.)*(affine\.pro|toeverything\.workers\.dev|fonts\.cdnfonts\.com|fonts\.gstatic\.com|fonts\.googleapis\.com)\b/i;

const TEXT_FILE = /\.(c|m)?js$|\.(css|html|json|svg|txt|webmanifest|map)$/i;

export function moduleViolations(ids) {
  const found = [];
  for (const id of ids) {
    const file = id.replace(/\\/g, "/");
    for (const [pattern, what] of FORBIDDEN_SOURCES) {
      if (pattern.test(file)) found.push(`${what}: ${file}`);
    }
  }
  return [...new Set(found)];
}

export function fileViolations(name, content) {
  const found = [];
  if (LOGO_FILE.test(name)) found.push(`an AFFiNE logo file: ${name}`);
  if (content === undefined) return found;
  if (BRAND_NAME.test(content)) found.push(`AFFiNE's name: ${name}`);
  const address = OUTSIDE_ADDRESS.exec(content);
  if (address) found.push(`an address of AFFiNE's or a font host (${address[0]}): ${name}`);
  if (LOGO_PATHS.some((drawing) => content.includes(drawing))) found.push(`AFFiNE's logo drawing: ${name}`);
  return found;
}

export function outputViolations(outDir) {
  const found = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const name = path.relative(outDir, full).split(path.sep).join("/");
        found.push(...fileViolations(name, TEXT_FILE.test(name) ? fs.readFileSync(full, "utf8") : undefined));
      }
    }
  };
  walk(outDir);
  return found;
}

function report(found) {
  return `The web build holds something that may not ship:\n${found.map((line) => `  - ${line}`).join("\n")}`;
}

export function shippedCodeCheck() {
  let outDir;
  // A build that failed leaves the last one's files, which are not to be read in its place.
  let written = false;
  return {
    name: "hundredfold:shipped-code-check",
    apply: /** @type {const} */ ("build"),
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    buildStart() {
      written = false;
    },
    writeBundle() {
      written = true;
    },
    buildEnd(error) {
      if (error) return;
      // Watched files include what a stylesheet imports, which is in no chunk's module list.
      const found = moduleViolations([...this.getModuleIds(), ...this.getWatchFiles()]);
      if (found.length > 0) this.error(report(found));
    },
    closeBundle: {
      order: /** @type {const} */ ("post"),
      sequential: true,
      handler() {
        if (!written || !outDir || !fs.existsSync(outDir)) return;
        const found = outputViolations(outDir);
        if (found.length > 0) throw new Error(report(found));
      },
    },
  };
}

/**
 * `@blocksuite/icons` draws AFFiNE's logo as `Logo1Icon` to `Logo4Icon`. One of the editor's packages looks icons up by
 * name, which brings the whole set into the build, so those are emptied as the file is loaded. The check above fails
 * the build if a drawing gets through all the same.
 */
export function blankAffineLogos() {
  return {
    name: "hundredfold:blank-affine-logos",
    enforce: /** @type {const} */ ("pre"),
    transform(code, id) {
      if (!/[\\/]@blocksuite[\\/]icons[\\/]dist[\\/]lit\.mjs$/.test(id.split("?")[0])) return undefined;
      return { code: blankLogos(code), map: null };
    },
  };
}

export function blankLogos(code) {
  return code.replace(/^(const Logo[1-4](?:Duotone)? = [^\n]*\n)[\s\S]*?<\/svg>/gm, "$1  <svg></svg>");
}
