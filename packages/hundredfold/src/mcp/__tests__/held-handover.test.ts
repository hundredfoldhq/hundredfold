import { describe, expect, it } from "vitest";
import { TOOLS_SERVED_PATH } from "../held-handover.js";

describe("where a held session's server says the engine has its tools", () => {
  it("is the route the gateway serves, spelt out in its own source", () => {
    expect(TOOLS_SERVED_PATH).toBe("/api/internal/held/tools-served");
  });
});
