import { describe, expect, it } from "vitest";
import { resolveCalendarOwner, type CalendarCaller } from "../caller.js";

const person = (slot: string, operator: boolean): CalendarCaller => ({ kind: "person", slot, operator, actor: slot });
/** What a request naming `requested` is about, or the status it is refused with. */
const asked = (caller: CalendarCaller, requested?: string) => {
  const resolved = resolveCalendarOwner(caller, requested);
  return resolved.ok ? resolved.owner : resolved.status;
};

describe("whose calendar a person's request is about", () => {
  it("is @operator's for a signed-in instance owner who names none, and theirs when they name it", () => {
    const owner = person("user:op", true);
    expect([asked(owner), asked(owner, "user:op"), asked(owner, "@operator"), asked(owner, "user:other")])
      .toEqual(["@operator", "user:op", "@operator", 403]);
  });

  it("is a member's own, and never @operator's", () => {
    const member = person("user:m", false);
    expect([asked(member), asked(member, "user:m"), asked(member, "@operator"), asked(member, "user:other")])
      .toEqual(["user:m", "user:m", 403, 403]);
  });

  it("is @operator's for the operator with no account", () => {
    const operator = person("@operator", true);
    expect([asked(operator), asked(operator, "@operator"), asked(operator, "user:other")]).toEqual(["@operator", "@operator", 403]);
  });
});
