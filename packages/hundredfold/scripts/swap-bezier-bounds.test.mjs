import assert from "node:assert/strict";
import { test } from "node:test";
import { swapBezierBounds, swapBoundingBox } from "./swap-bezier-bounds.mjs";

// A stand-in with the same shape as the file, not its text.
const SOURCE = [
  "export function before() {",
  "  return 1;",
  "}",
  "export function getBezierCurveBoundingBox(values: BezierCurveParameters) {",
  "  if (values) {",
  "    return theirs(values);",
  "  }",
  "}",
  "export function after() {",
  "  return 2;",
  "}",
  "",
].join("\n");

const FILE = "/repo/node_modules/@blocksuite/global/src/gfx/curve.ts";

test("only the one function is replaced", () => {
  for (const source of [SOURCE, SOURCE.replace(/\n/g, "\r\n")]) {
    const swapped = swapBoundingBox(source, "/repo/ours.ts");
    assert.match(swapped, /^import \{ bezierBounds \} from "\/repo\/ours\.ts";\n/);
    assert.doesNotMatch(swapped, /theirs/);
    assert.match(swapped, /function before\(\)[\s\S]*bezierBounds\(values\)[\s\S]*function after\(\)/);
  }
});

test("a file without the function stops the build", () => {
  assert.throws(() => swapBoundingBox("export const nothing = 1;\n", "/repo/ours.ts"), /not where it was/);
});

test("a copy that was not swapped stops the build", () => {
  const plugin = swapBezierBounds("/repo/ours.ts");
  const context = (ids) => ({
    getModuleIds: () => ids,
    error: (message) => {
      throw new Error(message);
    },
  });
  assert.throws(() => plugin.buildEnd.call(context([FILE])), /own getBezierCurveBoundingBox/);
  assert.throws(() => plugin.buildEnd.call(context([FILE.replace("/src/", "/dist/").replace(".ts", ".js")])), /own getBezierCurveBoundingBox/);
  plugin.transform(SOURCE, FILE);
  plugin.buildEnd.call(context([FILE, "/repo/src/main.ts"]));
});
