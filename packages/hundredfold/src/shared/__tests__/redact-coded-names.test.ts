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
  }
}

/** The colour codes that stand around what `grep --color` matched, as it is and as a string writes it. */
const GREP: [string, string][] = [
  [`${ESC}[01;31m${ESC}[K`, `${ESC}[m${ESC}[K`],
  ["\\u001b[01;31m\\u001b[K", "\\u001b[m\\u001b[K"],
];
/** Colour codes alone, and the erase-line code alone. */
const OTHERS: [string, string][] = [
  [`${ESC}[01;31m`, `${ESC}[m`],
  ["\\e[01;31m", "\\e[m"],
  [`${ESC}[K`, `${ESC}[K`],
];

const named = (on: string, off: string): string[] => [
  `${on}password${off}: ${VALUE}`,
  `pass${on}word${off}: ${VALUE}`,
  `${on}Authorization${off}: Bearer ${VALUE}`,
  `Author${on}ization${off}: Bearer ${VALUE}`,
  `Authorization: ${on}Bearer${off} ${VALUE}`,
  `api_${on}key${off}=${VALUE}`,
  `${on}api_key${off}=${VALUE}`,
  `${on}x-api-key${off}: ${VALUE}`,
  `x-${on}api${off}-key: ${VALUE}`,
  `mysql ${on}--password${off} ${VALUE}`,
  `mysql --${on}pass${off}word=${VALUE}`,
  `export API_${on}TOKEN${off}=${VALUE}`,
];

