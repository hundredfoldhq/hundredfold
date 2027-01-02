import { describe, expect, it } from "vitest";
import { redactJson, redactLargeText, redactText, redactToolInput } from "../redact.js";

const VALUE = "fixtureToken123456";
const ESC = "\u001b";

/** A text as written, in a JSON string, and in a JSON string inside one. */
function encodings(text: string): string[] {
  return [text, JSON.stringify({ out: text }), JSON.stringify({ a: JSON.stringify({ out: text }) })];
}

/** Hidden in every encoding, also in a text long enough to be read in chunks. */
function expectHidden(text: string, before = "y ".repeat(16_380)): void {
  for (const encoded of encodings(text)) {
    expect(redactText(encoded), encoded).not.toContain(VALUE);
    expect(redactLargeText(`${encoded}${" ".repeat(40_000)}`), encoded).not.toContain(VALUE);
    // Across a chunk's end.
    expect(redactLargeText(`${before}${encoded}${" z".repeat(20_000)}`), encoded).not.toContain(VALUE);
  }
}

/** Hidden by both readings of a structured value. */
function expectHiddenInObjects(values: unknown[]): void {
  for (const value of values) {
    for (const out of [redactJson(value), redactToolInput(value)]) expect(JSON.stringify(out), JSON.stringify(value)).not.toContain(VALUE);
  }
}

