import { describe, expect, it } from "vitest";
import { redactJson } from "../redact.js";
import { toolEndParts, toolStartParts } from "../tool-detail.js";

/** Everything a call's start and end show or store: the card's detail and the whole kept beside it. */
function everywhere(input: Record<string, unknown>): string {
  return JSON.stringify([toolStartParts(input), toolEndParts({ input, output: input })]);
}

describe("curl's -u in a structured tool call", () => {
  it.each([
    ["arguments before their command", { args: ["-u", "bob:zz1"], command: "curl" }],
    ["arguments after their command", { command: "curl", args: ["-s", "-u", "bob:zz1"] }],
    ["one list", { cmd: ["curl", "-u", "bob:zz1"] }],
    ["one list, curl by its path", { argv: ["/usr/bin/curl", "-sSu", "bob:zz1"] }],
    ["one list, curl behind another program", { command: ["sudo", "curl.exe", "--user", "bob:zz1"] }],
    ["a glued value", { cmd: ["curl", "-ubob:zz1"] }],
    ["--user with its value", { args: ["--user=bob:zz1"], program: "curl" }],
    ["arguments beside a command that is a list", { command: ["curl"], args: ["-u", "bob:zz1"] }],
    ["arguments beside a list that runs curl through another program", { command: ["sudo", "curl"], args: ["-u", "bob:zz1"] }],
    ["capitalised keys", { Command: "curl", Args: ["-u", "bob:zz1"] }],
    ["one string under a capitalised key", { command: "curl", ARGS: "-sSu bob:zz1" }],
    ["capitalised keys written in a string", { body: '{"Args":["-u","bob:zz1"],"Command":"curl"}' }],
    ["curl named as a file", { file: "/usr/local/bin/curl", argv: ["-u", "bob:zz1"] }],
    ["arguments as one string", { command: "curl", args: "-sSu bob:zz1 https://example.test" }],
    ["nested in another field", { calls: [{ run: { command: "curl", args: ["-u", "bob:zz1"] } }] }],
    ["a password that holds a quote", { command: "curl", args: ["-u", `bob:a'b"zz1`] }],
  ])("is hidden in %s", (_name, input) => {
    expect(everywhere(input)).not.toContain("zz1");
    expect(everywhere(input)).toContain("[REDACTED]");
  });

  it("is hidden in a call too big for its card, and in the whole kept beside it", () => {
    const input = { command: "curl", args: [...Array<string>(30).fill("-s"), "-u", "bob:zz1"], body: "x".repeat(5_000) };
    const parts = toolStartParts(input);
    expect(parts.toolFull?.input?.args).toContain("[REDACTED]");
    expect(everywhere(input)).not.toContain("zz1");
  });

  it("keeps the option and the rest of the command", () => {
    expect(redactJson({ cmd: ["curl", "-su", "bob:zz1", "https://example.test"] })).toEqual({
      cmd: ["curl", "-su", "[REDACTED]", "https://example.test"],
    });
    expect(redactJson({ command: "curl", args: ["--user=bob:zz1", "-ubob:zz1"] })).toEqual({
      command: "curl",
      args: ["--user=[REDACTED]", "-u[REDACTED]"],
    });
  });

  it.each([
    ["a user and group for docker", { cmd: ["docker", "run", "-u", "1000:1000", "alpine"] }],
    ["the same beside its command", { command: "docker", args: ["run", "-u", "1000:1000", "alpine"] }],
    ["the same as one string", { command: "docker", args: "run -u 1000:1000 alpine" }],
    ["a -u before the curl item", { cmd: ["docker", "run", "-u", "1000:1000", "curlimages/curl", "-V"] }],
    ["a name with no password", { command: "curl", args: ["-u", "bob", "https://example.test"] }],
    ["arguments with no command", { args: ["-u", "1000:1000"] }],
    ["a command that only mentions curl", { command: "man curl", args: ["-u", "1000:1000"] }],
  ])("leaves %s as it is", (_name, input) => {
    expect(redactJson(input)).toEqual(input);
  });
});
