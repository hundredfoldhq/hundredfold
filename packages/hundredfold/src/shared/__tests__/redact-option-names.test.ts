import { describe, expect, it } from "vitest";
import { redactLargeText, redactText, redactToolInput } from "../redact.js";
import { redactedInputStart } from "../tool-detail.js";

const NAMES = ["--access-token", "--auth-token", "--client-secret", "--db-password"];

describe.each(NAMES)("the value of %s", (name) => {
  it.each([
    `tool ${name} zz1`,
    `tool ${name}=zz1 --host db`,
    `tool ${name} "two zz1" --host db`,
    `tool ${name} 'two zz1'`,
    `tool "${name}" zz1`,
    `tool ${name} \\\n  zz1`,
    `tool ${name.toUpperCase()} zz1`,
    // Unquoted, a shell's operators are part of what was typed as the value, as for `--token`.
    `tool ${name} 12&zz1`,
    `tool ${name} ab|zz1`,
    `tool ${name} (zz1)`,
    JSON.stringify({ command: `tool ${name} zz1` }),
    JSON.stringify({ command: `tool ${name} "two zz1"` }),
    JSON.stringify(["tool", name, "zz1"]),
    `run(["tool", '${name}', 'zz1'])`,
  ])("is hidden in %j", (text) => {
    const shown = redactText(text);
    expect(shown).not.toContain("zz1");
    expect(shown).toContain("[REDACTED]");
  });

  it("is hidden in a structured list, as an item of its own, glued to the option, or a number", () => {
    expect(redactToolInput({ cmd: ["tool", name, "zz1"] })).toEqual({ cmd: ["tool", name, "[REDACTED]"] });
    expect(redactToolInput({ cmd: ["tool", `${name}=two zz1`] })).toEqual({ cmd: ["tool", `${name}=[REDACTED]`] });
    expect(redactToolInput({ cmd: ["tool", name, 12345] })).toEqual({ cmd: ["tool", name, "[REDACTED]"] });
  });

  it("is hidden where a long text is read in parts", () => {
    // Every offset of the option around the size of one part, so that some put the end of a part between it and its value.
    for (let pad = 32_768 - name.length - 8; pad <= 32_768 + 8; pad += 1) {
      const text = `${"x ".repeat(pad >> 1)}${"y".repeat(pad % 2)} ${name} zz1 ${"w ".repeat(40)}`;
      expect(redactLargeText(text), `padded by ${pad}`).not.toContain("zz1");
    }
  });

  it("keeps a header's token hidden where the header follows the option", () => {
    const shown = redactText(`tool ${name} Authorization: Bearer zz1abcdefgh`);
    expect(shown).not.toContain("zz1");
  });

  it("leaves a valid JSON string valid", () => {
    const shown = redactText(JSON.stringify({ command: `tool ${name} "a zz1" && ls`, then: "ls" }));
    expect(JSON.parse(shown)).toMatchObject({ then: "ls" });
  });

  it("leaves an option that follows it in a list, where it has no value", () => {
    expect(redactToolInput({ cmd: ["tool", name, "--host", "db"] })).toEqual({ cmd: ["tool", name, "--host", "db"] });
  });
});

describe("options that only look like a secret's", () => {
  it.each([
    "tool --token-count 5",
    "tool --access-token-ttl 60",
    "tool --auth-token-type jwt",
    "tool --client-secret-file /run/app/key",
    "tool --db-password-file /run/app/key",
    "tool --db-port 5432",
  ])("leaves %j", (text) => {
    expect(redactText(text)).toBe(text);
  });
});

describe("a short input's excerpt", () => {
  it("hides what only the list it stands in tells", () => {
    expect(redactedInputStart({ args: ["--access-token", 1234567] }, 200)).not.toContain("1234567");
    expect(redactedInputStart({ args: ["--db-password=two zz1"] }, 200)).not.toContain("zz1");
  });
});
