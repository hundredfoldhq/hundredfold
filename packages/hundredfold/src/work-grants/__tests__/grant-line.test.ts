import { describe, expect, it } from "vitest";
import { evaluateCommandPolicy } from "../../shared/command-policy.js";
import { grantAt, grantRunIn, unquote } from "../grant-line.js";
import { readShellLine } from "../shell-line.js";

/** One command's words as written, quotes kept, the way the command policy hands them over. */
const words = (command: string): string[] => command.match(/'[^']*'|"[^"]*"|[^ ]+/g)!;

describe("a grant run in a command", () => {
  it.each([
    "hundredfold grant run -- pnpm test",
    "/usr/bin/node /opt/app/bin/hundredfold.js grant run -- pnpm test",
    "hundredfold -i sandbox grant run -- pnpm test",
    "npx -y hundredfold grant run -- pnpm test",
    "bun /opt/app/bin/hundredfold.js grant run -- pnpm test",
    "bun x hundredfold grant run -- pnpm test",
    "timeout -s INT 60 hundredfold grant run -- pnpm test",
    "CI=1 nice -n 10 'hundredfold' grant run -- pnpm test",
  ])("is found in %j", (command) => {
    expect(grantRunIn(words(command))).toEqual({ command: ["pnpm", "test"], script: null });
  });

  it.each(["echo hundredfold grant run -- x", "grep -r hundredfold grant", "hundredfold grant list", "hundredfold status"])(
    "is not found in %j",
    (command) => {
      expect(grantRunIn(words(command))).toBeUndefined();
    },
  );

  it("takes the line of --shell, in either spelling, and skips options that take a value", () => {
    expect(grantRunIn(words("hundredfold grant run --cpus 4 --wait 5m --shell 'pnpm test | tail'"))).toEqual({ command: [], script: "pnpm test | tail" });
    expect(grantRunIn(words("hundredfold grant run --auto --time=1h --shell=make"))?.script).toBe("make");
    expect(grantRunIn(words("hundredfold grant run --time 1h cargo test"))?.command).toEqual(["cargo", "test"]);
  });

  it("says where grant stands", () => {
    expect(grantAt(words("hundredfold grant check"))).toBe(1);
    expect(grantAt(words("hundredfold start"))).toBe(-1);
  });

  it.each([["'it'\\''s'", "it's"], ['"a \\"b\\" $c"', 'a "b" $c'], ["a\\ b", "a b"], ["$'a\\nb'", "a\nb"]])("unquotes %j", (word, plain) => {
    expect(unquote(word)).toBe(plain);
  });

  it("lets the command policy see inside, however the grant is started", () => {
    for (const start of ["bun /opt/app/bin/hundredfold.js", "bun x hundredfold", "timeout -s INT 60 hundredfold"]) {
      expect(evaluateCommandPolicy(`${start} grant run --shell 'rm -rf /'`).action, start).toBe("block");
    }
    expect(readShellLine("echo ok")).toEqual([["echo", "ok"]]);
  });
});
