import { describe, expect, it } from "vitest";
import { redactLargeText, redactText, redactToolInput } from "../redact.js";
import { toolEndParts, toolStartParts } from "../tool-detail.js";

/** Everything a call's start and end show or store: the card's detail and the whole kept beside it. */
function everywhere(input: Record<string, unknown>): string {
  return JSON.stringify([toolStartParts(input), toolEndParts({ input, output: input })]);
}

function expectHidden(shown: string): void {
  expect(shown).not.toContain("zz1");
  expect(shown).toContain("[REDACTED]");
}

describe("a secret option's value in a structured list", () => {
  it.each([
    ["one list", { cmd: ["mysql", "--password", "zz1"] }],
    ["arguments beside their command", { command: "mysql", args: ["--password", "zz1"] }],
    ["another option name, in capitals", { argv: ["tool", "--API-KEY", "zz1"] }],
    ["after an option with no value", { cmd: ["tool", "--password", "--token", "zz1"] }],
    ["curl's bearer token", { cmd: ["curl", "--oauth2-bearer", "zz1abcdef"] }],
    ["curl's bearer token beside its command", { command: "curl", args: ["--oauth2-bearer", "zz1abcdef"] }],
    ["the bearer option's own item", { cmd: ["curl", "--oauth2-bearer=12|zz1abcdef"] }],
  ])("is hidden in %s", (_name, input) => {
    expectHidden(everywhere(input));
  });

  it.each([
    ["a flag cluster of curl's", { cmd: ["curl", "--token", "-sSLku", "bob:zz1"] }],
    ["the same beside its command", { command: "curl", args: ["--password", "-sSLku", "bob:zz1"] }],
    ["curl's own name", { cmd: ["env", "--secret", "curl", "-u", "bob:zz1"] }],
  ])("leaves curl's password hidden where the item after it is %s", (_name, input) => {
    expectHidden(everywhere(input));
  });

  it.each([
    ["curl's command", { cmd: ["--password", "curl -u", "bob:zz1"] }],
    ["curl's name", { command: "x", args: ["--password", "curl"], note: "-su bob:zz1" }],
  ])("keeps what a result's text rules hide by %s", (_name, output) => {
    expect(JSON.stringify(toolEndParts({ output }))).not.toContain("zz1");
  });

  it.each([
    ["a list", { cmd: ["curl", "-U", "bob:zz1"] }],
    ["a list after its command line", { command: "curl -s", args: ["-u", "bob:zz1"] }],
    ["a list before its command line", { args: ["--proxy-user", "bob:zz1"], command: "curl -s" }],
    ["a secret option's list", { cmd: ["mysql", "--password", "zz1"] }],
  ])("is hidden in a result that holds %s", (_name, output) => {
    expectHidden(JSON.stringify(toolEndParts({ output })));
  });

  it("is hidden to the end of the option's own item", () => {
    expect(redactToolInput({ cmd: ["mysql", "--password=two zz1"] })).toEqual({ cmd: ["mysql", "--password=[REDACTED]"] });
  });

  it("is hidden where it is a number", () => {
    expect(redactToolInput({ cmd: ["mysql", "--password", 12345] })).toEqual({ cmd: ["mysql", "--password", "[REDACTED]"] });
  });

  it("keeps the option, and an option that follows one with no value", () => {
    expect(redactToolInput({ cmd: ["mysql", "--password", "--host", "db"] })).toEqual({ cmd: ["mysql", "--password", "--host", "db"] });
    expect(redactToolInput({ cmd: ["mysql", "--password", "zz1", "db"] })).toEqual({ cmd: ["mysql", "--password", "[REDACTED]", "db"] });
  });
});

