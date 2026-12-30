import { describe, expect, it } from "vitest";
import { redactLargeText, redactText } from "../redact.js";

const VALUE = "fixtureToken123456";

/** A text as written, in a JSON string, and in a JSON string inside one. */
function encodings(text: string): string[] {
  return [text, JSON.stringify({ out: text }), JSON.stringify({ a: JSON.stringify({ out: text }) })];
}

/** Hidden in every encoding, also in a text long enough to be read in chunks. */
function expectHidden(text: string): void {
  for (const encoded of encodings(text)) {
    for (const shown of [redactText(encoded), redactLargeText(`${encoded}${" ".repeat(40_000)}`)]) {
      expect(shown, encoded).not.toContain(VALUE);
    }
  }
}

const OWN_HEADERS = ["x-hundredfold-hook-secret", "x-hundredfold-bootstrap-grant"];

describe("a line that a string writes, after a value that can take its name", () => {
  const BEFORE = [
    "Authorization: Bearer aaaa1111",
    "Authorization: Basic aaaa1111",
    "x-api-key: aaaa1111",
    "--token abc",
    "--password abc",
    "--password=abc",
    "API_TOKEN=abc",
    "secret=abc",
    "token = abc",
    "curl -u me:abc",
    "curl -vu me:abc",
    "curl -U me:abc",
    "-u me:abc",
    "curl http://h.test \\\n  -u me:abc",
    "secret =abc",
    "export TOKEN =abc",
    "password\t= abc",
  ];
  const AFTER = [
    `password: ${VALUE}`,
    `  clientSecret: ${VALUE}`,
    `"password": "${VALUE}"`,
    `Authorization: Bearer ${VALUE}`,
    `x-api-key: ${VALUE}`,
    `curl -U me:${VALUE}`,
    `--oauth2-bearer ${VALUE}`,
    `Cookie: session=${VALUE}`,
  ];

  it.each(BEFORE)("is read by itself after %s", (before) => {
    for (const after of AFTER) {
      for (const between of ["\n", "\r\n", "\nbbbb2222\n", "\n\n"]) expectHidden(`${before}${between}${after}`);
    }
  });

  it("is read by itself after a name with a spaced `=` and nothing else, in a JSON string", () => {
    for (const before of ["secret =", "token\t="]) {
      for (const after of AFTER) {
        const dump = JSON.stringify({ out: `${before}\n${after}` });
        expect(redactText(dump), dump).not.toContain(VALUE);
      }
    }
  });

  it("keeps the lines after it", () => {
    const text = "--token abc\nAuthorization: Bearer " + VALUE + "\nHost: h.test\nAccept: */*";
    expect(redactText(JSON.stringify({ out: text }))).toContain("\\nHost: h.test\\nAccept: */*\"}");
  });

  it("leaves alone the lines of a dump that no value runs into", () => {
    const text = 'interface Comment {\n  author: string;\n  tokens: number | null;\n}\nconst limits = {\n  maxContextTokens: 400000,\n  author: "fixture",\n};';
    const dump = JSON.stringify({ out: text });
    expect(redactText(dump)).toBe(dump);
  });
});

describe("a late option after a written line break", () => {
  it("is hidden", () => {
    for (const before of ["true", "Cookie: a=b", "password: abc"]) {
      for (const option of ["--oauth2-bearer", "--access-token", "--client-secret"]) expectHidden(`${before}\n${option} ${VALUE}`);
    }
  });
});

