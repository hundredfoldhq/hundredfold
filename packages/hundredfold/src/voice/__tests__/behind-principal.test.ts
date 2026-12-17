import { describe, expect, it } from "vitest";
import { behindOfPrincipal } from "../hub-types.js";

/** Who is behind what a call says, recorded with the chat it goes into (call C85). */
describe("behindOfPrincipal", () => {
  it("is a board member's account for a member's call, and whoever its upgrade named for the operator's", () => {
    expect(behindOfPrincipal({ kind: "member", userId: "usr_1", userSessionId: "s" })).toEqual(["user:usr_1"]);
    expect(behindOfPrincipal({ kind: "operator", behind: () => ["@operator"] })).toEqual(["@operator"]);
  });

  it("is unknown when an operator's socket does not say, which stands for somebody else once a choice is confirmed", () => {
    expect(behindOfPrincipal({ kind: "operator" })).toEqual(["unknown"]);
  });
});
