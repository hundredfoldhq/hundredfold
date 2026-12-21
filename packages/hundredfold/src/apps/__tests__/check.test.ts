import { afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// HUNDREDFOLD_HOME before anything reaches paths.js, which reads it once.
const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-apps-check-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

let runAppCheck: typeof import("../check.js").runAppCheck;
beforeAll(async () => {
  ({ runAppCheck } = await import("../check.js"));
});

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

describe("runAppCheck", () => {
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
    // A pass here is a compile only, and says so.
    expect(result.output).toContain("type-check and lint are not part of this check yet");
  });

  it("prints --json that parses, with the exports and the description", async () => {
    const result = await runAppCheck(folder({ "app.tsx": APP }), { json: true });
    const parsed = JSON.parse(result.output) as { ok: boolean; exports: string[]; description: { functions: Array<{ name: string }> }; skipped: string[] };
    expect(parsed.ok).toBe(true);
    expect(parsed.exports).toContain("server(1)");
    expect(parsed.description.functions.map((fn) => fn.name)).toEqual(["addStep", "done"]);
    expect(parsed.skipped).toEqual(["type-check", "lint"]);
  });

  it("exits 1 with one line per problem, file and position first, and the exports left out", async () => {
    const result = await runAppCheck(folder({ "app.tsx": `export const server = make()\nexport default function Page() { return <div /> }` }));
    expect(result.exitCode).toBe(1);
    expect(result.output).toMatch(/^app\.tsx:\d+:\d+  error  hundredfold-app\/load  `server` must be an object literal/);
    expect(result.output.split("\n").pop()).toBe("1 error");
    expect(result.output).not.toContain("exports:");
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
