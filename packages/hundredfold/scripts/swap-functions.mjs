/**
 * Puts our own code in the place of code in `@blocksuite/*` that we will not ship, for want of a licence or of one we
 * can rely on. Each is swapped as the file is loaded, not with a patch, because a patch would quote what it removes.
 *
 * The build fails when a function cannot be found, and when a copy of its file was bundled without the swap, so a new
 * version of a package cannot bring an original back unnoticed. Web workers are bundled by a build of their own,
 * which needs the plugin too.
 *
 * Three swaps are for another reason, holding the notes editor's styles inside the editor: its components put theirs on
 * the page as they are defined, and are made to hand them to the code that holds them; the canvas's toolbar writes a
 * `<style>` of its own, which is held on the way in; and the one element the editor puts on the page with nothing to
 * know it by is given a class.
 *
 * The last ones mend faults of the packages' own, which nothing outside them reaches.
 */
import fs from "node:fs";

/**
 * A part a note does not have, which the editor's other parts import all the same. The whole entry file is replaced,
 * so nothing behind it is bundled. `shows` is a line of the file as published. `keeps` are the lines of it that
 * stay, and `names` what our module `left-out/<module>` gives in place of the rest.
 */
const leftOut = ({ package: name, file = "index", shows, module, names, keeps = [] }) => ({
  package: name,
  file,
  name: `left-out ${module}`,
  declaration: shows,
  whole: true,
  module: `left-out/${module}.ts`,
  ours: (from) => ({ import: "", body: [...keeps, `export { ${names.join(", ")} } from ${from};`, ""].join("\n") }),
});

/**
 * A library one of the editor's files imports for a part a note does not have. The one `import` statement, from
 * `declaration` to `closing`, gives way to the same `names` from our module.
 */
const leftOutImport = ({ package: name, file, declaration, closing = "\n", names }) => ({
  package: name,
  file,
  name: `left-out ${names.join(" and ")}`,
  declaration,
  closing,
  module: "left-out/markdown-syntax.ts",
  dropsImport: true,
  ours: (from) => ({ import: `import { ${names.join(", ")} } from ${from};`, body: "" }),
});

/** What a note does not have, and so does not ship. The build fails if a file behind one of these is bundled. */
export const LEFT_OUT = [
  leftOut({
    package: "affine-block-database",
    shows: "export * from './data-source';",
    module: "database",
    names: ["DATABASE_CONVERT_WHITE_LIST", "DatabaseSelection", "convertToDatabase"],
  }),
  leftOut({ package: "data-view", file: "effects", shows: "export function effects() {", module: "data-view", names: ["effects"] }),
  leftOut({ package: "data-view", file: "view-presets/index", shows: "export const viewPresets = {", module: "data-view", names: ["tableViewMeta"] }),
  leftOut({
    package: "affine-block-embed",
    shows: "export * from './embed-youtube-block';",
    module: "embed",
    names: [
      "EMBED_IFRAME_DEFAULT_HEIGHT_IN_SURFACE",
      "EMBED_IFRAME_DEFAULT_WIDTH_IN_SURFACE",
      "convertSelectedBlocksToLinkedDoc",
      "getTitleFromSelectedModels",
      "isExternalEmbedBlockComponent",
      "notifyDocCreated",
      "promptDocTitle",
    ],
  }),
  leftOut({
    package: "affine-block-bookmark",
    shows: "export * from './bookmark-block';",
    module: "bookmark",
    names: ["BookmarkBlockComponent", "insertLinkByQuickSearchCommand"],
  }),
  leftOut({ package: "affine-block-edgeless-text", shows: "export * from './edgeless-text-block.js';", module: "loose-text", names: ["EdgelessTextBlockComponent"] }),
  // How canvas text is measured and drawn stays, as shapes and connectors have text of their own.
  leftOut({
    package: "affine-gfx-text",
    shows: "export * from './edgeless-text-editor';",
    module: "loose-text",
    keeps: ["export * from './adapter';", "export * from './element-renderer';", "export * from './toolbar';"],
    names: ["TextTool", "insertEdgelessTextCommand", "mountTextElementEditor"],
  }),
  leftOut({
    package: "affine-components",
    file: "linked-doc-title/index",
    shows: "export * from './doc-title';",
    module: "linked-doc",
    names: ["effects"],
  }),
  leftOut({
    package: "affine-block-root",
    file: "edgeless/configs/toolbar/render-linked-doc",
    shows: "export function createLinkedDocFromNote(",
    module: "linked-doc",
    names: ["createLinkedDocFromEdgelessElements", "createLinkedDocFromNote"],
  }),
  // The picker of `[[` offers notes alone, and this is the dialog its own entries would open.
  leftOut({ package: "affine-widget-linked-doc", file: "import-doc/import-doc", shows: "export class ImportDoc", module: "linked-doc", names: ["ImportDoc"] }),
  // The one question the canvas's keys ask before they add to a mind map, which a stored or pasted note can hold.
  {
    package: "affine-gfx-mindmap",
    file: "utils/index",
    name: "isSingleMindMapNode",
    declaration: "export function isSingleMindMapNode(",
    closing: "\n}\n",
    module: "left-out/mind-map.ts",
    ours: (from) => ({
      import: `import { isSingleMindMapNode } from ${from};`,
      body: "export { isSingleMindMapNode };\n",
    }),
  },
  leftOutImport({ package: "affine-shared", file: "adapters/markdown/markdown", declaration: "import remarkMath from 'remark-math';", names: ["remarkMath"] }),
  leftOutImport({
    package: "affine-shared",
    file: "adapters/markdown/gfm",
    declaration: "import {\n  gfmFootnoteFromMarkdown,",
    closing: "from 'mdast-util-gfm-footnote';\n",
    names: ["gfmFootnoteFromMarkdown", "gfmFootnoteToMarkdown"],
  }),
  leftOutImport({
    package: "affine-shared",
    file: "adapters/markdown/gfm",
    declaration: "import { gfmFootnote } from 'micromark-extension-gfm-footnote';",
    names: ["gfmFootnote"],
  }),
];

