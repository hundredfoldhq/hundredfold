import { describe, expect, it } from "vitest";
import { neutralisePeople, personLabel } from "../person-labels.js";

const ALICE = "user:usr_0123456789ab";

describe("personLabel", () => {
  it("reads a member with their name and the tag a blocker comment uses to reach them", () => {
    expect(personLabel(ALICE, { [ALICE]: { displayName: "Alice" } })).toBe("Alice (board member, tag @usr_0123456789ab)");
  });

  it("tells an agent to tag an instance owner as @operator, never by their user id", () => {
    expect(personLabel(ALICE, { [ALICE]: { displayName: "Alice", owner: true } })).toBe("Alice (instance owner, tag @operator)");
  });

  it("reads the operator as operator, with no tag to copy", () => {
    expect(personLabel("@operator", {})).toBe("operator");
  });

  it("reads a user the gateway no longer knows as a former member, with no tag", () => {
    expect(personLabel(ALICE, {})).toBe("Former member");
    expect(personLabel(ALICE, { [ALICE]: { displayName: "Former member" } })).toBe("Former member");
  });

  it("reads nothing for no person", () => {
    expect([personLabel(null, {}), personLabel(undefined, {}), personLabel("someone", {})]).toEqual([null, null, null]);
  });
});

describe("neutralisePeople", () => {
  it("gives a member in a reply with no name map their tag, and the operator its plain name", () => {
    expect(neutralisePeople({ tree: { humanAssignee: ALICE, children: [{ humanAssignee: "@operator" }, { humanAssignee: null }] } })).toEqual({
      tree: { humanAssignee: "a board member (tag @usr_0123456789ab)", children: [{ humanAssignee: "operator" }, { humanAssignee: null }] },
    });
  });

  it("leaves a user id anywhere but the person field alone", () => {
    expect(neutralisePeople({ createdBy: ALICE, members: { [ALICE]: { kind: "member" } } })).toEqual({ createdBy: ALICE, members: { [ALICE]: { kind: "member" } } });
  });
});
