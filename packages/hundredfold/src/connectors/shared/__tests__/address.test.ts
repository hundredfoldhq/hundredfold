import { describe, expect, it } from "vitest";
import { leadingAddress } from "../address.js";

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
