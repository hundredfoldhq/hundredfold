import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteSession, createSession } from "../../sessions/registry.js";
import { clearPrivacy, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { clearNotes, makeNote, markNote } from "../../calendar/__tests__/note-marks-fixture.js";

const startTitleGeneration = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("../../sessions/title-generation.js", () => ({ startTitleGeneration }));
vi.mock("../web-session-dispatch.js", () => ({
  dispatchWebSessionRun: vi.fn(),
  resolveAttachmentPaths: () => [],
}));

const standing = vi.hoisted(() => ({ kind: "ordinary" as "ordinary" | "personal" }));
vi.mock("../../calendar/privacy/personal-employees.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../calendar/privacy/personal-employees.js")>()),
  employeeStanding: () => ({ kind: standing.kind, department: "private-dept", person: "person-1" }),
}));

const { spawnSession } = await import("../spawn-session.js");
const { initDb } = await import("../../shared/db.js");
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
afterEach(() => { for (const id of made.splice(0)) deleteSession(id); startTitleGeneration.mockClear(); standing.kind = "ordinary"; clearPrivacy(initDb()); clearNotes(initDb()); });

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

  it("does not start for a spawn by an agent, a child, a titled chat or an app", async () => {
    const parent = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, prompt: "p" });
    made.push(parent.id);
    await spawn({ operatorCaller: false });
    await spawn({ operatorCaller: true, agentStarted: true });
    await spawn({ operatorCaller: true, parentSessionId: parent.id });
    await spawn({ operatorCaller: true, title: "Chosen" });
    const provenance = { source: "app", sourceRef: "pot", sessionKey: "app:pot" };
    await spawn({ provenance });
    await spawn({ quick: true, provenance });
    await spawn({ operatorCaller: true, provenance });
    expect(startTitleGeneration).not.toHaveBeenCalled();
  });

  it("never starts for a chat that carries a private mark when it is made, whoever starts it", async () => {
    makePrivate(initDb(), "private-dept");
    const marked = await spawn({ operatorCaller: true, onCreated: (id: string) => markSession(initDb(), id, "private-dept") });
    expect(marked.ok).toBe(true);
    expect(startTitleGeneration).not.toHaveBeenCalled();
  });

  it("never starts for a chat that is marked by a note as it is made", async () => {
    const note = makeNote(initDb());
    const marked = await spawn({ operatorCaller: true, onCreated: (id: string) => markNote(initDb(), id, note) });
    expect(marked.ok).toBe(true);
    expect(startTitleGeneration).not.toHaveBeenCalled();
  });

  it("does not start for a first message that is a raw engine command", async () => {
    await spawn({ operatorCaller: true, prompt: "/compact" });
    expect(startTitleGeneration).not.toHaveBeenCalled();
  });

  it("never starts for a chat whose words stay private: a held chat, or a person's own employee", async () => {
    const held = await spawn({ operatorCaller: true, held: { person: "member-1", toolset: "calendar-run", tools: [] } });
    expect(held.ok).toBe(true);
    expect(startTitleGeneration).not.toHaveBeenCalled();
    standing.kind = "personal";
    await spawn({ operatorCaller: true });
    expect(startTitleGeneration).not.toHaveBeenCalled();
    standing.kind = "ordinary";
    await spawn({ operatorCaller: true });
    expect(startTitleGeneration).toHaveBeenCalledTimes(1);
  });
});
