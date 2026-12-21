import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { unwrapDiagnostic, wrapServerForCheck } from "../wrap-server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sdk = path.resolve(here, "..");
const webTypes = path.resolve(sdk, "../../web/node_modules/@types/react");
const tsc = path.join(path.dirname(createRequire(import.meta.url).resolve("typescript/package.json")), "bin", "tsc");
const fixture = (name: string) => fs.readFileSync(path.join(here, "fixtures", name), "utf8");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "app-types-"));

afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

interface Diagnostic {
  file: string;
  line: number;
  column: number;
  message: string;
}

/** Strict TypeScript over the given files, against the shipped types of `@hundredfold/app`. */
function typecheck(files: Record<string, string>): Diagnostic[] {
  const dir = fs.mkdtempSync(path.join(scratch, "case-"));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  fs.writeFileSync(path.join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true,
      noEmit: true,
      target: "ES2022",
      lib: ["ES2022", "DOM"],
      module: "ESNext",
      moduleResolution: "Bundler",
      jsx: "react-jsx",
      types: [],
      paths: {
        "@hundredfold/app": [path.join(sdk, "index.d.ts")],
        react: [path.join(webTypes, "index.d.ts")],
        "react/jsx-runtime": [path.join(webTypes, "jsx-runtime.d.ts")],
      },
    },
    include: Object.keys(files),
  }));
  const run = spawnSync(process.execPath, [tsc, "-p", "tsconfig.json", "--pretty", "false"], { cwd: dir, encoding: "utf8" });
  const found = [...run.stdout.matchAll(/^(.+?)\((\d+),(\d+)\): error (.*)$/gm)].map((match) => ({
    file: match[1]!,
    line: Number(match[2]),
    column: Number(match[3]),
    message: match[4]!,
  }));
  // A config or launch failure prints no located diagnostic, and must not read as a clean check.
  if (run.status !== 0 && found.length === 0) throw new Error(`tsc failed: ${run.stdout}${run.stderr}`);
  return found;
}

/** An entry file as `check` type-checks it: wrapped, with diagnostics mapped back to the author's lines. */
function checkEntry(source: string): Diagnostic[] {
  const wrapped = wrapServerForCheck(source);
  if (!wrapped) return typecheck({ "app.tsx": source });
  return typecheck({ "app.tsx": wrapped.source }).map((diagnostic) => unwrapDiagnostic(diagnostic, wrapped));
}

const at = (source: string, needle: string) => source.split("\n").findIndex((line) => line.includes(needle)) + 1;

describe("@hundredfold/app types", { timeout: 60_000 }, () => {
  const mealPrep = fixture("meal-prep.tsx");

  it("compile the whole example app", () => {
    expect(checkEntry(mealPrep)).toEqual([]);
  });

  it("hold the contracted shapes, and refuse what falls outside them", () => {
    expect(typecheck({ "contract.ts": fixture("contract.ts") })).toEqual([]);
  });

  it("need the wrap for one-argument calls from the page", () => {
    const messages = typecheck({ "app.tsx": mealPrep }).map((diagnostic) => diagnostic.message);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.every((message) => message.startsWith("TS2554"))).toBe(true);
  });

  it("type ctx.server from the app's own server", () => {
    const broken = mealPrep
      .replace("ctx.server.startStep({ id: next.id })", "ctx.server.startStep({ id: 1 })")
      .replace("await ctx.timers.cancel(`step:${id}`)", "await ctx.server.missing({})");
    const found = checkEntry(broken);
    expect(found.map((diagnostic) => diagnostic.line).sort((a, b) => a - b)).toEqual(
      [at(broken, "ctx.server.startStep("), at(broken, "ctx.server.missing(")].sort((a, b) => a - b),
    );
  });

  it.each([
    ["on the renamed line", "export const server = {", "export const server: Nowhere = {", "Nowhere"],
    ["in a page call", "server.finishStep({ id: step.id })", "server.finishStep({ id: 1 })", "id: 1"],
  ])("report the author's own line and column %s", (_where, from, to, token) => {
    const broken = mealPrep.replace(from, to);
    const line = at(broken, to);
    const column = broken.split("\n")[line - 1]!.indexOf(token) + 1;
    expect(checkEntry(broken)).toEqual([expect.objectContaining({ line, column })]);
  });
});

describe("wrapServerForCheck", () => {
  it("leaves a file without a server alone, comments and strings included", () => {
    expect(wrapServerForCheck("// export const server = {}\nexport const skill = `export const server = {}`\n")).toBeNull();
  });

  it("wraps the declaration, not an earlier mention of it", () => {
    const source = "export const skill = `export const server = {}`\nexport const server = { ping: () => 1 }\n";
    const wrapped = wrapServerForCheck(source)!;
    expect(wrapped.serverLine).toBe(2);
    expect(wrapped.source.split("\n")[0]).toBe(source.split("\n")[0]);
    expect(wrapped.source.split("\n")[1]!.indexOf("{")).toBe(source.split("\n")[1]!.indexOf("{"));
  });

  it("reports a diagnostic in the added lines against the server line, under the author's name", () => {
    const wrapped = { serverLine: 7, lineCount: 20 };
    expect(unwrapDiagnostic({ line: 22, column: 14, message: "'__appServer' is odd" }, wrapped)).toEqual({
      line: 7,
      column: 1,
      message: "'server' is odd",
    });
  });
});