/**
 * `declaration` is how the function's first line starts, and `closing` the line that ends it. Where helpers that only
 * it uses go with it, `declaration` starts the first of them and `last` the function itself. `ours` is what takes its
 * place, given the module of ours, as `import` for the top of the file and `body` for where the function was. Where
 * `whole` is set, `declaration` only shows the file is the one expected, and `body` takes the place of all of it.
 */
export const SWAPS = [
  {
    package: "global",
    file: "gfx/curve",
    name: "getBezierCurveBoundingBox",
    declaration: "export function getBezierCurveBoundingBox(",
    closing: "\n}\n",
    module: "bezier-bounds.ts",
    ours: (from) => ({
      import: `import { bezierBounds } from ${from};`,
      body: [
        "export function getBezierCurveBoundingBox(values: BezierCurveParameters) {",
        "  const { x, y, w, h } = bezierBounds(values);",
        "  return new Bound(x, y, w, h);",
        "}",
        "",
      ].join("\n"),
    }),
  },
  {
    package: "affine-components",
    file: "hover/middlewares/safe-area",
    name: "hasIntersection",
    declaration: "function hasIntersection(",
    closing: "\n}\n",
    module: "segments-cross.ts",
    ours: (from) => ({ import: `import { segmentsCross as hasIntersection } from ${from};`, body: "" }),
  },
  {
    package: "affine-components",
    file: "toast/html-to-element",
    name: "htmlToElement",
    declaration: "export const htmlToElement = ",
    closing: "\n};\n",
    module: "markup-to-node.ts",
    ours: (from) => ({ import: "", body: `export { markupToNode as htmlToElement } from ${from};\n` }),
  },
  {
    package: "global",
    file: "gfx/math",
    name: "lineEllipseIntersects",
    declaration: "export function lineEllipseIntersects(",
    closing: "\n}\n",
    module: "segment-ellipse.ts",
    // What the package does with the points once it has them stays as it was.
    ours: (from) => ({
      import: `import { segmentEllipsePoints } from ${from};`,
      body: [
        "export function lineEllipseIntersects(A: IVec, B: IVec, C: IVec, rx: number, ry: number, rad = 0) {",
        "  const points = segmentEllipsePoints(A, B, { centre: C, rx, ry, rotation: rad });",
        "  if (points.length === 0) return null;",
        "  return points.map(point => {",
        "    const location = new PointLocation(point);",
        "    const normal = Vec.uni(Vec.divV(Vec.sub(point, C), [rx ** 4, ry ** 4]));",
        "    location.tangent = [-normal[1], normal[0]];",
        "    return location;",
        "  });",
        "}",
        "",
      ].join("\n"),
    }),
  },
  {
    package: "global",
    file: "gfx/math",
    name: "distToSegment",
    declaration: "function sumSqr(",
    last: "function distToSegment(",
    closing: "\n}\n",
    module: "distance-to-segment.ts",
    ours: (from) => ({ import: `import { distanceToSegment as distToSegment } from ${from};`, body: "" }),
  },
  // The hand-drawn style: everything under `utils/rough/` is reached through this one class.
  {
    package: "affine-block-surface",
    file: "utils/rough/canvas",
    name: "RoughCanvas",
    declaration: "export class RoughCanvas",
    whole: true,
    module: "clean-canvas.ts",
    ours: (from) => ({ import: "", body: `export { RoughCanvas } from ${from};\n` }),
  },
  {
    package: "affine-block-surface",
    file: "utils/priority-queue",
    name: "PriorityQueue",
    declaration: "export class PriorityQueue",
    whole: true,
    module: "priority-queue.ts",
    ours: (from) => ({ import: "", body: `export { PriorityQueue } from ${from};\n` }),
  },
  ...["pointAt", "pointAtLen"].map((name) => {
    const ours = name === "pointAt" ? "pointAt" : "pointAtLength";
    return {
      package: "global",
      file: "gfx/polyline",
      name,
      declaration: `  static ${name}(`,
      closing: "\n  }\n",
      module: "polyline-point.ts",
      ours: (from) => ({
        import: `import { ${ours} as our${name} } from ${from};`,
        body: [`  static ${name}(points: IVec[], at: number): IVec | null {`, `    return our${name}(points, at);`, "  }", ""].join("\n"),
      }),
    };
  }),
  {
    package: "affine-shared",
    file: "utils/file/header-value-parser",
    name: "getFilenameFromContentDisposition",
    declaration: "export const getFilenameFromContentDisposition",
    whole: true,
    module: "content-filename.ts",
    ours: (from) => ({ import: "", body: `export { filenameFromDisposition as getFilenameFromContentDisposition } from ${from};\n` }),
  },
  {
    package: "affine-block-list",
    file: "utils/get-number-prefix",
    name: "number2roman",
    declaration: "export function number2roman(",
    closing: "\n}\n",
    module: "roman-numeral.ts",
    ours: (from) => ({ import: `import { toRoman as number2roman } from ${from};`, body: "export { number2roman };\n" }),
  },
  {
    package: "affine-block-list",
    file: "utils/get-number-prefix",
    name: "number2letter",
    declaration: "function number2letter(",
    closing: "\n}\n",
    module: "letter-label.ts",
    ours: (from) => ({ import: `import { letterLabel as number2letter } from ${from};`, body: "" }),
  },
  // Where a component's styles would go on the page. In a shadow root they are put by other code, which stays.
  {
    package: "std",
    file: "view/element/shadowless-element",
    name: "finalizeStyles",
    declaration: "    elementStyles.forEach((s: CSSResultOrNative) => {",
    closing: "\n    });\n",
    module: "held-lit-styles.ts",
    ours: (from) => ({ import: `import { addLitStyle } from ${from};`, body: "    elementStyles.forEach(addLitStyle);\n" }),
  },
  // The tip a table puts on the body while rows or columns are dragged out, which its styles must reach.
  {
    package: "affine-block-table",
    file: "add-button",
    name: "popCellCountTips",
    oneLine: true,
    declaration: "    tip.classList.add(cellCountTipsStyle);",
    closing: "\n",
    module: "float-class.ts",
    ours: (from) => ({ import: `import { FLOAT_CLASS } from ${from};`, body: "    tip.classList.add(cellCountTipsStyle, FLOAT_CLASS);\n" }),
  },
  // The `<style>` the canvas's toolbar gives the thing being dragged out of it.
  {
    package: "affine-widget-edgeless-toolbar",
    file: "draggable/overlay-factory",
    name: "createShapeDraggingOverlay",
    oneLine: true,
    declaration: "  mask.append(styleTag);",
    closing: "\n",
    module: "held-overlay-style.ts",
    ours: (from) => ({ import: `import { heldInTemplate } from ${from};`, body: "  styleTag.textContent = heldInTemplate(styleTag.textContent);\n  mask.append(styleTag);\n" }),
  },
  // The toolbar laid over a picture. WebKit gives its buttons no height in a box as tall as `fit-content`, which left
  // the toolbar 4px tall with nothing to press; `auto` is the same height elsewhere.
  {
    package: "affine-widget-toolbar",
    file: "toolbar",
    name: "innerToolbarHeight",
    oneLine: true,
    declaration: "      height: fit-content;",
    closing: "\n",
    module: "inner-toolbar.ts",
    ours: (from) => ({ import: `import { INNER_TOOLBAR_HEIGHT } from ${from};`, body: "      height: ${INNER_TOOLBAR_HEIGHT};\n" }),
  },
  // Where the editor drops the browser's selection. WebKit hands out a copy of the selected range and then will not take
  // that copy back, so it threw and the selection stayed. There is only the one range to drop.
  ...[1, 2].map((place) => ({
    package: "std",
    file: "inline/range/range-binding",
    name: "removeRange",
    oneLine: true,
    declaration: "      selection.removeRange(range);",
    closing: "\n",
    module: "drop-selection.ts",
    ours: (from) => ({ import: `import { dropSelection as drop${place} } from ${from};`, body: `      drop${place}(selection);\n` }),
  })),
  // A code block loads its language as it goes. Taken away before it has, the highlighter is gone and it says so.
  {
    package: "affine-block-code",
    file: "code-block",
    name: "loadLanguage",
    oneLine: true,
    declaration: "          .catch(console.error);",
    closing: "\n",
    module: "error-while-shown.ts",
    ours: (from) => ({ import: `import { errorWhileShown } from ${from};`, body: "          .catch(errorWhileShown(this));\n" }),
  },
  ...LEFT_OUT,
];

