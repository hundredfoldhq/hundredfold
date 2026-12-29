import { describe, expect, it } from "vitest";
import { redactLargeText, redactText } from "../redact.js";

const json = (text: string): string => JSON.stringify({ cmd: text });

describe("curl's -u in the shapes the first rules passed over", () => {
  it.each([
    ["behind one flag", "curl -su bob:zz1 u"],
    ["behind two flags", "curl -sSu bob:zz1 u"],
    ["behind flags, quoted", "curl -kvu 'bob:zz1' u"],
    ["glued, after curl.exe", "curl.exe -ubob:zz1 u"],
    ["glued, after a quoted argument over two lines", "curl -d '{\n\"a\":1}' -ubob:zz1 u"],
    ["a quoted password in splices that holds a separator", String.raw`sh -c 'curl -u bob:'\''a; zz1'\'' u'`],
    ["on a line after a quote left open", "echo '{\ncurl -u bob:' zz1' u"],
  ])("hides it %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
  });

  it.each([
    ["behind flags, its value glued", "curl -subob:zz1 u"],
    ["behind flags, in double quotes", 'curl -su "bob:aa zz1" u'],
    ["behind flags, the password quoted", "curl -su bob:'aa zz1' u"],
    ["behind flags on a continued line", "curl -s \\\n  -su bob:zz1 u"],
    ["behind flags, the value continued", "curl -su bob:aa\\\nzz1 u"],
    ["after curl by its path", "/usr/bin/curl -fsSLu bob:zz1 u"],
    ["after a quoted argument that holds operators", "curl -s -d 'a;b|c' -su bob:zz1 u"],
    ["after a substitution that holds an operator", 'curl -H "x: $(date; id)" -su bob:zz1 u'],
    ["in a substitution", "echo $(curl -su bob:zz1 u)"],
    ["in backticks", "x=`curl -su bob:zz1 u`"],
    ["after a redirect", "curl -s 2>&1 -su bob:zz1 u"],
    ["in a shell's command string", "sh -c 'curl -su bob:zz1 u'"],
    ["in splices", String.raw`sh -c 'curl -su '\''bob:zz1'\'' u'`],
    ["after a spliced argument that holds a separator", String.raw`sh -c 'curl -d '\''{;}'\'' -su bob:zz1 u'`],
    ["a password in the other splices", String.raw`sh -c 'curl -u bob:'"'"'a; zz1'"'"' u'`],
    ["--user with a password in splices", String.raw`sh -c 'curl --user=bob:'\''a && zz1'\'' u'`],
    ["on a line after a stray apostrophe", "curl it's\ncurl -su bob:zz1 u"],
    ["--user on a line after a quote left open", "echo '{\ncurl --user bob:' zz1' u"],
    ["on a line after a double quote left open", 'echo "{\ncurl -u bob:" zz1" u'],
    ["in a substitution inside a quoted header", 'curl -H "Authorization: Bearer $(curl -su bob:zz1 https://auth.test/token | jq -r .t)" https://api.test'],
    ["in a substitution inside a quoted argument", 'curl -s -d "$(curl -sSu bob:zz1 a.test)" b.test'],
    ["after a substitution that holds a pipe", "curl -H x:$(cat f | head -1) -su bob:zz1 u"],
    ["after a substitution that holds a separator", "curl -m $(date; id) -su bob:zz1 u"],
    ["after a process substitution", "curl -d @<(cat body) -su bob:zz1 u"],
    ["after an arithmetic expansion", "curl -m $((1+2)) -su bob:zz1 u"],
    ["after a quoted backslash", String.raw`curl -d "C:\\" -su bob:zz1 u`],
    ["after a $'...' argument with a quote", String.raw`curl -A $'it\'s' -su bob:zz1 u`],
    ["after an apostrophe in prose", "I ran curl (it's fine) -su bob:zz1 u"],
    ["glued, after a redirect", "curl -s 2>&1 -ubob:zz1 u"],
    ["glued, after a quoted separator", "curl -d 'a;b' -ubob:zz1 u"],
    ["in a long quoted password", `curl -su 'bob:${"a".repeat(1100)}zz1' u`],
    ["in a substitution of a curl by its path", "curl -s $(/usr/bin/curl -su bob:zz1 a)"],
    ["after a Windows path", String.raw`curl.exe -o C:\new\out.txt -su bob:zz1 u`],
    ["on a line that PowerShell continues", "curl.exe -s `\n  -su bob:zz1 u"],
    ["on a line that cmd continues", "curl -s ^\r\n  -su bob:zz1 u"],
    ["glued, far from its curl", `curl -d '${"x ".repeat(1500)}' -ubob:zz1 u`],
    ["behind flags, far from its curl", `curl -d '${"x ".repeat(1500)}' -su bob:zz1 u`],
    ["after a JSON body with operators", `curl -d '{"a":"b;c","d":"e | f"}' -H 'A: b' -su bob:zz1 u`],
    ["after an escaped JSON body with operators", String.raw`curl -d "{\"q\":\"a;b\"}" -su bob:zz1 u`],
    ["after several quoted separators", `curl -d "a;b" -d 'c;d' "http://x/?a=1&b=2" -su bob:zz1`],
    ["after a bare URL with a query", "curl http://x/?a=1&b=2 -su bob:zz1"],
    ["after a substitution in backticks", "curl -d `cat f; id` -su bob:zz1 u"],
    ["in a comment", "curl -s x # -su bob:zz1"],
    ["after an apostrophe between double quotes", `curl -d 'text=done; it'"'"'s live' -su bob:zz1 u`],
    ["after a spliced apostrophe and one in double quotes", String.raw`curl -A 'don'\''t a;b' -H "don't" -su bob:zz1 u`],
    ["after two kinds of spliced apostrophe", `curl -d 'it'\\''s' -H 'x; y don'"'"'t' -su bob:zz1 u`],
    ["after an escaped apostrophe", String.raw`curl -A don\'t -d "a;b" -H '5"' -su bob:zz1 u`],
    ["after an escaped inch mark", String.raw`curl -d 5\" -H "x; y" -A '5"' -su bob:zz1 u`],
    ["after an escaped line break in a bare word", String.raw`curl -w %{http_code}\\n http://x -su bob:zz1 u`],
    ["after a quoted separator and a stray quote", `curl -d "x; y" -H 'X-Size: 5"' -su bob:zz1 u`],
    ["after an escaped separator", String.raw`curl -F f=@a.png\;type=image/png -su bob:zz1 u`],
    ["after a quoted backtick", "curl -H 'X: a`b' -su bob:zz1 u"],
    ["after a backtick that PowerShell escapes with", 'curl "http://x/?`$top=5" -su bob:zz1'],
    ["after a JSON body in the quotes it holds", `curl -d "{"a":"b"}" -su bob:zz1 u`],
    ["after an expansion that holds a separator", "curl -s ${URL:-http://a;b} -su bob:zz1"],
    ["after a long JSON body", `curl -d '{${'"key":"va;l ue",'.repeat(1_900)}"z":1}' -su bob:zz1 u`],
    ["glued, after a long JSON body", `curl -d '{${'"key":"va;l ue",'.repeat(1_900)}"z":1}' -ubob:zz1 u`],
    ["on a continued line after a quote left open", "echo '{\ncurl -s \\\n  -u bob:' zz1' u"],
    ["on a continued line with a return after a quote left open", "echo '{\r\ncurl -s \\\r\n  -u bob:' zz1' u"],
  ])("hides it %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
  });

  it("keeps what follows the value", () => {
    expect(redactText("curl -sSu bob:zz1 https://a.test && echo kept:kept")).toBe("curl -sSu [REDACTED] https://a.test && echo kept:kept");
  });

  it("leaves no half of a mark where the text was redacted before", () => {
    for (const input of ["curl.exe -ubob:[REDACTED] u", "curl -subob:[REDACTED] u"]) expect(redactText(input)).toBe(input);
  });

  it("reads the flags as a plain -u", () => {
    for (const value of ["bob:pw u", "'bob:p w' u", '"bob:p w"', "bob:'p w'x u", "bob u", '"$USER":pw', "bob:a\\\nb u"]) {
      for (const input of [`curl -u ${value}`, json(`curl -u ${value}`)]) expect(redactText(input.replace("-u", "-sSu"))).toBe(redactText(input).replace("-u", "-sSu"));
    }
  });

  it("hides it in a long text", () => {
    const filler = "a line of ordinary output\n".repeat(3_000);
    expect(redactLargeText(`${filler}curl -su bob:zz1 u\n${filler}`)).not.toContain("zz1");
  });

  it.each(["-su bob:zz1", "-ubob:zz1", "-sSu 'bob:zz1'"])("hides %s after a body longer than one chunk, wherever the text is cut", (option) => {
    for (let length = 32_700; length < 32_800; length += 1) {
      expect(redactLargeText(`curl -d '${"a;b c\n".repeat(20_000).slice(0, length)}' ${option} u`)).not.toContain("zz1");
    }
  });

  it("is told by the last curl of a long text, not by one whose command has ended", () => {
    const input = `curl -s x\ntool -d '${"a;b c\n".repeat(10_000)}' -su a:kept`;
    expect(redactLargeText(input)).toBe(input);
  });
});