describe("curl's -U, --proxy-user and --oauth2-bearer", () => {
  it.each([
    "curl -U bob:zz1 https://example.test",
    "curl -Ubob:zz1 https://example.test",
    "curl -sSU bob:zz1 https://example.test",
    'curl -x http://proxy.test:8080 -U "bob:two zz1" https://example.test',
    "curl -U 'bob:zz1' https://example.test",
    "curl '-U' bob:zz1",
    "curl -U :zz1 https://example.test",
    "curl --proxy-user bob:zz1 https://example.test",
    "curl --proxy-user=bob:zz1 https://example.test",
    "curl --proxy-user 'bob:two zz1' https://example.test",
    'curl "--proxy-user" bob:zz1',
    "curl --proxy-user :zz1",
    "curl --proxy-user a:one1111 --proxy-user b:zz1",
    "curl -u a:one1111 -U b:zz1",
    "curl --oauth2-bearer zz1abcdef https://example.test",
    "curl --oauth2-bearer=zz1abcdef https://example.test",
    'curl --oauth2-bearer "zz1abcdef" https://example.test',
    'curl "--oauth2-bearer" zz1abcdef',
    "curl '--oauth2-bearer' zz1abcdef",
    'curl "--oauth2-bearer" "zz1abcdef"',
    'curl "--oauth2-bearer=12|zz1abcdef"',
    'curl --oauth2-bearer "12|zz1abcdef"',
    "curl --oauth2-bearer '12&zz1;zz1' | jq .",
    "curl --oauth2-bearer $'12|zz1abcdef'",
    "curl --oauth2-bearer 12\\|zz1abcdef",
    'curl --oauth2-bearer "Bearer zz1abcdef" https://example.test',
    'curl --oauth2-bearer "12|zz1abcdef',
    "curl --oauth2-bearer -Abzz1",
    'curl --oauth2-bearer "-Abzz1" -s',
    "curl --oauth2-bearer=-Abzz1",
    'curl --oauth2-bearer "(zz1" -s',
    'curl --oauth2-bearer "{zz1}" -s',
    'curl --oauth2-bearer "|zz1" -s',
    'curl --oauth2-bearer " zz1" -s',
    'curl --oauth2-bearer abc"zz1" -s',
    `curl --oauth2-bearer 'abc'"zz1" -s`,
    'curl --oauth2-bearer "abc\\"zz1" -s',
    `curl --oauth2-bearer "abc'zz1" -s`,
    "curl --oauth2-bearer a\\ zz1 -s",
    "curl --oauth2-bearer abc\\\nzz1 -s",
    'curl "--oauth2-bearer=a zz1" -s',
    'curl "--oauth2-bearer=a"zz1 -s',
    `bash -c "curl --oauth2-bearer "-zz1" -s"`,
    `bash -c 'curl --oauth2-bearer '\\''12|zz1abcdef'\\'' -s'`,
  ])("are hidden in %s", (command) => {
    expectHidden(redactText(command));
    expectHidden(everywhere({ command }));
    expectHidden(JSON.stringify(JSON.parse(redactText(JSON.stringify({ command, next: "kept" })))));
  });

  it("end the bearer token where its quotes or its word do", () => {
    expect(redactText(`curl --oauth2-bearer "12|zz1" -s | jq .`)).toBe(`curl --oauth2-bearer "[REDACTED]" -s | jq .`);
    expect(redactText("curl --oauth2-bearer zz1|jq .")).toBe("curl --oauth2-bearer [REDACTED]|jq .");
    expect(redactText("curl '--oauth2-bearer' zz1 -s")).toBe("curl '--oauth2-bearer' [REDACTED] -s");
    expect(redactText("curl --oauth2-bearer $'12|zz1' -s")).toBe("curl --oauth2-bearer $'[REDACTED]' -s");
  });

  it("hide a bearer token that starts with a dash in a list that is read as text", () => {
    expectHidden(redactText(JSON.stringify(["curl", "--oauth2-bearer", "-zz1"])));
  });

  it.each([
    ["a number", { log: "uses --oauth2-bearer", id: 1 }],
    ["a string", { log: "uses --oauth2-bearer", id: "x" }],
    ["the option alone", { log: "--oauth2-bearer", id: "x" }],
    ["an end that the list has", { a: ["--oauth2-bearer"], b: 1 }],
    ["another item", ["uses --oauth2-bearer", "kept"]],
  ])("leave the key or item after a string that ends in the bearer option: %s", (_name, value) => {
    for (const text of [JSON.stringify(value), JSON.stringify(value, null, 2), JSON.stringify(value, null, 1).replace(/\n\s*/g, " ")]) {
      expect(redactText(text)).toBe(text);
    }
  });

  it("keep the JSON whole where a string starts with the bearer option", () => {
    expect(redactText(JSON.stringify(['--oauth2-bearer "zz1"', "kept"]))).toBe(JSON.stringify(['--oauth2-bearer "[REDACTED]"', "kept"]));
    expect(redactText(JSON.stringify({ args: "--oauth2-bearer=12|zz1 -s" }))).toBe(JSON.stringify({ args: "--oauth2-bearer=[REDACTED] -s" }));
  });

  it("hide the token of an option that starts in another's value", () => {
    expect(redactText(`--oauth2-bearer "a --oauth2-bearer "12|zz1" u`)).not.toContain("zz1");
  });

  it.each([
    ["on one line", (line: string) => line],
    ["in a JSON string", (line: string) => JSON.stringify({ output: line })],
  ])("are read in linear time where bearer options repeat %s", (_name, wrap) => {
    const text = wrap("--oauth2-bearer abc ".repeat(100_000));
    const started = Date.now();
    redactText(text);
    expect(Date.now() - started).toBeLessThan(4_000);
  }, 60_000);

  it("leave the words after a string that ends in the bearer option", () => {
    const text = 'echo "pass --oauth2-bearer" for auth';
    expect(redactText(text)).toBe(text);
  });

  it.each([
    ["-U in one list", { cmd: ["curl", "-U", "bob:zz1"] }],
    ["-U glued in one list", { cmd: ["curl", "-Ubob:zz1"] }],
    ["--proxy-user in one list", { cmd: ["curl", "--proxy-user", "bob:zz1"] }],
    ["--proxy-user with its value", { command: "curl", args: ["--proxy-user=bob:zz1"] }],
    ["-U beside its command", { command: "curl", args: ["-U", "bob:zz1"] }],
  ])("are hidden with %s", (_name, input) => {
    expectHidden(everywhere(input));
    expectHidden(redactText(JSON.stringify(input)));
  });

  it("are hidden with arguments as one string", () => {
    expectHidden(everywhere({ command: "curl", args: "--proxy-user bob:zz1 -s" }));
  });

  it.each(["-U", "--proxy-user", "-sSU"])("are hidden with %s after a line break that a string writes", (option) => {
    for (const gap of [" \\\n", " \\\n\t", " \\\r\n"]) {
      expectHidden(redactText(JSON.stringify({ command: `curl -s https://x.test${gap}${option} bob:zz1` })));
    }
  });

  it("hide the bearer token of a list that is read as text", () => {
    for (const list of [["curl", "--oauth2-bearer", "zz1abcdef"], ["--oauth2-bearer", "zz1abcdef"]]) {
      expectHidden(redactText(JSON.stringify(list)));
      expectHidden(redactText(JSON.stringify(list, null, 2)));
      expectHidden(redactText(JSON.stringify(JSON.stringify(list))));
    }
  });

  it("leave a string that ends in the bearer option, and the one after it", () => {
    const text = JSON.stringify({ log: "pass --oauth2-bearer ", next: "the token" });
    expect(redactText(text)).toBe(text);
  });

  it("keep the option, the name's place and the rest of the command", () => {
    expect(redactText("curl -U bob:zz1 https://example.test")).toBe("curl -U [REDACTED] https://example.test");
    expect(redactText("curl --proxy-user bob:zz1 https://example.test")).toBe("curl --proxy-user [REDACTED] https://example.test");
  });

  it("are hidden past a long text's first chunk", () => {
    const text = `${"a line of output\n".repeat(4_000)}curl --proxy-user bob:zz1 -U bob:zz1\n`;
    expect(redactLargeText(text)).not.toContain("zz1");
  });

  it.each([
    "sudo -U bob -l",
    "sudo -U bob:staff id",
    "curl https://example.test && sudo -U bob:staff id",
    "curl -U bob https://example.test",
    "curl --proxy-user bob https://example.test",
  ])("leave %s as it is", (command) => {
    expect(redactText(command)).toBe(command);
  });

  it("leaves a list's -U that is not curl's", () => {
    const input = { cmd: ["sudo", "-U", "bob:staff"] };
    expect(redactToolInput(input)).toEqual(input);
  });
});

