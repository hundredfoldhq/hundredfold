import { describe, expect, it } from "vitest";
import { redactLargeText, redactText } from "../redact.js";

const VALUE = "fixtureToken123456";
const FILES = "a.ts\nb.ts\nc.ts\n";

/** A text in a JSON string, and in JSON strings one and two deeper, also in a list and indented. */
function encodings(text: string): string[] {
  const once = JSON.stringify({ out: text });
  const twice = JSON.stringify({ a: once });
  return [once, twice, JSON.stringify({ b: twice }), JSON.stringify([text]), JSON.stringify(text), JSON.stringify({ out: text }, null, 2)];
}

/** Both ways of redacting `text`, the second read in chunks. */
function redactions(text: string): string[] {
  return [redactText(text), redactLargeText(`${text}${" ".repeat(40_000)}`).trimEnd()];
}

const BEFORE_A_LINE_END = [
  `curl -u me:${VALUE}`,
  `curl -vu me:${VALUE}`,
  `curl -U me:${VALUE}`,
  `curl --user=me:${VALUE}`,
  `curl -ume:${VALUE}`,
  `curl -u "me:${VALUE}"`,
  `Authorization: Bearer ${VALUE}`,
  `> Authorization: Bearer ${VALUE}`,
  `Proxy-Authorization: Basic ${VALUE}`,
  `> Proxy-Authorization: Basic ${VALUE}`,
  `x-api-key: ${VALUE}`,
  `> x-api-key:${VALUE}`,
  `run --client-secret "${VALUE}"`,
  `run --client-secret "two words ${VALUE}"`,
  `run --client-secret ${VALUE}`,
  `run --password=${VALUE}`,
  `curl --oauth2-bearer ${VALUE}`,
];

function expectOnlyValueHidden(text: string): void {
  for (const shown of redactions(text)) {
    expect(shown, text).not.toContain(VALUE);
    for (const file of ["a.ts", "b.ts", "c.ts"]) expect(shown, text).toContain(file);
  }
}

describe("a value that is taken up to a space, before a line break that a JSON string writes", () => {
  it.each(BEFORE_A_LINE_END)("ends at the break: %s", (head) => {
    const written = [`$ ${head}`, head, `\x1b[32m$ ${head}\x1b[0m`, `${head}\x1b[0m`, `x\n${head}`];
    for (const encoded of written.flatMap((line) => encodings(`${line}\n${FILES}`))) expectOnlyValueHidden(encoded);
  });

  it("keeps thousands of lines in a long text", () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `file${i}.ts\n`).join("");
    const shown = redactLargeText(JSON.stringify({ out: `$ curl -u me:${VALUE}\n${lines}` }));
    expect(shown).not.toContain(VALUE);
    expect(shown.match(/file\d+\.ts/g)).toHaveLength(3000);
  });

  it("still hides a secret on a following line that has no space before it", () => {
    const next = ["AKIAABCDABCDABCD1234", `password=${VALUE}`, `Authorization: Bearer ${VALUE}`, `ghp_${VALUE}`, `curl -u me:${VALUE}`];
    for (const encoded of next.flatMap((line) => encodings(`curl -u me:first\na.ts\n${line}\n`))) {
      for (const shown of redactions(encoded)) {
        expect(shown, encoded).not.toContain(VALUE);
        expect(shown, encoded).not.toContain("AKIAABCD");
      }
    }
  });
});

describe("a value that goes on over what looks like a line break", () => {
  const TAIL = "secondHalf9876";
  const GOES_ON = [
    // A literal backslash and `n` in the value, as a password or a Windows path can have.
    `curl -u me:pa\\n${TAIL}`,
    `curl -u me:C:\\new\\${TAIL}`,
    `x-api-key: pa\\n${TAIL}`,
    `run --client-secret pa\\r\\n${TAIL}`,
    // The shell joins the next line to it.
    `curl -u me:pa\\\n${TAIL}`,
    `Authorization: Bearer pa\\\n${TAIL}`,
    // It is quoted, so the break is a part of it.
    `curl -u "me:pa\n${TAIL}"`,
    `run --client-secret "pa\n${TAIL}"`,
  ];

  it.each(GOES_ON)("is hidden whole: %j", (text) => {
    for (const encoded of [text, ...encodings(text)]) {
      for (const shown of redactions(encoded)) expect(shown, encoded).not.toContain(TAIL);
    }
  });

  it("is hidden whole in text that is no JSON, where the break can be two characters of it", () => {
    for (const text of [
      `curl -u me:pa\\n${TAIL}`,
      `echo "curl -u me:pa\\n${TAIL}"`,
      `sh -c "run --client-secret pa\\n${TAIL}"`,
    ]) {
      for (const shown of redactions(text)) expect(shown, text).not.toContain(TAIL);
    }
  });
});