const pathOf = (swap, built, extension) =>
  new RegExp(`[\\\\/]@blocksuite[\\\\/]${swap.package}[\\\\/]${built}[\\\\/]${swap.file.replaceAll("/", "[\\\\/]")}\\.${extension}$`);

const sourceOf = (swap) => pathOf(swap, "src", "ts");
/** The package's compiled copy of the same file. Nothing should resolve to it, as the swap reads the source. */
const compiledOf = (swap) => pathOf(swap, "dist", "js");

/** `code` with the function replaced by ours, which `directory` holds. */
export function swapFunction(code, swap, directory) {
  const text = code.replace(/\r\n/g, "\n");
  const missing = `${swap.name} is not where it was in @blocksuite/${swap.package}'s ${swap.file}.ts`;
  const start = text.indexOf(swap.declaration);
  const from = JSON.stringify(`${directory.replace(/\\/g, "/")}/${swap.module}`);
  if (swap.whole) {
    if (start < 0) throw new Error(missing);
    return swap.ours(from).body;
  }
  const last = start < 0 || !swap.last ? start : text.indexOf(swap.last, start);
  const close = last < 0 ? -1 : text.indexOf(swap.closing, last);
  if (close < 0) throw new Error(missing);
  const ours = swap.ours(from);
  const top = ours.import ? `${ours.import}\n` : "";
  return `${top}${text.slice(0, start)}${ours.body}${text.slice(close + swap.closing.length)}`;
}

