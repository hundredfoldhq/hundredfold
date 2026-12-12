import { describe, expect, it } from "vitest";
import { readIdPrefixQuery } from "../sessions-list-api.js";

describe("GET /api/sessions?idPrefix=", () => {
  const read = (query: string) => readIdPrefixQuery(new URLSearchParams(query));

  it("is not the id-prefix form without the parameter", () => {
    expect(read("q=1f6a1e8b")).toBeUndefined();
  });

  it("answers two by default, as a tag is resolved, and at most eight", () => {
    expect(read("idPrefix=1f6a1e8b")).toEqual({ prefix: "1f6a1e8b", limit: 2 });
    expect(read("idPrefix=1f6a&limit=8")).toEqual({ prefix: "1f6a", limit: 8 });
    expect(read("idPrefix=1f6a&limit=500")).toEqual({ prefix: "1f6a", limit: 8 });
    expect(read("idPrefix=1f6a&limit=0")).toEqual({ prefix: "1f6a", limit: 2 });
    expect(read("idPrefix=1f6a&limit=x")).toEqual({ prefix: "1f6a", limit: 2 });
  });
});
