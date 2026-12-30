/**
 * Puts our own cubic bounding box in the place of the one in `@blocksuite/global`'s `gfx/curve.ts`, whose licence we
 * cannot ship. It swaps at load time, not with a patch, because a patch would quote what it removes.
 *
 * The build fails when the function cannot be found, and when a copy of the file was bundled without the swap, so a new
 * version of the package cannot bring the original back unnoticed.
 */
import fs from "node:fs";

const SOURCE = /[\\/]@blocksuite[\\/]global[\\/]src[\\/]gfx[\\/]curve\.ts$/;
/** The package's compiled copy of the same file. Nothing should resolve to it, as the swap reads the source. */
const COMPILED = /[\\/]@blocksuite[\\/]global[\\/]dist[\\/]gfx[\\/]curve\.js$/;
const NAME = "getBezierCurveBoundingBox";

/** `code` with the function replaced by one that asks `replacement`, a module that exports `bezierBounds`. */
export function swapBoundingBox(code, replacement) {
  const text = code.replace(/\r\n/g, "\n");
  const start = text.indexOf(`export function ${NAME}(`);
  const close = start < 0 ? -1 : text.indexOf("\n}\n", start);
  if (close < 0) throw new Error(`${NAME} is not where it was in @blocksuite/global's gfx/curve.ts`);
  const ours = [
    `export function ${NAME}(values: BezierCurveParameters) {`,
    "  const { x, y, w, h } = bezierBounds(values);",
    "  return new Bound(x, y, w, h);",
    "}",
    "",
  ].join("\n");
  return `import { bezierBounds } from ${JSON.stringify(replacement.replace(/\\/g, "/"))};\n${text.slice(0, start)}${ours}${text.slice(close + 3)}`;
}

export function swapBezierBounds(replacement) {
  const swapped = new Set();
  return {
    name: "hundredfold:swap-bezier-bounds",
    enforce: /** @type {const} */ ("pre"),
    config: () => ({
      optimizeDeps: {
        // The dev server pre-bundles dependencies with esbuild, which runs no Vite transform.
        esbuildOptions: {
          plugins: [
            {
              name: "hundredfold:swap-bezier-bounds",
              setup(build) {
                build.onLoad({ filter: SOURCE }, (args) => ({
                  contents: swapBoundingBox(fs.readFileSync(args.path, "utf8"), replacement),
                  loader: "ts",
                }));
              },
            },
          ],
        },
      },
    }),
    transform(code, id) {
      const file = id.split("?")[0];
      if (!SOURCE.test(file)) return undefined;
      swapped.add(file);
      return { code: swapBoundingBox(code, replacement), map: null };
    },
    buildEnd(error) {
      if (error) return;
      for (const id of this.getModuleIds()) {
        const file = id.split("?")[0];
        if (COMPILED.test(file) || (SOURCE.test(file) && !swapped.has(file))) {
          this.error(`The web build holds @blocksuite/global's own ${NAME}: ${file}`);
        }
      }
    },
  };
}
