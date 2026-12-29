import { describe, expect, it } from "vitest";
import { redactLargeText, redactText, redactToolInput } from "../redact.js";
import { redactedInputStart, redactToolDelta, toolStartDetail } from "../tool-detail.js";

const NAMES = ["--access-token", "--auth-token", "--client-secret", "--db-password"];

describe.each(NAMES)("the value of %s", (name) => {
  it.each([
    `tool ${name} zz1`,
    `tool ${name}=zz1 --host db`,
    `tool ${name} "two zz1" --host db`,
    `tool ${name} 'two zz1'`,
    `tool "${name}" zz1`,
    `tool ${name} \\\n  zz1`,
    `tool ${name.toUpperCase()} zz1`,
    // Unquoted, a shell's operators are part of what was typed as the value, as for `--token`.
    `tool ${name} 12&zz1`,
    `tool ${name} ab|zz1`,
    `tool ${name} (zz1)`,
    JSON.stringify({ command: `tool ${name} zz1` }),
    JSON.stringify({ command: `tool ${name} "two zz1"` }),
    JSON.stringify(["tool", name, "zz1"]),
    `run(["tool", '${name}', 'zz1'])`,
  ])("is hidden in %j", (text) => {
    const shown = redactText(text);
    expect(shown).not.toContain("zz1");
    expect(shown).toContain("[REDACTED]");
  });

  it("is hidden in a structured list, as an item of its own, glued to the option, or a number", () => {
    expect(redactToolInput({ cmd: ["tool", name, "zz1"] })).toEqual({ cmd: ["tool", name, "[REDACTED]"] });
    expect(redactToolInput({ cmd: ["tool", `${name}=two zz1`] })).toEqual({ cmd: ["tool", `${name}=[REDACTED]`] });
    expect(redactToolInput({ cmd: ["tool", name, 12345] })).toEqual({ cmd: ["tool", name, "[REDACTED]"] });
  });

  it("is hidden where a long text is read in parts", () => {
    // Every offset of the option around the size of one part, so that some put the end of a part between it and its value.
    for (let pad = 32_768 - name.length - 8; pad <= 32_768 + 8; pad += 1) {
      const text = `${"x ".repeat(pad >> 1)}${"y".repeat(pad % 2)} ${name} zz1 ${"w ".repeat(40)}`;
      expect(redactLargeText(text), `padded by ${pad}`).not.toContain("zz1");
    }
  });

  it("keeps a header's token hidden where the header follows the option", () => {
    const shown = redactText(`tool ${name} Authorization: Bearer zz1abcdefgh`);
    expect(shown).not.toContain("zz1");
  });

  it("leaves a valid JSON string valid", () => {
    const shown = redactText(JSON.stringify({ command: `tool ${name} "a zz1" && ls`, then: "ls" }));
    expect(JSON.parse(shown)).toMatchObject({ then: "ls" });
  });

  it("leaves an option that follows it in a list, where it has no value", () => {
    expect(redactToolInput({ cmd: ["tool", name, "--host", "db"] })).toEqual({ cmd: ["tool", name, "--host", "db"] });
  });
});

describe.each(NAMES)("a quoted value of %s that runs over a line break", (name) => {
  const cases: [string, string][] = ["\n", "\r\n"].flatMap((br): [string, string][] => [
    [`tool ${name} "one${br}two zz1" --host db`, `tool ${name} [REDACTED] --host db`],
    [`tool ${name}="one${br}two zz1" --host db`, `tool ${name}=[REDACTED] --host db`],
    [`tool ${name} 'one${br}two zz1' --host db`, `tool ${name} [REDACTED] --host db`],
    [`tool ${name}='one${br}${br}two${br}zz1' --host db`, `tool ${name}=[REDACTED] --host db`],
    [`tool ${name} "${br}zz1" --host db`, `tool ${name} [REDACTED] --host db`],
    [`tool ${name}="it's${br}two zz1" --host db`, `tool ${name}=[REDACTED] --host db`],
    [`tool ${name}=abc"one${br}two zz1"'${br}zz1' --host db`, `tool ${name}=[REDACTED] --host db`],
    [`tool "${name}=one${br}two zz1" --host db`, `tool "${name}=[REDACTED]" --host db`],
    [`sh -c "cd x${br}tool ${name}='one${br}two zz1' --host db" && ls`, `sh -c "cd x${br}tool ${name}=[REDACTED] --host db" && ls`],
    [`sh -c "tool ${name}=\\"one${br}two zz1\\" --host db" && ls`, `sh -c "tool ${name}=[REDACTED] --host db" && ls`],
  ]);

  it.each(cases)("is hidden up to its closing quote in %j", (text, shown) => {
    expect(redactText(text)).toBe(shown);
  });

  it.each(cases)("is hidden in the card and the live summary line of %j", (command, shown) => {
    expect(toolStartDetail({ command })?.input).toEqual({ command: shown });
    expect(redactToolDelta({ type: "tool_use", content: `bash: ${command}` }).content).toBe(`bash: ${shown}`);
  });

  it("is hidden where a long text is read in parts, one of which ends inside it", () => {
    const value = Array.from({ length: 40 }, (_, i) => `zz1 part ${i}`).join("\n");
    // Every offset at which the end of a part can fall in the value, or in what is read again around it.
    for (let pad = 32_768 - value.length - 64; pad <= 32_768 + 8; pad += 5) {
      const text = `${"x ".repeat(pad >> 1)}${"y".repeat(pad % 2)} ${name}="${value}" --host db ${"w ".repeat(1_500)}`;
      const shown = redactLargeText(text);
      expect(shown, `padded by ${pad}`).not.toContain("zz1");
      expect(shown, `padded by ${pad}`).toContain(`${name}=[REDACTED] --host db `);
    }
  });

  it("is hidden where it is longer than such a part", () => {
    expect(redactLargeText(`tool ${name} "${"zz1 line\n".repeat(9_000)}" --host db`)).toBe(`tool ${name} [REDACTED] --host db`);
  });

  it.each([
    `{"a":"x ${name} ","b":1}`,
    `{\n  "a": "x ${name} ",\n  "b": 1,\n  "c": "d"\n}`,
    `{"a":"x ${name} "}\n{"b":"y"}`,
    `const a = "x ${name} ";\nconst b = "y";`,
    `const a = 'x ${name} ';\nconst b = 'y';`,
    `echo "one\nx ${name} "\nls "b"`,
  ])("is not read from a quote that ends the string around the option, as in %j", (text) => {
    expect(redactText(text)).toBe(text);
  });

  it("is not read from the apostrophe of a contraction", () => {
    expect(redactText(`${name} isn't needed.\nIt's fine`)).toContain("\nIt's fine");
  });

  it("does not take the text that another rule goes by", () => {
    // By a stray quote, the value runs over the `curl` which tells that the `-U` after it takes a password.
    const text = `set ${name} 'x\ncurl 'http://db.invalid -U me:zz1`;
    expect(redactText(text)).not.toContain("zz1");
  });
});

