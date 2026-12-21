import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteSession, createSession } from "../../sessions/registry.js";

const startTitleGeneration = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../sessions/title-generation.js", () => ({ startTitleGeneration }));
vi.mock("../web-session-dispatch.js", () => ({
  dispatchWebSessionRun: vi.fn(),
  resolveAttachmentPaths: () => [],
}));

const { spawnSession } = await import("../spawn-session.js");
type Context = import("../api.js").ApiContext;

/**
 * Only a chat the operator starts by hand, with no title of its own and no parent, is named by the model: agent-started
 * sessions are not read in a list as the operator's own chats are, and a title somebody gave is not replaced.
 */

const emit = vi.fn();
const context = {
  getConfig: () => ({
    gateway: {}, engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } }, sessions: {},
    mcp: { browser: { enabled: false }, gateway: { enabled: false } }, portal: { portalName: "COO" },
  }),
  emit,
  sessionManager: { getEngine: () => ({ name: "claude" }), getQueue: () => ({}) },
} as unknown as Context;

const made: string[] = [];
afterEach(() => { for (const id of made.splice(0)) deleteSession(id); startTitleGeneration.mockClear(); });

async function spawn(extra: Record<string, unknown>) {
  const outcome = await spawnSession(context, { prompt: "a long rambling first message", engine: "claude", ...extra } as never);
  if (outcome.ok) made.push(outcome.session.id);
  return outcome;
}

describe("naming a chat from its first message", () => {
  it("starts for the operator's own new chat, with the message as they wrote it", async () => {
    const outcome = await spawn({ operatorCaller: true });
    expect(outcome.ok).toBe(true);
    expect(startTitleGeneration).toHaveBeenCalledTimes(1);
    expect(startTitleGeneration).toHaveBeenCalledWith(expect.objectContaining({ firstMessage: "a long rambling first message" }));
  });

  it("does not start for a spawn by an agent, a child, a titled chat or a plugin", async () => {
    const parent = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, prompt: "p" });
    made.push(parent.id);
    await spawn({ operatorCaller: false });
    await spawn({ operatorCaller: true, parentSessionId: parent.id });
    await spawn({ operatorCaller: true, title: "Chosen" });
    await spawn({ operatorCaller: true, provenance: { source: "plugin", sourceRef: "plugin:x" } });
    expect(startTitleGeneration).not.toHaveBeenCalled();
  });
});
