import { describe, expect, it } from "vitest";
import { describeApp, type AppDescription } from "../describe.js";
import { readModule } from "../module-table.js";
import { strip } from "../strip.js";

async function describeSource(source: string, skillFile: string | null = null): Promise<AppDescription> {
  const stripped = await strip(source, "app.tsx");
  return describeApp(stripped, readModule(stripped.program), skillFile);
}

async function refusal(source: string): Promise<string> {
  const error = await describeSource(source).then(() => null, (err: Error) => err);
  if (!error) throw new Error("expected a load error");
  return error.message;
}

const SDK = `import { shared, internal } from "@hundredfold/app"\n`;

describe("meta, settings and skill", () => {
  it("reads meta, settings with signed numbers, and a template skill with no substitutions", async () => {
    const described = await describeSource(`
      export const meta = { name: "Meal prep", version: "0.1.0", icon: "utensils" }
      export const settings = {
        printerUrl: { type: "url", label: "Printer", help: "Checked often" },
        offset: { type: "number", label: "Offset", min: -5, max: 10, default: -1 },
        on: { type: "boolean", label: "On", default: true },
      }
export const skill = \`Plan first.
Then act.\`
    `);
    expect(described.meta).toEqual({ name: "Meal prep", version: "0.1.0", icon: "utensils" });
    expect(described.settings).toEqual({
      printerUrl: { type: "url", label: "Printer", help: "Checked often" },
      offset: { type: "number", label: "Offset", min: -5, max: 10, default: -1 },
      on: { type: "boolean", label: "On", default: true },
    });
    expect(described.skill).toBe("Plan first.\nThen act.");
  });

  it("takes the skill from SKILL.md when the entry has none, and says nothing when neither exists", async () => {
    expect((await describeSource(`export default function P() { return null }`, "from file")).skill).toBe("from file");
    expect((await describeSource(`export default function P() { return null }`)).skill).toBeNull();
    expect((await describeSource(`export default function P() { return null }`)).meta).toEqual({});
  });

  it("refuses a meta that is not a literal, naming meta", async () => {
    expect(await refusal(`const name = "x"\nexport const meta = { name }`)).toContain("`meta` values must be written as a literal");
    expect(await refusal(`export const meta = makeMeta()`)).toContain("`meta`");
    expect(await refusal(`export const meta = { name: 5 }`)).toContain("string");
  });

  it("refuses settings that are not an object of object literals of literals", async () => {
    expect(await refusal(`export const settings = { a: someSpec }`)).toContain("`settings`");
    expect(await refusal(`export const settings = { a: { type: "text", label: \`x\${y}\` } }`)).toContain("literal");
    expect(await refusal(`export const settings = { ...other }`)).toContain("`settings`");
  });

  it("refuses a skill that is built, not written", async () => {
    expect(await refusal("const a = 'x'\nexport const skill = `text ${a}`")).toContain("`skill`");
    expect(await refusal(`export const skill = read()`)).toContain("`skill`");
  });
});

describe("shared handles", () => {
  it("finds a handle by the call that makes it, whatever the export is called, with a value's initial literal", async () => {
    const described = await describeSource(`${SDK}
      export const queue = shared.list<{ a: number }>("steps")
      export const freezer = shared.map("freezer")
      export const flags = shared.value<{ on: boolean }>("flags", { on: false, tags: ["a", -1] })
      export const notShared = somethingElse.list("x")
    `);
    // esbuild lists exports alphabetically, so the order is not the file's.
    expect(described.shared).toHaveLength(3);
    expect(described.shared).toEqual(expect.arrayContaining([
      { export: "queue", key: "steps", kind: "list" },
      { export: "freezer", key: "freezer", kind: "map" },
      { export: "flags", key: "flags", kind: "value", initial: { on: false, tags: ["a", -1] } },
    ]));
  });

  it("follows an aliased and a namespace import of shared", async () => {
    const described = await describeSource(`
      import { shared as s } from "@hundredfold/app"
      import * as sdk from "@hundredfold/app"
      export const a = s.list("a")
      export const b = sdk.shared.map("b")
    `);
    expect(described.shared.map((handle) => [handle.export, handle.key, handle.kind]).sort()).toEqual([["a", "a", "list"], ["b", "b", "map"]]);
  });

  it("refuses a key that is not a literal, a bad key, and a value with no literal initial", async () => {
    expect(await refusal(`${SDK}const k = "x"\nexport const a = shared.list(k)`)).toContain("the key of `a`");
    expect(await refusal(`${SDK}export const a = shared.list("bad key!")`)).toContain("1 to 64");
    expect(await refusal(`${SDK}export const a = shared.value("v", makeInitial())`)).toContain("initial value of `a`");
    expect(await refusal(`${SDK}export const a = shared.value("v")`)).toContain("initial value of `a`");
  });
});

