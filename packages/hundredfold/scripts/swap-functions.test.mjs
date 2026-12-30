import assert from "node:assert/strict";
import { test } from "node:test";
import { SWAPS, swapFunction, swapFunctions } from "./swap-functions.mjs";

// A stand-in with the same shape as each file, not its text.
const standIn = (swap) =>
  swap.dropsImport || swap.oneLine
    ? ["export function before() {", "  return 1;", "}", `${swap.declaration} theirs ${swap.closing.replace(/\n$/, "")}`, "export function after() {", "  return 2;", "}", ""].join("\n")
    : swap.whole
    ? [`${swap.declaration} {`, "  theirs();", "}", ""].join("\n")
    : ["export function before() {", "  return 1;", "}", `${swap.declaration}values) {`, "  if (values) {", "    return theirs(values);", "  }", swap.closing.replace(/^\n|\n$/g, ""), ...(swap.last ? [`${swap.last}values) {`, "  return theirs(values);", "}"] : []), "export function after() {", "  return 2;", "}", ""].join("\n");

/** A stand-in for the whole of the file `swap` is in, which may hold other functions of ours too. */
const fileWith = (swap) => SWAPS.filter((each) => each.package === swap.package && each.file === swap.file).map(standIn).join("");

const fileOf = (swap) => `/repo/node_modules/@blocksuite/${swap.package}/src/${swap.file}.ts`;

test("only the one function is replaced", () => {
  for (const swap of SWAPS) {
    for (const source of [standIn(swap), standIn(swap).replace(/\n/g, "\r\n")]) {
      const swapped = swapFunction(source, swap, "/repo/ours");
      assert.ok(swapped.includes(`from "/repo/ours/${swap.module}";`), swap.name);
      assert.doesNotMatch(swapped, /theirs/);
      if (!swap.whole) assert.match(swapped, /function before\(\)[\s\S]*function after\(\)/);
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
    const own = new RegExp(`own .*${swap.name}`);
    assert.throws(() => plugin.buildEnd.call(context([file])), own);
    assert.throws(() => plugin.buildEnd.call(context([file.replace("/src/", "/dist/").replace(/\.ts$/, ".js")])), own);
    plugin.transform(fileWith(swap), file);
    plugin.buildEnd.call(context([file, "/repo/src/main.ts"]));
  }
});

test("a file with several of the functions loses every one", () => {
  const swaps = SWAPS.filter((swap) => swap.file === "gfx/math");
  assert.ok(swaps.length > 1);
  const plugin = swapFunctions("/repo/ours");
  const { code } = plugin.transform(swaps.map(standIn).join(""), fileOf(swaps[0]));
  for (const swap of swaps) assert.ok(code.includes(`from "/repo/ours/${swap.module}";`), swap.name);
  assert.doesNotMatch(code, /theirs\(/);
});
