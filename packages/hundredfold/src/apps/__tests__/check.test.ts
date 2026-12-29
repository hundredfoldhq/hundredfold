import { afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// HUNDREDFOLD_HOME before anything reaches paths.js, which reads it once.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-check-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

let runAppCheck: typeof import("../check.js").runAppCheck;
let findTool: typeof import("../check-tools.js").findTool;
beforeAll(async () => {
  ({ runAppCheck } = await import("../check.js"));
  ({ findTool } = await import("../check-tools.js"));
});

const EXAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../../examples/apps/meal-prep");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function folder(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-check-app-"));
  roots.push(root);
  const dir = path.join(root, "meal-prep");
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const APP = `
  import { internal, shared } from "@hundredfold/app"
  export const meta = { name: "Meal prep", version: "0.1.0" }
  export const settings = { printerUrl: { type: "url", label: "Printer" } }
  export const skill = "Plan first."
  export const steps = shared.list("steps")
  type AddInput = { title: string; minutes: number }
  export const server = {
    /** Add a step. */
    async addStep(input: AddInput) { return input },
    done: internal(async () => 1),
  }
  export const commands = [{ id: "go", title: "Go", run() {} }]
  export default function Page() { return <div /> }
`;

describe("runAppCheck", { timeout: 60_000 }, () => {
  it("lists the exports in the contract's order, then the description, and exits 0", async () => {
    const result = await runAppCheck(folder({ "app.tsx": APP }));
    expect(result.exitCode).toBe(0);
    const lines = result.output.split("\n");
    // server(1): the internal function is not counted, as it is not callable.
    expect(lines[0]).toBe("exports: default, server(1), commands(1), settings(1), skill, meta, steps");
    expect(lines).toContain("function done (internal)");
    expect(lines).toContain("app: Meal prep 0.1.0");
    expect(lines).toContain("function addStep  Add a step.");
    expect(lines).toContain("  input: { title: string; minutes: number }");
    expect(lines).toContain("shared steps (list) as steps");
    expect(lines).toContain("command go  Go");
    expect(lines).toContain("setting printerUrl (url)");
    expect(lines).toContain("skill: Plan first.");
    expect(lines[lines.length - 1]).toBe("0 errors");
    // Both optional tools are installed here, so neither part is skipped.
    expect(result.output).not.toContain("skipped:");
  });

  it("prints --json that parses, with the exports and the description", async () => {
    const result = await runAppCheck(folder({ "app.tsx": APP }), { json: true });
    const parsed = JSON.parse(result.output) as { ok: boolean; exports: string[]; description: { functions: Array<{ name: string }> }; skipped: unknown[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.exports).toContain("server(1)");
    expect(parsed.description.functions.map((fn) => fn.name)).toEqual(["addStep", "done"]);
    expect(parsed.skipped).toEqual([]);
  });

  it("exits 1 with one line per problem, file and position first, and the exports left out", async () => {
    const result = await runAppCheck(folder({ "app.tsx": `export const server = make()\nexport default function Page() { return <div /> }` }));
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/^app\.tsx:\d+:\d+  error  hundredfold-app\/load  `server` must be an object literal/);
    expect(result.output.split("\n").pop()).toBe("1 error");
    expect(result.output).not.toContain("exports:");
  });

  it("lists lint problems, then type errors, each with file, line, column and rule, then the exports and the count", async () => {
    const dir = folder({
      "app.tsx": `import { internal, shared } from "@hundredfold/app"
import { Row } from "./ui/Row"
export const steps = shared.list("steps")
export const again = shared.map("freezer")
export const server = {
  async start(input: { id: string }, ctx: any) { await ctx.timers.after(1, "stepDon", input) },
  done: internal(async () => 1),
}
export default function Page() { return <Row count={server.start({ id: "a" })} /> }
`,
      "ui/Row.tsx": `export function Row({ count }: { count: number }) { return <div>{count}</div> }\n`,
    });
    const result = await runAppCheck(dir);
    expect(result.exitCode).toBe(1);
    const lines = result.output.split("\n");
    expect(lines.slice(0, 2)).toEqual([
      `app.tsx:6:76  error  hundredfold-app/timer-function-exists  timer names "stepDon", which is not a server function`,
      expect.stringMatching(/^app\.tsx:9:46  error  TS2322  Type 'Promise<void>' is not assignable to type 'number'\.$/),
    ]);
    expect(lines[2]).toMatch(/^exports: default, server\(1\), again, steps$/);
    expect(lines[lines.length - 1]).toBe("2 errors");
  });

  it("reports two handles with one key as the load error it is", async () => {
    const result = await runAppCheck(folder({ "app.tsx": `import { shared } from "@hundredfold/app"
export const steps = shared.list("steps")
export const again = shared.map("steps")
` }));
    expect(result.output.split("\n")).toEqual([`app.tsx:3:21  error  hundredfold-app/load  the shared data key "steps" is declared twice, as \`steps\` and \`again\``, "1 error"]);
  });

  it("reports a type error in another file of the app, at that file's own line", async () => {
    const dir = folder({
      "app.tsx": `import { total } from "./steps"\nexport default function Page() { return <div>{total}</div> }\n`,
      "steps.ts": `export type Step = { minutes: number }\n\nexport const total: number = "ten"\n`,
    });
    const result = await runAppCheck(dir, { json: true });
    const parsed = JSON.parse(result.output) as { ok: boolean; errors: Array<Record<string, unknown>> };
    expect(result.exitCode).toBe(1);
    expect(parsed.ok).toBe(false);
    expect(parsed.errors).toEqual([{ file: "steps.ts", line: 3, column: 14, rule: "TS2322", message: "Type 'string' is not assignable to type 'number'." }]);
  });

  it("leaves the author's files as they were, and nothing behind", async () => {
    const dir = folder({ "app.tsx": `export const server = { async a(input: { n: number }) { return input.n } }\nexport const bad: number = "x"\n` });
    const before = fs.readFileSync(path.join(dir, "app.tsx"), "utf8");
    const scratchBefore = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("hundredfold-check-") || name.startsWith("hundredfold-lint-"));
    await runAppCheck(dir);
    expect(fs.readFileSync(path.join(dir, "app.tsx"), "utf8")).toBe(before);
    expect(fs.readdirSync(dir)).toEqual(["app.tsx"]);
    expect(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("hundredfold-check-") || name.startsWith("hundredfold-lint-"))).toEqual(scratchBefore);
  });

  it.each([
    ["typescript", "skipped: type-check, typescript is not installed"],
    ["oxlint", "skipped: lint, oxlint is not installed"],
  ])("reports a part as skipped, not passed, when %s is not installed", async (missing, line) => {
    const find = (name: string) => (name === missing ? null : findTool(name));
    const dir = folder({ "app.tsx": `export const bad: number = "x"\nexport const server = { async a() { return 1 } }\n` });
    const result = await runAppCheck(dir, { findTool: find });
    expect(result.output.split("\n")).toContain(line);
    // What did run still counts: the type error is found when only the linter is missing.
    expect(result.exitCode).toBe(missing === "typescript" ? 0 : 1);
    const json = JSON.parse((await runAppCheck(dir, { json: true, findTool: find })).output) as { skipped: unknown[] };
    expect(json.skipped).toHaveLength(1);
  });

  it("passes the meal prep example, with its types and lint, and prints its exports", async () => {
    const result = await runAppCheck(EXAMPLE);
    expect(result.output.split("\n")).toContain(
      "exports: default, Panel, server(7), search, commands(1), webhooks(1), background, settings(1), skill, meta, cookSession, freezer, printer, steps",
    );
    expect(result.output).not.toContain("skipped:");
    expect(result.output.split("\n").pop()).toBe("0 errors");
    expect(result.exitCode).toBe(0);
  });

  it("accepts an ordinary React component added to the example: factories at the top level, and its own assets", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-check-copy-"));
    roots.push(root);
    const dir = path.join(root, "meal-prep");
    fs.cpSync(EXAMPLE, dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "ui", "Badge.tsx"),
      `import { createContext, memo, useContext, useEffect, useState } from 'react'

const Units = createContext('minutes')

export const Badge = memo(function Badge({ label }: { label: string }) {
  const units = useContext(Units)
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => {
    fetch('/api/apps/meal-prep/assets/labels.json').then((reply) => reply.json()).then(setNames)
  }, [])
  return <i>{names[label] ?? label} ({units})</i>
})
`,
    );
    const result = await runAppCheck(dir);
    expect(result.output.split("\n").pop()).toBe("0 errors");
    expect(result.exitCode).toBe(0);
    // The same file with its address one folder up is the gateway's own API, and says so.
    fs.writeFileSync(path.join(dir, "ui", "Badge.tsx"), fs.readFileSync(path.join(dir, "ui", "Badge.tsx"), "utf8").replace("assets/labels.json", "assets/../call/addStep"));
    expect((await runAppCheck(dir)).output).toMatch(/ui\/Badge\.tsx:\d+:\d+  error  hundredfold-app\/no-gateway-fetch/);
  });

  it("keeps the example inside its folder, and its page to the three packages a page may import", () => {
    const files = ["app.tsx", "steps.ts", "printer.server.ts", "ui/StepRow.tsx", "icon.svg"].map((name) => path.join(EXAMPLE, name));
    for (const file of files) expect(fs.existsSync(file)).toBe(true);
    for (const file of files.filter((name) => /\.tsx?$/.test(name))) {
      const specifiers = [...fs.readFileSync(file, "utf8").matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((match) => match[1]!);
      for (const specifier of specifiers) {
        if (specifier.startsWith(".")) expect(path.resolve(path.dirname(file), specifier).startsWith(EXAMPLE + path.sep)).toBe(true);
        else if (specifier.startsWith("node:")) expect(file).toMatch(/\.server\.ts$/);
        else expect(["@hundredfold/app", "react", "react/jsx-runtime"]).toContain(specifier);
      }
    }
  });

  it("does not hold a .server file's node: code against the app when @types/node is not installed", async () => {
    const files = {
      "app.ts": `export const server = { async a() { return 1 } }\n`,
      "web.server.ts": `import { createServer } from 'node:http'
const listener = createServer((req, res) => res.end(req.url))
listener.on('error', (err) => console.log(err.message))
export const port = process.env.APP_PORT
`,
      "ui/f.ts": `export const f = (a) => a\n`,
    };
    const hidden = (name: string) => (name === "@types/node" ? null : findTool(name));
    const NOTE = "@types/node is not installed: Node modules are not type-checked";
    const text = await runAppCheck(folder(files), { findTool: hidden });
    expect(text.output.split("\n")).toContain(`note: ${NOTE}`);
    const found = JSON.parse((await runAppCheck(folder(files), { json: true, findTool: hidden })).output) as { errors: Array<{ file: string; rule: string }>; notes: string[] };
    expect(found.notes).toEqual([NOTE]);
    // The browser file's own mistake is still found; the gateway file's Node code is not the app's fault.
    expect(found.errors.map(({ file, rule }) => `${file} ${rule}`)).toEqual(["ui/f.ts TS7006"]);
    const withTypes = JSON.parse((await runAppCheck(folder(files), { json: true })).output) as { errors: Array<{ file: string; rule: string }>; notes: string[] };
    expect(withTypes.errors.map(({ file, rule }) => `${file} ${rule}`)).toEqual(["ui/f.ts TS7006"]);
    expect(withTypes.notes).toEqual([]);
  });

  it("passes the meal prep example without @types/node too", async () => {
    const hidden = (name: string) => (name === "@types/node" ? null : findTool(name));
    const result = await runAppCheck(EXAMPLE, { findTool: hidden });
    // A weaker check says so, and still passes when nothing else is wrong.
    expect(result.output.split("\n")).toContain("note: @types/node is not installed: Node modules are not type-checked");
    expect(result.output.split("\n").pop()).toBe("0 errors");
    expect(result.exitCode).toBe(0);
  });

  it("names a syntax error in a file the build never reaches, and sorts such problems without throwing", async () => {
    const dir = folder({ "app.ts": `export const server = { async a() { return 1 } }\n`, "orphan.ts": `export const x = (\n` });
    const result = await runAppCheck(dir, { json: true });
    const errors = (JSON.parse(result.output) as { errors: Array<{ file: string; rule: string }> }).errors;
    expect(result.exitCode).toBe(1);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.every((error) => error.file === "orphan.ts" && typeof error.rule === "string" && error.rule.length > 0)).toBe(true);
    expect(errors.some((error) => error.rule === "hundredfold-app/parse")).toBe(true);
    expect(result.output).not.toContain("undefined");
  });

  it("reports a page that reaches a gateway-only file as an error with the chain, and --json parses", async () => {
    const dir = folder({
      "app.tsx": `import { print } from "./printer.server"\nexport default function Page() { return <div>{print()}</div> }`,
      "printer.server.ts": `export const print = () => "x"`,
    });
    const text = await runAppCheck(dir);
    expect(text.exitCode).toBe(1);
    expect(text.output).toContain("app.tsx imports printer.server.ts, which is a gateway-only file");
    const json = JSON.parse((await runAppCheck(dir, { json: true })).output) as { ok: boolean; errors: Array<{ rule: string; message: string }> };
    expect(json.ok).toBe(false);
    expect(json.errors[0]).toMatchObject({ rule: "hundredfold-app/load" });
  });

  it("exits 2 when there is nothing to check: no such folder, or no entry file", async () => {
    expect((await runAppCheck("/nonexistent/path/nowhere")).exitCode).toBe(2);
    expect((await runAppCheck("not-installed")).exitCode).toBe(2);
    const empty = folder({ "readme.md": "x" });
    const result = await runAppCheck(empty);
    expect(result.exitCode).toBe(2);
    expect(result.output).toContain("no entry file");
  });

  it("takes an id and finds the app in the instance's apps folder", async () => {
    const apps = path.join(tmpHome, "apps", "from-home");
    fs.mkdirSync(apps, { recursive: true });
    fs.writeFileSync(path.join(apps, "app.ts"), `export const server = { async a() { return 1 } }`);
    const result = await runAppCheck("from-home");
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("server(1)");
  });

  it("does not run the app: top-level code in it never executes", async () => {
    const dir = folder({ "app.ts": `;(globalThis as Record<string, unknown>).__appCheckRan = true\nexport const server = { async a() { return 1 } }` });
    const result = await runAppCheck(dir);
    expect(result.exitCode).toBe(0);
    expect((globalThis as Record<string, unknown>).__appCheckRan).toBeUndefined();
  });

  it("refuses a folder whose name the id rules refuse, as installing it would", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-check-name-"));
    roots.push(root);
    const dir = path.join(root, "Bad_Name");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "app.ts"), `export const server = { async a() { return 1 } }`);
    const result = await runAppCheck(dir);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain("Bad_Name");
    expect(result.output).toContain("hundredfold-app/load");
    expect(JSON.parse((await runAppCheck(dir, { json: true })).output).ok).toBe(false);
  });

  it("surfaces a reserved app id and a reserved function name from the loader, as load errors", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-check-reserved-"));
    roots.push(root);
    const reserved = path.join(root, "list");
    fs.mkdirSync(reserved);
    fs.writeFileSync(path.join(reserved, "app.ts"), `export const server = { async a() { return 1 } }`);
    const id = await runAppCheck(reserved);
    expect(id.exitCode).toBe(1);
    expect(id.output).toMatch(/hundredfold-app\/load  .*reserved/);

    const name = await runAppCheck(folder({ "app.ts": `export const server = { async help() { return 1 } }` }));
    expect(name.exitCode).toBe(1);
    expect(name.output).toMatch(/hundredfold-app\/load  .*"help"/);
  });

  it("reports a bigint default as a load error in json, and does not throw", async () => {
    const dir = folder({ "app.ts": `export const settings = { a: { type: "text", label: "A", default: 10n } }` });
    const result = await runAppCheck(dir, { json: true });
    expect(result.exitCode).toBe(1);
    expect(JSON.parse(result.output).errors[0].message).toContain("literal");
  });

  it("names a linked folder by the link, as discovery does, not by the folder it points at", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-check-link-"));
    roots.push(root);
    const real = path.join(root, "Notes_App");
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, "app.ts"), `export const server = { async a() { return 1 } }`);
    const link = path.join(root, "notes");
    fs.symlinkSync(real, link);
    const result = await runAppCheck(link);
    expect(result.exitCode).toBe(0);
    expect(result.output).toContain("app: notes");
  });
});
