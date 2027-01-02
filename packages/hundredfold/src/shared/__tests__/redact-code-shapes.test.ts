import { describe, expect, it } from "vitest";
import { redactLargeText, redactText } from "../redact.js";

const VALUE = "fixtureToken123456";
const ESC = "\u001b";
const BEL = "\u0007";

/** A text as written, in a JSON string, and in a JSON string inside one. */
function encodings(text: string): string[] {
  return [text, JSON.stringify({ out: text }), JSON.stringify({ a: JSON.stringify({ out: text }) })];
}

/** Hidden in every encoding, also in a text long enough to be read in chunks, and what was JSON stays so. */
function expectHidden(text: string): void {
  for (const encoded of encodings(text)) {
    const out = redactText(encoded);
    expect(out, encoded).not.toContain(VALUE);
    expect(redactLargeText(`${encoded}${" ".repeat(40_000)}`), encoded).not.toContain(VALUE);
    if (encoded !== text) expect(() => JSON.parse(out), out).not.toThrow();
  }
}

describe("a cookie's quote that is not closed in a string of JSON", () => {
  it.each(["Cookie", "Set-Cookie"])("hides no more than the string, after %s:", (name) => {
    const out = redactText(JSON.stringify({ out: `${name}: sid=' ${VALUE}`, exit: 0 }));
    expect(out).toBe(JSON.stringify({ out: `${name}: sid='[REDACTED]`, exit: 0 }));
  });

  it("keeps the string that ends a list, and one followed by a key", () => {
    const value = { lines: [`Cookie: sid=' ${VALUE}`], note: "kept" };
    for (const space of [undefined, 2]) {
      const out = redactText(JSON.stringify(value, null, space));
      expect(JSON.parse(out)).toEqual({ lines: ["Cookie: sid='[REDACTED]"], note: "kept" });
    }
  });

  it("reads a cookie header in a field after it", () => {
    const out = redactText(JSON.stringify({ a: "Cookie: sid='", b: `Cookie: sid=${VALUE}`, c: "it's" }));
    expect(out).not.toContain(VALUE);
    expect(JSON.parse(out)).toHaveProperty("c", "it's");
  });

  it("still takes the whole value, quotes too, in a text that is no JSON", () => {
    for (const text of [`Cookie: sid='a"${VALUE}'`, `curl -H "Cookie: sid='a" ${VALUE}`, `Cookie: sid='a"}${VALUE}`]) {
      expect(redactText(text), text).not.toContain(VALUE);
    }
  });
});

describe("the bracket of a terminal code at the end of an assigned value", () => {
  it.each([`${ESC}(B${ESC}[m`, `${ESC}(B`, `${ESC}[K`])("keeps the line after it, with %j", (code) => {
    const out = redactText(JSON.stringify({ out: `export API_TOKEN=${VALUE}${code}\nkept line` }));
    expect(JSON.parse(out)).toEqual({ out: "export API_TOKEN=[REDACTED]\nkept line" });
  });
});

describe("terminal codes alone, or with no bracket, in an assigned value", () => {
  const codes = [`${ESC}7`, `${ESC}=`, "\u000f", `${ESC}]0;t${BEL}`, `${ESC}(B`, `${ESC}[3C`];

  it.each(codes)("keeps the JSON that ends after %j", (code) => {
    const out = redactText(JSON.stringify({ out: `export API_TOKEN=${code}\n`, exit: 0 }));
    expect(JSON.parse(out)).toEqual({ out: "export API_TOKEN=[REDACTED]\n", exit: 0 });
  });

  it.each(codes)("keeps the line after a value that ends in %j", (code) => {
    const out = redactText(JSON.stringify({ out: `export API_TOKEN=${VALUE}${code}\nkept line`, exit: 0 }));
    expect(JSON.parse(out)).toEqual({ out: "export API_TOKEN=[REDACTED]\nkept line", exit: 0 });
  });

  it.each(codes)("still hides a value on the line after %j alone", (code) => {
    const out = redactText(JSON.stringify({ out: `export API_TOKEN=${code}\n${VALUE}`, exit: 0 }));
    expect(out).not.toContain(VALUE);
    expect(JSON.parse(out)).toHaveProperty("exit", 0);
  });
});

describe("a terminal sequence that only a wider reading takes", () => {
  it.each([
    ["a written `\\e` with one character", `\\e7password\\e8: ${VALUE}`],
    ["a cursor move for a space", `mysql --password${ESC}[1C${VALUE}`],
    ["a cursor move among colour codes", `mysql --password${ESC}[0m${ESC}[1C${ESC}[1m${VALUE}`],
    ["a written cursor move", `mysql --password\\e[1C${VALUE}`],
    ["a cursor move written with a capital E", `mysql --password\\E[1C${VALUE}`],
    ["a cursor move written with a capital hex digit", `mysql --password\\x1B[1C${VALUE}`],
    ["a cursor move written by a code with a capital", `mysql --password\\u001B[1C${VALUE}`],
    ["a title with a quote", `${ESC}]0;say "hi"${BEL}password: ${VALUE}`],
    ["a link address with a backslash", `pass${ESC}]8;;file://h.test/a\\b${BEL}word${ESC}]8;;${BEL}: ${VALUE}`],
    ["a link address with a letter that JSON can write by its code", `pass${ESC}]8;;file://h.test/a\u00e9${BEL}word${ESC}]8;;${BEL}: ${VALUE}`],
  ])("hides the value after %s", (_what, text) => {
    expectHidden(text);
  }, 30_000);

  it("hides it after a link address written with a code for a letter", () => {
    const link = `pass${ESC}]8;;file://h.test/a\u00e9${BEL}word${ESC}]8;;${BEL}: ${VALUE}`;
    const encoded = JSON.stringify({ out: link }).replaceAll("\u00e9", "\\u00e9");
    const out = redactText(encoded);
    expect(out).not.toContain(VALUE);
    expect(() => JSON.parse(out)).not.toThrow();
  });

  it("keeps a path that holds `\\e`, and the lines after a hidden value", () => {
    const path = "saved to C:\\dev\\env\\e7 and D:\\e\\cache";
    expect(redactText(path)).toBe(path);
    const out = redactText(JSON.stringify({ out: `${ESC}]0;say "hi"${BEL}password: ${VALUE}\nkept line one\nkept line two` }));
    expect(out).not.toContain(VALUE);
    expect((JSON.parse(out) as { out: string }).out).toContain("\nkept line one\nkept line two");
  });

  it.each([
    ["sequences that never end", `${ESC}]0;x"y\\`],
    ["written ones that never end", "\\u001b]0;x\\\\y\\u00e9"],
    ["written ones after pairs of backslashes", "\\\\\\\\e]x"],
    ["one long written title", `\\\\u00e9`],
    ["cursor moves", `${ESC}[1C`],
    ["written one-character sequences", "\\e7"],
    ["cookie quotes in strings", `"Cookie: a='",`],
  ])("reads a long line of %s in time", (_what, unit) => {
    const text = `["\\u001b]0;${unit.repeat(Math.ceil(400_000 / unit.length))} password: x"]`;
    const started = performance.now();
    redactText(text);
    redactLargeText(text);
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 30_000);
});
