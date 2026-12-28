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
  ])("hides it %s", (_name, input) => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
  });

  it("keeps what follows the value", () => {
    expect(redactText("curl -sSu bob:zz1 https://a.test && echo kept:kept")).toBe("curl -sSu [REDACTED] https://a.test && echo kept:kept");
  });

  it("hides it in a long text", () => {
    const filler = "a line of ordinary output\n".repeat(3_000);
    expect(redactLargeText(`${filler}curl -su bob:zz1 u\n${filler}`)).not.toContain("zz1");
  });
});

describe("a spliced value of a pair whose key is escaped", () => {
  const input = String.raw`{"cmd":"echo '{\"password\": '\\''zz1'\\''}'"}`;

  it("is hidden", () => {
    expect(redactText(input)).not.toContain("zz1");
    expect(redactText(json(input))).not.toContain("zz1");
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
    "curl -s x # -su bob:kept",
    "curl -o su -x bob:kept u",
    "curl -Xu a:kept",
    "curl --url http://a.test/kept:kept",
    "curl -su bob u",
    'curl -H "$(docker run -iu 1:kept i)" u',
    "curl x `tool -su a:kept`",
    '{"cmd":"curl -s x","note":"tool -su a:kept"}',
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