describe("a command held by a string", () => {
  it.each([
    ['{"cmd":"curl -su admin","time":"10:11:12"}'],
    ['{"command":"curl -su bob","url":"https://api.test/v1"}'],
    ['{"cmd":"curl -su admin; ls","time":"10:11:12"}'],
    [String.raw`{"cmd":"curl -su \"admin\"","time":"10:11:12"}`],
    ["sh -c 'curl -su admin' && echo 'a:kept'"],
    ['bash -c "curl -su admin" && echo "a:kept"'],
  ])("takes nothing from what follows the string: %s", (input) => {
    expect(redactText(input)).toBe(input);
    expect(redactText(json(input))).toBe(json(input));
  });

  it.each([redactText, redactLargeText])("keeps the fields after a string longer than one chunk", (redact) => {
    for (const command of ["; curl -su bob", "; curl -su bob u", "; curl.exe -s -d 'a b' -su bob"]) {
      const input = JSON.stringify({ log: "x ".repeat(20_000) + command, time: "10:11:12", url: "http://a.test:80/x" });
      expect(redact(input)).toBe(input);
    }
    const secret = JSON.stringify({ log: `${"x ".repeat(20_000)}; curl -su 'bob:zz1'`, time: "10:11:12" });
    expect(redact(secret)).toBe(secret.replace("'bob:zz1'", "[REDACTED]"));
  });

  it("hides its password and keeps the fields after it", () => {
    const input = `{"c":"curl -sSu 'bob:pw'","next":"keep-me:1","n":1}`;
    expect(redactText(input)).toBe('{"c":"curl -sSu [REDACTED]","next":"keep-me:1","n":1}');
  });
});