describe.each(NAMES)("a value of %s, quoted as a shell quotes any text", (name) => {
  /** Values that hold what else ends a word, a command or a string. */
  const values = ["zz1;", "zz1\\", "&zz1", "|zz1", "a && zz1", "a; zz1", "it's zz1", 'say "zz1', "a'|zz1", "a'(zz1", "'zz1", "one\ntwo zz1", "\r\nit's\r\nzz1", "}, zz1"];
  const single = (text: string, splice = `'\\''`): string => `'${text.replaceAll("'", splice)}'`;
  const double = (text: string): string => `"${text.replace(/[\\"$`]/g, "\\$&")}"`;
  const before = ["tool", `curl -d '{\n "a": 1\n}' http://h && tool`, 'git commit -m "a\n\nb" && tool', "echo hi\ntool"];
  const commands = values.flatMap((value) =>
    before.flatMap((start) => [" ", "="].flatMap((sep) => [single(value), double(value)].map((word) => [`${start} ${name}${sep}${word} --host db`, `${start} ${name}${sep}[REDACTED] --host db`]))),
  );

  it("is hidden whole, and what stands around it stays", () => {
    for (const [command, shown] of commands) expect(redactText(command)).toBe(shown);
  });

  it("is hidden in a command that `bash -lc` runs, in either way of writing its quotes", () => {
    for (const [command] of commands) {
      for (const splice of [`'\\''`, `'"'"'`]) expect(redactText(`/bin/bash -lc ${single(command, splice)}`), command).not.toContain("zz1");
    }
  });

  it("is hidden in a command that JSON holds, which stays valid", () => {
    for (const [command] of commands) {
      const shown = redactText(JSON.stringify({ command, then: "ls" }));
      expect(shown, command).not.toContain("zz1");
      expect(JSON.parse(shown), command).toMatchObject({ then: "ls" });
      expect(redactedInputStart({ command }, 400), command).not.toContain("zz1");
    }
  });

  it.each(['# say "hi\n', "# it's 'x\n", "echo 'a\n", "# 5\" disk\n", "# don't\n"])("ends with its own string after a quote left open on an earlier line: %j", (before) => {
    for (const quote of ['"', "'"]) {
      const list = (value: string): string => `${before}run([Qtool", "${name}=${value}Q, Q--hostQ, QdbQ]);\nnext(QthenQ);`.replaceAll('"', "Q").replaceAll("Q", quote);
      const word = (value: string): string => `${before}x = Qtool ${name} ${value}Q; y = QthenQ`.replaceAll("Q", quote);
      for (const text of [list, word]) expect(redactText(text("zz1")).slice(before.length)).toBe(text("[REDACTED]").slice(before.length));
    }
  });

  it("does not run past the string that the option stands in", () => {
    const text = JSON.stringify([{ a: `x ${name} '` }, { b: "it's", c: `x ${name} '\\''` }, { d: "'\\''" }]);
    expect(JSON.parse(redactText(text))).toMatchObject([{}, { b: "it's" }, {}]);
  });

  it("is read in linear time", () => {
    for (const part of [`${name} '\\'' '"'"' `, `sh -c '${name} '\\''`, ` '${name} '\\'' x`, `${name} isn't\n`]) {
      const time = (length: number): number => {
        const text = part.repeat(Math.ceil(length / part.length));
        const start = performance.now();
        redactText(text);
        return performance.now() - start;
      };
      time(20_000);
      expect(time(80_000), part).toBeLessThan(10 * Math.max(time(20_000), 20));
    }
  });
});

describe("options that only look like a secret's", () => {
  it.each([
    "tool --token-count 5",
    "tool --access-token-ttl 60",
    "tool --auth-token-type jwt",
    "tool --client-secret-file /run/app/key",
    "tool --db-password-file /run/app/key",
    "tool --db-port 5432",
  ])("leaves %j", (text) => {
    expect(redactText(text)).toBe(text);
  });
});

describe("a short input's excerpt", () => {
  it("hides what only the list it stands in tells", () => {
    expect(redactedInputStart({ args: ["--access-token", 1234567] }, 200)).not.toContain("1234567");
    expect(redactedInputStart({ args: ["--db-password=two zz1"] }, 200)).not.toContain("zz1");
  });
});
