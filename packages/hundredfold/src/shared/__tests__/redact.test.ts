import { describe, expect, it } from "vitest";
import { redactText, redactJson, redactLargeText } from "../redact.js";

// For the tests over very long inputs: a stall check at about five times their usual time, so that a busy machine passes.
// Each needs a test timeout above it, or Vitest's 5 s default fails the test first.
const LONG_INPUT_LIMIT_MS = 15_000;
const LONG_INPUT_TIMEOUT_MS = 60_000;

/**
 * Fails when `redactText` slows faster than its text grows, however slow the machine is: eight times the text costs a
 * linear reading about 8 times the CPU time and a quadratic one 64 times. It does not work on `redactLargeText`, whose
 * bounded chunks keep a quadratic rule linear in the total.
 */
function expectLinearRedaction(unit: string): void {
  const cpuMs = (length: number): number => {
    const text = unit.repeat(Math.ceil(length / unit.length));
    const before = process.cpuUsage();
    redactText(text);
    const { user, system } = process.cpuUsage(before);
    return (user + system) / 1_000;
  };
  cpuMs(100_000); // warm up
  const small = Math.max(cpuMs(100_000), 25); // the floor keeps a very short reading's noise out of the ratio
  expect(cpuMs(800_000) / small, JSON.stringify(unit)).toBeLessThan(24);
}

/**
 * Fails when `run` costs more than linearly in its input, however loaded the machine is. Under load the CPU time of a
 * run inflates by about the same factor at every size, so what is compared is the ratio of two sizes in one run: four
 * times the input costs about four times the CPU time, and a quadratic rule sixteen times. The threshold sits between
 * the two. Sizes are chosen so that a run stays affordable on a loaded machine.
 */
function expectLinearTime(text: (length: number) => string, run: (input: string) => void, label: string): void {
  // This thread's CPU time where Node has it: the process total also counts the compiler and collector threads, which
  // a busy machine makes noisy at these sizes.
  const cpuNow = (): NodeJS.CpuUsage => (typeof process.threadCpuUsage === "function" ? process.threadCpuUsage() : process.cpuUsage());
  const cpuMs = (length: number): number => {
    const input = text(length);
    const before = cpuNow();
    run(input);
    const now = cpuNow();
    return (now.user - before.user + (now.system - before.system)) / 1_000;
  };
  // Both sizes are past one chunk of redactLargeText (32 KiB), so both take the path that splits the text; a size within
  // one chunk does not compare. Noise only ever adds time, so the small reading is the least of two runs, floored at 25 ms:
  // CPU time on some systems moves in ticks of about 15 ms, and a reading of 0 would make the ratio Infinity or NaN.
  cpuMs(40_000); // warm up
  const small = Math.max(Math.min(cpuMs(40_000), cpuMs(40_000)), 25);
  // A ratio at the limit is measured again and the lower reading kept, so one pause in the large run does not fail the test.
  let large = cpuMs(160_000);
  if (large / small >= 8) large = Math.min(large, cpuMs(160_000));
  expect(large / small, label).toBeLessThan(8);
}

/** Both redactors on one unit's long run: on one line, and as a run of lines. */
function expectLinearRedactionOfBoth(unit: string): void {
  const both = (input: string): void => {
    redactText(input);
    redactLargeText(input);
  };
  expectLinearTime((length) => unit.repeat(Math.ceil(length / unit.length)), both, JSON.stringify(unit));
  expectLinearTime((length) => `${unit}\n`.repeat(Math.ceil(length / (unit.length + 1))), both, `${JSON.stringify(unit)} as lines`);
}

