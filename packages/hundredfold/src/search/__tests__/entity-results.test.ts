import { describe, expect, it } from "vitest";
import { pageCandidates, searchEntities, textWords } from "../entity-results.js";

describe("pageCandidates", () => {
  const find = (query: string) => searchEntities("page", pageCandidates(false, false), textWords(query), 10).results;

  it("offers Statistics, at /statistics, right after Limits", () => {
    const ids = pageCandidates(false, false).map((page) => page.id);
    expect(ids.indexOf("page-statistics")).toBe(ids.indexOf("page-limits") + 1);
    const [hit] = find("statistics");
    expect(hit).toMatchObject({ title: "Statistics", url: "/statistics" });
  });

  it.each(["token", "usage", "spend", "cost"])("finds Statistics by %s", (word) => {
    expect(find(word).map((hit) => hit.url)).toContain("/statistics");
  });

  it("leaves Calendar and Notes out unless they are on, and Statistics is always in", () => {
    expect(pageCandidates(false, false).map((page) => page.id)).not.toContain("page-notes");
    expect(pageCandidates(true, true).map((page) => page.id)).toEqual(expect.arrayContaining(["page-notes", "page-calendar", "page-statistics"]));
  });

  it("offers Work only while work grants are on", () => {
    const work = (on: boolean) => searchEntities("page", pageCandidates(false, false, { work: on }), textWords("grants"), 10).results;
    expect(work(false)).toEqual([]);
    expect(work(true)).toMatchObject([{ title: "Work", url: "/work" }]);
  });

  it("offers Memory, at /memory, only while memory is on", () => {
    expect(pageCandidates(true, true, { work: true }).map((page) => page.id)).not.toContain("page-memory");
    expect(pageCandidates(false, false, { memory: true }).find((page) => page.id === "page-memory")).toMatchObject({ title: "Memory", url: "/memory" });
    expect(pageCandidates(false, false, { memory: true }).map((page) => page.id)).not.toContain("page-work");
  });
});