describe("a terminal code in or around a secret's name", () => {
  it.each([...GREP, ...OTHERS])("leaves the value hidden, with %j and %j", (on, off) => {
    for (const text of named(on, off)) expectHidden(text);
  }, 60_000);

  it("keeps the lines after it, as they are or as a string writes them", () => {
    for (const [on, off] of GREP) {
      const password = `${on}password${off}: ${VALUE}`;
      const token = `export API_${on}TOKEN${off}=${VALUE}`;
      for (const line of [password, token]) {
        const text = `${line}\nkept line one\nkept line two`;
        for (const encoded of encodings(text)) {
          const out = redactText(encoded);
          expect(out, encoded).not.toContain(VALUE);
          expect(out, encoded).toContain("kept line one");
          expect(out, encoded).toContain("kept line two");
        }
      }
    }
  });

  // As `grep -n` prints a match: its rules take the rest of a line, which a JSON string writes as more than one.
  it("keeps the lines and the fields after a numbered line of a JSON string", () => {
    const [on, off] = GREP[0];
    const prefixes = ["conf/app.ini:3:", "src/a.ts:13:  ", "src/a.ts-4-  ", "12:"];
    const matches = [`password: ${VALUE}`, `password: "${VALUE}",`, `api_key: ${VALUE}`, `token=${VALUE}`, `password: ${VALUE})`, `x password ${VALUE}`];
    for (const prefix of prefixes) {
      for (const match of matches.slice(0, -1)) {
        const line = `${prefix}${match.replace(/^[a-z_]+/, (name) => `${on}${name}${off}`)}`;
        for (const rest of ["", "\nkept line one\nkept line two"]) {
          const once = redactText(JSON.stringify({ out: `${line}${rest}`, exit: 0 }));
          expect(once).not.toContain(VALUE);
          expect((JSON.parse(once) as { out: string }).out.split("\n").slice(1), once).toEqual(rest.split("\n").slice(1));
          expect(JSON.parse(once), once).toHaveProperty("exit", 0);
          const twice = redactText(JSON.stringify({ a: JSON.stringify({ out: `${line}${rest}`, exit: 0 }) }));
          expect(twice).not.toContain(VALUE);
          const inner = JSON.parse((JSON.parse(twice) as { a: string }).a) as { out: string };
          expect(inner.out.split("\n").slice(1), twice).toEqual(rest.split("\n").slice(1));
        }
      }
    }
  }, 30_000);

  it("keeps the line after an option whose value is not on its own line", () => {
    const [on, off] = GREP[0];
    for (const option of ["--password", "--token"]) {
      const text = `${on}${option}${off} = \nkept line one`;
      for (const encoded of encodings(text)) expect(redactText(encoded), encoded).toContain("kept line one");
    }
  });

  it("keeps the line after a value that opens a bracket", () => {
    const [on, off] = GREP[0];
    for (const bracket of ["{", "(", "["]) {
      const text = `x-${on}api-key${off}:${bracket}\nkept line one\nkept line two`;
      for (const encoded of [JSON.stringify({ out: text, exit: 0 }), JSON.stringify([text, "after element"])]) {
        expect(redactText(encoded), encoded).toContain("kept line one");
      }
    }
  });

  // The name can stand on any line of the string, and its value be empty or only started.
  it("keeps the line after a name with no value, on any line of a JSON string", () => {
    const [on, off] = GREP[0];
    const kept = "  kept: line one\nkept line two";
    for (const before of ["", "hello\n", "Error: failed (code 1)\n", "$ grep\n2:"]) {
      for (const name of ["password", "token", "api_key", "--password"]) {
        for (const rest of [":", ": ", ": '", ': "', ": {", " ="]) {
          const text = `${before}${on}${name}${off}${rest}\n${kept}`;
          const once = redactText(JSON.stringify({ out: text, exit: 0 }));
          expect(JSON.parse(once), once).toHaveProperty("exit", 0);
          expect((JSON.parse(once) as { out: string }).out, once).toContain(kept);
          const twice = redactText(JSON.stringify({ a: JSON.stringify({ out: text, exit: 0 }) }));
          const inner = JSON.parse((JSON.parse(twice) as { a: string }).a) as { out: string };
          expect(inner.out, twice).toContain(kept);
        }
      }
    }
  });

  it("keeps the lines between two values that each only open a quote", () => {
    const [on, off] = GREP[0];
    const text = `${on}password${off}: "\nkept one\nkept two\n${on}secret${off}: "\nkept three`;
    for (const encoded of encodings(text).slice(1)) {
      const out = redactText(encoded);
      for (const kept of ["kept one", "kept two", "secret", "kept three"]) expect(out, encoded).toContain(kept);
    }
  });

  it("keeps the fields after a line that gives an option", () => {
    const [on, off] = GREP[0];
    for (const line of [`a.ts-4-  ${on}--password${off} ${VALUE}`, `${on}--password${off}=${VALUE}`]) {
      const out = redactText(JSON.stringify({ out: line, exit: 0 }));
      expect(out).not.toContain(VALUE);
      expect(JSON.parse(out), out).toHaveProperty("exit", 0);
    }
  });

  it("hides the value beside a string that is read by itself", () => {
    const [on, off] = GREP[0];
    for (const text of [
      `{"out":"${on}note${off}: a\\nb","pass${on}word${off}":"${VALUE}"}`,
      `{"pass${on}word${off}":"one\\n${VALUE}","out":"kept"}`,
      `["mysql","${on}--password${off}","${VALUE}"]`,
      `["cu${on}rl${off}","-u","bob:${VALUE}"]`,
      `["${on}curl${off}","-ubob:${VALUE}"]`,
      `["${on}curl${off}","--user=bob:${VALUE}"]`,
      `["curl ${on}-u${off}","bob:${VALUE}"]`,
    ]) {
      expect(redactText(text), text).not.toContain(VALUE);
    }
  });

  it("changes nothing where no secret is named", () => {
    for (const [on, off] of [...GREP, ...OTHERS]) {
      for (const text of [`the ${on}word${off} list: kept`, `pass${on}age${off}: kept`, `${on}keyboard${off}=kept`]) {
        for (const encoded of encodings(text)) expect(redactText(encoded), encoded).toBe(encoded);
      }
    }
  });

  it("is read in time where leaving a code out makes another", () => {
    const nested = `{"out":"${ESC.repeat(20_000)}${"[K".repeat(20_000)}x\\npass${ESC}[Kword=\\nkept"}`;
    const started = performance.now();
    redactLargeText(nested);
    expect(performance.now() - started).toBeLessThan(5_000);
  }, 30_000);

  it("is read in time after long runs of written line breaks", () => {
    const [on, off] = GREP[0];
    let text = `item${"\n".repeat(12)}${on}API_TOKEN${off}=value`.repeat(80);
    for (let level = 0; level < 3; level += 1) text = JSON.stringify({ a: text });
    const started = performance.now();
    redactText(text);
    expect(performance.now() - started).toBeLessThan(1_500);
  }, 30_000);

  it("takes time in step with the length where each value is on the line after its name", () => {
    const timed = (size: number): number => {
      const unit = `x-${ESC}[Kapi-key:\\nV word `;
      const text = `{"out":"${unit.repeat(Math.ceil(size / unit.length))}"}`;
      const started = performance.now();
      redactLargeText(text);
      return performance.now() - started;
    };
    timed(50_000);
    // Four times the length, so 16 times the time if it were quadratic.
    const quarter = timed(200_000);
    expect(timed(800_000)).toBeLessThan(10 * quarter);
  }, 60_000);

  it("is read once on a long line", () => {
    for (const unit of [`pass${ESC}[Kword: a; `, `${ESC}[Kpassword${ESC}[K=x `, `a${ESC}[K`, "--pass\\u001b[Kword ", `pwd=${ESC}[K\\n`]) {
      const text = unit.repeat(Math.ceil(100_000 / unit.length));
      const started = performance.now();
      redactLargeText(text);
      expect(performance.now() - started, unit).toBeLessThan(5_000);
    }
  }, 60_000);
});

