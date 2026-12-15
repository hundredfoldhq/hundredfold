import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REFUSED_ROUTES, SCOPED_ROUTES } from "../department-scope/rules.js";
import { READ_RULES } from "../private-read-rules.js";

/**
 * The read inventory (FR-073): every route literal the gateway and the calendar serve has a reader rule, and so has
 * every route the department-scope table lists. Adding a route without one fails here.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && entry.name !== "private-read-rules.ts" ? [full] : [];
  });
}

const literals = new Set(["gateway", "calendar"].flatMap((dir) => sourceFiles(path.join(src, dir))).flatMap((file) =>
  [...fs.readFileSync(file, "utf-8").matchAll(/["'`](\/api\/[A-Za-z0-9_/:.*-]*)/g)].map((match) => match[1])));

describe("the private-board read inventory", () => {
  it("has a rule for every route the source serves", () => {
    expect(literals.size).toBeGreaterThan(100);
    expect([...literals].filter((literal) => !READ_RULES[literal])).toEqual([]);
  });

  it("has a rule for every route of the department-scope table", () => {
    const listed = [...SCOPED_ROUTES.map((row) => row.route), ...Object.keys(REFUSED_ROUTES)];
    expect(listed.filter((route) => !READ_RULES[route])).toEqual([]);
  });

  it("names no route the source does not serve", () => {
    const listed = new Set([...SCOPED_ROUTES.map((row) => row.route), ...Object.keys(REFUSED_ROUTES)]);
    expect(Object.keys(READ_RULES).filter((route) => !literals.has(route) && !listed.has(route))).toEqual([]);
  });

  it("calls no route write-only that the scoped table reads", () => {
    const read = SCOPED_ROUTES.filter((row) => (row.method === "GET" || row.method === "*") && READ_RULES[row.route] === "write-only");
    expect(read.map((row) => row.route)).toEqual([]);
  });
});
