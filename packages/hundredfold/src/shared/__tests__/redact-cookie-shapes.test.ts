import { describe, expect, it } from "vitest";
import { redactLargeText, redactText } from "../redact.js";

const VALUE = "fixtureToken123456";
const ESC = "\u001b";

/** A text as written, in a JSON string, and in a JSON string inside one. */
function encodings(text: string): string[] {
  return [text, JSON.stringify({ out: text }), JSON.stringify({ a: JSON.stringify({ out: text }) })];
}

/** Hidden in every encoding, also in a text long enough to be read in chunks. */
function expectHidden(text: string): void {
  for (const encoded of encodings(text)) {
    expect(redactText(encoded), encoded).not.toContain(VALUE);
    expect(redactLargeText(`${encoded}${" ".repeat(40_000)}`), encoded).not.toContain(VALUE);
    // Across a chunk's end.
    expect(redactLargeText(`${"y ".repeat(16_380)}${encoded}${" z".repeat(20_000)}`), encoded).not.toContain(VALUE);
  }
}

function expectUnchanged(text: string): void {
  for (const encoded of encodings(text)) expect(redactText(encoded), encoded).toBe(encoded);
}

describe("cookies in a logged request or response object", () => {
  it("are hidden in a string or a list, and the rest stays readable", () => {
    expect(redactText(`{"cookie":"session=${VALUE}"}`)).toBe('{"cookie":"session=[REDACTED]"}');
    expect(redactText(`{"set-cookie":["session=${VALUE}; Path=/"]}`)).toBe('{"set-cookie":["session=[REDACTED]; Path=/"]}');
    expect(redactText(`{ cookie: 'session=${VALUE}' }`)).toBe("{ cookie: 'session=[REDACTED]' }");
    const logged = JSON.stringify({ cookie: `theme=a; session=${VALUE}`, host: "h.test; x=1" });
    expect(redactText(logged)).toBe(JSON.stringify({ cookie: "theme=[REDACTED]; session=[REDACTED]", host: "h.test; x=1" }));
  });

  it("are hidden in every encoding", () => {
    for (const text of [
      `{"cookie":"session=${VALUE}"}`,
      `{"Cookie": "flag; session=${VALUE}"}`,
      `{"set-cookie":["a=1; Path=/","session=${VALUE}; HttpOnly"]}`,
      JSON.stringify({ headers: { "set-cookie": ["a=1", `session=${VALUE}`] } }, null, 4),
      `{ 'set-cookie': [ 'session=${VALUE}; Path=/' ] }`,
      `headers: { cookie: 'session=${VALUE}' }`,
      `"set-cookie": "a=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT, session=${VALUE}"`,
    ]) expectHidden(text);
  });

  it("leaves ordinary code as it is", () => {
    for (const text of [
      "cookie: string;",
      "parseCookie: s=>s",
      'interface A { cookie?: string; "set-cookie"?: string[] }',
      "const o = { cookie: req.headers.cookie, x: 1 };",
      '{ cookie: "sid=" + sid }',
      '{"cookie":"","x":"y; z=2"}',
      '{"cookie":"x=","a":"b; c=d"}',
      'cookie: { secure: true, sameSite: "lax" }',
      '"cookie": "Cookie"',
      'getCookie: "a=b"',
    ]) expectUnchanged(text);
  });
});

describe("cookies that curl is given", () => {
  it("are hidden, and the command stays readable", () => {
    expect(redactText(`curl -b session=${VALUE} http://h.test`)).toBe("curl -b session=[REDACTED] http://h.test");
    expect(redactText(`curl --cookie "session=${VALUE}" http://h.test`)).toBe('curl --cookie "session=[REDACTED]" http://h.test');
  });

  it("are hidden however the option is written", () => {
    for (const text of [
      `curl -b session=${VALUE} http://h.test`,
      `curl -sbsession=${VALUE} http://h.test`,
      `curl --cookie "a=1; session=${VALUE}" http://h.test`,
      `curl http://h.test -b 'a=1; session=${VALUE}'`,
      `curl -s \\\n  -b session=${VALUE} \\\n  http://h.test`,
      `curl\t-b\tsession=${VALUE}`,
      `bash -c 'curl -b '\\''session=${VALUE}'\\'' http://h.test'`,
    ]) expectHidden(text);
  });

  it("leaves a cookie file, and another command's option, as they are", () => {
    for (const text of [
      "curl -b cookies.txt http://h.test",
      "curl --cookie-jar jar=1 http://h.test",
      "git checkout -b feat=x",
      "curl http://h.test && git log -b a=b",
    ]) expectUnchanged(text);
  });
});

describe("other shapes that kept a value in clear", () => {
  it("hides curl's proxy password on the line after an empty assignment", () => {
    for (const option of ["-U", "--proxy-user"]) expectHidden(`secret =\ncurl ${option} me:${VALUE}`);
  });

  it("hides a header after a written line break that curl's -u takes the name of", () => {
    for (const header of ["Authorization: Bearer ", "x-api-key: "]) expectHidden(`curl\t-u me:a\n${header}${VALUE}`);
  });

  it("hides what follows a colour code", () => {
    for (const text of [
      `${ESC}[32mCookie: session=${VALUE}`,
      `\\x1b[1;32mSet-Cookie: session=${VALUE}`,
      `${ESC}[32mCookie${ESC}[0m: a=${ESC}[1m${VALUE}${ESC}[0m`,
      `${ESC}[32mAuthorization: Bearer ${VALUE}`,
      `${ESC}[32mx-api-key: ${VALUE}`,
    ]) expectHidden(text);
    expect(redactText(`${ESC}[32mCookie: session=${VALUE}${ESC}[0m ok`)).toBe(`${ESC}[32mCookie: session=[REDACTED]${ESC}[0m ok`);
  });

  it("hides a cookie after a continuation that comes before the `;`", () => {
    for (const lineEnd of ["\n", "\r\n"]) {
      expectHidden(`Cookie: a=b \\${lineEnd}; session=${VALUE}`);
      expectHidden(`Cookie: a=b\\${lineEnd};\\${lineEnd} session=${VALUE}`);
    }
  });

  it("stays linear on a long line", () => {
    const units = [
      '"cookie":"a=1; ',
      'cookie:" cookie:\\" ',
      '"set-cookie": [ "a=1", ',
      'curl -b "a=1; ',
      "curl -b a=1 ",
      `${ESC}[32mCookie: a=1 `,
      `Cookie: a=1 ${"\\".repeat(100)}`,
      "\\nAuthorization: Bearer x ",
    ];
    for (const unit of units) {
      const text = unit.repeat(Math.ceil(100_000 / unit.length));
      const started = performance.now();
      redactLargeText(text);
      expect(performance.now() - started, unit).toBeLessThan(5_000);
    }
  });
});
