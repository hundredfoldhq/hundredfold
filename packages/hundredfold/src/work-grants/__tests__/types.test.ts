import { expect, it } from "vitest";
import { grantUnitNames } from "../types.js";

it("names a session's scope by the first eight letters and digits of its id: a dash would add a part to the name", () => {
  const { sessionScope } = grantUnitNames("test");
  expect(sessionScope("0a0a0a0a", "ab-cd_12:34-rest", "r1")).toBe("test-session-0a0a0a0a-abcd1234-r1.scope");
});
