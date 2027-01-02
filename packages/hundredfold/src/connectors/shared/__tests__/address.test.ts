import { describe, expect, it } from "vitest";
import { labelLine, leadingAddress } from "../address.js";

const read = (text: string | undefined) => {
  const address = leadingAddress(text);
  return address && { name: address.name, rest: text!.slice(address.length) };
};

describe("leadingAddress", () => {
  it.each([
    ["@dev fix the build", "dev", "fix the build"],
    ["  @dev   fix the build", "dev", "fix the build"],
    ["@dev, fix the build", "dev", "fix the build"],
    ["@dev: fix the build", "dev", "fix the build"],
    ["@dev. Then this.", "dev", "Then this."],
    ["@dev\nfix the build", "dev", "fix the build"],
    ["@dev /new", "dev", "/new"],
    ["@dev", "dev", ""],
  ])("reads %j", (text, name, rest) => {
    expect(read(text)).toEqual({ name, rest });
  });

  it.each([
    "ask @dev to fix it",
    "> @dev said so",
    "\"@dev\"",
    "write to someone@example.com",
    "@ 5pm",
    "@",
    "@...",
    "",
    undefined,
  ])("finds no address in %j", (text) => {
    expect(read(text)).toBeUndefined();
  });
});

describe("labelLine", () => {
  it.each([
    ["Dev\nLead", "Dev Lead"],
    ["  Dev \r\n\t Lead  ", "Dev Lead"],
    ["Dev\u2028Lead\u0085Two\u0007", "Dev Lead Two"],
    [" \n ", ""],
    [7, "7"],
  ])("keeps %j to one line", (name, line) => {
    expect(labelLine(name)).toBe(line);
  });

  it("cuts a very long name, without splitting a character in two", () => {
    expect(labelLine("x".repeat(500))).toBe("x".repeat(64));
    expect(labelLine("\u{1F600}".repeat(100))).toBe("\u{1F600}".repeat(64));
  });
});