describe("a spliced value of a pair whose key is escaped", () => {
  const input = String.raw`{"cmd":"echo '{\"password\": '\\''zz1'\\''}'"}`;

  it("is hidden", () => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
  });

  it("is hidden whole where it holds an apostrophe", () => {
    const quoted = String.raw`{"cmd":"echo '{\"password\": '\\''ab\\'\\''zz1'\\''}'"}`;
    expect(redactText(quoted)).not.toMatch(/ab|zz1/);
    expect(redactText(json(quoted))).not.toMatch(/ab|zz1/);
  });

  it.each([".zz1", "a; zz1", `${"a".repeat(1_100)}zz1`])("is hidden where it is %s", (value) => {
    expect(redactText(input.replace("zz1", value))).not.toContain("zz1");
  });

  it("is left under a key that names no secret", () => {
    const other = input.replace("password", "username");
    expect(redactText(other)).toBe(other);
  });
});

describe("what only looks like curl's -u", () => {
  it.each([
    "curl -s x; tool -su bob:kept",
    "curl -s x | docker run -iu 1000:kept img",
    "curl -s x && ps -au kept:kept",
    "curl x\nsu -su bob:kept",
    "curl -s x\n$ rm -su a:kept",
    "tool -su bob:kept",
    "curl -o su -x bob:kept u",
    "curl -Xu a:kept",
    "curl --url http://a.test/kept:kept",
    "curl -su bob u",
    'curl -H "$(docker run -iu 1:kept i)" u',
    "curl x `tool -su a:kept`",
    '{"cmd":"curl -s x","note":"tool -su a:kept"}',
    "['curl -s x', 'tool -su a:kept']",
    "curl -s 'a;b'; tool -d 'c;d' -su a:kept",
    "echo '{\ncurl -u bob:' ; rm 'kept'",
    String.raw`sh -c 'curl -u bob:'\''; echo '\''kept'\'''`,
    String.raw`sh -c 'curl -u bob:'\''x; echo '\''kept'\'''`,
  ])("leaves %j", (input) => {
    expect(redactText(input)).toBe(input);
    expect(redactText(json(input))).toBe(json(input));
  });
});

