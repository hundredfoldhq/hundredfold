import { describe, expect, it } from "vitest";
import { redactLargeText, redactText } from "../redact.js";
import { redactedStart } from "../tool-detail.js";

/** Padding that makes a text long enough to be redacted in parts, with nothing in it to hide. */
const PADDING = `\n${"word ".repeat(8_000)}`;
/** A backslash, as the shell text has it. */
const B = "\\";

/** `input` comes out as `expected`, on its own and in a long text, with either kind of line break. */
function expectRedacted(input: string, expected: string): void {
  for (const lineBreak of ["\n", "\r\n"]) {
    const text = input.replaceAll("\n", lineBreak);
    const want = expected.replaceAll("\n", lineBreak);
    expect(redactText(text)).toBe(want);
    expect(redactLargeText(text + PADDING)).toBe(want + PADDING);
  }
}

describe("a quoted secret that runs over a line break", () => {
  it.each([
    [`DB_PASSWORD="one\ntwo zz1" ls`, "DB_PASSWORD=[REDACTED] ls"],
    [`export API_TOKEN='one\ntwo zz1'`, "export API_TOKEN=[REDACTED]"],
    [`TOKEN="one\ntwo zz1";echo ok`, "TOKEN=[REDACTED];echo ok"],
    [`password: "one\ntwo zz1"`, "password: [REDACTED]"],
    [`password: "one\ntwo zz1",\nother: 2`, "password: [REDACTED],\nother: 2"],
    [`--token=abc"one\ntwo zz1"`, "--token=[REDACTED]"],
    [`tool "--token=one\ntwo zz1"`, `tool "--token=[REDACTED]"`],
    [`sh -c "tool --token=${B}"one\ntwo zz1${B}" x"`, `sh -c "tool --token=[REDACTED] x"`],
    [`--token=$'one\ntwo zz1'`, "--token=[REDACTED]"],
    [`tool "--token" "one\ntwo zz1"`, `tool "--token" [REDACTED]`],
    [`--token "one\ntwo zz1"`, "--token [REDACTED]"],
    [`["--db-password", "one\ntwo zz1"]`, `["--db-password", "[REDACTED]"]`],
    [`["--token", "one\ntwo zz1"]`, `["--token", "[REDACTED]"]`],
    [`bash -lc 'curl --oauth2-bearer '${B}''one\ntwo zz1'${B}'' h.test'`, `bash -lc 'curl --oauth2-bearer '${B}''[REDACTED]'${B}'' h.test'`],
  ])("is hidden through its closing quote: %j", expectRedacted);
});

describe("a secret in quoting that hides only its start", () => {
  it.each([
    ["a splice around an operator", `bash -lc 'curl --oauth2-bearer '${B}''zz1;x'${B}'' h.test'`, `bash -lc 'curl --oauth2-bearer '${B}''[REDACTED]'${B}'' h.test'`],
    ["a splice around an apostrophe", `bash -lc 'curl --oauth2-bearer '${B}''a'${B}''|zz1'${B}'' h.test'`, `bash -lc 'curl --oauth2-bearer '${B}''[REDACTED]'${B}'' h.test'`],
    ["an ANSI-C quoted apostrophe", `tool --token $'it${B}'s zz1' x`, "tool --token [REDACTED] x"],
    ["a command substitution with quotes", `tool --token "$(echo "a b") zz1" x`, "tool --token [REDACTED] x"],
    ["a command substitution with a format", `tool --token "$(printf '%s' "a zz1")" x`, "tool --token [REDACTED] x"],
    ["an escaped quote earlier in the command", `echo ${B}"; tool --token "a${B}"b zz1" x`, `echo ${B}"; tool --token [REDACTED] x`],
    ["an option name in quotes", `tool "--token" "zz1"`, `tool "--token" "[REDACTED]"`],
    ["another option name in quotes", `tool "--password" "zz1" --host db`, `tool "--password" "[REDACTED]" --host db`],
  ])("is hidden: %s", (_name, input, expected) => expectRedacted(input, expected));

  it.each(["--db-password", "--token", "--password"])("is hidden after an escaped line continuation: %s", (option) => {
    expectRedacted(`sh -c "tool ${option} ${B}${B}\n  ${B}"zz1${B}" --host db"`, `sh -c "tool ${option} [REDACTED]\n  ${B}"[REDACTED]${B}" --host db"`);
  });

  it.each([
    [`tool "--db-password" ";zz1"`, `tool "--db-password" [REDACTED]`],
    [`tool "--db-password" " zz1"`, `tool "--db-password" [REDACTED]`],
    [`tool "--token" ";zz1"`, `tool "--token" [REDACTED]`],
    [`tool --oauth2-bearer " zz1"`, `tool --oauth2-bearer [REDACTED]`],
    [`tool --db-password=abc" zz1"`, "tool --db-password=[REDACTED]"],
    [`tool --token=abc" zz1"`, "tool --token=[REDACTED]"],
  ])("is hidden after a string of several lines that ends on its line: %j", (command, expected) => {
    expectRedacted(`echo "a\nb"; ${command}`, `echo "a\nb"; ${expected}`);
  });
});

