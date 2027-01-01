import { describe, expect, it } from "vitest";
import { redactLargeText, redactText } from "../redact.js";

const VALUE = "fixtureToken123456";
const FILES = "a.ts\nb.ts\nc.ts\n";
const KEY_ID = "AKIAABCDABCDABCD1234";
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmaXh0dXJlIn0.c2lnbmF0dXJlZml4dHVyZQ";
const PREFIXED = "ghp_fixture0123456789abcdef";

/** A text in a JSON string, and in JSON strings one and two deeper, also in a list and indented. */
function encodings(text: string): string[] {
  const once = JSON.stringify({ out: text });
  const twice = JSON.stringify({ a: once });
  return [once, twice, JSON.stringify({ b: twice }), JSON.stringify([text]), JSON.stringify(text), JSON.stringify({ out: text }, null, 2)];
}

/** Those where a key names the string, so that an assignment in it is known to be in JSON. */
function keyed(text: string): string[] {
  const once = JSON.stringify({ out: text });
  const twice = JSON.stringify({ a: once });
  return [once, twice, JSON.stringify({ b: twice }), JSON.stringify({ code: 1, out: text }, null, 2)];
}

/** Both ways of redacting `text`, the second read in chunks. */
function redactions(text: string): string[] {
  return [redactText(text), redactLargeText(`${text}${" ".repeat(40_000)}`).trimEnd()];
}

function expectHidden(text: string, secret: string): void {
  for (const shown of redactions(text)) expect(shown, text).not.toContain(secret);
}

function expectOnlyValueHidden(text: string, secret = VALUE): void {
  for (const shown of redactions(text)) {
    expect(shown, text).not.toContain(secret);
    for (const file of ["a.ts", "b.ts", "c.ts"]) expect(shown, text).toContain(file);
  }
}

describe("a token right after a line break or a tab that a JSON string writes", () => {
  it.each([KEY_ID, JWT, PREFIXED])("is hidden: %s", (token) => {
    const texts = [`hello\n${token}\n`, `id\nid\t${token}\n`, `a\t${token}`, `a\r\n${token}\r\n`, `x\n\x1b[32m${token}\x1b[0m\n`];
    for (const encoded of texts.flatMap(encodings)) expectHidden(encoded, token);
  });

  it("leaves the lines around it", () => {
    expect(redactText(JSON.stringify({ out: `a.ts\n${KEY_ID}\nb.ts` }))).toBe(JSON.stringify({ out: "a.ts\n[REDACTED]\nb.ts" }));
  });

  it("leaves a path whose folder starts like a key", () => {
    const text = JSON.stringify({ out: "C:\\app\\node_modules\\napi-build-utils\\index.js" });
    expect(redactText(text)).toBe(text);
  });

  it("is hidden where the break is two characters of the text", () => {
    expectHidden(`printf 'a\\n${KEY_ID}\\n'`, KEY_ID);
    expectHidden(`C:\\new\\t\\${KEY_ID}`, KEY_ID);
  });
});

const ASSIGNMENTS = [
  `API_TOKEN=${VALUE}`,
  `export API_TOKEN=${VALUE}`,
  `DB_PASSWORD = ${VALUE}`,
  `x?access_token=${VALUE}`,
  `Server=h;Password=${VALUE}`,
  `docker run -e API_TOKEN=${VALUE}`,
];

