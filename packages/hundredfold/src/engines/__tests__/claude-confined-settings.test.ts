import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSessionSettings } from "../../shared/claude-settings.js";
import { makeSession } from "../../sessions/__tests__/helpers/session-fixture.js";

/**
 * A confined turn has a purpose-built toolset and nothing else, so its per-turn settings deny Claude Code's own
 * tools as well as the command line removing them. The turns that are confined are the board walk's and a
 * scheduler run's.
 */

const hoisted = vi.hoisted(() => ({ session: undefined as unknown }));
vi.mock("../../sessions/registry.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSession: () => hoisted.session,
}));

const { writeClaudeSessionSettings } = await import("../claude-profile-launch.js");
const { RUN_SESSION_KEY_PREFIX } = await import("../../calendar/runs/confine.js");
const { BOARD_WALK_SESSION_KEY_PREFIX } = await import("../../board-walk/started-sessions.js");

const BASE = { sessionId: "s-confined", relayScript: "/h/relay.mjs" };

describe("buildSessionSettings", () => {
  it("denies Claude Code's own tools to a confined turn, whatever the session's other settings", () => {
    const settings = buildSessionSettings({ ...BASE, confined: true, carry: { skipDangerousModePermissionPrompt: true }, showThinkingSummaries: true });
    // The tools that read, change or reach out are all among them.
    for (const tool of ["Read", "Edit", "Write", "Bash", "Glob", "Grep", "WebFetch", "WebSearch"]) expect(settings.permissions?.deny).toContain(tool);
    // The hooks the engine's turn handling relies on are still registered.
    expect(settings.hooks.Stop).toBeDefined();
    expect(settings.skipDangerousModePermissionPrompt).toBe(true);
  });

  it("leaves an ordinary session's permissions alone", () => {
    expect(buildSessionSettings(BASE)).not.toHaveProperty("permissions");
    expect(buildSessionSettings({ ...BASE, confined: false })).not.toHaveProperty("permissions");
  });
});

describe("the settings file a local session is given", () => {
  const written: string[] = [];
  afterEach(() => {
    hoisted.session = undefined;
    for (const file of written.splice(0)) fs.rmSync(file, { force: true });
  });

  function denied(id: string, session: unknown): string[] | undefined {
    hoisted.session = session;
    const file = writeClaudeSessionSettings(id, undefined);
    written.push(file);
    return JSON.parse(fs.readFileSync(file, "utf8")).permissions?.deny;
  }

  it("denies the tools in a scheduler run's session, which is keyed by its run", () => {
    const session = makeSession({ id: "cc-run", sessionKey: `${RUN_SESSION_KEY_PREFIX}run_1` });
    expect(denied("cc-run", session)).toContain("Read");
  });

  it("denies them in a board walk's turn", () => {
    const session = makeSession({ id: "cc-walk", sessionKey: `${BOARD_WALK_SESSION_KEY_PREFIX}tick-1` });
    expect(denied("cc-walk", session)).toContain("Read");
  });

  it("denies them when the registry knows the session only by its source reference", () => {
    const session = makeSession({ id: "cc-ref", sessionKey: undefined, sourceRef: `${RUN_SESSION_KEY_PREFIX}run_2` });
    expect(denied("cc-ref", session)).toContain("Read");
  });

  it("denies nothing in an ordinary chat, or for a session the registry does not hold", () => {
    expect(denied("cc-chat", makeSession({ id: "cc-chat", sessionKey: "web:chat-1" }))).toBeUndefined();
    expect(denied("cc-gone", undefined)).toBeUndefined();
  });
});