/** `code` with every function swapped that ours take the place of in `file`, or undefined where there is none. */
function swapFile(code, file, directory) {
  const swaps = SWAPS.filter((each) => sourceOf(each).test(file));
  return swaps.length > 0 ? swaps.reduce((text, swap) => swapFunction(text, swap, directory), code) : undefined;
}

export function swapFunctions(directory) {
  const swapped = new Set();
  return {
    name: "hundredfold:swap-functions",
    enforce: /** @type {const} */ ("pre"),
    config: () => ({
      optimizeDeps: {
        // The dev server pre-bundles dependencies with esbuild, which runs no Vite transform.
        esbuildOptions: {
          plugins: [
            {
              name: "hundredfold:swap-functions",
              setup(build) {
                build.onLoad({ filter: /[\\/]@blocksuite[\\/].*\.ts$/ }, (args) => {
                  const contents = swapFile(fs.readFileSync(args.path, "utf8"), args.path, directory);
                  return contents === undefined ? undefined : { contents, loader: "ts" };
                });
              },
            },
          ],
        },
      },
    }),
    transform(code, id) {
      const file = id.split("?")[0];
      const ours = swapFile(code, file, directory);
      if (ours === undefined) return undefined;
      swapped.add(file);
      return { code: ours, map: null };
    },
    buildEnd(error) {
      if (error) return;
      for (const id of this.getModuleIds()) {
        const file = id.split("?")[0];
        const held = SWAPS.filter((each) => compiledOf(each).test(file) || (sourceOf(each).test(file) && !swapped.has(file)));
        if (held.length > 0) this.error(`The web build holds @blocksuite/${held[0].package}'s own ${held.map((each) => each.name).join(" and ")}: ${file}`);
      }
    },
  };
}