describe("Hermes-style redaction", () => {
  it("redacts auth headers, env assignments, private keys, token prefixes, and userinfo URLs", () => {
    const authScheme = "Bear" + "er";
    const input = [
      `Authorization: ${authScheme} sk-live_1234567890abcdef`,
      "OPENAI_API_KEY=sk-proj-1234567890abcdef",
      "-----BEGIN PRIVATE KEY-----\nsecret-key-body\n-----END PRIVATE KEY-----",
      "postgres://alice:secretpass@db.example/app",
      "xox" + "b-1234567890-abcdefghijklmnop",
      "slack:\n  botToken: custom-secret-value\n  signingSecret: another-secret-value",
    ].join("\n");
    const out = redactText(input);
    expect(out).not.toContain("sk-live_1234567890abcdef");
    expect(out).not.toContain("sk-proj-1234567890abcdef");
    expect(out).not.toContain("secret-key-body");
    expect(out).not.toContain("secretpass");
    expect(out).not.toContain("abcdefghijklmnop");
    expect(out).not.toContain("custom-secret-value");
    expect(out).not.toContain("another-secret-value");
    expect(out).toContain(`Authorization: ${authScheme} [REDACTED]`);
    expect(out).toContain("OPENAI_API_KEY=[REDACTED]");
    expect(out).toContain("[REDACTED PRIVATE KEY]");
  });

  it("recursively redacts JSON secret fields while preserving harmless fields", () => {
    expect(redactJson({ token: "abc", nested: { password: "pw", model: "opus" } })).toEqual({
      token: "[REDACTED]",
      nested: { password: "[REDACTED]", model: "opus" },
    });
  });

  it("redacts bare key assignments, CLI password forms and key-shaped tokens", () => {
    const out = redactText([
      "ENCRYPTION_KEY=abcdef0123456789",
      "curl -H 'X-API-Key: key-value-1234' -u bob:pw-value-1 https://example.com",
      "mysql --password hunter2 --user root",
      "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlMTIzNDU",
      "aws AKIAABCDEFGHIJKLMNOP",
    ].join("\n"));
    for (const secret of ["abcdef0123456789", "key-value-1234", "pw-value-1", "hunter2", "eyJhbGciOiJIUzI1NiJ9", "AKIAABCDEFGHIJKLMNOP"]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("--user root");
  });

  it("leaves ordinary flags alone", () => {
    const command = "mkdir -p /tmp/x && git push -u origin main && sort -u list.txt";
    expect(redactText(command)).toBe(command);
  });

  it("redacts a private key whose end was cut off", () => {
    const out = redactText("before\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA");
    expect(out).toBe("before\n[REDACTED PRIVATE KEY]");
  });

  it("does not stall on a long run of blank lines", () => {
    const started = Date.now();
    redactText(`${"\n".repeat(100_000)}x`);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe("redactLargeText", () => {
  it("is redactText on a text that fits one chunk", () => {
    const text = "OPENAI_API_KEY=sk-proj-1234567890abcdef\nplain";
    expect(redactLargeText(text)).toBe(redactText(text));
  });

  it("redacts a secret at the start of a chunk after a long run of text", () => {
    const body = "word ".repeat(30_000);
    const out = redactLargeText(`${body}\nAuthorization: Bearer abcdef0123456789xyz\n${body}\nOPENAI_API_KEY=zzzz-value\n`);
    expect(out).not.toContain("abcdef0123456789xyz");
    expect(out).not.toContain("zzzz-value");
    expect(out).toContain("Authorization: Bearer [REDACTED]");
  });

  it("redacts a private key that spans chunks, and everything after one that never ends", () => {
    const key = `-----BEGIN RSA PRIVATE KEY-----\n${"MIIEowIBAAKCAQEA\n".repeat(8_000)}-----END RSA PRIVATE KEY-----`;
    const out = redactLargeText(`head\n${key}\ntail`);
    expect(out).toBe("head\n[REDACTED PRIVATE KEY]\ntail");
    const cut = redactLargeText(`${"x\n".repeat(20_000)}-----BEGIN PRIVATE KEY-----\n${"MIIEowIBAAKCAQEA\n".repeat(8_000)}`);
    expect(cut.endsWith("[REDACTED PRIVATE KEY]")).toBe(true);
    expect(cut).not.toContain("MIIEowIBAAKCAQEA");
  });

  it("keeps a text's length and order when nothing is secret", () => {
    const text = Array.from({ length: 60_000 }, (_, i) => `line ${i}`).join("\n");
    expect(redactLargeText(text)).toBe(text);
  });

  it("does not stall on a megabyte that backtracks badly", () => {
    const started = Date.now();
    for (const unit of ["A_TOKEN", "\n", "-", "a", "-----BEGIN PRIVATE KEY-----\n", "   auth"]) {
      redactLargeText(unit.repeat(Math.ceil(1_000_000 / unit.length)).slice(0, 1_000_000));
    }
    expect(Date.now() - started).toBeLessThan(LONG_INPUT_LIMIT_MS);
  }, LONG_INPUT_TIMEOUT_MS);

  it("still redacts a long variable name, a key name and a `token:` line", () => {
    expect(redactText("MY_SERVICE_ACCESS_TOKEN_VALUE = hunter2")).toContain("[REDACTED]");
    expect(redactText("db.client-secret: hunter2")).toContain("[REDACTED]");
  });

  it("redacts a secret whatever the length of its name", () => {
    const pad = "A".repeat(100);
    expect(redactText(`${pad}_TOKEN=supersecretvalue1`)).toBe(`${pad}_TOKEN=[REDACTED]`);
    expect(redactText(`TOKEN_${pad}=supersecretvalue1`)).toBe(`TOKEN_${pad}=[REDACTED]`);
    expect(redactText(`${pad.toLowerCase()}_token: supersecretvalue1`)).toBe(`${pad.toLowerCase()}_token: [REDACTED]`);
    expect(redactText(`spring.${"datasource.".repeat(10)}password: supersecretvalue1`)).toContain("password: [REDACTED]");
    expect(redactText(`${pad}=harmless`)).toBe(`${pad}=harmless`);
    expect(redactText("Authorization: Bearer abc123def456")).toBe("Authorization: Bearer [REDACTED]");
  });

  it("redacts a secret that follows another name=value pair", () => {
    expect(redactText("a=1&token=abc123secret")).toBe("a=1&token=[REDACTED]");
    expect(redactText("x=y&password=hunter2hunter2")).toBe("x=y&password=[REDACTED]");
    expect(redactText("id=5;secret=abc123")).toBe("id=5;secret=[REDACTED]");
    expect(redactText("name=a,token=zzz999")).toBe("name=a,token=[REDACTED]");
    expect(redactText("FOO=BAR_TOKEN=abc123")).toBe("FOO=BAR_TOKEN=[REDACTED]");
    expect(redactText("A_TOKEN=one B_SECRET = two plain=three")).toBe("A_TOKEN=[REDACTED] B_SECRET = [REDACTED] plain=three");
  });

  it("finds a secret that sits on a cut in text with no spaces or line breaks", () => {
    // 32,768 is the chunk size: put a different secret shape across it at every nearby offset.
    for (const secret of ['"password":"hunter2hunter2"', ",API_TOKEN=ghp_abcdefghijklmnop12345,"]) {
      for (let offset = 32_768 - secret.length - 2; offset <= 32_768 + 2; offset++) {
        const text = `${"a".repeat(offset)}${secret}${"b".repeat(40_000)}`;
        const out = redactLargeText(text);
        expect(out, `offset ${offset}`).not.toMatch(/hunter2|ghp_abcdef/);
      }
    }
  });

  it("redacts every entry of a long compact JSON text", () => {
    const text = JSON.stringify(Array.from({ length: 3_000 }, (_, i) => ({ id: i, password: `hunter${i}xyz`, note: "ok" })));
    expect(text.length).toBeGreaterThan(100_000);
    const out = redactLargeText(text);
    expect(out).not.toMatch(/hunter\d/);
    expect(out.match(/\[REDACTED\]/g)).toHaveLength(3_000);
  });
});

describe("credentials in a URL", () => {
  it("are found behind a long scheme with dots, pluses and dashes", () => {
    const out = redactText("postgresql+asyncpg://app:pw-value-9@db.example/app and git+ssh-tunnel.v2://bot:tok-value-7@host/x");
    expect(out).not.toContain("pw-value-9");
    expect(out).not.toContain("tok-value-7");
    expect(out).toContain("postgresql+asyncpg://app:[REDACTED]@");
  });

  it("take linear time on a long run of dotted words", () => {
    const started = Date.now();
    redactText("a.".repeat(100_000));
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});

describe("secret shapes the first rules missed", () => {
  // Each shape with its value; the value must not survive either redactor.
  const shapes: Array<[string, string, string]> = [
    ["a JSON key whose last word is a secret word", '{"access_token":"fixture-one"}', "fixture-one"],
    ["a camelCase JSON key ending in a secret word", '{"clientSecret": "fixture-two"}', "fixture-two"],
    ["a JSON key with a dash", '{"x-api-key":"fixture-three"}', "fixture-three"],
    ["JSON nested as an escaped string", '{"data":"{\\"token\\":\\"fixture-four\\"}"}', "fixture-four"],
    ["a quoted assignment with a space in its value", 'API_TOKEN="two words fixture-five"', "fixture-five"],
    ["a single-quoted assignment with a space", "API_TOKEN='two words fixture-six'", "fixture-six"],
    ["a grep line with a path and line number", "file:3:password: fixture-seven", "fixture-seven"],
    ["a grep context line with dashes", "file-3-password: fixture-eight", "fixture-eight"],
    ["a grep line with a bare line number", "3:password: fixture-nine", "fixture-nine"],
  ];

  for (const [name, input, secret] of shapes) {
    it(`redacts ${name}`, () => {
      expect(redactText(input)).not.toContain(secret);
      expect(redactLargeText(input)).not.toContain(secret);
    });
  }

  it("keeps the shape around the value", () => {
    expect(redactText('{"access_token":"fixture-one","id":"keep"}')).toBe('{"access_token":"[REDACTED]","id":"keep"}');
    expect(redactText('{"data":"{\\"token\\":\\"fixture-four\\"}"}')).toBe('{"data":"{\\"token\\":\\"[REDACTED]\\"}"}');
    expect(redactText('API_TOKEN="two words fixture-five" next')).toBe('API_TOKEN="[REDACTED]" next');
    expect(redactText("file:3:password: fixture-seven")).toBe("file:3:password: [REDACTED]");
  });

  it("finds a secret of each shape across a chunk cut", () => {
    // Grep lines are left out: their prefix is read only within 200 characters of the line start, which a
    // single long line passes whatever the cut does. Their shapes are tested on their own above.
    // A bearer header is the case that needs the seam: its cut can fall between the scheme and the token.
    const cuts: Array<[string, string, string]> = [...shapes.filter(([name]) => !/grep/.test(name)), ["a bearer header", "Authorization: Bearer fixture-bearer", "fixture-bearer"]];
    for (const [, input, secret] of cuts) {
      for (let offset = 32_768 - input.length - 2; offset <= 32_768 + 2; offset++) {
        // No spaces or line breaks in the filler, so the cut can fall inside the shape: `|` is no word
        // character and no cut point, so the shape still starts a word.
        const text = `${"a".repeat(Math.max(0, offset))}|${input}|${"b".repeat(40_000)}`;
        expect(redactLargeText(text), `offset ${offset}`).not.toContain(secret);
      }
    }
  });

  it("leaves plain text that only mentions such a word as it was", () => {
    expect(redactText('{"author":"fixture-x","tokens":"5"}')).toBe('{"author":"fixture-x","tokens":"5"}');
    expect(redactText("docs.md:3: passwords are hashed")).toBe("docs.md:3: passwords are hashed");
    expect(redactText('MESSAGE="plain words"')).toBe('MESSAGE="plain words"');
    expect(redactText('API_TOKEN=""')).toBe('API_TOKEN=""');
  });

  it("runs a quoted value to its closing quote, or to its line's end when it never closes", () => {
    expect(redactText('API_TOKEN="open\nnext line')).toBe("API_TOKEN=[REDACTED]\nnext line");
    expect(redactText(`API_TOKEN="${"w ".repeat(2_000)}"`)).toBe('API_TOKEN="[REDACTED]"');
    expect(redactLargeText(`${"a".repeat(32_700)} API_TOKEN="${"w ".repeat(300)}" tail`)).not.toContain("w w w w w w w w");
  });

  it("takes linear time on one long unbroken run of each shape", () => {
    const units = ['"access_token":"', 'API_TOKEN="', "file:3:password: ", "3:password:", '"token\\":\\"', "file:1:a:1:"];
    const started = Date.now();
    for (const unit of units) {
      redactText(unit.repeat(Math.ceil(300_000 / unit.length)));
      redactLargeText(unit.repeat(Math.ceil(1_000_000 / unit.length)));
    }
    expect(Date.now() - started).toBeLessThan(LONG_INPUT_LIMIT_MS);
    for (const unit of units) expectLinearRedaction(unit);
  }, LONG_INPUT_TIMEOUT_MS);
});

describe("a value word that runs past its quotes", () => {
  // The value continues after a closing quote; every byte of the word must go.
  const leaks = [
    'API_TOKEN=""fixture-leak',
    'API_KEY="""fixture-leak"""',
    "API_KEY='''fixture-leak'''",
    'API_TOKEN="abc"fixture-leak',
    "PASSWORD='abc'\\''fixture-leak'",
    "password='ab''fixture-leak'",
    'API_TOKEN="$PFX"fixture-leak',
  ];

  for (const input of leaks) {
    it(`redacts the whole word of ${JSON.stringify(input)}`, () => {
      expect(redactText(input)).not.toContain("fixture-leak");
      expect(redactLargeText(input)).not.toContain("fixture-leak");
    });
  }

  it("keeps the quotes only when the word is exactly one quoted string", () => {
    expect(redactText('API_TOKEN="abc" next')).toBe('API_TOKEN="[REDACTED]" next');
    expect(redactText('API_TOKEN="abc"fixture-leak next')).toBe("API_TOKEN=[REDACTED] next");
  });

  it("leaves an empty pair that ends its word as it is", () => {
    expect(redactText('API_TOKEN="" next')).toBe('API_TOKEN="" next');
    expect(redactText("API_TOKEN=''")).toBe("API_TOKEN=''");
  });
});

describe("a quote that closes an outer string is not a value's opening quote", () => {
  it("leaves a grep pattern and a call's string as they are", () => {
    expect(redactText('grep "TOKEN=" .env && echo done')).toBe('grep "TOKEN=" .env && echo done');
    expect(redactText('if line.startswith("API_KEY="):  # c')).toBe('if line.startswith("API_KEY="):  # c');
  });
});

describe("a value that follows a quote closing an outer string", () => {
  // The quote after `=` ends the string opened before the name; what runs on from it is the value.
  const leaks: Array<[string, string]> = [
    ['run-image -e "API_TOKEN="fixture-leak image', 'run-image -e "API_TOKEN=[REDACTED] image'],
    ['run-image --build-arg "NPM_TOKEN="fixture-leak""', 'run-image --build-arg "NPM_TOKEN=[REDACTED]'],
    ["env 'PASSWORD='fixture-leak ./run", "env 'PASSWORD=[REDACTED] ./run"],
    ['echo "x";"SECRET_KEY="fixture-leak', 'echo "x";"SECRET_KEY=[REDACTED]'],
    // Here the quote before the name closes an earlier string, so the one after `=` opens the value.
    ['echo "x"PASSWORD="two words fixture-leak" next', 'echo "x"PASSWORD="[REDACTED]" next'],
  ];

  for (const [input, expected] of leaks) {
    it(`redacts the value of ${JSON.stringify(input)}`, () => {
      expect(redactText(input)).toBe(expected);
      expect(redactLargeText(input)).toBe(expected);
    });
  }
});

describe("a quote that closes an outer string after a value", () => {
  // Plain text after the value, exactly as it was.
  const cases: Array<[string, string]> = [
    ['echo "API_TOKEN=abc123" >> settings.txt && remove-dir ./build', 'echo "API_TOKEN=[REDACTED]" >> settings.txt && remove-dir ./build'],
    ["run-image -e 'DB_PASSWORD=abc123' image serve --port 8080", "run-image -e 'DB_PASSWORD=[REDACTED]' image serve --port 8080"],
    ["shell -c 'export TOKEN=\"abc\"' && remove-dir ./build", "shell -c 'export TOKEN=\"[REDACTED]\"' && remove-dir ./build"],
    ['shell -c "export TOKEN=\'abc\'" && remove-dir ./build', 'shell -c "export TOKEN=\'[REDACTED]\'" && remove-dir ./build'],
    ['fetch "https://host/v1?access_token=abc123" --header "Accept: application/json"', 'fetch "https://host/v1?access_token=[REDACTED]" --header "Accept: application/json"'],
    ['run("API_TOKEN=abc123"); next()', 'run("API_TOKEN=[REDACTED]"); next()'],
  ];

  for (const [input, expected] of cases) {
    it(`keeps the text after the value of ${JSON.stringify(input)}`, () => {
      expect(redactText(input)).toBe(expected);
      expect(redactLargeText(input)).toBe(expected);
    });
  }

  it("reads the same when redacted a second time, as a chunk seam does", () => {
    for (const [, once] of cases) {
      expect(redactText(once)).toBe(once);
      // The seam may start after the outer string's opening quote.
      expect(redactText(once.slice(once.indexOf("=") - 5))).toBe(once.slice(once.indexOf("=") - 5));
    }
  });

  it("keeps a quote inside a value when no outer string is open", () => {
    expect(redactText('PASSWORD=ab",fixture-leak cd')).not.toContain("fixture-leak");
    expect(redactText('echo "x" && PASSWORD=ab",fixture-leak cd')).not.toContain("fixture-leak");
  });

  it("stays linear on many such strings on one line", () => {
    const started = Date.now();
    const units = ['"TOKEN=abc" ', '"TOKEN="abc ', "'TOKEN=' ", 'TOKEN=a", '];
    for (const unit of units) {
      redactText(unit.repeat(Math.ceil(200_000 / unit.length)));
      redactLargeText(unit.repeat(Math.ceil(1_000_000 / unit.length)));
    }
    expect(Date.now() - started).toBeLessThan(LONG_INPUT_LIMIT_MS);
    for (const unit of units) expectLinearRedaction(unit);
  }, LONG_INPUT_TIMEOUT_MS);
});

describe("whatever stands between `=` and a secret without a space", () => {
  // Everything up to the first space after `=` is the value, but for quotes and punctuation that trail it.
  const before = ["", "(", ";", "\\", 'e "', "it's ", 'echo "x"', 'bash -c "', "sh -c '", '5" x; ', '{"cmd":"'];
  const starts = ['"', "'", '\\"', "\\'", '""', 'a"', "a')", ...["", ")", ",", ";", "]", "}", "|", "&", "<", ">", ".", ":"].flatMap((c) => [c, `"${c}`, `'${c}`, `\\"${c}`, `a"${c}`])];

  it("never shows the secret, as written or JSON-encoded once or twice", () => {
    const inputs = before.flatMap((prefix) => starts.flatMap((start) => {
      const plain = `${prefix}PASSWORD=${start}fixture-leak`;
      const once = JSON.stringify({ cmd: plain });
      return [plain, once, JSON.stringify({ data: once })];
    }));
    expect(inputs.filter((input) => redactText(input).includes("fixture-leak") || redactLargeText(input).includes("fixture-leak"))).toEqual([]);
  });

  it("hides a password that starts with punctuation between escaped quotes", () => {
    for (const first of [")", ",", ";", "]", "}", "|", "&", "<", ">"]) {
      for (const input of [
        JSON.stringify({ cmd: `export PASSWORD="${first}fixture-leak" && ./run`, id: 1 }),
        `bash -c "PASSWORD=\\"${first}fixture-leak\\" ./run"`,
      ]) {
        expect(redactText(input), input).not.toContain("fixture-leak");
      }
    }
  });
});

describe("an assignment and a JSON pair on one line", () => {
  // Each rule reads the text as it was: neither may remove what the other goes by.
  const lines = [
    'TOKEN=" "password": "fixture-leak"',
    "PASSWORD=' '\"token\": \"fixture-leak\"",
    'TOKEN="token":"" "password":"fixture-leak"',
    '"token":"TOKEN="fixture-leak',
    '"_token":"PASSWORD="fixture-leak',
  ];

  for (const line of lines) {
    it(`hides both values of ${JSON.stringify(line)}`, () => {
      expect(redactText(line)).not.toContain("fixture-leak");
      expect(redactLargeText(line)).not.toContain("fixture-leak");
    });
  }
});

describe("the text after a quoted assignment", () => {
  const item = { id: 3, cmd: 'export API_TOKEN="abc" && ls', note: "plain text" };
  const cases: Array<[string, string]> = [
    ['{"a":"API_TOKEN=\\"abc\\" node x","build":"tsc"}', '{"a":"API_TOKEN=\\"[REDACTED]\\" node x","build":"tsc"}'],
    [JSON.stringify([item, item]), JSON.stringify([item, item]).replaceAll("abc", "[REDACTED]")],
    ['bash -c "run -e \'API_TOKEN=abc\' img && ls" && make test', 'bash -c "run -e \'API_TOKEN=[REDACTED]\' img && ls" && make test'],
    ['bash -c "run -e API_TOKEN=\'abc def\' img" && make test', 'bash -c "run -e API_TOKEN=\'[REDACTED]\' img" && make test'],
    ["bash -c 'grep \"API_TOKEN=\" f && echo \"x\"' && make", "bash -c 'grep \"API_TOKEN=\" f && echo \"x\"' && make"],
    ['grep "^API_TOKEN=" settings.txt && echo "done"', 'grep "^API_TOKEN=" settings.txt && echo "done"'],
    ['echo "export API_TOKEN=" >> f && echo "done"', 'echo "export API_TOKEN=" >> f && echo "done"'],
    ['don\'t grep "TOKEN=" .env | grep "x"', 'don\'t grep "TOKEN=" .env | grep "x"'],
    ['Set "TOKEN=abc". Then restart', 'Set "TOKEN=[REDACTED]". Then restart'],
    ['TOKEN="abc def"; echo "done"', 'TOKEN="[REDACTED]"; echo "done"'],
    ["PASSWORD=it's here, isn't it", "PASSWORD=[REDACTED] here, isn't it"],
    ['API_TOKEN="never closed and more', "API_TOKEN=[REDACTED] closed and more"],
  ];

  for (const [input, expected] of cases) {
    it(`is kept for ${JSON.stringify(input)}`, () => {
      expect(redactText(input)).toBe(expected);
      expect(redactLargeText(input)).toBe(expected);
    });
  }

  it("still hides a value after a quote that closes an earlier string", () => {
    expect(redactText('echo "x"PASSWORD=";fixture-leak"')).toBe('echo "x"PASSWORD="[REDACTED]"');
  });
});

describe("a long line with no cut point outside its quotes", () => {
  const token = `ghp_${"Q7".repeat(18)}`;
  const words = "word ".repeat(60_000);
  const lines: Array<[string, (at: number) => string]> = [
    ["a JSON string", (at) => `{"log":"${words.slice(0, at - 9)} ${token} ${words}"}`],
    ["text after an apostrophe", (at) => `don't ${words.slice(0, at - 7)} ${token} ${words}`],
  ];

  for (const [name, line] of lines) {
    it(`does not cut through a token in ${name}`, () => {
      for (let at = 32_768 - token.length; at <= 32_768; at += 5) {
        expect(redactLargeText(line(at)), `offset ${at}`).not.toMatch(/Q7Q7|7Q7Q/);
      }
    });
  }

  it("takes linear time on escaped JSON", () => {
    const unit = '{\\"id\\":\\"abc\\",\\"n\\":1},';
    const started = Date.now();
    redactLargeText(unit.repeat(Math.ceil(8_000_000 / unit.length)));
    expect(Date.now() - started).toBeLessThan(LONG_INPUT_LIMIT_MS);
    expectLinearRedaction(unit);
  }, LONG_INPUT_TIMEOUT_MS);
});

describe("a long JSON string value", () => {
  it("is redacted without overflowing the regex stack, and a plain one is left alone", () => {
    const long = "a".repeat(16_000_000);
    expect(() => redactText(`{"note":"${long}"}`)).not.toThrow();
    expect(redactText(`{"note":"${long}"}`)).toBe(`{"note":"${long}"}`);
    expect(redactText(`{"token":"${long}"}`)).toBe('{"token":"[REDACTED]"}');
  });
});

/** `value` as a JSON string value, `depth` times over: a tool's output inside a tool's output. */
function encoded(value: unknown, depth: number): string {
  let text = JSON.stringify(value);
  for (let i = 0; i < depth; i += 1) text = JSON.stringify({ data: text });
  return text;
}

describe("formats still stored in clear", () => {
  // Each input with its exact output: the value gone, everything around it as it was.
  const cases: Record<string, Array<[string, string]>> = {
    "a key that names an access key or a passphrase": [
      ['{"SecretAccessKey":"fixture-leak","AccessKeyId":"keep"}', '{"SecretAccessKey":"[REDACTED]","AccessKeyId":"keep"}'],
      ['{"access_key": "fixture-leak"}', '{"access_key": "[REDACTED]"}'],
      ['{"passphrase":"two fixture-leak","n":1}', '{"passphrase":"[REDACTED]","n":1}'],
      ['{"SECRET_KEY":"fixture-leak","n":1}', '{"SECRET_KEY":"[REDACTED]","n":1}'],
      ["passphrase: fixture-leak", "passphrase: [REDACTED]"],
      ["access_key: fixture-leak", "access_key: [REDACTED]"],
      ["access_key_id: keep", "access_key_id: keep"],
      ["SSH_PASSPHRASE=fixture-leak ./run", "SSH_PASSPHRASE=[REDACTED] ./run"],
    ],
    "JSON inside JSON": [1, 2, 3].map((depth) => [
      encoded({ password: 'two "fixture-leak" \\', note: "keep" }, depth),
      encoded({ password: "[REDACTED]", note: "keep" }, depth),
    ]),
    "a JSON value with an escaped quote or backslash": [
      ['{"password":"ab\\"fixture-leak","id":"keep"}', '{"password":"[REDACTED]","id":"keep"}'],
      ['{"password":"fixture-leak\\\\","id":"keep"}', '{"password":"[REDACTED]","id":"keep"}'],
      ['{"password":"fixture-leak\\\\\\"","id":"keep"}', '{"password":"[REDACTED]","id":"keep"}'],
      [`{'out': '{"password":"ab\\\\"fixture-leak","id":"keep"}'}`, `{'out': '{"password":"[REDACTED]","id":"keep"}'}`],
      // Source code that holds escaped JSON doubles the backslash.
      ['x = "{\\\\"token\\\\":\\\\"fixture-leak\\\\"}"', 'x = "{\\\\"token\\\\":\\\\"[REDACTED]\\\\"}"'],
      ['send "{\\"token\\":\\"fixture-leak\\"}" && echo "done"', 'send "{\\"token\\":\\"[REDACTED]\\"}" && echo "done"'],
    ],
    "a line's value with a `#` in it": [
      ["password: abc#fixture-leak", "password: [REDACTED]"],
      ["password: abc #fixture-leak", "password: [REDACTED]"],
      ["password: #fixture-leak", "password: [REDACTED]"],
      ['password: "abc # fixture-leak" # keep', "password: [REDACTED] # keep"],
      ["password: it's#fixture-leak # don't", "password: [REDACTED] # don't"],
      ["a.yml:3:password:#fixture-leak", "a.yml:3:password:[REDACTED]"],
      ["a.yml:3:keep:#-12-token: fixture-leak", "a.yml:3:keep:#-12-token: [REDACTED]"],
      ["a.yml:3:password: abc#fixture-leak # keep", "a.yml:3:password: [REDACTED] # keep"],
      ["token: fixture-leak # keep\nplain: a # b", "token: [REDACTED] # keep\nplain: a # b"],
      ["password: # set me", "password: # set me"],
    ],
    "an escaped space in a shell value": [
      ["PASSWORD=my\\ fixture-leak next", "PASSWORD=[REDACTED] next"],
      ["PASSWORD=a\\ b\\ fixture-leak next", "PASSWORD=[REDACTED] next"],
      [encoded({ cmd: "PASSWORD=my\\ fixture-leak next" }, 0), encoded({ cmd: "PASSWORD=[REDACTED] next" }, 0)],
      [encoded({ cmd: "PASSWORD=my\\ fixture-leak next" }, 2), encoded({ cmd: "PASSWORD=[REDACTED] next" }, 2)],
      // An escaped backslash escapes nothing after it.
      ["PASSWORD=fixture-leak\\\\ next", "PASSWORD=[REDACTED] next"],
      [encoded({ cmd: "PASSWORD=fixture-leak\\\\ next" }, 0), encoded({ cmd: "PASSWORD=[REDACTED] next" }, 0)],
      // A continuation joins the next line to the word.
      ["PASSWORD=fixture-leak\\\nnext", "PASSWORD=[REDACTED]"],
    ],
    "a quoted argument that is a whole assignment": [
      ["run -e 'PASSWORD=two fixture-leak' img", "run -e 'PASSWORD=[REDACTED]' img"],
      ['run --env="PASSWORD=two fixture-leak" img && ls', 'run --env="PASSWORD=[REDACTED]" img && ls'],
      ["export 'PASSWORD=two fixture-leak' && ls", "export 'PASSWORD=[REDACTED]' && ls"],
      ["run -e 'PASSWORD=it \"is\" fixture-leak' img", "run -e 'PASSWORD=[REDACTED]' img"],
      [encoded({ cmd: 'run -e "PASSWORD=two fixture-leak" img' }, 1), encoded({ cmd: 'run -e "PASSWORD=[REDACTED]" img' }, 1)],
      ['["run","-e","PASSWORD=two fixture-leak","img"]', '["run","-e","PASSWORD=[REDACTED]","img"]'],
      ['["run","-e","PASSWORD=fixture-leak","img"]', '["run","-e","PASSWORD=[REDACTED]","img"]'],
      ['["run","-e","PASSWORD=a fixture-leak","-e","API_TOKEN=b fixture-leak","img"]', '["run","-e","PASSWORD=[REDACTED]","-e","API_TOKEN=[REDACTED]","img"]'],
      ['["-e","PASSWORD=fixture-leak","-e","API_TOKEN=\\"b fixture-leak\\"","img"]', '["-e","PASSWORD=[REDACTED]","-e","API_TOKEN=[REDACTED]","img"]'],
      ["node x.js && run --name node -e 'PASSWORD=two fixture-leak' img", "node x.js && run --name node -e 'PASSWORD=[REDACTED]' img"],
      ...[0, 1, 2].flatMap((depth): Array<[string, string]> => [2, 3].map((items) => {
        const args = (value: string) => ["run", ...Array.from({ length: items }, (_, i) => ["-e", `TOKEN_${i}=${value}`]).flat(), "keep"];
        return [encoded(args("two fixture-leak"), depth), encoded(args("[REDACTED]"), depth)];
      })),
      ["echo users' ; run -e 'PASSWORD=two fixture-leak' img", "echo users' ; run -e 'PASSWORD=[REDACTED]' img"],
      [`sh -c "run -e 'PASSWORD=two fixture-leak' img"`, `sh -c "run -e 'PASSWORD=[REDACTED]' img"`],
      ["run -e 'PASSWORD=ab'\\''two fixture-leak' img", "run -e 'PASSWORD=[REDACTED] img"],
      [`run -e "PASSWORD='two fixture-leak'" img`, `run -e "PASSWORD='[REDACTED]'" img`],
    ],
    "a single-quoted dict": [
      ["{'password': 'fixture-leak'}", "{'password': '[REDACTED]'}"],
      ["{'a': 1, 'access_token': 'two fixture-leak', 'b': 'keep'}", "{'a': 1, 'access_token': '[REDACTED]', 'b': 'keep'}"],
      [`{'password': "it's fixture-leak", 'b': 'keep'}`, `{'password': "[REDACTED]", 'b': 'keep'}`],
      ["{'password': 'it\\'s \"fixture-leak\"', 'b': 'keep'}", "{'password': '[REDACTED]', 'b': 'keep'}"],
      [encoded({ out: "{'password': 'ab\\' fixture-leak', 'b': 'keep'}" }, 0), encoded({ out: "{'password': '[REDACTED]', 'b': 'keep'}" }, 0)],
      [encoded({ out: "{'password': 'ab\\', fixture-leak', 'b': 'keep'}" }, 1), encoded({ out: "{'password': '[REDACTED]', 'b': 'keep'}" }, 1)],
      ["{'password': 'fixture-leak\\\\', 'b': 'keep'}", "{'password': '[REDACTED]', 'b': 'keep'}"],
      [encoded({ out: "{'password': 'it\\'s fixture-leak', 'b': 'keep'}" }, 0), encoded({ out: "{'password': '[REDACTED]', 'b': 'keep'}" }, 0)],
      ["{'out': '{\\'password\\': \\'two fixture-leak\\', \\'b\\': \\'keep\\'}'}", "{'out': '{\\'password\\': \\'[REDACTED]\\', \\'b\\': \\'keep\\'}'}"],
      ["{'password': 'fixture-leak\nplain 'text'", "{'password': '[REDACTED]\nplain 'text'"],
      ["{'author': 'keep', 'password': ''}", "{'author': 'keep', 'password': ''}"],
    ],
    "a grep line whose path has a space": [
      ["my dir/a.yml:3:password: fixture-leak", "my dir/a.yml:3:password: [REDACTED]"],
      ["my dir/a.yml-3-password: fixture-leak", "my dir/a.yml-3-password: [REDACTED]"],
      ["C:\\My Files\\a.yml:3:  password: fixture-leak", "C:\\My Files\\a.yml:3:  password: [REDACTED]"],
      ["/srv/{a b}/x.yml:3:password: fixture-leak", "/srv/{a b}/x.yml:3:password: [REDACTED]"],
      // A bare line number: what stands in the value is no name.
      ["5:proxy_auth: 10.0.0.1:8080:user:fixture-leak", "5:proxy_auth: [REDACTED]"],
      ["3:token: fixture-leak at 10:20: foo: x", "3:token: [REDACTED]"],
      ["5:password: abc-12-def: fixture-leak", "5:password: [REDACTED]"],
      ["5:6:password: fixture-leak", "5:6:password: [REDACTED]"],
      // A one-line JSON text is no grep line: the rule would take the rest of it.
      ['    "a.yml:3:password: keep",', '    "a.yml:3:password: keep",'],
      ['{"at": "10:30: author: x", "b": "keep"}', '{"at": "10:30: author: x", "b": "keep"}'],
    ],
    "a raw line break inside a JSON value": [
      ['{"password":"abc\ntoken:"fixture-leak","x":1}', '{"password":"[REDACTED]'],
      ['{"token":"abc\ntoken: fixture-leak","id":"keep"}', '{"token":"[REDACTED]","id":"keep"}'],
    ],
  };

  for (const [name, inputs] of Object.entries(cases)) {
    it(`redacts ${name}`, () => {
      for (const [input, expected] of inputs) {
        expect(redactText(input), input).toBe(expected);
        expect(redactLargeText(input), input).toBe(expected);
        // A chunk seam redacts its text twice.
        expect(redactText(expected), `again: ${input}`).toBe(expected);
      }
    });

  }

  it("finds each across a chunk cut", () => {
    // Formats that start a line are left out: the line break before them is always the cut that is taken.
    const inline = Object.entries(cases).filter(([name]) => !/line/.test(name));
    for (const [name, inputs] of inline) {
      for (const [input] of inputs.slice(0, 2)) {
        for (let offset = 32_768 - input.length - 2; offset <= 32_768 + 2; offset += 1) {
          // `|` is no word character and no cut point, so a cut falls inside the format.
          const text = `${"a".repeat(offset)}|${input}|${"b".repeat(4_000)}`;
          expect(redactLargeText(text), `offset ${offset} of ${name}`).not.toContain("fixture-leak");
        }
      }
    }
  });

  it("ends an escaped space's value with the line or the string around it, or at the next assignment", () => {
    expect(redactText("sh -c 'PASSWORD=a\\ fixture-leak;TOKEN=b\\'\\''fixture-leak; keep'")).not.toContain("fixture-leak");
    expect(redactText('PASSWORD=a\\,\\ fixture-leak,{"id":"keep"} keep')).toBe('PASSWORD=[REDACTED],{"id":"keep"} keep');
    expect(redactText(encoded({ cmd: "PASSWORD=my\\ fixture-leak\nkeep" }, 0))).toBe(encoded({ cmd: "PASSWORD=[REDACTED]\nkeep" }, 0));
    expect(redactText('["x","PASSWORD=a\\ fixture-leak","keep"]')).toBe('["x","PASSWORD=[REDACTED]","keep"]');
  });

  it("keeps the command after an assignment that only starts a quoted command", () => {
    const commands = ["sh -c", "bash -lc", "ssh host", "echo", "echo -n", "echo -e", "grep -n", "grep -e", "rg -i", "git log --grep", "git commit -m", "node -e", "exec c node -e", "perl -e", "env -S", "watch -n1", "tmux new -d"];
    for (const [before, after] of [...commands.map((command) => [`${command} '`, "' f"]), ['{"cmd":"', '"}'], ['["node","-e","', '"]']]) {
      expect(redactText(`${before}TOKEN=abc ./run --flag${after}`)).toBe(`${before}TOKEN=[REDACTED] ./run --flag${after}`);
    }
    expect(redactText('grep -n "token = await getToken" src')).toBe('grep -n "token = [REDACTED] getToken" src');
  });

  const units = ["\\", '\\"', "'token': '", "'token': \"", '"token":"\\"', '"a":"\\\\\\"token\\\\\\":\\\\\\"', "TOKEN=a\\ ", "-e 'TOKEN=a b' ", "-e 'TOKEN=a ", '"-e","TOKEN=a b",', '"-e","TOKEN=a",', '"-e","TOKEN=",', "token: a# ", "token: '# ", "a b:1:c: ", "a -123-"];
  // One case per unit, so that each has its own time limit.
  it.each(units)("stays linear on one long run of each: %j", (unit) => {
    expectLinearRedactionOfBoth(unit);
  }, LONG_INPUT_TIMEOUT_MS);
});

/** Text as a single-quoted string is printed in source code or by a dict. */
function printed(text: string): string {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'").replaceAll("\n", "\\n")}'`;
}

/** A command as a single-quoted shell argument. */
function shellQuoted(command: string): string {
  return `'${command.replaceAll("'", "'\\''")}'`;
}

describe("more formats still stored in clear", () => {
  const spliced = "PASSWORD='it'\\''s fixture-leak' keep";
  const dict = "p({'password': 'a fixture-leak', 'b': 'keep'})";
  const lines = "a: 1\npassword: two fixture-leak\nb: keep";
  // Each input with its exact output: the value gone, everything around it as it was.
  const cases: Record<string, Array<[string, string]>> = {
    "a list item that is an assignment": [
      ['{"Env": ["PASSWORD=two fixture-leak"]}', '{"Env": ["PASSWORD=[REDACTED]"]}'],
      ['{"Env":["PATH=/a b:/c","PASSWORD=two fixture-leak","K=keep"]}', '{"Env":["PATH=/a b:/c","PASSWORD=[REDACTED]","K=keep"]}'],
      ["['A=b c', 'PASSWORD=two fixture-leak', 'K=keep']", "['A=b c', 'PASSWORD=[REDACTED]', 'K=keep']"],
      [encoded({ Env: ["A=b", "PASSWORD=two fixture-leak"], k: "keep" }, 1), encoded({ Env: ["A=b", "PASSWORD=[REDACTED]"], k: "keep" }, 1)],
      ['["run","-e","A_TOKEN=x","-e","B_TOKEN= two fixture-leak","keep"]', '["run","-e","A_TOKEN=[REDACTED]","-e","B_TOKEN= [REDACTED]","keep"]'],
      // An item after one that is no assignment can be a command's text.
      ['["sh","-c","TOKEN=fixture-leak ./run --keep"]', '["sh","-c","TOKEN=[REDACTED] ./run --keep"]'],
    ],
    "a list line that is an assignment": [
      ['- "PASSWORD=two fixture-leak"', '- "PASSWORD=[REDACTED]"'],
      ["env:\n  - 'PASSWORD=two fixture-leak' # keep\n  - A=keep", "env:\n  - 'PASSWORD=[REDACTED]' # keep\n  - A=keep"],
      [encoded({ out: 'env:\n  - "PASSWORD=two fixture-leak"\nkeep' }, 0), encoded({ out: 'env:\n  - "PASSWORD=[REDACTED]"\nkeep' }, 0)],
      ['- "TOKEN=fixture-leak ./run" starts it, keep', '- "TOKEN=[REDACTED] ./run" starts it, keep'],
    ],
    "a diff or list line": [
      ["+password: two fixture-leak\n keep: x", "+password: [REDACTED]\n keep: x"],
      ["+  password: fixture-leak # keep", "+  password: [REDACTED] # keep"],
      ["- password: fixture-leak", "- password: [REDACTED]"],
      ["+  - db.token: fixture-leak", "+  - db.token: [REDACTED]"],
      // A bullet is often prose.
      ["- author: keep\n- Tokens: keep\n- Authentication: keep\n+max_tokens: 5", "- author: keep\n- Tokens: keep\n- Authentication: keep\n+max_tokens: 5"],
    ],
    "a grep line with a column": [
      ["a.yml:3:5:password: fixture-leak", "a.yml:3:5:password: [REDACTED]"],
      ["my dir/a.yml:3:5:  password: two fixture-leak # keep", "my dir/a.yml:3:5:  password: [REDACTED] # keep"],
      ['x "a.yml:3:5:password: keep"', 'x "a.yml:3:5:password: keep"'],
    ],
    "an option's value": [
      ['x --passphrase "two fixture-leak" keep', "x --passphrase [REDACTED] keep"],
      ["x --access-key fixture-leak keep", "x --access-key [REDACTED] keep"],
      ["x --secret-access-key=fixture-leak keep", "x --secret-access-key=[REDACTED] keep"],
      ["x --access-key-id keep", "x --access-key-id keep"],
      ['x --password "a\\" fixture-leak" keep', "x --password [REDACTED] keep"],
      ["x --token a\\ fixture-leak keep", "x --token [REDACTED] keep"],
      [encoded({ cmd: 'x --password "two fixture-leak" keep' }, 0), encoded({ cmd: 'x --password "[REDACTED]" keep' }, 0)],
      [encoded({ cmd: 'x --passphrase "two fixture-leak" keep' }, 1), encoded({ cmd: 'x --passphrase "[REDACTED]" keep' }, 1)],
    ],
    "a key without quotes": [
      ["{ password: 'two fixture-leak', a: 'keep' }", "{ password: '[REDACTED]', a: 'keep' }"],
      ["{ a: 1, accessToken: \"it's fixture-leak\", b: 'keep' }", "{ a: 1, accessToken: \"[REDACTED]\", b: 'keep' }"],
      [encoded({ out: "{ a: 1,\n  password: 'two fixture-leak',\n  b: 'keep' }" }, 0), encoded({ out: "{ a: 1,\n  password: [REDACTED]\n  b: 'keep' }" }, 0)],
      ["{ author: 'keep', tokens: 'keep' }", "{ author: 'keep', tokens: 'keep' }"],
    ],
    "a line inside a JSON string": [
      ...[0, 1, 2].flatMap((depth) => ["", "  ", "\t", "+", "- ", "a.yml:3:", "a.yml:3:5:", "my dir/a.yml-3-"].map((prefix): [string, string] => {
        const out = (value: string) => encoded({ out: lines.replace("password", `${prefix}password`).replace("two fixture-leak", value), k: "keep" }, depth);
        return [out("two fixture-leak"), out("[REDACTED]")];
      })),
      [encoded({ out: "password: fixture-leak", k: "keep" }, 0), encoded({ out: "password: [REDACTED]", k: "keep" }, 0)],
      [encoded({ out: 'a: 1\r\npassword: "a # fixture-leak" # keep\r\nb: keep' }, 0), encoded({ out: "a: 1\r\npassword: [REDACTED] # keep\r\nb: keep" }, 0)],
      [encoded({ password: "a fixture-leak", out: "my dir/a.yml:3:password: fixture-leak", k: "keep" }, 0), encoded({ password: "[REDACTED]", out: "my dir/a.yml:3:password: [REDACTED]", k: "keep" }, 0)],
      [encoded({ out: "a: 1\nauthor: keep\ntokens: 5\npasswords are keep" }, 0), encoded({ out: "a: 1\nauthor: keep\ntokens: 5\npasswords are keep" }, 0)],
    ],
    "a line inside a string that a dict prints": ["", "+", "- ", "a.yml:3:", "a.yml:3:5:"].flatMap((prefix) => [`${prefix}password: V\nb: keep`, `a: 1\n${prefix}password: V\nb: keep`].flatMap((text): Array<[string, string]> => {
      const inDict = (value: string) => `{'out': ${printed(text.replace("V", value))}, 'k': 'keep'}`;
      const inJson = (value: string) => `{'out': ${printed(JSON.stringify({ out: text.replace("V", value), k: "keep" }))}, 'k': 'keep'}`;
      // The dict's own first line is no JSON pair's value, so nothing says that a line starts there.
      return [...(text.startsWith("a: 1") ? [[inDict("fixture-leak\\"), inDict("[REDACTED]\\")], [inDict("two fixture-leak"), inDict("[REDACTED]")]] as Array<[string, string]> : []), [inJson("two fixture-leak"), inJson("[REDACTED]")]];
    })),
    "a quoted value that ends its line inside a JSON string": [0, 1].map((depth) => [encoded({ cmd: "API_TOKEN='two fixture-leak'\nkeep: x" }, depth), encoded({ cmd: "API_TOKEN='[REDACTED]'\nkeep: x" }, depth)]),
    "an apostrophe spliced into a shell value inside JSON": [0, 1].map((depth) => [encoded({ cmd: spliced }, depth), encoded({ cmd: "PASSWORD=[REDACTED] keep" }, depth)]),
    "a dict inside a single-quoted shell string": [
      [`sh -c ${shellQuoted(dict)} keep`, `sh -c ${shellQuoted(dict.replace("a fixture-leak", "[REDACTED]"))} keep`],
      [`sh -c '${dict.replaceAll("'", `'"'"'`)}' keep`, `sh -c '${dict.replace("a fixture-leak", "[REDACTED]").replaceAll("'", `'"'"'`)}' keep`],
      [encoded({ cmd: `sh -c ${shellQuoted(dict)}`, k: "keep" }, 0), encoded({ cmd: `sh -c ${shellQuoted(dict.replace("a fixture-leak", "[REDACTED]"))}`, k: "keep" }, 0)],
      [`sh -c ${shellQuoted("p({'password': 'it\\'s fixture-leak', 'b': 'keep'})")}`, `sh -c ${shellQuoted("p({'password': '[REDACTED]', 'b': 'keep'})")}`],
      [`sh -c ${shellQuoted("p({ password: 'a fixture-leak', b: 'keep' })")}`, `sh -c ${shellQuoted("p({ password: '[REDACTED]', b: 'keep' })")}`],
    ],
    "an escaped quote in what a dict prints": [
      [`{'out': '{"password":"ab\\\\" fixture-leak","id":"keep"}'}`, `{'out': '{"password":"[REDACTED]","id":"keep"}'}`],
      [`{'out': 'run -e "SECRET_KEY=)\\\\"]fixture-leak" keep'}`, `{'out': 'run -e "SECRET_KEY=[REDACTED]" keep'}`],
      // Quotes that the printed string escapes, straight and after a stray apostrophe, and in JSON.
      ...["", "it's ok\n", 'say "b"\n'].flatMap((before) => ["x --token='V' keep", "API_TOKEN='V' keep", "x --token 'V'\nkeep", "API_TOKEN='V'\nkeep"].map((command): [string, string] => {
        const out = (value: string) => `{'out': ${printed(before + command.replace("V", value))}, 'k': 'keep'}`;
        return [out("two fixture-leak"), out("[REDACTED]")];
      })),
      [`{'out': ${printed(JSON.stringify({ out: '["-e","A_KEY=fixture-leak\\\\","-e","B_KEY=two fixture-leak","keep"]' }))}}`, `{'out': ${printed(JSON.stringify({ out: '["-e","A_KEY=[REDACTED]\\\\","-e","B_KEY=[REDACTED]","keep"]' }))}}`],
      ...["x --token=V keep", "DB_PASSWORD=V\nkeep"].map((command): [string, string] => {
        const out = (value: string) => `{'out': ${printed(JSON.stringify({ out: `it's ok\n${command.replace("V", `"${value}"`)}`, k: "keep" }))}}`;
        return [out("two fixture-leak"), out("[REDACTED]")];
      }),
      [`{'out': '{"password":"fixture-leak\\\\\\\\", "id":"keep"}'}`, `{'out': '{"password":"[REDACTED]", "id":"keep"}'}`],
    ],
  };

  for (const [name, inputs] of Object.entries(cases)) {
    it(`redacts ${name}`, () => {
      for (const [input, expected] of inputs) {
        expect(redactText(input), input).toBe(expected);
        expect(redactLargeText(input), input).toBe(expected);
        // A chunk seam redacts its text twice.
        expect(redactText(expected), `again: ${input}`).toBe(expected);
      }
    });
  }

  it("hides the whole of a shell value after a written line break", () => {
    const value = "fixture-leak";
    const inputs: Array<[string, string]> = [
      [`x\\n--token=$'it\\'s ${value}' keep`, `x\\n--token=[REDACTED] keep`],
      [`x\\n--token="$(echo "it's ${value}")" keep`, `x\\n--token=[REDACTED] keep`],
      [`sh -c ${printed(`x\n--token=\\"it\\'s ${value}\\" keep`)}`, String.raw`sh -c 'x\n--token=[REDACTED]\\" keep'`],
      [`{'out': ${printed(`x\n--token="$(echo "it's ${value}")" keep`)}, 'k': 'keep'}`, `{'out': 'x\\n--token=[REDACTED] keep', 'k': 'keep'}`],
    ];
    for (const [input, expected] of inputs) {
      expect(redactText(input), input).toBe(expected);
      expect(redactLargeText(input), input).toBe(expected);
      expect(redactText(expected), `again: ${input}`).toBe(expected);
    }
  });

  it("finds an escaped space's value in a JSON string longer than a cut is looked for", () => {
    const words = (count: number) => "w ".repeat(count);
    for (let shift = 0; shift < 24; shift += 1) {
      const text = JSON.stringify({ cmd: `${"x".repeat(shift)} ${words(147_440)}PASSWORD=my\\ fixture-leak keep ${words(9_000)}` });
      const out = redactLargeText(text);
      expect(out, `shift ${shift}`).not.toContain("fixture-leak");
      expect(out, `shift ${shift}`).toContain("PASSWORD=[REDACTED] keep");
    }
  });

  it("finds each inside a long JSON string", () => {
    const inner = Object.entries(cases).filter(([name]) => /line inside|escaped quote/.test(name)).flatMap(([, inputs]) => inputs.slice(0, 3));
    for (const [input] of inner) {
      const text = JSON.stringify({ log: `${"word ".repeat(60_000)}\n${input}\n${"word ".repeat(9_000)}` });
      expect(redactLargeText(text), input).not.toContain("fixture-leak");
    }
  });

  const units = ['["TOKEN=a b",', '"A=b","TOKEN=a b",', '- "TOKEN=a b"\\n', "+password: a ", "\\npassword: a", '\\npassword: \\"a ', '"a":"password: b",', "a:1:2:", "{ token: 'a ", ",", ", ", "'\\''token'\\'': '\\''a", "'\"'\"'", "--token \\\"a ", "--password ", "--password=\\n", ";'\\''--password=", "\\\\n", "+ ", "- "];
  // One case per unit, so that each has its own time limit.
  it.each(units)("stays linear on one long run of each: %j", (unit) => {
    expectLinearRedactionOfBoth(unit);
  }, LONG_INPUT_TIMEOUT_MS);

  it("reads many spliced pairs on one line in linear time", () => {
    const started = Date.now();
    redactText("'\\''token'\\'': '\\''a".repeat(200_000));
    // A scan to the line's end for each pair grows with the square of the line.
    expect(Date.now() - started).toBeLessThan(5_000);
  }, 20_000);
});

describe("an option and its value as separate items of a list", () => {
  const items = (value: string) => ["mysql", "--password", value, "keep"];
  const spaced = (value: string) => `['mysql', '--password', '${value}', 'keep']`;
  const cases: Record<string, Array<[string, string]>> = {
    "in each way a list is written": [
      ...["fixture-leak", "two fixture-leak", 'a"b, fixture-leak', "it's] fixture-leak", "fixture-leak\\", "-fixture-leak"].flatMap((value) => [0, 2].map((indent): [string, string] =>
        [JSON.stringify(items(value), null, indent), JSON.stringify(items("[REDACTED]"), null, indent)])),
      ['CMD ["mysql", "--password", "two fixture-leak", "keep"]', 'CMD ["mysql", "--password", "[REDACTED]", "keep"]'],
      [spaced("two fixture-leak"), spaced("[REDACTED]")],
      ["['x', '--token', \"it's fixture-leak\", 'keep']", "['x', '--token', \"[REDACTED]\", 'keep']"],
      ['("mysql", "--password" , "fixture-leak", "keep")', '("mysql", "--password" , "[REDACTED]", "keep")'],
      ['["x","--password","fixture-leak"] keep', '["x","--password","[REDACTED]"] keep'],
      ['["--token","one fixture-leak","--secret-key","two fixture-leak","keep"]', '["--token","[REDACTED]","--secret-key","[REDACTED]","keep"]'],
    ],
    "inside another string": [
      ...[0, 1, 2].flatMap((depth) => [(value: string) => JSON.stringify(items(value)), (value: string) => JSON.stringify(items(value), null, 2), spaced].map((list): [string, string] =>
        [encoded({ cmd: list("two fixture-leak"), k: "keep" }, depth), encoded({ cmd: list("[REDACTED]"), k: "keep" }, depth)])),
      ...[(value: string) => JSON.stringify(items(value)), (value: string) => JSON.stringify({ cmd: JSON.stringify(items(value)), k: "keep" }), spaced].map((list): [string, string] =>
        [`{'out': ${printed(list("two fixture-leak"))}, 'k': 'keep'}`, `{'out': ${printed(list("[REDACTED]"))}, 'k': 'keep'}`]),
      [`python -c ${shellQuoted(`run(${spaced("two fixture-leak")})`)} keep`, `python -c ${shellQuoted(`run(${spaced("[REDACTED]")})`)} keep`],
    ],
    "and nothing where the option has no value": [
      '["x","--password"]', '["x","--password"],"keep"', '["x","--password","","keep"]', '["x","--password","--host","keep"]', '["x","--password","--host=keep"]',
      '["x","--password","-v","keep"]', "['x', '--password', '--host', 'keep']", '["--password-file","keep"]', '["--max-tokens","keep"]', '"--password" "keep"',
      '{"flag":"--password","keep":"keep"}', '{"flag": "--password", "keep" : "keep"}', "{'flag': '--password', 'keep': 'keep'}",
      '@click.option("--password", "keep", help="keep")', '["--password",5,"keep"]', '["--password",["keep"]]',
    ].flatMap((list): Array<[string, string]> => [[list, list], [encoded({ cmd: list }, 0), encoded({ cmd: list }, 0)]]),
  };

  for (const [name, inputs] of Object.entries(cases)) {
    it(`is redacted ${name}`, () => {
      for (const [input, expected] of inputs) {
        expect(redactText(input), input).toBe(expected);
        expect(redactLargeText(input), input).toBe(expected);
        expect(redactText(expected), `again: ${input}`).toBe(expected);
      }
    });
  }

  it("is found across a chunk cut", () => {
    const list = (value: string) => JSON.stringify(items(value));
    for (let offset = 0; offset < 60; offset += 1) {
      const text = (value: string) => `${"w ".repeat(16_355)}${"x".repeat(offset)} ${list(value)}${" w".repeat(3_000)}`;
      expect(redactLargeText(text("two fixture-leak")), `offset ${offset}`).toBe(text("[REDACTED]"));
    }
  });

  it("stays linear on one long run", () => {
    for (const unit of ['"--password",', '"--password","a ', "'--token', ", '\\"--token\\",\\"', '"--token",\\n', "'\\''--token'\\'', '\\''a", '"--password"' + " ".repeat(199)]) {
      const started = Date.now();
      redactText(unit.repeat(Math.ceil(400_000 / unit.length)));
      redactText(`"--password",${"\\".repeat(200_000)}`);
      redactText(`"--password"${" ".repeat(200_000)}`);
      expect(Date.now() - started, JSON.stringify(unit)).toBeLessThan(4_000);
    }
  }, 40_000);
});

describe("what stands around a quoted value inside another string", () => {
  const cases: Record<string, Array<[string, string]>> = {
    "ends the value at the quote that closes that string": [
      ...["API_TOKEN='V'", 'API_TOKEN="V"'].flatMap((command) => [0, 1].map((depth): [string, string] =>
        [encoded({ cmd: command.replace("V", "two fixture-leak"), k: "keep" }, depth), encoded({ cmd: command.replace("V", "[REDACTED]"), k: "keep" }, depth)])),
      ["bash -c \"API_TOKEN='two fixture-leak'\";keep", "bash -c \"API_TOKEN='[REDACTED]'\";keep"],
      // What follows such a quote without a break is still the value's.
      ["API_TOKEN='two'\"fixture-leak\" keep", "API_TOKEN=[REDACTED] keep"],
    ],
    "does not go by a lone quote on an earlier line": ['5" disk', "the users' own"].flatMap((before) => ["API_TOKEN='V'", 'API_TOKEN="V"', 'run "API_TOKEN=\'V\' x"'].flatMap((command): Array<[string, string]> => {
      const text = (value: string) => `${before}\n${command.replace("V", value)}\nkeep`;
      const wraps = [(value: string) => encoded({ out: text(value), k: "keep" }, 0), (value: string) => encoded({ out: text(value), k: "keep" }, 1), (value: string) => `{'out': ${printed(text(value))}, 'k': 'keep'}`];
      return wraps.map((wrap) => [wrap("two fixture-leak"), wrap("[REDACTED]")]);
    })),
    "takes a value of several lines whole": ['export API_TOKEN="V" && run keep', 'x --password="V" keep', 'run -e "API_TOKEN=V" keep'].flatMap((command) =>
      ["-----a\nfixture-leak z", "one\ntwo\nfixture-leak"].map((value): [string, string] => {
        const out = (shown: string) => `{'out': ${printed(shown)}, 'k': 'keep'}`;
        // An option's plain value goes with its quotes.
        return [out(command.replace("V", value)), out(command.replace("V", "[REDACTED]").replace('--password="[REDACTED]"', "--password=[REDACTED]"))];
      })),
    "does not take an unclosed value into the next record": [
      [`{'out': ${printed(JSON.stringify({ out: `${JSON.stringify({ cmd: 'API_TOKEN="fixture-leak and' })}\n${JSON.stringify({ k: 'keep "x"' })}` }))}}`,
        `{'out': ${printed(JSON.stringify({ out: `${JSON.stringify({ cmd: "API_TOKEN=[REDACTED] and" })}\n${JSON.stringify({ k: 'keep "x"' })}` }))}}`],
    ],
  };

  for (const [name, inputs] of Object.entries(cases)) {
    it(name, () => {
      for (const [input, expected] of inputs) {
        expect(redactText(input), input).toBe(expected);
        expect(redactLargeText(input), input).toBe(expected);
        expect(redactText(expected), `again: ${input}`).toBe(expected);
      }
    });
  }

  it("is not cut inside a value where a JSON string is longer than a cut is looked for", () => {
    for (let shift = 0; shift < 12; shift += 1) {
      const out = redactLargeText(JSON.stringify({ out: `${"x".repeat(shift)}\n${"API_TOKEN='two fixture-leak'\nkeep\n".repeat(8_000)}` }));
      expect(out, `shift ${shift}`).not.toContain("fixture-leak");
      expect(out.split("keep").length, `shift ${shift}`).toBe(8_001);
    }
  });
});

describe("a long string that a dict prints", () => {
  it("is not cut at an escaped quote as if the string ended there", () => {
    const filler = "some words of text\nit's a line\nsay \"b\" now\n";
    const secrets = (value: string) => [`API_TOKEN='${value}'`, `PASSWORD="${value}"`, `password: ${value}`, `x --token "${value}" keep`];
    for (const wrap of [(out: string) => `{'out': ${printed(out)}, 'k': 'keep'}`, (out: string) => `{'out': ${printed(JSON.stringify({ out, k: "keep" }))}}`]) {
      for (const length of [45_000, 300_000]) {
        const text = (value: string) => {
          let out = "";
          for (let i = 0; out.length < length; i += 1) out += `${filler.repeat(1 + (i % 5))}${secrets(value)[i % 4]}\n`;
          return wrap(out);
        };
        const input = text("two fixture-leak");
        const out = redactLargeText(input);
        expect(out).not.toContain("fixture-leak");
        // The plain text is all kept.
        for (const plain of ["some words of text", "a line", "say ", "now", "keep"]) expect(out.split(plain).length, plain).toBe(input.split(plain).length);
      }
    }
  });
});

describe("an option's value quoted as the string around it is, with an escaped quote inside", () => {
  it.each([
    [String.raw`sh -c "x --password="fixture-leak fixture-leak\"fixture-leak" y"`, String.raw`sh -c "x --password=[REDACTED]" y"`],
    [String.raw`sh -c "x --token="fixture-leak fixture-leak\"fixture-leak" y"`, String.raw`sh -c "x --token=[REDACTED]" y"`],
    [String.raw`sh -c "x --password "fixture-leak fixture-leak\"fixture-leak" y"`, String.raw`sh -c "x --password [REDACTED]" y"`],
    [String.raw`["--password="fixture-leak fixture-leak\"fixture-leak"", "n"]`, String.raw`["--password=[REDACTED]"", "n"]`],
  ])("hides all of it: %s", (input, expected) => {
    expect(redactText(input)).toBe(expected);
    expect(redactLargeText(input)).toBe(expected);
  });
});

describe("a value on the line after a shell continuation", () => {
  it.each([
    ["cmd --token \\\n  fixture-leak --x", "cmd --token \\\n  [REDACTED] --x"],
    ["cmd --token=\\\nfixture-leak --x", "cmd --token=\\\n[REDACTED] --x"],
    ["cmd --password\\\n  fixture-leak --x", "cmd --password\\\n  [REDACTED] --x"],
    ["cmd --password \\\r\n  fixture-leak --x", "cmd --password \\\r\n  [REDACTED] --x"],
    ["cmd --token \\\n  \\\n  fixture-leak --x", "cmd --token \\\n  \\\n  [REDACTED] --x"],
    ["cmd --token \\\n  \"fixture-leak fixture-leak\" --x", "cmd --token \\\n  [REDACTED] --x"],
    ["cmd --token fixture-\\\nleak --x", "cmd --token [REDACTED] --x"],
    ["API_TOKEN=\\\nfixture-leak cmd", "API_TOKEN=\\\n[REDACTED] cmd"],
    ["API_TOKEN=fixture-\\\r\nleak cmd", "API_TOKEN=[REDACTED] cmd"],
    ["curl -u \\\n  user:fixture-leak --x", "curl -u \\\n  [REDACTED] --x"],
    ["Authorization: Bearer \\\n  fixture-leak", "Authorization: Bearer \\\n  [REDACTED]"],
    ["x-api-key: \\\n  fixture-leak", "x-api-key: [REDACTED]\n  [REDACTED]"],
  ])("is redacted: %j", (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it.each(["cmd --token \\\n  fixture-leak --x", "cmd --token=\\\n\tfixture-leak --x", "API_TOKEN=\\\n  fixture-leak cmd"])(
    "is redacted where a JSON string holds the command: %j",
    (command) => {
      const input = JSON.stringify({ command });
      expect(redactText(input)).toBe(JSON.stringify({ command: command.replace("fixture-leak", "[REDACTED]") }));
      expect(redactText(JSON.stringify({ input }))).not.toContain("fixture-leak");
    },
  );

  it.each([
    "cmd --password\\\n  fixture-leak --x",
    "cmd --password\\\r\n  fixture-leak --x",
    "cmd --password\\\n\tfixture-leak --x",
    "curl -u\\\n  user:fixture-leak --x",
    "Authorization: Bearer\\\n  fixture-leak",
  ])("is redacted where the continuation is glued to the name, raw or in a JSON string: %j", (command) => {
    expect(redactText(command)).not.toContain("fixture-leak");
    expect(redactText(JSON.stringify({ command }))).not.toContain("fixture-leak");
  });

  it.each([
    "--token \\\n  fixture-leak --x",
    "--token abc\\\nfixture-leak --x",
    "--token \\\r\n  fixture-leak --x",
    "API_TOKEN=abc\\\nfixture-leak cmd",
    "API_TOKEN=abc\\\r\nfixture-leak cmd",
    "Authorization: Bearer \\\n  fixture-leak",
    "x-api-key: \\\n  fixture-leak",
  ])("is redacted on either side of a chunk's cut: %j", (command) => {
    for (let offset = 0; offset < 48; offset += 1) {
      const text = `${"ab ".repeat(11_000).slice(0, 32_768 - offset)} ${command} ${"cd ".repeat(2_000)}`;
      expect(redactLargeText(text), `offset ${offset}`).not.toContain("fixture-leak");
    }
  });

  it("is redacted on either side of a cut inside one long string", () => {
    for (let offset = 0; offset < 32; offset += 4) {
      const command = `${"ab ".repeat(11_000).slice(0, 32_768 - offset)} --token \\\r\n  fixture-leak --x ${"cd ".repeat(100_000)}`;
      expect(redactLargeText(JSON.stringify({ command })), `offset ${offset}`).not.toContain("fixture-leak");
    }
  });

  it.each([
    "mysql --password \\\n  --token fixture-leak",
    "mysql --password\\\n  --token fixture-leak",
    "mysql --password \\\n\t--token fixture-leak",
    "cmd --password \\\n  -u root:fixture-leak",
    "cmd --password \\\n  --api-key 'fixture-leak fixture-leak'",
    "cmd --password \\\n  password: fixture-leak",
    "cmd --password \\\n  API_TOKEN= fixture-leak",
    "cmd --password \\\n  API_TOKEN='fixture-leak fixture-leak'",
  ])("is not the name of the next credential, raw or in a JSON string: %j", (command) => {
    expect(redactText(command)).not.toContain("fixture-leak");
    expect(redactText(JSON.stringify({ command }))).not.toContain("fixture-leak");
  });

  it.each(["-fixture-leak", "ZmluLWxlYWs=", "fixture:leak"])("is hidden where it looks a little like a name: %s", (value) => {
    expect(redactText(`cmd --token \\\n  ${value} --x`)).toBe("cmd --token \\\n  [REDACTED] --x");
  });

  it.each(["cmd --token \\\n  ", "cmd --token=\\\n", "API_TOKEN=\\\n", "curl -H Authorization: Bearer \\\n  ", "curl -H x-api-key: \\\n  "])(
    "is hidden where it ends in one = and a quote closes after it: %j",
    (opening) => {
      const command = `${opening}fixture-leakAbc=`;
      for (const input of [`sh -c "${command}" x`, `sh -c '${command}' x`, JSON.stringify({ command })]) {
        expect(redactText(input), input).not.toContain("fixture-leak");
      }
    },
  );

  it("takes no quadratic time on one long word", () => {
    const started = Date.now();
    redactLargeText(`A_TOKEN= \\\n${"token".repeat(40_000)}`);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it.each(["API_TOKEN=\\\n'fixture-leak fixture-leak' cmd", "API_TOKEN=\\\n\t'fixture-leak fixture-leak' cmd"])(
    "is redacted whole where a string's own escape comes before its quote: %j",
    (command) => {
      expect(redactText(command)).not.toContain("fixture-leak");
      expect(redactText(JSON.stringify({ command }))).not.toContain("fixture-leak");
    },
  );

  it("leaves the next line of a value that ends before it", () => {
    expect(redactText("cmd --token abc123 \\\n  --verbose")).toBe("cmd --token [REDACTED] \\\n  --verbose");
    expect(redactText("cmd --token abc123\\\n  --verbose")).toContain("--verbose");
  });
});

describe("an apostrophe before a quoted secret in a long text", () => {
  const filler = (length: number): string => "ab cd ef ".repeat(Math.ceil(length / 9)).slice(0, length);

  it.each([
    ["it's", "API_TOKEN='"],
    ["it's", "--password '"],
    [String.raw`it\'s`, "API_TOKEN='"],
    ["(it's)", "API_TOKEN='"],
    ["note: it's", "API_TOKEN='"],
    ["say", "--password b'"],
  ])("opens no quoted run for a cut to skip: %s, then %s", (word, opening) => {
    for (const offset of [5, 60, 1_000]) {
      const text = `${filler(32_700 - offset)} ${word} then ${opening}${"fixture-leak ".repeat(100)}' tail ${filler(5_000)}`;
      expect(redactLargeText(text), `offset ${offset}`).not.toContain("fixture-leak");
    }
  });

  it.each([
    "--password=Ab'",
    "--password abc'",
    "--password Ab's3cret ",
    "--password Ab't0p ",
    "--password Ab'm4ster ",
    "--password Ab's ",
    "--password=Ab's ",
    "--password my-pass't ",
    "--password b's ",
    "--password b's3cret ",
    "--password \\\n  Ab's ",
  ])("keeps a quote glued to letters as the opening of a value: %j", (opening) => {
    for (let offset = 0; offset < 1_000; offset += 50) {
      const text = `${filler(32_760 - offset)} x ${opening}${"fixture-leak ".repeat(70)}' --v ${"ab ".repeat(1_700)}`;
      expect(redactLargeText(text), `offset ${offset}`).not.toContain("fixture-leak");
    }
  });
});

describe("a value that opens with a quote after a letter, a plural's apostrophe or a second pair of quotes", () => {
  const long = "fixture-leak ".repeat(400);
  /** The text so placed that a chunk of a long text ends at each offset of `lead`, and inside what follows it. */
  const atEveryCut = (lead: string, rest: string): string[] => {
    const offsets = [...Array.from({ length: lead.length + 8 }, (_, i) => i), 100, 2_048, 3_000];
    return offsets.map((offset) => `${"w".repeat(32_767 - offset)} ${lead}${rest} ${"q ".repeat(2_000)}`);
  };

  it.each([
    ["a quote after a prefix", "API_TOKEN=b'fixture-leak fixture-leak'", "API_TOKEN=[REDACTED]"],
    ["a quote after other letters", "API_TOKEN=Ab'fixture-leak fixture-leak'", "API_TOKEN=[REDACTED]"],
    ["a plural's apostrophe before a value", "the servers' API_TOKEN='fixture-leak fixture-leak'", "the servers' API_TOKEN=[REDACTED]'"],
    ["a dict's value with a prefix", "{'password': b'fixture-leak fixture-leak'}", "{'password': b'[REDACTED]'}"],
    ["a second pair of quotes", `sh -c "x API_TOKEN="fixture-leak fixture-leak" y"`, `sh -c "x API_TOKEN=[REDACTED]" y"`],
    ["a second pair of quotes around an escaped one, in JSON", JSON.stringify(String.raw`sh -c "x --password="fixture-leak fixture-leak\"fixture-leak" y"`), JSON.stringify(`sh -c "x --password=[REDACTED]" y"`)],
  ])("hides all of it: %s", (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
    expect(redactLargeText(input)).toBe(expected);
    expect(redactText(expected)).toBe(expected);
  });

  it.each([
    ["a code object's value with a prefix", "{ token: b'fixture-leak fixture-leak' }"],
    ["a list's item with a prefix", `["--password", b'fixture-leak fixture-leak']`],
    ["a printed quote after a prefix", `{'out': 'API_TOKEN=b\\'fixture-leak fixture-leak\\'', 'k': 'v'}`],
    ["a prefix inside a second pair", `sh -c "x API_TOKEN=b"fixture-leak fixture-leak" y"`],
    ["an option's prefix inside a second pair", `sh -c "x --password b"fixture-leak fixture-leak" y"`],
    ["a plural's apostrophe before a prefix", "the servers' API_TOKEN=b'fixture-leak fixture-leak'"],
    ["an earlier value with a prefix", "X_TOKEN=b'x' API_TOKEN='fixture-leak fixture-leak'"],
  ])("hides %s", (_name, input) => {
    expect(redactText(input)).not.toContain("fixture-leak");
  });

  it("keeps the text after a value that only holds an apostrophe", () => {
    expect(redactText("API_TOKEN=it's what we don't show")).toBe("API_TOKEN=[REDACTED] what we don't show");
    expect(redactText(`run("API_TOKEN=", "next")`)).toBe(`run("API_TOKEN=", "next")`);
  });

  it.each([
    ["an option and its value", "x --password ", `'${long}' y`],
    ["an option and a continued value", "x --password \\\n  ", `'${long}' y`],
    ["a list's option and its value", `["--password", `, `"${long}"]`],
    ["a plural's apostrophe and an assignment", "users' then API_TOKEN='", `${long}' y`],
    ["a plural's apostrophe and an option", "users' --password '", `${long}' y`],
    ["a second pair of quotes", `sh -c "x API_TOKEN="`, `${long}" y"`],
  ])("is not cut between %s", (_name, lead, rest) => {
    for (const input of atEveryCut(lead, rest)) expect(redactLargeText(input)).not.toContain("fixture-leak");
  });
});

describe("a value that a line break, a name's apostrophe or a header's scheme stands in", () => {
  it.each([
    ["-u", "curl -u bob:fixture\\\nfixture-leak x", "curl -u [REDACTED] x"],
    ["-u before its colon", "curl -u bo\\\nb:fixture-leak x", "curl -u [REDACTED] x"],
    ["--user with a CRLF", "curl --user bob:fixture\\\r\nfixture-leak x", "curl --user [REDACTED] x"],
    ["Authorization", "Authorization: Bearer abc\\\nfixture-leak x", "Authorization: Bearer [REDACTED] x"],
    ["x-api-key", `curl -H "x-api-key: abc\\\nfixture-leak" x`, `curl -H "x-api-key: [REDACTED]" x`],
  ])("hides a continued value: %s", (_name, input, expected) => {
    expect(redactText(input)).toBe(expected);
    expect(redactLargeText(input)).toBe(expected);
  });

  it("keeps the next line after a backslash that escapes no break", () => {
    expect(redactText("x-api-key: abc\\\\\nkeep")).toBe("x-api-key: [REDACTED]\nkeep");
  });

  /** A long text in which a chunk ends at each offset of `lead`, and inside what follows it. */
  const atEveryCut = (lead: string, rest: string): string[] => {
    const offsets = [...Array.from({ length: lead.length + 8 }, (_, i) => i), 100, 2_048, 3_000];
    // Words before the lead: a quote is told an apostrophe by the words that stand before it.
    return offsets.map((offset) => `${"w".repeat(32_761 - offset)} then ${lead}${rest} ${"q ".repeat(2_000)}`);
  };
  const long = "fixture-leak".repeat(300);
  const words = "fixture-leak ".repeat(300);

  it.each([
    ["a header's scheme and its value", "Authorization: Bearer ", long],
    ["-u and its value", "curl -u ", `bob:${long}`],
    ["a name's apostrophe and a pair", "O'Brien said {password: '", `${words}'} y`],
    ["a name's apostrophe and an assignment", "O'Brien then API_TOKEN='", `${words}' y`],
    ["two unpaired apostrophes and an option", "my key's users' --password='", `${words}' y`],
    // One of the two is read as a plural's: the other one must not shift the pairs of quotes onto the value.
    ["a plural, such a contraction and a second option", "password's users' then secret-ish it's --password=$'", `${words}' y`],
  ])("is not cut between %s", (_name, lead, rest) => {
    for (const input of atEveryCut(lead, rest)) expect(redactLargeText(input)).not.toContain("fixture-leak");
  });
});

describe("what stands next to a continued header value or a nested value", () => {
  it.each([
    ["-u, then a pair", "curl -u bob:pw\\\npassword: fixture-leak"],
    ["Authorization, then a pair", "Authorization: Bearer abc\\\npassword: fixture-leak"],
    ["x-api-key, then a pair", "x-api-key: abc\\\npassword: fixture-leak"],
    ["-u, then a quoted assignment", "curl -u bob:pw\\\nAPI_TOKEN='a fixture-leak'"],
    ["Authorization, then a spaced assignment", "Authorization: Bearer abc\\\nDB_PASSWORD = fixture-leak"],
  ])("hides the value on the line after a continued one: %s", (_name, input) => {
    expect(redactText(input)).not.toContain("fixture-leak");
    expect(redactText(input)).not.toContain("\u0001");
  });

  it("reads a long run of backslashes in linear time", () => {
    const started = Date.now();
    for (const lead of ["curl -u ", "x-api-key: ", "Authorization: Bearer "]) redactText(lead + "\\".repeat(64_000));
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it.each(['API_TOKEN="/', 'API_TOKEN="!', 'API_TOKEN=b"', '--password=b"'])("is not cut inside a second pair of quotes: x %s", (opening) => {
    for (let offset = 0; offset < 40; offset += 1) {
      const out = redactLargeText(`${"w".repeat(32_740 - offset)} sh -c "x ${opening}${"fixture-leak ".repeat(300)}" y"`);
      expect(out, `offset ${offset}`).not.toContain("fixture-leak");
    }
  });

  it.each([
    ["a list's item", JSON.stringify(`["--password",\n b'1 fixture-leak']`)],
    ["a dict's value", JSON.stringify(`{'password':\n b'fixture-leak fixture-leak'}`)],
    ["a code object's value", JSON.stringify(`{ password:\n b'fixture-leak fixture-leak'}`)],
  ])("hides a prefixed value after a written line break: %s", (_name, input) => {
    expect(redactText(input)).not.toContain("fixture-leak");
  });

  it("does not run from a contraction to the next quoted word", () => {
    expect(redactText("API_TOKEN=isn't set, so run the 'setup' step")).toBe("API_TOKEN=[REDACTED] set, so run the 'setup' step");
  });
});

describe("an option's value that is a word with an apostrophe", () => {
  it.each(["users' --password it's --v --password=\"", "secret-ish it's --password it's (don't) --password my\\ '"])(
    "does not lead a cut into the value after it: %s",
    (lead) => {
      // A value that a `"` quotes holds apostrophes of its own.
      const value = (lead.endsWith('"') ? "fixture-leak's " : "fixture-leak ").repeat(60);
      for (let offset = 0; offset < 1_400; offset += 1) {
        const out = redactLargeText(`${"w".repeat(32_761 - offset)} then ${lead}${value}${lead.at(-1)} ${"q ".repeat(2_000)}`);
        expect(out, `offset ${offset}`).not.toContain("fixture-leak");
      }
    },
    20_000,
  );
});

describe("a secret on the far side of a line break", () => {
  const written = [
    ["a code object in a JSON string", JSON.stringify("{ password:\n 'aa bb'}")],
    ["a dict in a JSON string", JSON.stringify("{'password':\n 'aa bb'}")],
    ["a dict with the break as written", "{'password':\\n 'aa bb'}"],
    ["a dict spliced into a shell string", "sh -c '{'\\''password'\\'':\\n '\\''aa bb'\\''}'"],
  ];
  const continued = [
    ["a header", "x-api-key: abc\\\n'zz1'"],
    ["curl's -u", "curl -u bob:pw\\\n'zz1'"],
    ["a header in a JSON string", JSON.stringify("x-api-key: abc\\\n'zz1'")],
    ["curl's -u in a JSON string", JSON.stringify("curl -u bob:pw\\\n'zz1'")],
  ];
  const secret = /aa|bb|zz1/;

  it.each([...written, ...continued])("is hidden: %s", (_name, input) => {
    expect(redactText(input)).not.toMatch(secret);
    expect(redactText(input)).not.toContain("\u0001");
  });

  it.each([...written, ...continued])("is hidden in a long text: %s", (_name, input) => {
    for (let offset = 0; offset < input.length + 8; offset += 1) {
      const out = redactLargeText(`${"w".repeat(32_761 - offset)} then ${input} ${"q ".repeat(2_000)}`);
      expect(out, `offset ${offset}`).not.toMatch(secret);
    }
  });

  it.each([
    ["a written break", "{'password':\\n '", "'}"],
    ["a written break in code", "{ password:\\n '", "'}"],
    ["a real break", "{'password':\n '", "'}"],
    ["a real break and no indent", '{"password":\n"', '"}'],
  ])("is not cut from its key in a long text, at %s", (_name, lead, tail) => {
    const input = `${lead}${"aa bb ".repeat(600)}${tail}`;
    for (let offset = 0; offset < 40; offset += 1) {
      const out = redactLargeText(`${"w".repeat(32_761 - offset)} then ${input} ${"q ".repeat(2_000)}`);
      expect(out, `offset ${offset}`).not.toMatch(secret);
    }
  });

  it.each([
    ["a header's scheme", "Authorization: Bearer abc\\\n'zz1'"],
    ["a value continued twice", "x-api-key: abc\\\ndef\\\n'zz1'"],
    ["quotes after letters of the continued line", "curl -u bob:pw\\\nde'zz1 zz1'"],
    ["a double-quoted tail", 'x-api-key: abc\\\n"zz1 zz1" next'],
    ["a -u value broken before its colon", "curl -u bo\\\nb:pw\\\n'zz1'"],
    ["CRLF line ends", "x-api-key: abc\\\r\n'zz1'"],
    // The -u rule reads this one by the colon in its second line.
    ["a quoted -u value over two lines", "curl -u 'aa\\\nbb:zz1'"],
  ])("is hidden after %s", (_name, input) => {
    expect(redactText(input)).not.toMatch(secret);
    expect(redactText(input)).not.toContain("\u0001");
  });

  it("leaves what follows the quote that closes the string around a continued value", () => {
    expect(redactText('sh -c "curl -H x-api-key: abc\\\n" https://example.com "next"')).toBe(
      'sh -c "curl -H x-api-key: [REDACTED]\n" https://example.com "next"',
    );
  });

  it.each([
    ["a prompt in a JSON string", '{"msg":"Enter user, password:\\n","next":"kept"}'],
    ["a prompt in a command", 'echo -e "Hi, token:\\n" && ls -la docs && echo "done"'],
    ["a prompt in code", `print("Value for 'token':\\n"); deploy("prod", "eu")`],
    ["a prompt before more text", 'echo "a, secret:\\n"$NEXT "kept"'],
    ["a prompt in a string that opens on an earlier line", 'echo "\nHi, token:\\n" && echo "done"'],
    ["a prompt joined to more text, in a string that opens on an earlier line", 'print("\nHi, token:\\n"+"kept"'],
  ])("leaves %s", (_name, input) => {
    expect(redactText(input)).toBe(input);
    expect(redactLargeText(input)).toBe(input);
  });

  it.each(["'\\''", `'"'"'`])("leaves what follows a prompt spliced into a shell string with %s", (splice) => {
    for (const rest of ["; ls -la docs && echo kept", " && echo kept", "$NEXT; echo kept", '"$NEXT"; echo kept', ""]) {
      for (const prompt of ["Enter user, password:", '"token":', "\nHi, token:"]) {
        const input = `sh -c 'printf ${splice}${prompt}\\n${splice}${rest}'`;
        expect(redactText(input)).toBe(input);
        expect(redactText(JSON.stringify(input))).toBe(JSON.stringify(input));
      }
    }
  });

  it("leaves what follows a prompt in double quotes with a spliced name", () => {
    const input = `sh -c 'echo "Enter '\\''password'\\'':\\n"$NEXT; echo kept'`;
    expect(redactText(input)).toBe(input);
  });

  it.each(["$", "/", "-", "+", ".", "(", ";"])("is hidden where the value starts with %s", (start) => {
    const value = `${start}zz1 zz1`;
    for (const pair of [`{"password":\n "${value}"}`, `{'password':\n '${value}'}`, `{'password':\n "${value}"}`, `{ password:\n '${value}'}`, `{"user": "x", "password":\n "${value}"}`]) {
      for (const input of [pair.replace("\n", "\\n"), JSON.stringify(pair), JSON.stringify(JSON.stringify(pair))]) {
        for (const before of ["", "the users' file\n", 'a 5" disk\n', "I don't know\n"]) expect(redactText(before + input), before + input).not.toMatch(secret);
      }
    }
    const spliced = `sh -c '{'\\''password'\\'':\\n '\\''${value}'\\''}'`;
    expect(redactText(spliced)).not.toMatch(secret);
  });

  it.each([" ", ",", "}", ")", "&&"])("is hidden where the value starts with %j and has the quotes of its key", (start) => {
    expect(redactText(JSON.stringify(`{"password":\n "${start}zz1 zz1"}`))).not.toMatch(secret);
    expect(redactText(`{'password':\\n '${start}zz1 zz1'}`)).not.toMatch(secret);
  });

  it("is hidden after one of several headers, where a later one has an open quote", () => {
    expect(redactText('Authorization: Bearer abc\\\n"aa zz1"\nx-api-key: def\\\n"open')).not.toMatch(secret);
  });

  it.each(["x-api-key: abc", "curl -u bob:pw"])("is hidden after an escaped space: %s", (head) => {
    const input = `${head}\\\n'q'\\ zz1`;
    expect(redactText(input)).not.toMatch(secret);
    expect(redactText(JSON.stringify(input))).not.toMatch(secret);
  });

  it.each(["the users' file\n", 'a 5" disk\n'])("is hidden in a continued value after %j", (before) => {
    for (const quote of ["'", '"']) expect(redactText(`${before}x-api-key: abc\\\n${quote}$zz1${quote}`)).not.toMatch(secret);
  });

  it.each(['+"kept"', '$NEXT "kept"'])("leaves %s after a continued value, in a string that opens on an earlier line", (rest) => {
    const command = `sh -c "curl \\\n -H x-api-key: abc\\\n"${rest}`;
    expect(redactText(command)).toBe(`sh -c "curl \\\n -H x-api-key: [REDACTED]\n"${rest}`);
    expect(redactText(JSON.stringify({ command, next: "kept" }))).toContain(`${JSON.stringify(rest).slice(1, -1)}","next":"kept"}`);
  });

  it.each(['"', "'"])("leaves what follows a %s that opens on an earlier line, after a continued value", (quote) => {
    for (const [name, value] of [
      ["-H x-api-key: ", "abc"],
      ["-u ", "bob:pw"],
      ["-H Authorization: Bearer ", "abc"],
    ]) {
      const tail = `${quote} https://example.com ${quote}next${quote}`;
      expect(redactText(`sh -c ${quote}curl \\\n ${name}${value}\\\n${tail}`)).toBe(`sh -c ${quote}curl \\\n ${name}[REDACTED]\n${tail}`);
    }
  });

  it.each(
    ["x-api-key: abc", "curl -u bob:pw", "Authorization: Bearer abc"].flatMap((head) =>
      ['"aa zz1"', "'aa zz1'", '$"zz1"', 'def"zz1"', "de'zz1 bb'", "'zz1'def"].map((tail) => `${head}\\\n${tail}`),
    ),
  )("is hidden in every written form: %j", (command) => {
    for (const input of [command, command.replace("\n", "\r\n")]) {
      for (const written of [input, JSON.stringify(input), JSON.stringify(JSON.stringify(input))]) {
        expect(redactText(written), written).not.toMatch(secret);
      }
    }
  });

  it("leaves what follows the quote that closes the string around a word on the continued line", () => {
    expect(redactText('sh -c "x-api-key: abc\\\ndef";echo "kept"')).toBe('sh -c "x-api-key: [REDACTED]";echo "kept"');
  });

  it("leaves what follows the quote that closes a JSON string after a written continuation", () => {
    const input = JSON.stringify({ command: "curl -u bob:pw\\\n", next: "kept" });
    expect(redactText(input)).toBe('{"command":"curl -u [REDACTED]","next":"kept"}');
  });

  it("reads a value continued over many lines in linear time", () => {
    const started = Date.now();
    redactText("x-api-key:a\\\n".repeat(20_000) + "'zz1'");
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("a secret in a rare quote shape", () => {
  const secret = /aa|zz1/;

  it.each([
    ["a quoted part glued to a header value", "curl -H x-api-key:abc'zz1' u"],
    ["a double-quoted part glued to a header value", 'curl -H x-api-key:abc"zz1" u'],
    ["a quoted part glued to a -u value", "curl -u bob:pw'zz1' u"],
    ["a quoted -u password", "curl -u bob:'aa zz1' u"],
    ["a quoted -u password after a continued name", "curl -u bo\\\nb:'aa zz1'"],
    ["an escaped space in a header value", "curl -H x-api-key:abc\\ zz1 u"],
    ["an escaped space on a continued line", "x-api-key: abc\\\nq\\ zz1"],
    ["a prefixed value in a spliced dict", "sh -c '{'\\''password'\\'': b'\\''aa zz1'\\''}'"],
    ["a spliced dict after a lone splice", "tr -d '\\'' x; sh -c '{'\\''password'\\'':\\n '\\''$zz1'\\''}'"],
    ["a spliced key before a value that starts with a space", "sh -c '{'\\''password'\\'':\\n \" zz1\"}'"],
    ["a string with a prefix before the pair", 'log(f" started", {"password":\\n "$zz1"})'],
    ["inches in brackets before the pair", 'size (5") {"password":\\n "$zz1"}'],
  ])("is hidden: %s", (_name, input) => {
    expect(redactText(input)).not.toMatch(secret);
  });

  const value = "aa zz1 ".repeat(430);

  it.each([
    ["a spliced dict with a real line break", `sh -c '{'\\''password'\\'':\n '\\''${value}'\\''}'`],
    ["a deep indent after a real line break", `{'password':\n${" ".repeat(100)}'${value}'}`],
    ["a deep indent after a written line break", `{"password":\\n${" ".repeat(100)}"${value}"}`],
    ["a space before the colon", `{'password' : '${value}'}`],
    ["a space before the colon and a line break after it", `{'password' :\n '${value}'}`],
  ])("is not cut from its key in a long text: %s", (_name, input) => {
    const at = input.indexOf("aa");
    for (let offset = 0; offset < at + 8; offset += 1) {
      const out = redactLargeText(`${"w".repeat(32_761 - offset)} then ${input} ${"q ".repeat(2_000)}`);
      expect(out, `offset ${offset}`).not.toMatch(secret);
    }
  });

  it.each([
    ["a prompt that ends in an escaped quote inside a printed string", "{'cmd': 'echo \\'Enter user, password:\\\\n\\'$NEXT; echo kept', 'out': 'kept2'}"],
    ["a quoted word of a string that opens on an earlier line", 'echo "first\nEnter "token":\\n" && ls; echo "x"'],
  ])("leaves %s", (_name, input) => {
    expect(redactText(input)).toBe(input);
    expect(redactLargeText(input)).toBe(input);
  });

  const printedString = (text: string): string => `{'out': ${printed(text)}}`;

  it.each([
    ["a call's dict", "run('{password:\n'$zz1'}')"],
    ["a call's argument", "connect('db', '{\"password\":\n'!zz1'}')"],
    ["a string that ends a line", "msg = '\n{password:\n'$zz1'}\n'"],
    ["plural apostrophes", "the users' {password:\n'$zz1'} on the dogs' home"],
    ["a text cut off after the value", "the users' table {password:\n'$zz1"],
  ])("is hidden in a printed string that holds %s", (_name, inner) => {
    expect(redactText(printedString(inner))).not.toMatch(secret);
  });

  it.each(['"', "'", '"""', "'''"])("is hidden after a quoted key in prose, with a %s open on an earlier line", (open) => {
    for (const start of [" ", ",", ")", "}", "]", "<", ">", "&&", "\\\\n"]) {
      const input = `title: ${open}Setup notes\nSet the "password":\\n "${start}zz1"`;
      expect(redactText(input), input).not.toMatch(secret);
    }
  });

  it.each([
    ["curl -u 'bob:pw';ls", "curl -u [REDACTED];ls"],
    ['curl -u "bob:pw">out.json', "curl -u [REDACTED]>out.json"],
    ["curl -u 'bob:pw'&&echo done", "curl -u [REDACTED]&&echo done"],
    ["curl -u 'a:b'|jq .", "curl -u [REDACTED]|jq ."],
    ["x=$(curl -u 'a:b') && echo done", "x=$(curl -u [REDACTED]) && echo done"],
    ["`curl -u 'a:b'`.then(x)", "`curl -u [REDACTED]`.then(x)"],
    ["psql -u admin:'x y'|head", "psql -u admin:'[REDACTED]'|head"],
  ])("keeps the shell syntax after a quoted value: %s", (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it.each([
    ["a cut-off value in a printed string, after a quote left open", "{'out': 'run(\\'{user: 1, password:\\n\\'$zz1'}"],
    ["a value that starts with an operator, after a quoted key in prose", 'title: "Setup notes\nSet the "password":\\n " && zz1"'],
    ["the same before two quotes", 'title: "Setup notes\nSet the "password":\\n " && zz1""'],
    ["the same before a word and a quote", 'title: "Setup notes\nSet the "password":\\n " && zz1" and "x'],
    ["the same before three quotes", 'title: "Setup notes\nSet the "password":\\n " ; zz1" in "x" or "'],
    ["the same before a space and two quotes", 'title: "Setup notes\nSet the "password":\\n " && zz1 ""'],
    ["the same before a quote glued to a word", 'title: "Setup notes\nSet the "password":\\n " && zz1 "x"y'],
    ["a cut-off value and a command, after a comma in a dict", "{'out': 'run(\\'{user: 1, password:\\n\\'$zz1; ls'}"],
    ["the same after a brace in a string of the dict", "{'out': 'run(\\'{user: \"}\", password:\\n\\'$zz1; ls'}"],
    ["what follows a comma after a quoted part", 'curl -u "bob:pa"x,zz1'],
    ["what follows an escaped operator after a quoted part", "curl -u bob:'pa'\\;zz1"],
  ])("is hidden: %s", (_name, input) => {
    expect(redactText(input)).not.toMatch(secret);
  });

  it.each(["curl -u 'a:b'} rest", "[curl -u 'a:b']", "run curl -u 'a:b'."])("keeps the punctuation that trails a quoted value: %s", (input) => {
    expect(redactText(input)).toBe(input.replace("'a:b'", "[REDACTED]"));
  });

  it.each([
    ["spaces", " ".repeat(9_000_000)],
    ["line breaks", "\n".repeat(9_000_000)],
    ["written line breaks", "\\n".repeat(5_000_000)],
  ])("reads millions of %s after a colon without overflowing the stack", (_name, run) => {
    const input = `a:${run}x`;
    expect(redactLargeText(input) === input).toBe(true);
  }, 60_000);

  it("takes an apostrophe after a header value for prose, not for a quote of the value", () => {
    expect(redactText("send x-api-key: abc's old value, see 'docs'")).toBe("send x-api-key: [REDACTED]'s old value, see 'docs'");
  });
});

describe("a header or -u value read as the shell reads a word", () => {
  it.each([
    ["a quoted header value", String.raw`curl -H x-api-key:'zz1' u`],
    ["a quoted part with a leading space", String.raw`curl -H x-api-key:abc' zz1' u`],
    ["an apostrophe and a separator in a quoted header", String.raw`curl -H "x-api-key: ab'cd;zz1" u`],
    ["a quoted part after a stray quote earlier on the line", String.raw`size (5") curl -H x-api-key:abc"zz1" u`],
    ["a second header after prose's apostrophe", String.raw`use x-api-key: abc's value, or x-api-key: def"zz1 q" and 'docs'`],
    ["a quoted user name and password", String.raw`curl -u "$USER":"zz1 x" u`],
    ["--user with =", "curl --user=bob:zz1 u"],
    ["an escaped quote in a password", String.raw`curl -u bob:pa\'zz1 u`],
    ["a quoted part that reads as a contraction", "curl -u bob:pw'd'zz1 u"],
    ["a password that starts quoted with a space", "curl -u bob:' zz1' u"],
    ["escaped quotes in a printed command", String.raw`{'cmd': 'curl -u bob:\'aa zz1\' u'}`],
    ["a quoted password that starts with punctuation and holds ;", `curl -u "$USER":'!p;zz1' u`],
    ["a quoted password that starts with punctuation and holds &", "curl --user=bob:'@ab&zz1' u"],
    ["a quoted header value that starts with punctuation and holds |", "curl -H x-api-key:'+ab|zz1' u"],
    ["a user name on a continued line", 'curl -u \\\n  "$USER":"zz1" u'],
    ["a quoted header on a continued line", `curl -H \\\n  "x-api-key: ab'cd;zz1" u`],
  ])("hides %s", (_name, input) => {
    expect(redactText(input)).not.toMatch(/zz1|aa/);
  });

  it.each([
    ['curl -u bob:" && echo "kept"'],
    ["curl -u bob:' && echo 'kept'"],
    ['curl -u bob:", "next": "kept"'],
    ["curl -u bob:' then 'kept'"],
    ['echo "curl -u bob:" && echo "kept"'],
    ['echo "set -H x-api-key:" && echo "kept"'],
    ['run("curl -u bob:" + name)'],
  ])("leaves the text after a quote that opens no value: %s", (input) => {
    expect(redactText(input)).toContain(input.slice(input.indexOf(":") + 1).replace(/^["']/, ""));
  });

  it("reads one long word after -u in linear time", () => {
    const input = ` -u ${"aa,bb,".repeat(5_000)}`;
    const started = Date.now();
    expect(redactText(input)).toBe(input);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("a value in splices, or in a dict after a stray quote", () => {
  it.each([
    ["a double-quoted key with a spliced value", String.raw`sh -c '{"password": '\''aa zz1'\''}'`],
    ["a dict after a quote left open by an earlier command", String.raw`tr -d '\'' x; {'password':\n '$zz1 aa'}`],
    ["a cut-off value after one that ends in punctuation", String.raw`{'out': 'run(\'{user: \'b!\', password:\n\'$zz1; ls'}`],
  ])("hides %s", (_name, input) => {
    expect(redactText(input)).not.toMatch(/zz1|aa/);
  });

  it.each([
    [String.raw`{'cmd': 'echo \'Name (full)\'; echo \'Enter user, password:\\n\'$NEXT; echo kept', 'out': 'kept2'}`],
    [String.raw`{'cmd': 'read -p \'[y/n] \' a; echo \'Enter user, password:\\n\'$NEXT; echo kept', 'out': 'kept2'}`],
    [String.raw`{'cmd': 'echo \'{\'; echo \'Enter user, password:\\n\'$NEXT; echo kept', 'out': 'kept2'}`],
    [String.raw`{'cmd': 'echo \'{a: 1}\'; echo \'Enter user, password:\\n\'$NEXT; echo kept', 'out': 'kept2'}`],
  ])("leaves a prompt's command after brackets in an earlier string: %s", (input) => {
    expect(redactText(input)).toBe(input);
  });

  it("leaves what follows a splice that is not closed", () => {
    const input = String.raw`sh -c '{"password": '\'' kept`;
    expect(redactText(input)).toContain("kept");
  });
});

describe("a long text cut between a key and its value", () => {
  const value = "zz1 ".repeat(750).trim();
  const filler = " and more".repeat(460);
  const leakingOffsets = (input: string, last: number): number[] => {
    const leaking: number[] = [];
    for (let offset = -8; offset <= last; offset += 1) {
      const out = redactLargeText(`${"w".repeat(32_761 - offset)} then ${input}${filler}`);
      if (out.includes("zz1")) leaking.push(offset);
    }
    return leaking;
  };

  it.each([
    ["a bare key after a comma", `{ user: 'x', password:\n  '${value}' }`, 57],
    ["an assignment with spaces around =", `DB_PASSWORD = "${value}"`, 40],
    ["an assignment in a spliced command", `sh -c 'DB_PASSWORD='\\''${value}'\\'' run'`, 40],
  ])("hides %s at every offset", (_name, input, last) => {
    expect(leakingOffsets(input, last)).toEqual([]);
  }, 120_000);

  const spaces = " ".repeat(40_000);
  it.each([
    ["a quoted key, after its colon", `"password":${spaces}"${value}"`],
    ["a quoted key, before its colon", `"password"${spaces}:"${value}"`],
    ["a bare key", `{ password:${"\n".repeat(40_000)}'${value}' }`],
    ["an assignment", `API_TOKEN${spaces}= "${value}"`],
  ])("hides a value more than a chunk away from %s", (_name, input) => {
    expect(redactLargeText(`${"w ".repeat(100)}${input}${filler}`).includes("zz1")).toBe(false);
  }, 60_000);
});

describe("a secret behind an escaped, spliced or glued quote", () => {
  it.each([
    ["a quoted name with a backslash", String.raw`curl --ntlm -u "CORP\bob":'zz1' u`],
    ["the same in a JSON string", String.raw`{"cmd":"curl -u \"CORP\\bob\":'zz1' u"}`],
    ["-u in a JSON string", String.raw`{"cmd":"curl -u \"bob:zz1\" u"}`],
    ["-u in a JSON string after a written tab", String.raw`{"cmd":"curl -u \t\"$USER\":\"zz1\" u"}`],
    ["-u in a printed string", String.raw`{"cmd":"curl -u \'bob:zz1\' u"}`],
    ["a password in splices", String.raw`sh -c 'curl -u bob:'\''zz1'\'' u'`],
    ["a name and password in splices", String.raw`sh -c 'curl -u '\''bob:a;zz1'\'' u'`],
    ["a header value in splices", String.raw`sh -c 'curl -H x-api-key:'\''zz1'\'' u'`],
    ["what is glued to a quoted header", String.raw`curl -H "x-api-key: ab"zz1 u`],
    ["the same in a JSON string", String.raw`{"cmd":"curl -H \"x-api-key: ab\"zz1 u"}`],
    ["an apostrophe spliced into a quoted header", String.raw`curl -H 'x-api-key: ab'\''cd;zz1' u`],
    ["a quoted Authorization header with a quote and a semicolon", String.raw`curl -H "Authorization: Bearer ab'cd;zz1" u`],
    ["a pair after a spliced value that ran into it", String.raw`{"token": '\'' x, "password": '\''zz1'\''}`],
    ["a continuation after --user=", "curl --user=\\\nbob:zz1 u"],
    ["a quoted --user= value", String.raw`curl --user='bob:zz1' u`],
    ["a password that starts with a space and holds a semicolon", String.raw`curl -u bob:' a;zz1' u`],
    ["a value glued to curl's -u", String.raw`curl -ubob:zz1 u`],
    ["a quoted password glued to curl's -u", String.raw`curl -ubob:' zz1' u`],
    ["a cut-off value after a dict with a brace in a value", String.raw`{'out': 'run(\'{user: \'b}\', password:\n\'$zz1; ls'}`],
    ["a cut-off value in a dict with breaks after its brace", String.raw`{'out': 'run(\'{\n\'user\': \'b!\', password:\n\'$zz1; ls'}`],
    ["a cut-off value in a list", String.raw`{'out': 'run(\'[\'b!\', password:\n\'$zz1; ls'}`],
  ])("hides %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
  });

  it.each([
    String.raw`sh -c 'echo '\''usage: -u user:'\'' ; ls '\''kept'\'''`,
    String.raw`sh -c 'echo '\''set -H "x-api-key: "'\'' kept '\''kept2'\'''`,
    String.raw`curl -s x; tool -unified:kept`,
    String.raw`tool -url:http://kept.test`,
    String.raw`{"cmd":"date -u \"+%H:%M\""}`,
    String.raw`echo 'curl -u bob:' ; rm 'kept'`,
  ])("leaves %s", (input) => {
    expect(redactText(input)).toBe(input);
  });

  it("leaves what follows a header whose quote was never closed", () => {
    expect(redactText(String.raw`curl -H "x-api-key: ab -H "Accept: kept"`)).toContain(`-H "Accept: kept"`);
  });

  it("leaves the command after an Authorization header whose quote was never closed", () => {
    const input = String.raw`tr -d '\'' x; sh -c 'curl -H "Authorization: Bearer zz1 u; echo '"'"'kept'"'"''`;
    expect(redactText(input)).toContain("u; echo");
  });

  it.each([
    ["a closing bracket in a quoted value", String.raw`{'out': 'run(\'{a: \"x)\", b: \'y!\', password:\n\'$zz1; ls'}`],
    ["a stray closing bracket", String.raw`{'out': 'run(\'{a: 1) , b: \'y!\', password:\n\'$zz1; ls'}`],
    ["a splice after a quoted header", String.raw`curl -H 'x-api-key: ab zz1'\'' u`],
    ["a header inside an Authorization header", String.raw`curl -H "Authorization: Bearer $(get -H 'x-api-key: two zz1')" u`],
    ["a glued -u on a continued line", "curl -s https://a.test \\\n  -ubob:' zz1' u"],
    ["a glued -u with an escaped quote", String.raw`{"cmd":"curl -u\"bob:zz1\" u"}`],
    ["a glued -u on a line continued inside double quotes", "bash -c \"curl -s x \\\\\n  -ubob:' zz1'\""],
    ["a -u with its value on a continued line and no curl before it", "x -u\\\nbob:=zz1"],
    ["a glued -u after a long quoted argument", `curl -H "Authorization: Bearer ${"a".repeat(300)}" -ubob:' zz1' u`],
  ])("still hides %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
  });

  it.each([
    ["glued headers in one word", `curl ${String.raw`\ -H'x-api-key:a'$`.repeat(5_000)}`],
    ["quoted -u values that are never closed", "curl -u'a:x ".repeat(8_000)],
    ["escaped apostrophes after a splice", `sh -c 'curl -u bob:${String.raw`'\''x\'\''`.repeat(10_000)}`],
    ["written continuations before glued -u values", `curl -H "x-api-key: a${String.raw`"x-api-key: \\\n -u`.repeat(2_000)}`],
    ["glued -u values", `curl ${"-ua:".repeat(20_000)}`],
    ["one long word after curl", `curl ${"a".repeat(200_000)} -ubob:x`],
    ["written tabs after -u", `curl -u ${String.raw`\t`.repeat(20_000)}x`],
    ["a long quoted name", `curl -u "${"\\a".repeat(50_000)}":x`],
    ["splices after -u", `sh -c 'curl -u bob:${String.raw`'\''a`.repeat(20_000)}`],
    ["wrapped names with no end", String.raw`curl -u \"a:b `.repeat(5_000)],
    ["quoted headers", String.raw`curl -H 'x-api-key: a'\''b `.repeat(5_000)],
    ["lists that stay open", `'${String.raw`[\'a\', `.repeat(20_000)}password:\\n\\'$x; ls`],
  ])("takes linear time over %s", (_name, input) => {
    const started = Date.now();
    redactText(input);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("a header whose spaces are escaped or whose flag it is glued to", () => {
  const token = "fixtureToken123456";
  const forms = (input: string): string[] => [input, JSON.stringify({ command: input })];
  const expectHidden = (input: string): void => {
    for (const text of forms(input)) {
      expect(redactText(text), text).not.toContain(token);
      expect(redactLargeText(text), text).not.toContain(token);
      expect(redactLargeText(`${"filler line\n".repeat(4_000)}${text}`), text).not.toContain(token);
    }
  };

  it.each(["-H ", "--header ", "--header=", "-H", "-sSH"])("hides a token after `%s`, spaces escaped", (flag) => {
    for (const scheme of ["Bearer", "Basic"]) {
      for (const value of [token, `'${token}'`, `"${token}"`]) {
        expectHidden(String.raw`curl ${flag}Authorization:\ ${scheme}\ ${value} http://h/x`);
      }
    }
  });

  it("keeps the rest of the command", () => {
    expect(redactText(String.raw`curl -H Authorization:\ Bearer\ ${token} http://h/x`)).toBe(String.raw`curl -H Authorization:\ Bearer\ [REDACTED] http://h/x`);
    expect(redactText(String.raw`curl -H Authorization:\ Bearer\ '${token}' http://h/x`)).toBe(String.raw`curl -H Authorization:\ Bearer\ '[REDACTED]' http://h/x`);
  });

  it.each([
    String.raw`curl -H Authorization:\ Bearer ${token} http://h/x`,
    String.raw`curl -H Authorization:Bearer\ ${token} http://h/x`,
    String.raw`sh -c "curl -H Authorization:\\ Bearer\\ ${token} http://h/x"`,
    String.raw`Authorization:\ Bearer\ --oauth2-bearer ${token}`,
  ])("hides the token in %s", expectHidden);

  it.each([
    "curl http://h/x -H \\\n",
    "true\n",
    "true\r\n",
    "curl -H\t",
    "true\n\t",
  ])("hides the token after %j, where a string writes a letter before the header", (before) => {
    const input = `${before}${String.raw`Authorization:\ Bearer\ `}${token}`;
    expectHidden(input);
    expect(redactText(JSON.stringify({ outer: JSON.stringify({ command: input }) }))).not.toContain(token);
  });

  it.each([
    ["x-api-key: ", ""],
    ["Authorization: Bearer ", ""],
    ["Authorization: Basic ", ""],
    ["x-api-key: a'b;c ", "d"],
  ])("hides `%s` glued to -H in an item of a list", (header, rest) => {
    for (const flag of ["-H", "-sH"]) {
      const item = `${flag}${header}${token}${rest}`;
      expectHidden(JSON.stringify(["curl", item, "http://h/x"]));
      expectHidden(`['curl', "${item}"]`);
      expectHidden(item);
    }
  });

  it("keeps the other items of a list", () => {
    expect(redactText(JSON.stringify(["curl", `-Hx-api-key: ${token}`, "http://h/x"]))).toBe(`["curl","-Hx-api-key: [REDACTED]","http://h/x"]`);
  });

  it.each([
    String.raw`curl -H Authorization:\ Bearer\ $(cat token.txt) http://h/x`,
    String.raw`grep -rn "-Hx-api-key" src/`,
    String.raw`curl -HAccept:\ text/plain http://h/x`,
    String.raw`Authorization:\ Digest\ kept`,
  ])("leaves %s", (input) => {
    expect(redactText(input)).toBe(input);
  });

  it.each([
    String.raw`Authorization:\ Bearer\ '`,
    String.raw`Authorization:\ Bearer\ a\ `,
    '"-Hx-api-key: ',
    "-HAuthorization: Bearer ",
    String.raw`Authorization\ \ \ \ `,
    "-sSSSSSSSSSSSSSSSSSSSSSSSSH",
  ])("takes linear time over %s", { timeout: LONG_INPUT_TIMEOUT_MS }, expectLinearRedaction);
});

describe("an Authorization header of another scheme, or none", () => {
  const value = "fixtureToken123456";
  const hex = "6629fae49393a05397450978507c4ef1";
  const wrapped = (text: string): string => JSON.stringify({ out: text });

  it.each([
    ["no scheme", `Authorization: ${value}`, "Authorization: [REDACTED]"],
    ["another scheme", `authorization: Token ${value}`, "authorization: Token [REDACTED]"],
    ["an unknown scheme", `Authorization: Custom-Scheme ${value}`, "Authorization: Custom-Scheme [REDACTED]"],
    ["=", `Authorization=${value}`, "Authorization=[REDACTED]"],
    ["= and a scheme", `Authorization=Bearer ${value}`, "Authorization=Bearer [REDACTED]"],
    ["a proxy's header", `Proxy-Authorization: ${value}`, "Proxy-Authorization: [REDACTED]"],
    ["a quoted value", `Authorization: "${value}"`, 'Authorization: "[REDACTED]"'],
    ["a named token", `Authorization: Token token="${value}"`, 'Authorization: Token token="[REDACTED]"'],
    ["a full stop after it", `Sent Authorization: ${value}.`, "Sent Authorization: [REDACTED]."],
    ["a digest's response", `Authorization: Digest username="u", nonce="n", response="${hex}"`, 'Authorization: Digest username="u", nonce="n", response="[REDACTED]"'],
    ["a signature", `Authorization: AWS4-HMAC-SHA256 SignedHeaders=host, Signature=${hex}`, "Authorization: AWS4-HMAC-SHA256 SignedHeaders=host, Signature=[REDACTED]"],
    ["a token that starts with _", "Authorization: Token _fixtureToken123456", "Authorization: Token [REDACTED]"],
    ["a value that starts with -", "Authorization: -fixtureToken123456", "Authorization: [REDACTED]"],
    ["a value that starts with /", "Authorization=/Fixture+Token123456", "Authorization=[REDACTED]"],
    ["a value that holds #", `Authorization: ${value}#tail9999secret`, "Authorization: [REDACTED]"],
    ["a Hawk mac", 'Authorization: Hawk id="dh37", nonce="j4h3", mac="6R4rV5iE+NPoym+WwjeHzjAGXUtLNIxmo1vpMofpLAE="', 'Authorization: Hawk id="dh37", nonce="j4h3", mac="[REDACTED]"'],
    ["an HTTP signature", 'Authorization: Signature keyId="k1",algorithm="hmac-sha256",signature="Base64Sig0123456789abcdef=="', 'Authorization: Signature keyId="k1",algorithm="hmac-sha256",signature="[REDACTED]"'],
    ["an OAuth signature", 'Authorization: OAuth oauth_nonce="n", oauth_signature="tnnArxj06cWHq44gCs1OSKk%2FjLY%3D"', 'Authorization: OAuth oauth_nonce="n", oauth_signature="[REDACTED]"'],
    ["a shared access signature", "Authorization: SharedAccessSignature sr=https%3a%2f%2fns.example.test%2fq1&sig=Zm9vYmFyMTIzNDU2Nzg5MA%3d&se=1700000000", "Authorization: SharedAccessSignature sr=https%3a%2f%2fns.example.test%2fq1&sig=[REDACTED]&se=1700000000"],
    ["a response far along the line", `Authorization: Digest uri="/${"a".repeat(2_000)}", response="${hex}"`, `Authorization: Digest uri="/${"a".repeat(2_000)}", response="[REDACTED]"`],
  ])("hides the credential with %s, as text and in JSON", (_label, header, hidden) => {
    const printed = (first: string): string => `sent\n${first}\naccept: text/plain`;
    for (const encode of [(text: string) => text, wrapped, (text: string) => wrapped(wrapped(text))]) {
      expect(redactText(encode(printed(header)))).toBe(encode(printed(hidden)));
      expect(redactLargeText(encode(printed(header)))).toBe(encode(printed(hidden)));
    }
  });

  it.each([
    "The Authorization: header is required.",
    "Authorization: none",
    "Authorization: see RFC-7235 section",
    "Authorization: OAuth2.0 flows",
    "Authorization: Token required",
    "Authorization: 2027-01-02T10:00:00Z",
    "Authorization: https://example.test/docs/oauth2",
    "authorization: string;",
    "authorization: authHeader(password),",
    "const authorization = await fetchV2Header();",
    "if (authorization === expectedValue1) return;",
    "Authorization:\nfixtureToken123456",
    "Authorization: denied requestId=req_8f3a2c91d0",
    "authorization: missing sessionId=3f2b9c1e-aaaa",
    "Authorization: see RFC7235-section-4",
    "authorization: see docs/authorization-2fa-setup.md",
    "authorization: config.oauth2.clientSecretName,",
    "Authorization: /api/v2/oauth2/authorize",
    "Authorization: --oauth2-bearer",
  ])("leaves %j", (text) => {
    expect(redactText(text)).toBe(text);
    expect(redactText(wrapped(text))).toBe(wrapped(text));
  });

  it.each([
    ["a signature", "Authorization: Hawk mac=", "A"],
    ["a signature of escaped slashes", "Authorization: Hawk mac=", "\\/"],
    ["a value of escaped slashes", "Authorization: a1", "\\/"],
  ])("reads %s of many megabytes", { timeout: LONG_INPUT_TIMEOUT_MS }, (_label, header, unit) => {
    expect(() => redactText(header + unit.repeat(8_000_000 / unit.length))).not.toThrow();
  });

  it.each([
    "Authorization:",
    "Authorization=",
    "Authorization: a ",
    "Authorization: fixtureToken123456 ",
    "Authorization:Authorization=",
    "Authorization: Digest ",
    "Authorization: Digest response=",
    "authorization: a\\/",
    "Authorization: Hawk ",
    "Authorization: OAuth sig=",
    "Authorization: see a1-",
  ])("takes linear time over %j", { timeout: LONG_INPUT_TIMEOUT_MS }, expectLinearRedactionOfBoth);
});
