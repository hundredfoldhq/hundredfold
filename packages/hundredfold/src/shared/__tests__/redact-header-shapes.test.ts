import { describe, expect, it } from "vitest";
import { redactJson, redactLargeText, redactText } from "../redact.js";

const VALUE = "fixtureToken123456";

/** A text as written, in a JSON string, as a bare JSON string, and in a JSON string inside one. */
function encodings(text: string): string[] {
  return [text, JSON.stringify({ out: text }), JSON.stringify(text), JSON.stringify({ a: JSON.stringify({ out: text }) })];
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
const HEADERS = ["Authorization: Bearer ", "Authorization: Basic ", "x-api-key: ", ...OWN_HEADERS.map((name) => `${name}: `)];

describe("a credential header after a written line break", () => {
  const BREAKS = { "a line break": "\n", "a CRLF": "\r\n", "a tab": "\t", "a break and an indent": "\n  ", "nothing": "" };

  for (const [label, before] of Object.entries(BREAKS)) {
    it(`is hidden after ${label}, bare or quoted`, () => {
      for (const header of HEADERS) {
        for (const quote of ["", "'", '"']) {
          expectHidden(`${before ? "true" : ""}${before}${header}${quote}${VALUE}${quote}`);
        }
      }
    });
  }

  it("is replaced as the same text unwrapped is, and keeps the next line", () => {
    for (const lineBreak of ["\n", "\r\n"]) {
      const dump = (token: string) => JSON.stringify({ out: `true${lineBreak}Authorization: Bearer ${token}${lineBreak}Host: h.test` });
      expect(redactText(dump(VALUE))).toBe(dump("[REDACTED]"));
    }
    for (const name of OWN_HEADERS) {
      const dump = (value: string) => JSON.stringify({ out: `${name}: ${value}\nHost: h.test` });
      expect(redactText(dump(VALUE))).toBe(dump("[REDACTED]"));
    }
  });
});

describe("the gateway's own credential headers", () => {
  const FORMS: Record<string, (name: string) => string> = {
    "a header line": (name) => `${name}: ${VALUE}`,
    "-H, double quotes": (name) => `curl -H "${name}: ${VALUE}" http://h.test/x`,
    "-H, single quotes": (name) => `curl -H '${name}: ${VALUE}' http://h.test/x`,
    "-H, no quotes": (name) => `curl -H ${name}:${VALUE} http://h.test/x`,
    "-H, an escaped space": (name) => `curl -H ${name}:\\ ${VALUE} http://h.test/x`,
    "glued to -H": (name) => `curl "-H${name}: ${VALUE}" http://h.test/x`,
    "an item of a list": (name) => `["curl", "-H", "${name}: ${VALUE}", "http://h.test/x"]`,
  };

  for (const [label, form] of Object.entries(FORMS)) {
    it(`are hidden in ${label}`, () => {
      for (const name of OWN_HEADERS) expectHidden(form(name));
    });
  }

  it("are hidden by the key that names them", () => {
    for (const name of OWN_HEADERS) expect(redactJson({ headers: { [name]: VALUE } })).toEqual({ headers: { [name]: "[REDACTED]" } });
  });

  it("leaves their names alone where no value follows", () => {
    for (const text of [
      "the x-hundredfold-hook-secret header is checked",
      'if (!req.headers["x-hundredfold-hook-secret"]) return;',
      'const headers = { "x-hundredfold-bootstrap-grant": grant };',
    ]) {
      expect(redactText(text)).toBe(text);
    }
    expect(redactJson({ bootstrapGrantTtlMs: 60_000 })).toEqual({ bootstrapGrantTtlMs: 60_000 });
  });
});

describe("a header that is quoted or escaped in part", () => {
  it.each<[string, string]>([
    ["a list item with a quote in it, after -H", `["-H", "x-api-key: ab'cd;${VALUE}"]`],
    ["a list item with a quote in it, after --header=", `["curl", "--header=x-api-key: ab'cd;${VALUE}"]`],
    ["a quote that opens after the colon", `curl -H Authorization:' Bearer ${VALUE}' http://h.test/x`],
    ["a token after a command's output", `curl -H Authorization:\\ Bearer\\ $(true)${VALUE} http://h.test/x`],
    ["a quote that closes before the colon", `curl -H "x-api-key":\\ ${VALUE} http://h.test/x`],
    ["a value that starts with a dash after the quote", `curl -H "x-api-key:"-${VALUE} http://h.test/x`],
    ["an escaped colon", `curl -H x-api-key\\:${VALUE} http://h.test/x`],
    ["-H behind other flags", `curl -vH x-api-key:'${VALUE}' http://h.test/x`],
  ])("is hidden: %s", (_label, text) => {
    expectHidden(text);
  });

  it("leaves a command's output that nothing is written after", () => {
    const text = "curl -H Authorization:\\ Bearer\\ $(cat token) http://h.test/x";
    expect(redactText(text)).toBe(text);
  });

  it("stays linear on a long line", () => {
    for (const unit of ['", "', '-H", "x-api-key: ', ' -H "x-api-key":', "x-api-key\\\\\\:", "Authorization:\\ Bearer\\ $(", " -vvvvvvvvvvvvvvvvH ", "x-hundredfold-hook-secret: a\\n\\n\\n"]) {
      const text = unit.repeat(Math.ceil(100_000 / unit.length));
      const started = performance.now();
      redactLargeText(text);
      expect(performance.now() - started, unit).toBeLessThan(5_000);
    }
  });
});