describe("arguments beside a command line that runs curl", () => {
  it.each([
    "curl -s",
    "/usr/bin/curl -s --retry 3",
    "sudo -u svc curl -s",
    "HTTPS_PROXY=http://proxy.test curl",
    "cd /tmp && curl -s",
    "curl -H 'Accept: a;b' 2>&1",
    '"/opt/my tools/curl" -s',
    "curl -s\n",
    "curl -s;",
    "curl -m $(cat t) -s",
    "curl -d '{\n\"a\":1}'",
    "curl -d '{\"a\":\"b\",\"c\":\"d\"}'",
    'curl -H "Accept: a;b" -s',
    'curl -A "Mozilla/5.0 (X11)" -s',
    "cd /tmp\ncurl -s",
    "/usr/bin/env curl -s",
    "/usr/bin/sudo curl -s",
    "nohup timeout 5 curl -s",
    "if true; then curl -s",
  ])("are curl's after %s", (command) => {
    const input = { command, args: ["-u", "bob:zz1"] };
    expectHidden(everywhere(input));
    expectHidden(redactText(JSON.stringify(input)));
  });

  it.each([
    ["before their command", { args: ["-u", "bob:zz1"], command: "curl -s" }],
    ["with another pair between", { command: "curl -s", timeout: 5, args: ["-U", "bob:zz1"] }],
  ])("are hidden %s", (_name, input) => {
    expectHidden(everywhere(input));
    expectHidden(redactText(JSON.stringify(input)));
  });

  it("hide all of an arguments string that is hidden without the command", () => {
    const args = "api-yAuthori:zz1tr6q";
    expectHidden(JSON.stringify(toolStartParts({ args })));
    expectHidden(JSON.stringify(toolStartParts({ command: "curl -s", args })));
  });

  it.each(["man curl", "curl -s | xargs docker run", "curl -s\necho done", "sudo apt-get install -y curl", "echo 'curl' ", "docker run curlimages/curl -V"])("are not curl's after %s", (command) => {
    const input = { command, args: ["-u", "1000:1000"] };
    expect(redactToolInput(input)).toEqual(input);
  });
});
