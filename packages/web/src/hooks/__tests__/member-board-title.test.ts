import { describe, expect, it } from "vitest"
import { memberBoardTitle } from "../use-member-boards"

/* A member's board is named as the operator's boards name it, through the same helper. */
describe("memberBoardTitle", () => {
  it("uses the board's display name when the gateway gave one", () => {
    expect(memberBoardTitle({ department: "side-project", displayName: "Side Quests" })).toBe("Side Quests")
  })

  it.each([undefined, null, "", "  "])("falls back to the slug in words for a display name of %j", (displayName) => {
    expect(memberBoardTitle({ department: "side-project", displayName })).toBe("Side Project")
  })
})
