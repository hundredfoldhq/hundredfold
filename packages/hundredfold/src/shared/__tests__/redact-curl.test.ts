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
