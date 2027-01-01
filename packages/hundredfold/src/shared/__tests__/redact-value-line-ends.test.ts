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
  `curl -H "Authorization: Bearer ${VALUE}"`,
  `curl -H "Proxy-Authorization: Basic ${VALUE}"`,
  `curl -H 'Authorization: Bearer ${VALUE}'`,
  `curl -H "x-api-key: ${VALUE}"`,
  `the users' files; curl -u me:${VALUE}`,
  `echo 'the users' ; curl -u me:'${VALUE}'`,
  `bash -c "curl -H 'Authorization: Bearer ${VALUE}'"`,
  `run --token "it's ${VALUE}"`,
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

  it.each(["x-api-key:", "Authorization: Bearer"])("leaves the colour codes after the value of a coloured %s", (header) => {
    for (const before of ["", "x\n", "$ "]) {
      for (const encoded of encodings(`${before}\x1b[32m${header} ${VALUE}\x1b[0m\x1b[39m\n${FILES}`)) {
        for (const shown of redactions(encoded)) expect(shown).toBe(encoded.replace(VALUE, "[REDACTED]"));
      }
    }
  });

  it("keeps thousands of lines in a long text", () => {
    const lines = Array.from({ length: 3000 }, (_, i) => `file${i}.ts\n`).join("");
    const shown = redactLargeText(JSON.stringify({ out: `$ curl -u me:${VALUE}\n${lines}` }));
    expect(shown).not.toContain(VALUE);
    expect(shown.match(/file\d+\.ts/g)).toHaveLength(3000);
  });

  it.each([
    `curl -u me:${VALUE}\n${"\\".repeat(80_000)}`,
    `curl -u me:${VALUE}${"\\".repeat(80_000)} --token x\na.ts`,
  ])("reads a long run of backslashes in linear time", (out) => {
    const text = JSON.stringify({ out });
    const started = performance.now();
    const shown = redactLargeText(text);
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(shown).not.toContain(VALUE);
  });

  it("ends at the break in a list after a number", () => {
    expectOnlyValueHidden(JSON.stringify([1, `curl -u me:${VALUE}\n${FILES}`]));
  });
});

const KEY_ID = "AKIAABCDABCDABCD1234";
const OPTIONS = ["--password", "--token", "--client-secret", "--access-token", "--auth-token", "--db-password", "--oauth2-bearer"];
const FIRST_LINES = [
  ...OPTIONS.flatMap((option) => [`run ${option} first`, `run ${option} "first"`, `run ${option}=first`]),
  "curl -u me:first",
  "curl -U me:first",
  "Authorization: Bearer first",
  "Proxy-Authorization: Basic first",
  "x-api-key: first",
  'curl -H "Authorization: Bearer first"',
];
const NEXT_LINES = [KEY_ID, `id\t${KEY_ID}`, `password=${VALUE}`, `Authorization: Bearer ${VALUE}`, `ghp_${VALUE}`, `curl -u me:${VALUE}`];

describe("a secret on a line after such a value", () => {
  it.each(FIRST_LINES)("stays hidden after: %s", (first) => {
    for (const text of NEXT_LINES.flatMap((next) => [`${first}\na.ts\n${next}\n`, `${first}\n${next}\n`])) {
      const encoded = JSON.stringify({ a: JSON.stringify({ out: text }) });
      for (const written of [JSON.stringify({ out: text }), encoded]) {
        const shown = redactText(written);
        expect(shown, written).not.toContain(VALUE);
        expect(shown, written).not.toContain(KEY_ID);
      }
    }
  });
});

it("hides a token on the whole line that a header at the start of a string ran over", () => {
  for (const between of ["\n", "\n\n", "\r\n", "\nuser\n"]) {
    const shown = redactText(JSON.stringify({ out: `x-api-key: first${between}user one\t${KEY_ID}\nz.ts` }));
    expect(shown).not.toContain(KEY_ID);
    expect(shown).toContain("user one");
    expect(shown).toContain("z.ts");
  }
});

it("hides a token after the second of two such values, the first of which ran over the start of its line", () => {
  const shown = redactText(JSON.stringify({ out: `curl -u me:first\n--token first --access-key first\nid\t${KEY_ID}` }));
  expect(shown).not.toContain(KEY_ID);
});

it("hides a late option on the line after such a value, as after any other line", () => {
  for (const first of ["curl -u me:first", "x-api-key: first", "a.ts"]) {
    expect(redactText(JSON.stringify({ out: `${first}\nsecret = --oauth2-bearer ${VALUE}\n` }))).not.toContain(VALUE);
  }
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

  it.each([
    `run --token=$'it\\'s\n${TAIL}'`,
    `the '90s run --token "pa's\n${TAIL}"`,
    `the '90s run --token 'pa\n${TAIL}'`,
    `the '90s run --token='\n${TAIL}'`,
    `rock 'n roll; run --password "it's\n${TAIL}"`,
    `curl -u me:p'a\n${TAIL}'`,
  ])("is hidden whole with an apostrophe in it, or in a word before it: %j", (text) => {
    for (const encoded of encodings(text)) {
      for (const shown of redactions(encoded)) expect(shown, encoded).not.toContain(TAIL);
    }
  });

  it("is hidden whole when the string is the quote around an option", () => {
    for (const items of [["run", `--password=pa\n${TAIL}`], [`--token=pa\n${TAIL}`], [`--token pa\n${TAIL}`], ["curl", `-u me:pa\n${TAIL}`]]) {
      const list = JSON.stringify(items);
      for (const encoded of [list, JSON.stringify({ out: list }), JSON.stringify(items, null, 2)]) {
        for (const shown of redactions(encoded)) expect(shown, encoded).not.toContain(TAIL);
      }
    }
  });

  it.each([
    `if [ "$(curl -s -u CORP\\nathan:${TAIL} https://h.example)" = "200" ]; then`,
    `if [ "$(curl -s -u CORP\\robert:${TAIL} https://h.example)" = "200" ]; then`,
    `[ "x$(curl -u me:C:\\new\\${TAIL} https://h.example)" = x ]`,
    `[[ "$(run --password pa\\n${TAIL})" == ok ]]`,
    `{ "$(run --password pa\\n${TAIL})"; }`,
    `echo "a": "$(run --password pa\\n${TAIL})"`,
  ])("is hidden whole in a shell's quotes: %s", (command) => {
    for (const encoded of [command, `set -e\n${command}\nexit`, ...encodings(command)]) {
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