describe("a cookie header", () => {
  it.each<[string, string]>([
    ["a header line", `Cookie: session=${VALUE}`],
    ["a later pair", `Cookie: theme=dark; session=${VALUE}`],
    ["lower case, as a client logs it", `> cookie: session=${VALUE}`],
    ["-H, double quotes", `curl -H "Cookie: session=${VALUE}" http://h.test/x`],
    ["-H, single quotes", `curl -H 'Cookie: theme=dark; session=${VALUE}' http://h.test/x`],
    ["escaped spaces", `curl -H Cookie:\\ session=${VALUE} http://h.test/x`],
    ["glued to -H", `curl -HCookie:session=${VALUE} http://h.test/x`],
    ["glued to -H behind other flags", `curl -sSHCookie:session=${VALUE} http://h.test/x`],
    ["a response's, glued to -H", `curl -HSet-Cookie:session=${VALUE} http://h.test/x`],
    ["a quoted value", `Cookie: session="${VALUE}"`],
    ["a value with a quote and a comma in it", `Cookie: session=ab'cd,${VALUE}`],
    ["after an empty value", `Cookie: a=; session=${VALUE}`],
    ["a response's", `Set-Cookie: session=${VALUE}; Path=/; HttpOnly`],
    ["after a value in JSON", `Cookie: prefs={"v":1}; session=${VALUE}`],
    ["after a value with a space", `Cookie: name=John Smith; session=${VALUE}`],
    ["after a name with brackets", `Cookie: a[0]=x; session=${VALUE}`],
    ["a name with brackets", `Cookie: a[0]=${VALUE}`],
    ["after a flag", `Cookie: flag; session=${VALUE}`],
    ["after a quoted value with a space", `Cookie: a="x y"; session=${VALUE}`],
    ["a quoted value with a space", `Cookie: session="x ${VALUE}"`],
    ["the second of two joined responses'", `set-cookie: theme=dark; Path=/, session=${VALUE}; HttpOnly`],
    ["after a date in a response's", `Set-Cookie: a=b; Expires=Wed, 09 Jun 2027 10:18:14 GMT, session=${VALUE}`],
    ["a second header on the line", `set-cookie: a=b; Path=/ then Cookie: session=${VALUE}`],
  ])("is hidden: %s", (_label, text) => {
    expectHidden(text);
    expectHidden(`true\n${text}`);
  });

  it("keeps the names, a response's attributes and the next line", () => {
    expect(redactText("Cookie: theme=dark; session=abc\nHost: h.test")).toBe("Cookie: theme=[REDACTED]; session=[REDACTED]\nHost: h.test");
    expect(redactText("Set-Cookie: session=abc; Path=/; Max-Age=60")).toBe("Set-Cookie: session=[REDACTED]; Path=/; Max-Age=60");
  });

  it("leaves alone what names no pair", () => {
    const texts = ["Cookie: string;", "the Cookie: header is checked", "Cookie:\ntheme=dark", "Cookie: string;\nconst a=b;"];
    for (const text of texts) expect(redactText(text)).toBe(text);
  });

  it("is a word of its own", () => {
    for (const text of ["parseCookie: s=>s.split(';')", "onSetCookie: e=>{ done(e) }"]) expect(redactText(text)).toBe(text);
  });
});

describe("a header of the gateway's own continued with a backslash", () => {
  it("is hidden", () => {
    for (const name of OWN_HEADERS) {
      for (const between of [" \\\n", " \\\n  ", " \\\r\n", " \\\n\\\n"]) expectHidden(`${name}:${between}${VALUE}\nHost: h.test`);
    }
  });

  it("keeps the next line", () => {
    for (const name of OWN_HEADERS) expect(redactText(`${name}: \\\n${VALUE}\nHost: h.test`)).toBe(`${name}: [REDACTED]\n[REDACTED]\nHost: h.test`);
  });
});

describe("reading written lines", () => {
  it("stays linear on many of them", () => {
    for (const unit of ["x-api-key: a\\n", "--token a\\n", "secret=\\n", "\\n--oauth2-bearer ", "a\\n", "\\n\\t ", "\\", "Cookie: a=cookie:", "Cookie: a=b; ", "cookie:", "cookie: a;", "set-cookie: a,", "Cookie: a=1; b; "]) {
      const text = unit.repeat(Math.ceil(100_000 / unit.length));
      const started = performance.now();
      redactLargeText(text);
      expect(performance.now() - started, unit).toBeLessThan(10_000);
    }
  });
});
