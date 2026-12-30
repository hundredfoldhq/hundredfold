import { describe, expect, it } from "vitest";
import { redactJson, redactLargeText, redactText, redactToolInput } from "../redact.js";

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
      '["curl","-b","a=1; ',
      '"curl", "-b", "a=1", ',
      'curl -b a=1\\;',
      "curl -b a=1\\;\\ -b\\ ",
      '"cookie":"a=1","x":"',
      `${ESC}[32mpassword: a `,
    ];
    for (const unit of units) {
      const text = unit.repeat(Math.ceil(100_000 / unit.length));
      const started = performance.now();
      redactLargeText(text);
      expect(performance.now() - started, unit).toBeLessThan(5_000);
    }
  });
});

describe("cookies in a structured value", () => {
  it("are hidden in a string or a list under a cookie field", () => {
    for (const redact of [redactJson, redactToolInput]) {
      expect(redact({ cookie: `theme=a; session=${VALUE}`, host: "h.test" })).toEqual({
        cookie: "theme=[REDACTED]; session=[REDACTED]",
        host: "h.test",
      });
      expect(redact({ headers: { "set-cookie": [`session=${VALUE}; Path=/`], Cookie: `a=${VALUE}` } })).toEqual({
        headers: { "set-cookie": ["session=[REDACTED]; Path=/"], Cookie: "a=[REDACTED]" },
      });
    }
  });

  it("leaves other fields and other values as they are", () => {
    const value = { cookie: "string", parseCookie: "a=b", cookies: 2, "set-cookie": null, nested: { cookie: { secure: true } } };
    expect(redactJson(value)).toEqual(value);
  });

  it("are hidden among curl's arguments", () => {
    for (const redact of [redactJson, redactToolInput]) {
      expect(redact(["curl", "-b", `a=${VALUE}`, "http://h.test"])).toEqual(["curl", "-b", "a=[REDACTED]", "http://h.test"]);
      expect(redact(["curl", `-sbsession=${VALUE}`, `--cookie=a=${VALUE}`])).toEqual(["curl", "-sbsession=[REDACTED]", "--cookie=a=[REDACTED]"]);
      expect(redact({ command: "curl", args: ["--cookie", `session=${VALUE}`] })).toEqual({
        command: "curl",
        args: ["--cookie", "session=[REDACTED]"],
      });
    }
    for (const list of [["git", "checkout", "-b", "feat=x"], ["curl", "-b", "cookies.txt"], ["curl", "--cookie-jar", "jar=1"]]) {
      expect(redactJson(list)).toEqual(list);
    }
  });

  it("are hidden among curl's arguments in a text", () => {
    for (const text of [
      `["curl","-b","a=${VALUE}"]`,
      `["curl", "-sb", "a=1; session=${VALUE}", "http://h.test"]`,
      `spawn('curl', ['--cookie', 'session=${VALUE}'])`,
      `["curl","-bsession=${VALUE}"]`,
      `["curl","--cookie=session=${VALUE}"]`,
      `{"args":["-b","a=${VALUE}"],"command":"curl"}`,
      `{"command":"curl -s","args":["-b","a=${VALUE}"]}`,
    ]) expectHidden(text);
    expect(redactText('["curl","-b","a=b","h.test"]')).toBe('["curl","-b","a=[REDACTED]","h.test"]');
    for (const text of ['["git","checkout","-b","feat=x"]', '["curl","-b","cookies.txt"]', '["curl","--cookie-jar","jar=1"]']) expectUnchanged(text);
  });
});

describe("cookies that are long, or that an escaped separator parts", () => {
  it("are hidden past any length, in one pass", () => {
    const long = "x".repeat(40_000);
    for (const text of [`{"cookie":"a=${long}; session=${VALUE}"}`, `curl -b "a=${long}; session=${VALUE}" http://h.test`, `["curl","-b","a=${long}; session=${VALUE}"]`]) {
      expectHidden(text);
      const once = redactText(text);
      expect(redactText(once)).toBe(once);
    }
  });

  it("are hidden after a `;` that the shell is given", () => {
    for (const text of [
      `curl -b a=1\\;session=${VALUE} http://h.test`,
      `curl -b a=1\\;\\ session=${VALUE}`,
      `curl -b flag\\;session=${VALUE}`,
      `curl -b a=\\;b=2\\;session=${VALUE}`,
      `curl -b a="1"\\;session=${VALUE}`,
    ]) expectHidden(text);
    expect(redactText(`curl -b a=1\\;session=${VALUE} http://h.test`)).toBe("curl -b a=[REDACTED]\\;session=[REDACTED] http://h.test");
    expectUnchanged("curl -b jar\\;txt http://h.test/?q=1");
  });
});

describe("names and tokens after a colour code", () => {
  it("are hidden, and the codes and the rest stay", () => {
    for (const code of [`${ESC}[32m`, "\\x1b[1;32m", `${ESC}[1m${ESC}[31m`]) {
      for (const text of [
        `password: ${VALUE}`,
        `secret: ${VALUE}`,
        `api_key: ${VALUE}`,
        `DB_PASSWORD: ${VALUE}`,
        `sk-${VALUE}`,
        `https://me:${VALUE}@h.test/`,
        `curl -b a=${VALUE}`,
      ]) expectHidden(`${code}${text}`);
    }
    expectHidden(`${ESC}[32mpassword${ESC}[0m: ${VALUE}`);
    expect(redactText(`${ESC}[32mpassword: ${VALUE}${ESC}[0m\nok`)).toBe(`${ESC}[32mpassword: [REDACTED]${ESC}[0m\nok`);
    expectUnchanged(`${ESC}[32mpassing${ESC}[0m cookie: string;`);
  });

  it("does not go round again where taking codes out makes more of them", () => {
    const nested = `${`${ESC}[`.repeat(5_000)}${"31m".repeat(5_000)}password: ${VALUE}`;
    expect(() => redactLargeText(nested)).not.toThrow();
  });
});
