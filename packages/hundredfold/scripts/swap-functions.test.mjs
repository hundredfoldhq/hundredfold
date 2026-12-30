import assert from "node:assert/strict";
import { test } from "node:test";
import { SWAPS, swapFunction, swapFunctions } from "./swap-functions.mjs";

// A stand-in with the same shape as each file, not its text.
const standIn = (swap) =>
  ["export function before() {", "  return 1;", "}", `${swap.declaration}values) {`, "  if (values) {", "    return theirs(values);", "  }", swap.closing.trim(), "export function after() {", "  return 2;", "}", ""].join("\n");

const fileOf = (swap) => `/repo/node_modules/@blocksuite/${swap.package}/src/${swap.file}.ts`;

test("only the one function is replaced", () => {
  for (const swap of SWAPS) {
    for (const source of [standIn(swap), standIn(swap).replace(/\n/g, "\r\n")]) {
      const swapped = swapFunction(source, swap, "/repo/ours");
      assert.ok(swapped.includes(`from "/repo/ours/${swap.module}";`), swap.name);
      assert.doesNotMatch(swapped, /theirs/);
      assert.match(swapped, /function before\(\)[\s\S]*function after\(\)/);
    }
  }
});

test("a file without its function stops the build", () => {
  for (const swap of SWAPS) {
    assert.throws(() => swapFunction("export const nothing = 1;\n", swap, "/repo/ours"), /not where it was/);
  }
});

test("a copy that was not swapped stops the build", () => {
  const context = (ids) => ({
    getModuleIds: () => ids,
    error: (message) => {
      throw new Error(message);
    },
  });
  for (const swap of SWAPS) {
    const plugin = swapFunctions("/repo/ours");
    const file = fileOf(swap);
    const own = new RegExp(`own ${swap.name}`);
    assert.throws(() => plugin.buildEnd.call(context([file])), own);
    assert.throws(() => plugin.buildEnd.call(context([file.replace("/src/", "/dist/").replace(/\.ts$/, ".js")])), own);
    plugin.transform(standIn(swap), file);
    plugin.buildEnd.call(context([file, "/repo/src/main.ts"]));
  }
});
