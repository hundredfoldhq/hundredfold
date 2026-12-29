import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A session's id and its capability reach a process together, through `sessions/identity-env.ts`. This reads the
 * sources for a place that sets either by hand. A new one belongs in the helper, not in the list below.
 */

const SRC = fileURLToPath(new URL("../../", import.meta.url));

const NAME = String.raw`(?:HUNDREDFOLD_SESSION_(?:ID|CAPABILITY))`;
const CONSTANT = String.raw`(?:HUNDREDFOLD_SESSION_(?:ID|CAPABILITY)_ENV)`;
const BY_HAND: readonly RegExp[] = [
  // `env.X = id`, `env["X"] = id`, `env[X_ENV] = id`
  new RegExp(String.raw`(?:\.${NAME}|\[\s*(?:["']${NAME}["']|${CONSTANT})\s*\])\s*=(?!=)`, "g"),
  // `{ X: id }`, `{ "X": id }`, `{ [X_ENV]: id }`
  new RegExp(String.raw`(?<![.\w$])(?:["']?${NAME}["']?|\[\s*${CONSTANT}\s*\])\s*:(?!:)`, "g"),
  // `export X=...` in a shell fragment, and `setEnv(env, "SESSION_ID", ...)`
  new RegExp(String.raw`export ${NAME}=`, "g"),
  /setEnv\([^)]*["']SESSION_(?:ID|CAPABILITY)["']/g,
];

/** The helper, and the places that set both on a `hundredfold` server's own spec or copy both from it. */
const ALLOWED: Record<string, number> = {
  "sessions/identity-env.ts": 2,
  "mcp/identity.ts": 2,
  "engines/pi-mcp.ts": 2,
  "engines/grok-mcp.ts": 2,
  "engines/antigravity-mcp.ts": 2,
};

const handSet = (source: string): number => BY_HAND.reduce((found, pattern) => found + (source.match(pattern)?.length ?? 0), 0);

function sources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(file);
    return /\.(?:ts|mts|js|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [file] : [];
  });
}

describe("a session's id is set through sessionIdentityEnv alone", () => {
  it("finds the ways of setting it by hand", () => {
    for (const source of [
      "env.HUNDREDFOLD_SESSION_ID = id;",
      'env["HUNDREDFOLD_SESSION_CAPABILITY"] = proof;',
      "env[HUNDREDFOLD_SESSION_ID_ENV] = id;",
      "remoteEnv: { HUNDREDFOLD_HOME: home, HUNDREDFOLD_SESSION_ID: id },",
      "{ [HUNDREDFOLD_SESSION_ID_ENV]: id }",
      "lines.push(`export HUNDREDFOLD_SESSION_ID=${id}`);",
      'setEnv(env, "SESSION_ID", id);',
    ]) expect(handSet(source), source).toBe(1);
    for (const source of ["const id = process.env.HUNDREDFOLD_SESSION_ID;", "env[HUNDREDFOLD_SESSION_ID_ENV]?.trim() === sessionId", "if (env.HUNDREDFOLD_SESSION_ID === id) {}"]) {
      expect(handSet(source), source).toBe(0);
    }
  });

  it("no other source sets it", () => {
    const found = Object.fromEntries(sources(SRC)
      .map((file) => [path.relative(SRC, file).split(path.sep).join("/"), handSet(fs.readFileSync(file, "utf-8"))] as const)
      .filter(([, count]) => count > 0));
    expect(found).toEqual(ALLOWED);
  });
});
