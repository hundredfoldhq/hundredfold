import { describe, expect, it, vi } from "vitest";
import { appArgv } from "../app-argv.js";
import { parseInput } from "../app-input.js";

const runApp = vi.hoisted(() => vi.fn(async (_args: string[]) => 0));
vi.mock("../app.js", () => ({ runApp }));

describe("flags", () => {
  it("parse to numbers, booleans and strings", () => {
    expect(parseInput(["--title", "Rice", "--minutes", "20", "--heat", "-2.5", "--oven", "--done=false", "--id", "007", "--long", "12345678901234567890"])).toEqual({
      ok: true,
      input: { title: "Rice", minutes: 20, heat: -2.5, oven: true, done: false, id: "007", long: "12345678901234567890" },
    });
    expect(parseInput([])).toEqual({ ok: true, input: {} });
  });

  it.each([
    ["a bare word", ["rice"]],
    ["a flag given twice", ["--a", "1", "--a", "2"]],
    ["--json beside another flag", ["--json", "{}", "--a", "1"]],
    ["--json that is not JSON", ["--json", "{"]],
  ])("refuse %s", (_name, args) => {
    expect(parseInput(args).ok).toBe(false);
  });
});

describe("the words after `app`", () => {
  it("reach the app command as written, the program's own options included", async () => {
    const { buildProgram } = await import("../../../bin/hundredfold.js");
    const words = ["shelf", "addStep", "--json", '{"a":1}', "--version", "--instance", "x", "--help"];
    await buildProgram().parseAsync(appArgv(["node", "hundredfold", "app", ...words]));
    expect(runApp).toHaveBeenCalledWith(words);
  });

  it("are left alone for every other command", () => {
    const argv = ["node", "hundredfold", "-i", "app", "status"];
    expect(appArgv(argv)).toEqual(argv);
    expect(appArgv(["node", "hundredfold", "-i", "demo", "app", "list"])).toEqual(["node", "hundredfold", "-i", "demo", "app", "--", "list"]);
  });
});