describe("a secret after a line break that a string writes", () => {
  it.each(["--db-password", "--token", "--password", "--oauth2-bearer"])("is hidden: %s", (option) => {
    for (const written of [`${B}n`, `${B}r${B}n`]) {
      for (const quote of [`"`, "'"]) {
        const command = (value: string) => `tool ${option}${written}${quote}${value}${quote} x`;
        expect(redactText(command("zz1"))).toBe(command("[REDACTED]"));
        expect(redactLargeText(command("zz1") + PADDING)).toBe(command("[REDACTED]") + PADDING);
      }
    }
  });

  it.each([1, 2])("is hidden in JSON written %i deep", (depth) => {
    const written = (value: string) => {
      let text = `tool --token\n"${value}" x`;
      for (let at = 0; at < depth; at += 1) text = JSON.stringify({ out: text, k: "keep" });
      return text;
    };
    expect(redactText(written("zz1"))).toBe(written("[REDACTED]"));
  });

  it.each([
    `log("usage: --token${B}n" + more + "end");`,
    `log("usage: --token${B}n", more, "end");`,
    `const help = "  --token${B}n"\n  + "the token";`,
    `print('set --token${B}n'.format('x'))`,
  ])("is not read from the quote that ends the string: %j", (text) => {
    expect(redactText(text)).toBe(text);
  });
});

describe("a quote that ends the string around a name", () => {
  const BEFORE = ["", 'echo "a\nb"; ', 'say "\n', "it isn't\n", "size 5' x\n"];
  // Not `--token` or `--password`: the rule for their plain values reads the next quote as closing one, here as before.
  const NAMES = ["PASSWORD=", "export API_TOKEN=", "password: "];
  // Behind a string of several lines, or a stray quote, the options' own rules already take some of these.
  const OPTIONS = ["--db-password ", "--oauth2-bearer "];
  const AROUND: Record<string, (name: string) => string> = {
    code: (name) => `const a = "x ${name}";\nconst b = "y";`,
    concatenated: (name) => `const a = "x ${name}" + v;\nconst b = "y";`,
    "single quotes": (name) => `const a = 'x ${name}';\nconst b = 'y';`,
    "a call": (name) => `log("x ${name}", v);\nlog("y");`,
    "pretty JSON": (name) => JSON.stringify({ a: `x ${name}`, b: "y", c: [1, "z"] }, null, 2),
    JSONL: (name) => `{"a":"x ${name}","b":"y"}\n{"a":"q","b":"r"}`,
    "a search": (name) => `grep '${name}"' notes.txt\necho "done"`,
    "a search in double quotes": (name) => `grep "${name}'" notes.txt\necho 'done'`,
    "a line written out": (name) => `echo "${name}" >> f\necho "next"`,
  };

  it.each(Object.keys(AROUND))("is not read as opening a value in %s", (shape) => {
    for (const before of BEFORE) {
      // An assignment that ends a string of one JSON line is read on into the next, here as before.
      const names = before === "" ? [...NAMES, ...OPTIONS] : NAMES;
      for (const name of shape === "JSONL" ? names.filter((n) => !n.endsWith("=")) : names) {
        const text = before + AROUND[shape](name);
        expect(redactText(text), JSON.stringify(text)).toBe(text);
      }
    }
  });

  it.each(['say "\n', "it isn't\n", "size 5' x\n"])("still hides a value after %j", (before) => {
    expectRedacted(`${before}DB_PASSWORD="one\ntwo zz1" ls`, `${before}DB_PASSWORD=[REDACTED] ls`);
  });
});