const BEL = "\u0007";
/** Other sequences than colour codes and the erase-line one, which stand around a word in a terminal's output. */
const SEQUENCES: [string, string][] = [
  // What `tput sgr0` writes, for `xterm` and for `screen`.
  [`${ESC}[1m`, `${ESC}(B${ESC}[m`],
  [`${ESC}[1m`, `${ESC}[m\u000f`],
  ["\\u001b[1m", "\\u001b(B\\u001b[m"],
  ["\\e[1m", "\\e[m\\017"],
  // Colours written with `:`.
  [`${ESC}[38:5:196m`, `${ESC}[0m`],
  ["\\033[38:5:196m", "\\033[0m"],
  // A hyperlink, ended by BEL or by `ESC\`.
  [`${ESC}]8;;https://h.test/a?b=1${BEL}`, `${ESC}]8;;${BEL}`],
  [`${ESC}]8;;https://h.test${ESC}\\`, `${ESC}]8;;${ESC}\\`],
  ["\\u001b]8;;https://h.test\\u0007", "\\u001b]8;;\\u0007"],
  ["\\e]8;;https://h.test\\a", "\\e]8;;\\a"],
  ["\\033]8;;https://h.test\\033\\\\", "\\033]8;;\\033\\\\"],
  // Other ways to move the cursor, or to keep its place.
  [`${ESC}7${ESC}[?25l`, `${ESC}[2 q${ESC}8`],
];

describe("another terminal sequence in or around a secret's name", () => {
  it.each(SEQUENCES)("leaves the value hidden, with %j and %j", (on, off) => {
    for (const text of named(on, off)) expectHidden(text);
  }, 60_000);

  it("keeps the lines after it, as they are or as a string writes them", () => {
    for (const [on, off] of SEQUENCES) {
      const text = `pass${on}word${off}: ${VALUE}\nkept line one\nkept line two`;
      for (const encoded of encodings(text)) {
        const out = redactText(encoded);
        expect(out, encoded).not.toContain(VALUE);
        expect(out, encoded).toContain("kept line one");
        expect(out, encoded).toContain("kept line two");
      }
    }
  }, 30_000);

  it("changes nothing where no secret is named", () => {
    for (const [on, off] of SEQUENCES) {
      for (const text of [`the ${on}word${off} list: kept`, `pass${on}age${off}: kept`, `${on}keyboard${off}=kept`]) {
        for (const encoded of encodings(text)) expect(redactText(encoded), encoded).toBe(encoded);
      }
    }
  });

  // A hyperlink that nothing ends takes none of what follows it.
  it("reads on where a sequence is not ended", () => {
    const text = `${ESC}]8;;https://h.test\npassword: ${VALUE}\nkept line`;
    for (const encoded of encodings(text)) {
      const out = redactText(encoded);
      expect(out, encoded).not.toContain(VALUE);
      expect(out, encoded).toContain("kept line");
    }
  });

  it("is read once on a long line", () => {
    const units = [
      `pass${ESC}(Bword: a; `,
      `${ESC}]8;;https://h.test `,
      `\\u001b]8;;https:\\/\\/h.test `,
      `\\u001b]\\/\\/\\/`,
      `${ESC}]${BEL}`,
      `${ESC}\\`,
      "\\\\\\\\u001b",
      `pwd=${ESC}(B\\n`,
    ];
    for (const unit of units) {
      for (const text of [unit.repeat(Math.ceil(200_000 / unit.length)), `${unit}${"\\".repeat(200_000)}`]) {
        const started = performance.now();
        redactLargeText(text);
        expect(performance.now() - started, unit).toBeLessThan(5_000);
      }
    }
  }, 120_000);
});