describe("the value of an assignment before a line break that a JSON string writes", () => {
  it.each(ASSIGNMENTS)("ends at the break: %s", (head) => {
    for (const encoded of [head, `x\n${head}`, `$ ${head}`].flatMap((line) => keyed(`${line}\n${FILES}`))) {
      expectOnlyValueHidden(encoded);
    }
  });

  it("ends at the break in a later item of a list", () => {
    expectOnlyValueHidden(JSON.stringify(["exit", 1, `$ export API_TOKEN=${VALUE}\n${FILES}`]));
  });

  it("hides the next assignment's value too", () => {
    for (const encoded of keyed(`API_TOKEN=${VALUE}\nOTHER_SECRET=${VALUE}\n${FILES}`)) expectOnlyValueHidden(encoded);
  });

  it.each([
    [`API_TOKEN=first\n${VALUE}`],
    ["env", `PASSWORD=first\n${VALUE}`],
    ["docker", "run", "-e", `API_TOKEN=first\n${VALUE}`],
  ])("is hidden whole as an item of a list of arguments: %j", (...items) => {
    const list = JSON.stringify(items);
    for (const encoded of [list, JSON.stringify({ args: items })]) expectHidden(encoded, VALUE);
  });

  it.each([
    `API_TOKEN="two words\n${VALUE}"`,
    `API_TOKEN='two words\n${VALUE}'`,
    `API_TOKEN=$(\n${VALUE})`,
    `API_KEYS=(first\n${VALUE})`,
    `API_TOKEN=\${UNSET:-x\n${VALUE}}`,
    `API_TOKEN=\n${VALUE}`,
    `API_TOKEN=first\\\n${VALUE}`,
    `API_TOKEN=\t\n${VALUE}`,
    `PASSWORD=decrypt(\n${VALUE})`,
    `$env:API_TOKEN=@(\n${VALUE}\n)`,
    `password=|\n${VALUE}`,
    `password = >-\n${VALUE}`,
    `API_TOKEN=<<EOF\n${VALUE}\nEOF`,
    `set API_TOKEN=first^\n${VALUE}`,
  ])("is hidden whole where the break is part of it: %j", (text) => {
    for (const encoded of encodings(text)) expectHidden(encoded, VALUE);
  });

  it("is hidden whole with a literal backslash and n in it", () => {
    const text = `set PASSWORD=C:\\new\\${VALUE}`;
    for (const encoded of [text, ...encodings(text)]) expectHidden(encoded, VALUE);
  });

  it.each([
    `"DB_PASSWORD=C:\\new\\${VALUE}" | Set-Content x`,
    `"SECRET_KEY=ab\\ncd${VALUE}"`,
    `{ "a", "DB_PASSWORD=C:\\new\\${VALUE}" }`,
    `["DB_PASSWORD=C:\\new\\${VALUE}"]`,
    `curl -d '{"cmd":"set PASSWORD=C:\\new\\${VALUE}"}' https://h.example`,
  ])("is hidden whole in a script's quotes, where the backslash and n are two characters: %s", (text) => {
    expectHidden(text, VALUE);
  });
});

describe("the lines after a value, in other places", () => {
  it.each([
    ["exit", 1, `curl -u me:${VALUE}\n${FILES}`],
    ["exit", null, true, `curl -u me:${VALUE}\n${FILES}`],
  ])("stay in a list after other items: %j", (...items) => {
    const list = JSON.stringify(items);
    for (const encoded of [list, JSON.stringify({ out: list }), JSON.stringify(items, null, 2)]) expectOnlyValueHidden(encoded);
  });

  it.each([`the users', curl -u me:${VALUE}`, `ask the users: curl -u me:${VALUE}`, `the files are the users'; curl -u me:${VALUE}`])(
    "stay after a plural's apostrophe: %s",
    (head) => {
      for (const encoded of encodings(`${head}\n${FILES}`)) expectOnlyValueHidden(encoded);
    },
  );
});

describe("a quoted string after a comma or a colon in a script", () => {
  it.each([
    `Write-Host "a", "Result $(curl -u CORP\\nathan:${VALUE} h)"`,
    `x "a": "Result $(curl -u CORP\\nathan:${VALUE} h)"`,
    `if ($x) { Write-Host "a", "Result $(curl -u CORP\\nathan:${VALUE} h)" }`,
    `Write-Host "a", 1, "run curl -u CORP\\nathan:${VALUE} h"`,
    `{"a":1}\nWrite-Host "a", "curl -u CORP\\nathan:${VALUE}"`,
    `@{"k"=$a[0], "curl -u CORP\\nathan:${VALUE} h"}`,
    `% { "x"; y $a[0], "curl -u CORP\\nathan:${VALUE} h" }`,
    `if ($x) { "start"; Write-Host $a[0], "run --password=ab\\ncd${VALUE}" }`,
    `f() { "x"; y \${a[@]}, "API_TOKEN=ab\\ncd${VALUE}"; }`,
    `@{"k": 1} + $a[0], "curl -u CORP\\nathan:${VALUE} h"`,
  ])("is no JSON, so its backslash and n are two characters: %s", (command) => {
    for (const encoded of [command, ...encodings(command)]) expectHidden(encoded, VALUE);
  });
});

describe("how long long runs of a token's start take", () => {
  it.each(["eyJsk-", "eyJ-", "eyJ_a-"])("is linear over %s", (unit) => {
    const run = unit.repeat(20_000);
    for (const text of [run, JSON.stringify({ out: `curl -u me:x\n${run}` })]) {
      const start = performance.now();
      redactText(text);
      expect(performance.now() - start).toBeLessThan(3_000);
    }
  });

  it("still hides a token that starts inside such a run", () => {
    for (const text of [`eyJ-eyJ-${JWT}`, `x.${JWT}`, `eyJshort.${JWT}`]) expectHidden(text, JWT.slice(-26));
  });
});