describe("how long the added reading takes", () => {
  it.each([
    ["curl words", "", "curl "],
    ["curl words after a line break", "notes\n", `${"word ".repeat(89)}curl `],
    ["quoted operators and flags after a line break", "\n", "curl '; -su a:b "],
    ["blank lines after curl", "\ncurl ", "\n"],
    ["curl words that open a quote", "", "curl '"],
    ["open substitutions", "", "curl $("],
    ["lines with a stray apostrophe", "", "curl it's\n"],
    ["lines that leave a quote open", "", "curl -su a:b'\n"],
    ["bundled flags", "curl", " -su a:b"],
    ["bundled flags on continued lines", "curl", " \\\n -su a:"],
    ["one long run of flags", "curl -", "s"],
    ["quoted parts of one value", "curl -su bob:", "'x'"],
    ["a quoted value that never closes", 'curl -su "', "a:"],
    ["splices after a password", "sh -c 'curl -u bob:", "'\\''a; "],
    ["escaped keys with splices", "", String.raw`\"password\": '\\''x`],
    ["a run of backslashes after a value", "curl -su bob:x ", "\\"],
    ["a run of backslashes in a value", "curl -su bob:", "\\"],
    ["a mix of quotes and breaks", "curl -u bob:", "'\"\\n;$(` -su:\\"],
  ])("is linear over %s", (_name, prefix, unit) => {
    const started = Date.now();
    redactText(prefix + unit.repeat(Math.ceil(100_000 / unit.length)));
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("curl's -u with no name before the password", () => {
  it.each([
    ["after a space", "curl -u :zz1 https://a.test"],
    ["glued", "curl -u:zz1 https://a.test"],
    ["behind flags", "curl -su :zz1 u"],
    ["after --user", "curl --user :zz1 u"],
    ["after --user=", "curl --user=:zz1 u"],
    ["before a quoted password", "curl -u :'aa zz1' u"],
    ["before an escaped space", "curl -u :aa\\ zz1 u"],
    ["over a continued line", "curl -u :aa\\\nzz1 u"],
    ["in a shell's command string", "sh -c 'curl -u :zz1'"],
  ])("hides it %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
  });
});

describe("curl's -u in a list of arguments", () => {
  it.each([
    ["of one command", '["curl","-u","bob:zz1"]'],
    ["with spaces", '["curl", "-s", "-u", "bob:zz1", "u"]'],
    ["of single-quoted items", "['curl', '-u', 'bob:zz1']"],
    ["over lines", '[\n  "curl",\n  "-u",\n  "bob:zz1"\n]'],
    ["behind flags", '["curl","-su","bob:zz1"]'],
    ["glued", '["curl","-ubob:zz1"]'],
    ["after --user", '["curl","--user","bob:zz1"]'],
    ["after --user=", '["curl","--user=bob:zz1"]'],
    ["with no name", '["curl","-u",":zz1"]'],
    ["after a variable and a JSON body", 'run(["curl", url, "-d", "{\\"a\\":1}", "-u", "bob:zz1"])'],
    ["with a quote in the password", '["curl","-u","bob:a\\"zz1"]'],
    ["of a curl by its path", '["/usr/bin/curl","-u","bob:zz1"]'],
    ["handed to a call", 'execFile("curl", ["-u", "bob:zz1"])'],
    ["under args", '{"command":"curl","args":["-u","bob:zz1"]}'],
    ["under an unquoted args", "{command: 'curl', args: ['-u', 'bob:zz1']}"],
    ["under arguments", '{"command":"curl","arguments":["-u","bob:zz1"]}'],
    ["after a joined argument", 'subprocess.run(["curl", base + "/v1", "-u", "bob:zz1"])'],
    ["after a call", 'subprocess.run(["curl", str(url), "-u", "bob:zz1"])'],
    ["after an index", 'spawn("curl", [urls[0], "-u", "bob:zz1"])'],
    ["after a very long argument", `["curl","-d","${"x".repeat(9_000)}","-u","bob:zz1"]`],
    ["after an argument over two lines", 'spawn("curl", ["-d", `a\nb`, "-u", "bob:zz1"])'],
    ["after a comment", '["curl", // who\n "-u", "bob:zz1"]'],
    ["with an escaped quote in the password", "['curl','-u','bob:pa\\'zz1']"],
  ])("hides it %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
  });

  it("hides it where it is escaped twice", () => {
    for (const input of ["['curl','-u','bob:pa\\'zz1']", '["curl","-u","bob:pa\\"zz1"]']) expect(redactText(json(json(input)))).not.toContain("zz1");
  });

  it.each(["zz1", ".zz1", ",zz1", ";zz1", "|zz1", "+zz1", "%zz1", "}zz1", ")zz1", "]zz1", ":zz1", '"zz1', "`zz1", " .zz1", " , zz1", ", \\'zz1", "\\'.zz1", ".a\\',zz1"])(
    "hides all of a password with %j after its escaped quote",
    (rest) => {
      const list = `['curl','-u','bob:pa\\'${rest}','https://a.test']`;
      const glued = `['curl','-ubob:pa\\'${rest}']`;
      for (const input of [list, glued]) {
        for (const text of [input, json(input), json(json(input))]) expect(redactText(text)).not.toContain("zz1");
      }
      expect(redactText(json(list))).toContain("https://a.test");
    },
  );

  it.each([
    ["['curl','-u','bob:zz1\\\\','https://a.test']", "['curl','-u','[REDACTED]','https://a.test']"],
    ["['curl','-u','bob:zz1\\\\'] it", "['curl','-u','[REDACTED]'] it"],
    ['{"args":["curl","-u","bob:zz1\\\\"],"cwd":"/x"}', '{"args":["curl","-u","[REDACTED]"],"cwd":"/x"}'],
  ])("ends a password that ends in a backslash where its item does: %s", (input, hidden) => {
    expect(redactText(input)).toBe(hidden);
  });

  it("hides it wherever a long text is cut inside a long list", () => {
    const list = `["curl",\n${'  "-H",\n  "Accept: text",\n'.repeat(120)}  "-u",\n  "bob:zz1"]\n`;
    for (let lines = 1_150; lines < 2_100; lines += 3) {
      expect(redactLargeText(`${"a line of output\n".repeat(lines)}${list}${"tail\n".repeat(3_000)}`)).not.toContain("zz1");
    }
    // Over 300 long texts, which take most of the default limit on a busy machine.
  }, 20_000);

  it("hides only the value", () => {
    expect(redactText('["curl","-u","bob:zz1","https://a.test:80"]')).toBe('["curl","-u","[REDACTED]","https://a.test:80"]');
  });

  it("hides it in a long text", () => {
    const filler = "a line of ordinary output\n".repeat(3_000);
    expect(redactLargeText(`${filler}["curl","-u","bob:zz1"]\n${filler}`)).not.toContain("zz1");
  });
});

describe("curl's -u with the name and password quoted apart", () => {
  it.each([
    ["the colon on its own", `curl -u "bob"':'"zz1" u`],
    ["behind flags", `curl -su "bob"':'"zz1" u`],
    ["a bare name", "curl -u bob':'zz1 u"],
    ["the colon in the other quotes", `curl -u 'bob'":"'zz1' u`],
    ["the colon before the password's quotes", `curl -u bob":""zz1" u`],
    ["the colon in the password's quotes", `curl -u "bob"':zz1' u`],
    ["the colon in the name's quotes", `curl -u "bob:"'zz1' u`],
    ["with variables", `curl -u "$USER"':'"$PASS zz1" u`],
    ["glued to the option", `curl -u"bob"':'zz1 u`],
    ["after --user=", `curl --user="bob"':'zz1 u`],
    ["with a separator in the password", `curl -u "bob"':'"a; zz1" u`],
    ["on a continued line", `curl -s \\\n  -u "bob"':'"zz1" u`],
    ["over a continued line", `curl -u "bob"':'aa\\\nzz1 u`],
  ])("hides it: %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
  });
});

describe("curl's -u on a line with no indent, as a string writes it", () => {
  it.each([
    ["after a line break", "curl https://a.test\n-u bob:zz1"],
    ["after a continuation", "curl https://a.test \\\n-u bob:zz1"],
    ["after a return", "curl a \\\r\n-u bob:zz1"],
    ["after a tab", "curl a \\\n\t-u bob:zz1"],
    ["behind flags", "curl a\n-su bob:zz1"],
    ["glued", "curl a\n-ubob:zz1"],
    ["as --user", "curl a\n--user bob:zz1"],
    ["as --user=", "curl a\n--user=bob:zz1"],
  ])("hides it %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
    expect(redactText(json(json(input)))).not.toContain("zz1");
  });
});

