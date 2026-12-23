import { describe, expect, it } from "vitest";
import { registry, search } from "./helpers/search-route-harness.js";

/**
 * Chats carry no label, status or department, so those words select no chat. A chat row may only give as its reason what
 * actually picked it: the assignee filter, or the text and where it sat.
 */
const { createLabel } = await import("../../work-items/labels.js");
createLabel({ name: "survey" });

const chats = async (query: string) => (await search(query, "&scope=session")).body.results as Array<{ title: string; reason: Array<{ field: string; snippet: string }> }>;

describe("GET /api/search/global — why a chat is listed", () => {
  it.each(["survey is:blocked @hundredfold-dev", "#survey is:blocked in:platform @hundredfold-dev"])(
    "names only the filter that picked it for %j",
    async (query) => {
      const found = await chats(query);
      expect(found.length).toBeGreaterThan(0);
      for (const chat of found) expect(chat.reason).toEqual([{ field: "assignee", snippet: "hundredfold-dev" }]);
    },
  );

  it("says the words were in the prompt when that is where they were", async () => {
    registry.createSession({
      engine: "codex", source: "web", sourceRef: "web:prompt-hit", employee: "second-dev",
      title: "Weekly tidy up", promptExcerpt: "Please collate the marmalade returns",
    });
    const [chat] = await chats("#survey marmalade returns");
    expect(chat.title).toBe("Weekly tidy up");
    expect(chat.reason).toEqual([{ field: "prompt", snippet: "Please collate the <mark>marmalade</mark> <mark>returns</mark>" }]);
  });
});