describe("commands and webhooks", () => {
  it("reads command ids, titles and keywords, and lets run be any function", async () => {
    const described = await describeSource(`
      export const commands = [
        { id: "start", title: "Start next", run: () => doIt() },
        { id: "stop", title: "Stop", keywords: ["end", "halt"], run() {} },
      ]
    `);
    expect(described.commands).toEqual([
      { id: "start", title: "Start next", keywords: [] },
      { id: "stop", title: "Stop", keywords: ["end", "halt"] },
    ]);
  });

  it("refuses a command whose id or title is not a literal, and a commands list that is not a literal", async () => {
    expect(await refusal(`const id = "x"\nexport const commands = [{ id, title: "T", run() {} }]`)).toContain("a command's `id`");
    expect(await refusal(`export const commands = [{ id: "a", title: t(), run() {} }]`)).toContain("a command's `title`");
    expect(await refusal(`export const commands = makeCommands()`)).toContain("`commands`");
    expect(await refusal(`export const commands = [...more]`)).toContain("`commands`");
  });

  it("lists webhook names with their doc comment, and refuses computed names", async () => {
    const described = await describeSource(`
      export const webhooks = {
        /** The printer calls this. */
        async printed(req: unknown) {},
        other: async () => {},
      }
    `);
    expect(described.webhooks).toEqual([{ name: "printed", help: "The printer calls this." }, { name: "other", help: "" }]);
    expect(await refusal(`const n = "x"\nexport const webhooks = { [n]: async () => {} }`)).toContain("`webhooks`");
    // A name is a segment of its address, so it must be one that a path carries as it is.
    for (const name of ["door/bell", "..", ".", "a b", ""]) {
      expect(await refusal(`export const webhooks = { ${JSON.stringify(name)}: async () => {} }`)).toContain("webhook name");
    }
  });
});

describe("server functions", () => {
  it("takes the help line from the first line of the doc comment and skips tags", async () => {
    const described = await describeSource(`
      export const server = {
        /**
         * Add a prep step.
         * Longer text the help line leaves out.
         */
        async addStep(input: { title: string }) {},
        /** @internal-ish tag first
         *  Real line. */
        second: async () => {},
        // not a doc comment
        third() {},
        /* plain block */
        fourth() {},
        fifth() {},
      }
    `);
    expect(described.functions.map((fn) => [fn.name, fn.help])).toEqual([
      ["addStep", "Add a prep step."],
      ["second", "Real line."],
      ["third", ""],
      ["fourth", ""],
      ["fifth", ""],
    ]);
  });

  it("marks internal functions, however the marker is spelled or the function is bound", async () => {
    const described = await describeSource(`${SDK}import * as sdk from "@hundredfold/app"
      const a = internal(async () => 1)
      async function plain() {}
      export const server = {
        a,
        b: internal(async () => 2),
        c: sdk.internal(async () => 3),
        plain,
        async d() {},
      }
    `);
    expect(described.functions.map((fn) => [fn.name, fn.internal])).toEqual([["a", true], ["b", true], ["c", true], ["plain", false], ["d", false]]);
  });

  it("refuses a member that is not a function, a spread, and a computed key", async () => {
    expect(await refusal(`export const server = { a: 5 }`)).toContain("`server.a`");
    expect(await refusal(`export const server = { ...more }`)).toContain("spread");
    expect(await refusal(`const n = "a"\nexport const server = { [n]() {} }`)).toContain("plain names");
  });
});

describe("the input shape", () => {
  it("prints an inline type as written, on one line", async () => {
    const described = await describeSource(`
      export const server = {
        async a(input: { title: string; minutes: number; meal?: string }, ctx: unknown) {},
        async b({ id }: { id: string }) {},
        async c(_input: {}) {},
        async d(items: Array<{ id: string }>, ctx: unknown) {},
        async e(cb: (a: number) => void) {},
      }
    `);
    expect(described.functions.map((fn) => fn.input)).toEqual([
      "{ title: string; minutes: number; meal?: string }",
      "{ id: string }",
      "{}",
      "Array<{ id: string }>",
      "(a: number) => void",
    ]);
  });

  it("expands a type alias or an interface declared in the same file, over several lines and with comments", async () => {
    const described = await describeSource(`
      type AddInput = { title: string; minutes: number }
      export interface StepRef {
        id: string            // the step's id
        /** Optional note. */
        note?: string
      }
      type Mode = 'a' | 'b'
      type Multi =
        | { kind: 'x' }
        | { kind: 'y'; n: number }
      export const server = {
        async a(input: AddInput) {},
        async b(ref: StepRef) {},
        async c(mode: Mode) {},
        async d(m: Multi) {},
      }
    `);
    expect(described.functions.map((fn) => fn.input)).toEqual([
      "{ title: string; minutes: number }",
      "{ id: string; note?: string }",
      "'a' | 'b'",
      "| { kind: 'x' } | { kind: 'y'; n: number }",
    ]);
  });

  it("prints an imported type by its name, and the type of an internal callback by its name", async () => {
    const described = await describeSource(`
      import type { SideSessionResult } from "@hundredfold/app"
      import { internal } from "@hundredfold/app"
      export const server = {
        swap: internal(async (result: SideSessionResult<{ id: string }>) => {}),
        async other(input: ImportedInput) {},
      }
    `);
    expect(described.functions.map((fn) => fn.input)).toEqual(["SideSessionResult<{ id: string }>", "ImportedInput"]);
  });

  it("prints nothing for a function with no parameter or no annotation, and never fails the load", async () => {
    const described = await describeSource(`
      export const server = {
        async none() {},
        async untyped(input) {},
        async defaulted(input = {}) {},
      }
    `);
    expect(described.functions.map((fn) => fn.input)).toEqual(["", "", ""]);
  });
});

describe("what the app exports", () => {
  it("records the page, the panel, search and the background task by presence", async () => {
    const described = await describeSource(`
      export default function P() { return null }
      export function Panel() { return null }
      export async function search() { return [] }
      export const background = { async start() {} }
    `);
    expect(described.has).toEqual({ page: true, panel: true, search: true, background: true });
    expect((await describeSource(`export const meta = { name: "x" }`)).has).toEqual({ page: false, panel: false, search: false, background: false });
  });
});