describe("a URL's password with a quote in it, after curl's -u", () => {
  it.each([
    ["on the next line", "curl a\n-u bob:one\nhttp://u:two\\'zz1@h.test"],
    ["after an escaped quote in the first password", `curl a \\\n-u "bob:o\\"ne" "https://u:two'zz1@h.test"`],
    ["after a spliced quote in the first password", `curl a \\\n-u 'bob:o'\\''ne' 'https://u:two"zz1@h.test'`],
  ])("hides all of it %s", (_name, input) => {
    for (const text of [input, json(input), json(json(input))]) expect(redactText(text)).not.toContain("zz1");
  });
});

describe("what only looks like one of these", () => {
  it.each([
    "docker run -u :1000 img",
    "curl x; docker run -u :1000 img",
    "curl --negotiate -u : https://a.test",
    "curl -u: https://a.test",
    '["docker","run","-u","1000:1000"]',
    '["-u","bob:kept"]',
    '["curl","-u","bob"]',
    '["curl","-u","bob:"]',
    '["curl","-H","a:kept"]',
    "['curl -s x', '-u', 'a:kept']",
    '["-u","bob:kept"] then ["curl"]',
    '["curl","-u","http://kept":1]',
    '{"tool":"curl","flags":"-u"}',
    "curl -s x | tool -u \"bob\"':kept'",
    'echo "use curl"\ntool -su "a"\':kept\'',
  ])("leaves %j", (input) => {
    expect(redactText(input)).toBe(input);
    expect(redactText(json(input))).toBe(json(input));
  });
});

