import { describe, expect, it } from "vitest";
import { buildPlatformContextRefresh } from "../../engines/platform-context.js";
import { withBoardReminder, DEFAULT_BOARD_REMINDER } from "../../sessions/turn/board-reminder.js";
import type { PlatformContextSnapshot } from "../../sessions/context.js";
import { withoutPlatformContextRefresh, PLATFORM_CONTEXT_REFRESH_HEADING } from "../platform-context-refresh.js";

const snapshot: PlatformContextSnapshot = {
  schemaVersion: 1,
  gatewayBootId: "boot-1",
  hundredfoldSessionId: "11111111-2222-3333-4444-555555555555",
  source: "web",
  channel: "web:chat-1",
  thread: "",
  user: "web-user",
  workingDirectory: "/home/example/.hundredfold",
  gatewayBaseUrl: "http://127.0.0.1:8123",
  selectedEngine: "claude",
  resolvedModel: "sonnet",
  resolvedEffort: "high",
  configuredDefaultEngine: "claude",
  configuredModels: { claude: "claude-sonnet", codex: "gpt-x" },
  logLevel: "info",
};

const refresh = buildPlatformContextRefresh(snapshot);

describe("withoutPlatformContextRefresh", () => {
  it("takes the block the gateway builds off the front of a prompt, leaving what was typed", () => {
    expect(withoutPlatformContextRefresh(`${refresh}\n\nfix the build\n\nthen run the tests`)).toBe("fix the build\n\nthen run the tests");
  });

  it("works whatever configuration lines the snapshot has", () => {
    const bare = buildPlatformContextRefresh({ ...snapshot, configuredModels: {}, configuredDefaultEngine: "", logLevel: "", resolvedModel: "", resolvedEffort: "", selectedEngine: "", hundredfoldSessionId: "", thread: "t-1" });
    expect(withoutPlatformContextRefresh(`${bare}\n\nhello`)).toBe("hello");
  });

  it("takes it off a prompt that carries nothing else, and leaves a bulleted message alone", () => {
    expect(withoutPlatformContextRefresh(refresh)).toBe("");
    expect(withoutPlatformContextRefresh(`${refresh}\n\n- one\n- two`)).toBe("- one\n- two");
  });

  it("leaves text that is not the gateway's block as it was", () => {
    for (const text of [
      "plain words",
      `look at the heading ${PLATFORM_CONTEXT_REFRESH_HEADING} please`,
      `${PLATFORM_CONTEXT_REFRESH_HEADING}\nwhat does this mean?`,
      `see:\n${refresh}\n\nabove`,
    ]) expect(withoutPlatformContextRefresh(text)).toBe(text);
  });

  it("keeps the message's own indentation, and takes the block off whatever a value in it holds", () => {
    expect(withoutPlatformContextRefresh(`${refresh}\n\n    indented()\n  more`)).toBe("    indented()\n  more");
    const odd = buildPlatformContextRefresh({ ...snapshot, user: "web\nuser" });
    expect(withoutPlatformContextRefresh(`${odd}\n\nhello`)).toBe("hello");
    // A section the builder may add after the configuration, with no blank line before it, goes with the block.
    expect(withoutPlatformContextRefresh(`${refresh}\n## Extra\n- more: 1\n\nhello`)).toBe("hello");
  });

  it("leaves the board reminder to its own remover", () => {
    const prompt = withoutPlatformContextRefresh(`${refresh}\n\n${withBoardReminder("go", DEFAULT_BOARD_REMINDER)}`);
    expect(prompt).toBe(withBoardReminder("go", DEFAULT_BOARD_REMINDER));
  });
});