describe("a quote that was never closed", () => {
  const LOG = "a line of the log\n".repeat(3);

  it.each([
    ["a later string", `password: "abc\n${LOG}say "hello" end`, `password: [REDACTED]\n${LOG}say "hello" end`],
    ["a later call", `API_KEY="abc\n${LOG}foo("bar")\nmore`, `API_KEY=[REDACTED]\n${LOG}foo("bar")\nmore`],
    ["an apostrophe", `password: 'abc\n${LOG}it's done`, `password: [REDACTED]\n${LOG}it's done`],
    ["a later line's key", 'password: "abc\nuser: "bob"\nnext: stays\nhost: "x"', 'password: [REDACTED]\nuser: "bob"\nnext: stays\nhost: "x"'],
    ["a cut line of a search", 'src/a.ts:1:  password: "abcdef...\nsrc/b.ts:9:  const user = "bob";', 'src/a.ts:1:  password: [REDACTED]\nsrc/b.ts:9:  const user = "bob";'],
  ])("hides its own line, not up to %s", (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
    expect(redactLargeText(input + PADDING)).toBe(expected + PADDING);
  });

  it("hides its own line, however far off the next quote is", () => {
    const text = `password: "abc\n${LOG.repeat(1_000)}end " x`;
    expect(redactText(text)).toBe(text.replace(`"abc`, "[REDACTED]"));
  });

  it.each([";", "|", "&&", ")"])("leaves the command after curl's token in splices: %s", (operator) => {
    const command = (token: string) => `bash -lc 'curl --oauth2-bearer '${B}''${token}'${B}''${operator}echo keep; grep '${B}''x'${B}'' f'`;
    expect(redactText(command("zz1"))).toBe(command("[REDACTED]"));
  });

  it("reads a list item of millions of escapes without failing", () => {
    expect(() => redactText(`["--token", "${`${B}"`.repeat(3_500_000)}\nx"]`)).not.toThrow();
  }, 60_000);
});

describe("the start of a long text", () => {
  const BODY = "zz1 line\n".repeat(4_000);

  it.each(['DB_PASSWORD="one\n', "export API_TOKEN='one\n", 'password: "one\n', 'tool --token "one\n', 'tool --db-password "one\n', 'tool "--token" "one\n', '["--token", "one\n'])("shows nothing of a value that runs past the part read: %j", (head) => {
    expect(redactedStart(`${head}${BODY}${head.includes("'") ? "'" : '"'}\nafter`, 500)).not.toContain("zz1");
  });

  it("is not shown where the part read for it ends in a backslash", () => {
    const head = 'tool --token "one\n';
    // The preview reads 1,524 characters for a 500 character one.
    const text = `${head}${"zz1 line\n".repeat(100)}${"z".repeat(1_523 - head.length - 900)}${B}${BODY}"\nafter`;
    expect(redactedStart(text, 500)).not.toContain("zz1");
  });

  it("is not cut short by a quote that is never closed", () => {
    for (const later of ["", `say "hello"\n`]) {
      const text = `The API_KEY="unset warning\n${"line of output\n".repeat(4_000)}${later}`;
      expect(redactedStart(text, 500)).toBe(text.replace(`"unset`, "[REDACTED]").slice(0, 500));
    }
  });

  it("is unchanged where no value is left open", () => {
    const text = `it's a log\n${"line of output\n".repeat(4_000)}`;
    expect(redactedStart(text, 500)).toBe(text.slice(0, 500));
  });
});