describe("how long these readings take", () => {
  const units: readonly [string, string, string][] = [
    ["list items", '["curl",', '"a",'],
    ["curl items", "[", '"curl",'],
    ["curl items with values", "[", '"curl","-u",'],
    ["a list of user options", '["curl",', '"-u","a:b",'],
    ["values that never close", '["curl",', "\"-u\",'\\\\'z"],
    ["quotes that may each be the end", "['curl','-u','a:b", "\\\\',"],
    ["options with quotes that may each be the end", "['curl',", "'-u','a:\\\\',\\\\'"],
    ["glued options that never close", '["curl",', "'-u\\\\"],
    ["escaped quotes after an item", '["curl","', '\\"'],
    ["backslashes in a list", '["curl",', "\\"],
    ["written breaks between items", '["curl",', "\\n"],
    ["written breaks before options", "curl ", "\\n-u "],
    ["written breaks", "curl ", "\\n"],
    ["nameless options", "curl", " -u :a"],
    ["a nameless value continued", "curl -u :", "a\\\n"],
    ["quoted colons", "curl -u ", "a':'"],
    ["split options", "curl", " -u a':'b"],
    ["split options that never close", "curl", " -u a':"],
    ["quoted name parts", "curl -u ", '"a"'],
    ["URLs with a password", "curl -u a:b ", "http://a:b'c@d "],
    ["a URL whose password never ends", "curl -u a:b ", "http://a:b'"],
  ];
  it.each(units.flatMap(([name, prefix, unit]) => [[name, prefix, unit], [`${name}, after a line break`, `\n${prefix}`, unit], [`${name}, quoted`, `echo '${prefix}`, unit]]))("is linear over %s", (_name, prefix, unit) => {
    const started = Date.now();
    redactText(prefix + unit.repeat(Math.ceil(100_000 / unit.length)));
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe("an escaped quote in an unquoted password of curl", () => {
  it.each([
    ["glued", String.raw`curl -ubob:aa\"zz1 u`],
    ["after --user=", String.raw`curl --user=bob:aa\"zz1 u`],
    ["with no name", String.raw`curl -u :aa\"zz1 u`],
    ["a single quote, glued", String.raw`curl -ubob:aa\'zz1 u`],
    ["a single quote, after --user=", String.raw`curl --user=bob:aa\'zz1 u`],
    ["behind flags", String.raw`curl -subob:aa\"zz1 u`],
    ["right after the colon", String.raw`curl -ubob:\"zz1 u`],
    ["before punctuation", String.raw`curl -ubob:aa\".zz1 u`],
    ["before a dollar", String.raw`curl -ubob:aa\"$zz1 u`],
    ["before another quoted argument", String.raw`curl -ubob:aa\"zz1 -H "X: y" u`],
    ["on a line with no indent", "curl a\n-ubob:aa\\\"zz1 u"],
    ["in an option in quotes", String.raw`curl "-u" bob:aa\"zz1 u`],
  ])("hides all of it %s", (_name, input) => {
    for (const text of [input, json(input), json(json(input))]) expect(redactText(text)).not.toContain("zz1");
  });

  it("keeps the string around the command whole", () => {
    expect(redactText(json(String.raw`curl -ubob:aa\"zz1 u`))).toBe(json("curl -ubob:[REDACTED] u"));
  });
});

describe("curl's -u with the option in quotes", () => {
  it.each([
    ["--user= and its value", "curl '--user=bob:zz1' u"],
    ["-u and its value", "curl '-ubob:zz1' u"],
    ["both, apart", 'curl "-u" "bob:zz1" u'],
    ["both, in single quotes", "curl '-u' 'bob:zz1' u"],
    ["--user apart", 'curl "--user" "bob:zz1" u'],
    ["behind flags", "curl '-su' 'bob:zz1' u"],
    ["before a bare value", 'curl "-u" bob:zz1 u'],
    ["a space in the quotes", 'curl "-u bob:zz1" u'],
    ["a password with a space", "curl -s '-ubob:aa zz1' u"],
    ["no name", "curl '-u:zz1' u"],
    ["no name, apart", 'curl "-u" ":zz1" u'],
    ["a password with a separator", "curl '-u' 'bob:a; zz1' u"],
    ["the password glued after the quotes", `curl "--user=bob:""zz1" u`],
    ["name and password quoted apart", `curl "-u" "bob"':'"zz1" u`],
    ["on a continued line", "curl -s \\\n  '-u' \\\n  'bob:zz1' u"],
    ["in splices", String.raw`sh -c 'curl '\''-u'\'' '\''bob:zz1'\'' u'`],
    ["glued, in splices", String.raw`sh -c 'curl '\''-ubob:zz1'\'' u'`],
    ["in a shell's command string", `bash -c "curl '-ubob:zz1'"`],
    ["after a quoted separator", `curl -d '{"a":"b;c"}' '-u' 'bob:zz1' u`],
    ["an apostrophe in the password, after -u", `curl "-u" 'bob:aa'"'"'zz1' u`],
    ["an apostrophe in the password, glued", `curl '-ubob:aa'"'"'zz1' u`],
    ["an apostrophe in the password, after --user=", `curl '--user=bob:aa'"'"'zz1' u`],
    ["far indented on continued lines", `curl -s \\\n${" ".repeat(18)}'-u' \\\n${" ".repeat(18)}'bob:zz1' u`],
    ["far from its value", `curl '-u'${" ".repeat(18)}'bob:zz1' u`],
    ["a bare value joined to it", 'curl "-u"bob:zz1 u'],
    ["a quoted value joined to it", "curl '-u''bob:zz1' u"],
    ["--user joined by a =", 'curl "--user"=bob:zz1 u'],
    ["no name, joined", 'curl "-u"":zz1" u'],
    ["no name, joined bare", 'curl "-u":zz1 u'],
    ["a bare value that starts with an escaped character, joined to it", String.raw`curl '-u'\%U:zz1 u`],
    ["a bare value that starts with a percent sign, joined to it", `curl "-u"%U%:zz1 u`],
    ["a bare value that starts with an escaped space, joined to it", String.raw`curl "-u"\ bob:zz1 u`],
    ["no name, joined, with an escaped character", String.raw`curl '-u':\$zz1 u`],
    ["after a quoted word that ends in a backslash", String.raw`curl 'C:\' 'a;b' '-u' 'bob:zz1' u`],
    ["after such a word and an escaped operator", String.raw`curl 'C:\' a\;b "c && d" '-ubob:zz1' u`],
  ])("hides it: %s", (_name, input) => {
    for (const text of [input, json(input), json(json(input))]) expect(redactText(text)).not.toContain("zz1");
  });

  it.each(["%USER%:zz1", "+bob:zz1", " bob:zz1", "&b:zz1", ";b:zz1", "|b:zz1", ">b:zz1", ")b:zz1", "}b:zz1", "]b:zz1", ",b:zz1", ": zz1", ":,zz1"])("hides a quoted value that starts as the text after a string may: %j", (value) => {
    for (const option of [`"-u"`, `'-u'`, `"--user"`, `-d 'a;b' '-su'`]) {
      for (const quote of [`"`, `'`]) {
        const input = `curl ${option} ${quote}${value}${quote} u`;
        for (const text of [input, json(input), json(json(input))]) expect(redactText(text)).not.toContain("zz1");
      }
    }
  });

  // A splice has no string of its own to end at, so what it takes is cut off where a string around it ends.
  it.each([
    String.raw`curl '-u' '\\'':-H`,
    String.raw`curl --user=:\"'\\''`,
  ])("keeps the fields after a string that holds %j", (command) => {
    const fields = { a: command, b: "https://example.test/kept", c: "curl '\\'' x" };
    expect(JSON.parse(redactText(JSON.stringify(fields))).b).toBe(fields.b);
  });

  it("hides only the value", () => {
    expect(redactText('curl "-u" "bob:zz1" "https://a.test:80"')).toBe('curl "-u" "[REDACTED]" "https://a.test:80"');
    expect(redactText("curl '--user=bob:zz1' u")).toBe("curl '--user=[REDACTED]' u");
  });

  // A span that took the `@` would leave the rule for a URL's password with nothing to go by.
  it("takes nothing from the rule for a URL's password", () => {
    const input = String.raw`curl -u"s://u:\":/\"w@`;
    expect(redactText(input)).toBe(String.raw`curl -u"s://u:[REDACTED]@`);
  });

  it("hides it wherever a long text is cut", () => {
    const filler = "a line of ordinary output\n".repeat(3_000);
    for (let pad = 0; pad < 40; pad += 1) {
      expect(redactLargeText(`${"x ".repeat(16_360 + pad)}; curl "-u" "bob:zz1" u\n${filler}`)).not.toContain("zz1");
    }
  });

  it.each([
    `docker run "-u" "1000:1000" img`,
    `curl x; docker run "-u" "1000:1000"`,
    "curl x | grep '-u' a:1",
    `curl "-u" "bob" u`,
    `curl "-u" "bob:" u`,
    `curl "--user-agent" "a:kept"`,
    `{"cmd":"curl x","flags":"-u a:kept"}`,
    `curl -d "flag '-u' " "https://example.test/upload"`,
    `args = ["curl '-u' ", "https://example.test/x"]`,
    `msg="curl needs '-u' " url="https://example.test/x"`,
    JSON.stringify(["curl '-u' ", 'c:d" x']),
    String.raw`{"m":"curl \\'-u,","n":"curl a-u\\'"}`,
    `["curl '","curl '-u' ","https://example.test/x"]`,
    `log 'curl "-u" ' 'https://example.test/x'`,
    `{"cmd":"curl '-u'","x":"a:kept"}`,
    String.raw`{"m":"curl '-u'\n","n":"a:kept"}`,
    `["curl ", "-u:"]`,
    `{"a": "curl x", "b": "-ubob:kept"}`,
  ])("leaves %j", (input) => {
    expect(redactText(input)).toBe(input);
    expect(redactText(json(input))).toBe(json(input));
  });
});

describe("curl's -u in a list of arguments before the command", () => {
  it.each([
    ["as sorted keys write it", '{"args":["-u","bob:zz1"],"command":"curl"}'],
    ["a curl by its path", '{"args":["-u","bob:zz1"],"command":"/usr/bin/curl"}'],
    ["glued", '{"args":["-ubob:zz1"],"command":"curl"}'],
    ["after --user=", '{"args":["--user=bob:zz1","https://a.test"],"command":"curl"}'],
    ["a pair between", '{"args":["-u","bob:zz1"],"capture":true,"command":"curl"}'],
    ["under other names", '{"argv":["-u","bob:zz1"],"cwd":"/x","program":"curl"}'],
    ["over lines", '{\n  "args": [\n    "-u",\n    "bob:zz1"\n  ],\n  "command": "curl"\n}'],
    ["unquoted keys", "{ args: [ '-u', 'bob:zz1' ], command: 'curl' }"],
    ["a number among the items", '{"args":["-m",5,"-su","bob:zz1"],"command":"curl"}'],
    ["a JSON body and a quote in the password", '{"args":["-d","{\\"a\\":1}","-u","bob:aa\\"zz1"],"command":"curl"}'],
    ["a path with backslashes between", JSON.stringify({ args: ["-u", "bob:zz1"], cwd: "C:\\work", command: "curl" })],
    ["a value ending in a backslash between", JSON.stringify({ args: ["-u", "bob:zz1"], cwd: "C:\\", command: "curl" })],
    ["a quoted word between", JSON.stringify({ args: ["-u", "bob:zz1"], description: 'fetch "latest"', command: "curl" })],
    ["a long value between", JSON.stringify({ args: ["-u", "bob:zz1"], description: "d ".repeat(400), command: "curl" })],
    ["a file that is not the command", JSON.stringify({ args: ["-u", "bob:zz1"], file: "out.txt", program: "curl" })],
    ["curl as the file", JSON.stringify({ args: ["-u", "bob:zz1"], file: "curl" })],
  ])("hides it: %s", (_name, input) => {
    for (const text of [input, json(input), json(json(input))]) expect(redactText(text)).not.toContain("zz1");
  });

  it("hides only the value", () => {
    expect(redactText('{"args":["-u","bob:zz1","https://a.test:80"],"command":"curl"}')).toBe('{"args":["-u","[REDACTED]","https://a.test:80"],"command":"curl"}');
  });

  it.each([redactText, redactLargeText])("takes a list with more passwords than one call takes arguments", (redact) => {
    expect(redact(`{"args":[${'"-u","a:zz1",'.repeat(150_000)}"x"],"command":"curl"}`)).not.toContain("zz1");
  });

  it("hides it in a long text", () => {
    const filler = "a line of ordinary output\n".repeat(3_000);
    expect(redactLargeText(`${filler}{"args":["-u","bob:zz1"],"command":"curl"}\n${filler}`)).not.toContain("zz1");
  });

  it.each([
    '{"args":["-u","1000:1000"],"command":"docker"}',
    '{"args":["-u","a:kept"]}',
    '{"args":["-u","a:kept"],"command":"docker"},{"command":"curl"}',
    '{"args":["-u","a:kept"],"command":"docker"},{"args":[],"command":"curl"}',
    '{"args":["-u","a:kept"],"command":"curlie"}',
    '{"args":["-u","a:kept"],"command":"echo curl"}',
    '{"args":["run","-u","1000:1000"],"command":"docker","file":"curl"}',
  ])("leaves %j", (input) => {
    expect(redactText(input)).toBe(input);
    expect(redactText(json(input))).toBe(json(input));
  });
});

describe("how long the readings of quotes take", () => {
  const units: readonly [string, string, string][] = [
    ["quoted options", "curl", " '-u' a:b"],
    ["quoted options that never close", "curl", " '-ux"],
    ["quoted options with escaped quotes", "curl ", ' "-u \\"-u'],
    ["quoted values that never close", "curl", ` "-u" "a:`],
    ["quoted options with spliced quotes", "curl", " '\\''-u'\\''"],
    ["gaps after a quoted option", "curl '-u'", " \\\n"],
    ["escaped quotes in a password", "curl -ubob:", 'a\\"'],
    ["escaped quotes of two depths", "curl -ubob:", 'a\\"b\\\\\\"'],
    ["options with an escaped quote", "curl", ' -ua:b\\"c'],
    ["argument keys", "curl ", '"args":['],
    ["argument keys with a quote", "curl ", "args:['"],
    ["lists before their command", "", '{"args":["-u","a:b"],"command":"curl"},'],
    ["pairs between a list and no command", '{"args":[]', ',"a":"b"'],
    ["closed lists and spaces", "curl ", "args:[]  ,  "],
    ["one long list", 'curl {"args":[', '"-u",'],
    ["pairs whose values may not close", "curl ", 'args:[],a:\\"'],
    ["quoted options before a string's end", 'curl "', "x '-u' \" "],
    ["gaps of breaks after quoted options", "curl", " '-u'\\n\\t"],
    ["quoted options of another command", "curl x; t", " '-u' a:b"],
  ];
  it.each(units.flatMap(([name, prefix, unit]) => [[name, prefix, unit], [`${name}, after a line break`, `\n${prefix}`, unit]]))("is linear over %s", (_name, prefix, unit) => {
    const input = prefix + unit.repeat(Math.ceil(100_000 / unit.length));
    for (const redact of [redactText, redactLargeText]) {
      const started = Date.now();
      redact(input);
      expect(Date.now() - started).toBeLessThan(3_000);
    }
  });
});