/** Hidden after a header's name in every encoding, and as a structured cookie. */
function expectCookieHidden(cookie: string): void {
  for (const text of encodings(`Cookie: ${cookie}`)) expect(redactText(text), text).not.toContain(VALUE);
  expectHiddenInObjects([{ cookie }, ["curl", "-b", cookie]]);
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
      // The header's own name before them.
      expect(redact({ cookie: `Cookie: a=1; b=${VALUE}`, "set-cookie": `Set-Cookie: b=${VALUE}; Path=/` })).toEqual({
        cookie: "Cookie: a=[REDACTED]; b=[REDACTED]",
        "set-cookie": "Set-Cookie: b=[REDACTED]; Path=/",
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

  it("do not hide less of what comes after, in a string that is long or not closed", () => {
    const words = "x ".repeat(4_200);
    for (const text of [
      `curl -b 'a=1 ${words} curl -b session=${VALUE}`,
      `curl -b "a=1 ${words} && curl --cookie session=${VALUE} http://h.test`,
      `curl -b 'a=1 ${words}; curl -b session=${VALUE}`,
      `curl -b 'a=1 ${words} curl -b session=${VALUE}; b=2'`,
      `cookie: 'a=1 ${words} cookie: "session=${VALUE}"`,
      `cookie: 'a=1 ${words} cookie: "session=${VALUE}"; b=2'`,
      `{"set-cookie":["a=1 ${words}", "session=${VALUE}"]}`,
    ]) expectHidden(text);
  });

  it("are hidden after a `;` that the shell is given", () => {
    for (const text of [
      `curl -b a=1\\;session=${VALUE} http://h.test`,
      `curl -b a=1\\;\\ session=${VALUE}`,
      `curl -b flag\\;session=${VALUE}`,
      `curl -b a=\\;b=2\\;session=${VALUE}`,
      `curl -b a="1"\\;session=${VALUE}`,
      `curl -b a=1\\;\\ -b session=${VALUE}`,
    ]) expectHidden(text);
    expect(redactText(`curl -b a=1\\;session=${VALUE} http://h.test`)).toBe("curl -b a=[REDACTED]\\;session=[REDACTED] http://h.test");
    expectUnchanged("curl -b jar\\;txt http://h.test/?q=1");
  });
});

describe("names and tokens after a colour code", () => {
  it("are hidden, and the codes and the rest stay", { timeout: 30_000 }, () => {
    for (const code of [`${ESC}[32m`, "\\x1b[1;32m", `${ESC}[1m${ESC}[31m`]) {
      for (const text of [
        `password: ${VALUE}`,
        `secret: ${VALUE}`,
        `api_key: ${VALUE}`,
        `DB_PASSWORD: ${VALUE}`,
        `sk-${VALUE}`,
        `https://me:${VALUE}@h.test/`,
        `curl -b a=${VALUE}`,
        // A `password:` is a name where it starts its line, so the text before it ends one.
      ]) expectHidden(`${code}${text}`, "y\n".repeat(16_380));
    }
    expectHidden(`${ESC}[32mpassword${ESC}[0m: ${VALUE}`, "y\n".repeat(16_380));
    expect(redactText(`${ESC}[32mpassword: ${VALUE}${ESC}[0m\nok`)).toBe(`${ESC}[32mpassword: [REDACTED]${ESC}[0m\nok`);
    expectUnchanged(`${ESC}[32mpassing${ESC}[0m cookie: string;`);
  });

  it("leaves the other lines of a long text as they are", () => {
    const lines = "password: fixturevalue123\nharmless line\n".repeat(2_000);
    const bodies = [`${ESC}[32mstart${ESC}[0m\n${lines}`, `${`${ESC}[32mINFO${ESC}[0m ok\n`}${lines}`.repeat(2), lines.replaceAll("\n", `${ESC}[0m\n`)];
    for (const body of bodies) {
      // As lines, and as one line that writes them.
      for (const text of [body, JSON.stringify({ out: body })]) {
        const out = redactLargeText(text);
        expect(out.match(/harmless line/g)?.length).toBe(text.match(/harmless line/g)?.length);
      }
    }
    // One line with no break at all: a part cut from it starts no line, so no `name:` takes all of its rest.
    const oneLine = `${ESC}[32mstart${ESC}[0m | ${'api_key: "two words" | harmless line | '.repeat(2_000)}`;
    expect(redactLargeText(oneLine).match(/harmless line/g)?.length).toBe(2_000);
  });

  it("are hidden wherever a long text is cut", { timeout: 60_000 }, () => {
    for (let at = 28_000; at <= 68_000; at += 1_999) {
      const before = `${ESC}[0m${"w ".repeat(at / 2)}`;
      const body = `${before}\n${ESC}[32mpassword: ${VALUE}\n${ESC}[32msk-${VALUE}\n${"w ".repeat(20_000)}`;
      for (const text of [body, JSON.stringify({ out: body })]) expect(redactLargeText(text), String(at)).not.toContain(VALUE);
    }
  });

  it("are hidden where they are curl's options and others read with them", { timeout: 60_000 }, () => {
    for (const code of [`${ESC}[32m`, "\\x1b[1;32m", `${ESC}[1m${ESC}[31m`]) {
      for (const command of [
        `curl -U me:${VALUE} http://h.test`,
        `curl -vU me:${VALUE} http://h.test`,
        `curl -Ume:${VALUE} http://h.test`,
        `curl -U "me:two words ${VALUE}" h`,
        `curl -x h -U 'me:${VALUE}' h`,
        `curl -vu me:${VALUE} http://h.test`,
        `--oauth2-bearer ${VALUE}`,
      ]) {
        expectHidden(`${code}${command}`, "y\n".repeat(16_380));
        expectHidden(command.split(" ").map((word) => `${code}${word}`).join(" "), "y\n".repeat(16_380));
      }
    }
    expect(redactText(`${ESC}[32mcurl -U me:${VALUE} http://h.test${ESC}[0m\nok`)).toBe(`${ESC}[32mcurl -U [REDACTED] http://h.test${ESC}[0m\nok`);
    // Its `curl` is further back than one part of a long text reaches.
    for (const option of ["-U", "-vu"]) expect(redactLargeText(`${ESC}[32mcurl ${"-H a:b ".repeat(10_000)}${option} me:${VALUE} h`), option).not.toContain(VALUE);
  });

  it("have the whole of a long value hidden wherever a long text is cut", { timeout: 60_000 }, () => {
    const long = "Zq9X".repeat(2_500);
    const lines = (length: number) => "step ok: compiled a module\n".repeat(Math.ceil(length / 27));
    for (const value of [`password: ${long}`, `password: "${long}"`, `eyJ${long}.${long.slice(0, 5_000)}.${long.slice(0, 100)}`]) {
      for (let at = 22_000; at <= 68_000; at += 2_999) {
        const out = redactLargeText(`${ESC}[0m${lines(at)}${ESC}[32m${value}\n${lines(20_000)}after`);
        expect(out, `${value.slice(0, 12)} ${at}`).not.toContain("Zq9X");
        expect(out.match(/compiled a module/g)?.length).toBe(Math.ceil(at / 27) + Math.ceil(20_000 / 27));
      }
    }
    // Further from its name than a part is long, with a code between them.
    expect(redactLargeText(`${ESC}[32mpassword${ESC}[0m:${" ".repeat(40_000)}"${VALUE}"\nok`)).not.toContain(VALUE);
  });

  it("have both sides of a code inside a long value hidden wherever a long text is cut", { timeout: 60_000 }, () => {
    const line = "step ok: compiled a module\n";
    for (const name of ["password", "secret", "x-api-key"]) {
      for (let lines = 700; lines <= 2_300; lines += 37) {
        const value = `${"Zq9X".repeat(1_250)}${ESC}[0m${"Wv7K".repeat(1_250)}`;
        const out = redactLargeText(`${ESC}[0m${line.repeat(lines)}${ESC}[32m${name}: ${value}\n${line.repeat(741)}after`);
        expect(out, `${name} ${lines}`).not.toMatch(/Zq9X|Wv7K/);
      }
    }
  });

  it("are read in parts cut at any space too, which finds what a cut by the quotes does not", () => {
    // A line's value over a chunk long: its quoted words are hidden by a part that starts after its name.
    const value = `${"a".repeat(26_000)} it's "${"Wv7K".repeat(2_000)}" end`;
    const out = redactLargeText(`${ESC}[32mpassword: ${value}\nok`);
    // The line's tail past the last such part stays, as it did before the second reading.
    expect(out.match(/Wv7K/g)?.length ?? 0).toBeLessThanOrEqual(312);
  });

  it("are hidden where they start a line that a string writes", () => {
    for (const code of [`${ESC}[32m`, "\\u001b[32m"]) {
      for (const command of [`--oauth2-bearer ${VALUE}`, `--oauth2-bearer="${VALUE}"`, `curl -U me:${VALUE} h`]) {
        expectHidden(`ok\\n${code}${command}\\nok`, "y\n".repeat(16_380));
      }
    }
    expect(redactText(`ok\\n${ESC}[32m--oauth2-bearer ${VALUE}\\nok`)).toBe(`ok\\n${ESC}[32m--oauth2-bearer [REDACTED]\\nok`);
  });

  it("keep the lines after a header in a string that writes them", () => {
    const files = Array.from({ length: 3_000 }, (_, i) => `src/file${i}.ts`);
    for (const header of ["Authorization: Bearer", "x-api-key:"]) {
      for (const before of ["$ run\n", "$ run\r\n", "$ run\n\t", "$ run\n> ", ""]) {
        const log = (lines: string[]) => JSON.stringify({ out: `${before}${ESC}[32m${header} ${VALUE}${ESC}[0m\n${lines.join("\n")}\ndone ok\n` });
        const short = redactText(log(files.slice(0, 3)));
        expect(short, `${header} ${before}`).toBe(log(files.slice(0, 3)).replace(VALUE, "[REDACTED]"));
        const long = redactLargeText(log(files));
        expect(long).not.toContain(VALUE);
        expect(long.match(/src\/file\d+\.ts/g)?.length, `${header} ${before}`).toBe(files.length);
      }
    }
  });

  it("are read inside the strings open where their own part starts, not where a later part does", () => {
    const line = "step ok: compiled a module\n";
    // The last part starts inside a string. An escaped quote ends the value of the first where that is read inside one.
    const last = `say "${"word ".repeat(1_200)}\n${ESC}[32m${line.repeat(300)}`;
    for (const option of ["-u", "-U", "--proxy-user"]) {
      for (let lines = 700; lines <= 1_000; lines += 12) {
        const out = redactLargeText(`${ESC}[32mcurl ${ESC}[32m${option} ${ESC}[32m"me:a\\"${VALUE}"\n${line.repeat(lines)}${last}`);
        expect(out, `${option} ${lines}`).not.toContain(VALUE);
        expect(out.match(/compiled a module/g)?.length).toBe(lines + 300);
      }
    }
  });

  it("move on past a part that is shorter than the overlap", () => {
    const text = `${ESC}[32mok\n${"a".repeat(100_000)}\n${ESC}[32mpassword: ${VALUE}`;
    expect(redactLargeText(text)).not.toContain(VALUE);
  });

  it("does not go round again where taking codes out makes more of them", () => {
    const nested = `${`${ESC}[`.repeat(5_000)}${"31m".repeat(5_000)}password: ${VALUE}`;
    expect(() => redactLargeText(nested)).not.toThrow();
  });
});

describe("a cookie's value with a colour code in it", () => {
  const codes = ["\\e[32m", "\\033[1;32m", "\\x1b[32m", `${ESC}[32m`, `${ESC}[1;32m`, `\\e[0m\\e[1m`];
  const values = (code: string) => `abc${code}${VALUE}`;

  it("is hidden whole, and the lines after it stay", { timeout: 60_000 }, () => {
    for (const code of codes) {
      const value = values(code);
      for (const text of [
        `Cookie: s=${value}`,
        `Set-Cookie: s=${value}; Path=/`,
        `Cookie: s="${value}"`,
        `Cookie: s=${code}abc${code}${VALUE}`,
        `curl -b "s=${value}" h`,
        `curl --cookie='s=${value}' h`,
        `curl -b s=${value} h`,
        `curl -b s=${code}${value} h`,
        `{"cookie":"s=${value}"}`,
        `["curl","-b","s=${value}","h"]`,
      ]) {
        expectHidden(text);
        for (const encoded of encodings(`${text}\nkept line`)) expect(redactText(encoded), encoded).toContain("kept line");
      }
    }
  });

  it("is hidden whole where a code follows a comma or a `'` in it", () => {
    for (const code of codes) {
      for (const mark of [",", "'"]) {
        for (const value of [`abc${mark}${code}${VALUE}`, `abc${mark}${code}abc${code}${VALUE}`]) {
          expectHidden(`Cookie: s=${value}`);
          expect(redactJson({ cookie: `s=${value}` })).toEqual({ cookie: "s=[REDACTED]" });
          expect(redactToolInput(["curl", "-b", `s=${value}`])).toEqual(["curl", "-b", "s=[REDACTED]"]);
        }
      }
    }
  }, 30_000);

  it("leaves the codes around it and the cookies after it", () => {
    for (const code of ["\\e[32m", "\\x1b[1;32m"]) {
      expect(redactText(`Cookie: a=${VALUE}${code}b; s=${VALUE}\\e[0m\\nkept`)).toBe("Cookie: a=[REDACTED]; s=[REDACTED]\\e[0m\\nkept");
      expect(redactText(`Cookie: s=${code}${VALUE}`)).toBe(`Cookie: s=${code}[REDACTED]`);
      expect(redactText(`curl -b s=abc${code}${VALUE}\\;t=${VALUE} h`)).toBe("curl -b s=[REDACTED]\\;t=[REDACTED] h");
    }
  });

  it("is hidden in a structured value", () => {
    for (const code of codes) {
      expect(redactJson({ cookie: `s=${values(code)}` })).toEqual({ cookie: "s=[REDACTED]" });
      expect(redactJson({ "set-cookie": [`s=${values(code)}; Path=/`] })).toEqual({ "set-cookie": ["s=[REDACTED]; Path=/"] });
      expect(redactToolInput(["curl", "-b", `s=${values(code)}`])).toEqual(["curl", "-b", "s=[REDACTED]"]);
    }
  });

  it("is read once on a long line", () => {
    for (const unit of ["cookie:a=\\e[0m/", "Cookie: a=x\\e[0m/cookie:", 'cookie:a="\\e[0m cookie:', "Cookie: a=x\\e[0mb; ", "curl -b a=x\\e[0m\\;", "Cookie: a=x,\\e[0m\\e[0m", `a=,${ESC}[0m`]) {
      for (const pre of ["", "Cookie: a=", 'curl -b "a=']) {
        const text = pre + unit.repeat(Math.ceil(100_000 / unit.length));
        const started = performance.now();
        redactLargeText(text);
        expect(performance.now() - started, pre + unit).toBeLessThan(5_000);
      }
    }
  });
});

describe("a colour code in a cookie's name, or before the quote of its value", () => {
  const codes = ["\\e[32m", "\\x1b[0m", "\\033[1;31m", "\\u001b[39m", `${ESC}[32m`];

  const named = (name: string): string[] => [
    `Cookie: ${name}=${VALUE}`,
    `Set-Cookie: ${name}=${VALUE}; Path=/`,
    `{"cookie":"${name}=${VALUE}"}`,
    `curl -b ${name}=${VALUE} https://h.test`,
    `curl -b '${name}=${VALUE}' https://h.test`,
    JSON.stringify(["curl", "-b", `${name}=${VALUE}`]),
  ];

  it("leaves the value hidden where the code parts the name", () => {
    for (const code of codes) {
      const name = `sess${code}ion`;
      for (const text of named(name).flatMap(encodings)) expect(redactText(text), text).not.toContain(VALUE);
      expect(redactText(`Cookie: ${name}=${VALUE}\nkept line`)).toBe(`Cookie: ${name}=[REDACTED]\nkept line`);
    }
  });

  it("leaves the value hidden where the code parts the name in a long text", () => {
    for (const text of named("sess\\e[32mion")) expectHidden(text);
  }, 30_000);

  it("leaves the value hidden in a structured value", () => {
    for (const code of codes) {
      for (const cookie of [`sess${code}ion=${VALUE}`, `s=${code}"${VALUE}"`, `a=1; sess${code}ion=${code}"${VALUE}"`, `${code}Cookie: s="${VALUE}"`]) {
        // Of a `set-cookie`, only the first pair is a cookie.
        const response = cookie.startsWith("a=1") ? [] : [{ "set-cookie": [cookie] }];
        expectHiddenInObjects([{ cookie }, ...response, ["curl", "-b", cookie], { command: "curl", args: ["-b", cookie] }]);
        expectHidden(JSON.stringify({ cookie }));
      }
    }
  });

  it("keeps the lines after a structured value", () => {
    const code = "\\e[32m";
    for (const end of ["\n", "\r\n", "\\n"]) {
      expect(redactJson({ cookie: `s=${code}"${VALUE}"${end}kept line` })).toEqual({ cookie: `s=${code}"[REDACTED]${end}kept line` });
    }
  });

  // The text rules read a structured value again, and go by a name that the cookie's mark may stand in place of.
  it("leaves nothing after the mark for a later reading to show", () => {
    const value = redactJson({ cookie: `sess\\e[32mion=--password ${VALUE}` });
    expect(redactText(JSON.stringify(value))).not.toContain(VALUE);
  });

  it("hides every such value of a string of several lines", () => {
    const code = `${ESC}[32m`;
    const other = "otherFixture456";
    const cookie = `s=${code}"${VALUE}"; \\\n t=${code}"${other}"`;
    for (const out of [redactJson({ cookie }), redactToolInput({ cookie })]) {
      expect(JSON.stringify(out)).not.toContain(VALUE);
      expect(JSON.stringify(out)).not.toContain(other);
    }
  });

  it("changes nothing in a value that is found without leaving out the codes", () => {
    expect(redactJson({ cookie: `s=${VALUE}; theme=dark` })).toEqual({ cookie: "s=[REDACTED]; theme=[REDACTED]" });
    expect(redactJson({ "set-cookie": `\\e[32ms=${VALUE}; Path=/` })).toEqual({ "set-cookie": "\\e[32ms=[REDACTED]" });
    expect(redactJson({ "set-cookie": `s=${VALUE}\\e[0m; Path=/` })).toEqual({ "set-cookie": "s=[REDACTED]\\e[0m; Path=/" });
  });

  it("is read once on a long line", () => {
    for (const unit of ["Cookie: sess\\e[32mion=a; ", 'a\\e[32mb=\\e[0m"x"; ', "sess\\e[32mion=a curl -b x\\e[0my=1 "]) {
      const text = unit.repeat(Math.ceil(100_000 / unit.length));
      const started = performance.now();
      redactLargeText(text);
      redactJson({ cookie: text });
      expect(performance.now() - started, unit).toBeLessThan(5_000);
    }
  }, 30_000);

  it("reads many cookies before a code once", () => {
    const cookie = `${"a=1; ".repeat(80_000)}${ESC}[0m`;
    const started = performance.now();
    redactJson({ cookie });
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 30_000);
});

describe("a cookie that `grep --color` printed", () => {
  // It writes the code that erases the rest of a line after each colour code.
  it("is hidden with that code in its header's name, its own name or its value", () => {
    for (const [on, off] of [[`${ESC}[01;31m${ESC}[K`, `${ESC}[m${ESC}[K`], ["\\u001b[01;31m\\u001b[K", "\\u001b[m\\u001b[K"]]) {
      expectHidden(`${on}Cookie${off}: sid=${VALUE}; x=1`);
      for (const code of [on, off]) {
        for (const cookie of [`sid=${code}${VALUE}`, `sid=abc${code}${VALUE}`, `s${code}id=${VALUE}`]) expectCookieHidden(cookie);
      }
    }
    expect(redactText(`Cookie: sid=abc\\x1b[K${VALUE}\nkept line`)).toBe("Cookie: sid=[REDACTED]\nkept line");
  });
});
