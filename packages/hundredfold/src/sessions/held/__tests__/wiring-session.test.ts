import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import type { HundredfoldConfig, Session } from "../../../shared/types.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { createSession, deleteSession, getSession } from "../../registry.js";
import type { TurnInput, TurnPlan } from "../../turn/types.js";
import { HELD_LINE } from "../line.js";
import { heldFolderPath } from "../folder.js";
import { writeGate } from "../version-gate.js";

/**
 * Where a held session is taken out of what every session goes through: the plan of its turn, what it may be sent,
 * its folder, and the compaction that other sessions get. Each is the one place that does it, so each has a test that
 * fails without it.
 */

vi.mock("../../../shared/logger.js", () => ({ logger: { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("../../claude-auth-watch.js", () => ({ refuseClaudeLaunch: vi.fn(() => undefined) }));
vi.mock("../../../gateway/budgets.js", () => ({ isBudgetExhausted: vi.fn(() => false) }));
vi.mock("../../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../shared/models.js")>()),
  engineAvailable: vi.fn(() => true),
  effortLevelsForModel: vi.fn(() => []),
}));
vi.mock("../../../engines/engine-version.js", () => ({ readEngineVersion: () => "2.1.348" }));
vi.mock("../check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

const { preflightTurn } = await import("../../turn/preflight.js");
const { spawnCwd, transcriptCwd } = await import("../../session-cwd.js");
const { decideAutoCompaction } = await import("../../auto-compaction.js");
const { compactAvailability } = await import("../../../gateway/session-context-api.js");

const config = { engines: { default: "claude", claude: {}, opencode: { mode: "server" } } } as unknown as HundredfoldConfig;
const made: string[] = [];

function chat(held: boolean): Session {
  const person = memberIdentity(createUser(initDb(), { email: `wiring-${Math.random()}@example.test`, displayName: "m", passwordHash: null, createdBy: "test" }).id);
  const created = createSession({
    engine: "claude", source: "web", sourceRef: `wiring-${Math.random()}`,
    ...(held ? { held: { person, toolset: "held-chat" as const, tools: ["held_check"] } } : {}),
  });
  made.push(created.id);
  return getSession(created.id)!;
}

function input(session: Session, prompt: string, attachments: unknown[] = []): TurnInput {
  return {
    session: { ...session, attemptToken: "t", status: "running", engineSessions: { claude: { id: "claude-native-1" } } } as unknown as Session,
    attemptToken: "t", prompt, attachments, config,
    engines: new Map([["claude", {} as never], ["opencode", {} as never]]), gatewayBootId: "boot",
    connectorNames: [], channel: "web", user: "operator",
  } as unknown as TurnInput;
}

beforeEach(() => { initDb().exec("DELETE FROM held_engine_checks"); writeGate("claude", "2.1.348", "passed"); });
afterEach(() => { for (const id of made.splice(0)) deleteSession(id); });

describe("the plan of a held session's turn", () => {
  it("takes what its person wrote as words: the gateway's line goes first, and a command is not run as one", () => {
    const plan = preflightTurn(input(chat(true), "/compact keep everything")) as TurnPlan;
    expect(plan.ok).toBe(true);
    expect(plan.compaction).toBeFalsy();
    expect(plan.promptToRun.startsWith(HELD_LINE)).toBe(true);
    expect(plan.promptToRun).toContain("/compact keep everything");
  });

  it("is made from nothing of the company's: no board reminder and a system prompt of its own", () => {
    const plan = preflightTurn(input(chat(true), "hello")) as TurnPlan;
    expect(plan.boardReminder).toBeUndefined();
    expect(plan.prepareContext(undefined)).toMatchObject({ fingerprint: "held" });
  });

  it("is refused an attachment, whatever the message says", () => {
    const refused = preflightTurn(input(chat(true), "look at this", [{ path: "/etc/passwd", name: "passwd" }]));
    expect(refused).toMatchObject({ ok: false });
    expect(JSON.stringify(refused)).toMatch(/no attachments/);
  });

  it("is left as it was for an ordinary session: a command runs as one", () => {
    const plan = preflightTurn(input(chat(false), "/compact keep everything")) as TurnPlan;
    expect(plan.ok).toBe(true);
    expect(plan.compaction).toBe(true);
    expect(plan.promptToRun).toBe("/compact keep everything");
  });
});

describe("where a held session runs", () => {
  it("is an empty folder of its own, and an ordinary session's is not", () => {
    const held = chat(true);
    const ordinary = chat(false);
    expect(spawnCwd(held)).toBe(heldFolderPath(held.id));
    expect(transcriptCwd(held)).toBe(heldFolderPath(held.id));
    expect(spawnCwd(ordinary)).not.toBe(heldFolderPath(ordinary.id));
    expect(transcriptCwd(ordinary)).not.toBe(heldFolderPath(ordinary.id));
  });
});

describe("the compaction other sessions are given", () => {
  const deps = { opencodeMode: "server", now: Date.now(), isAutoCompacting: () => false, reportedStatus: (s: Session) => s.status, runningTurnIsCompaction: () => false, pendingQueueCount: () => 0 };
  const compactable = (session: Session): Session => ({ ...session, status: "idle", engineSessions: { claude: { id: "claude-native-1" } } } as unknown as Session);

  it("is not offered a held chat by hand, and is offered an ordinary one", () => {
    expect(compactAvailability(compactable(chat(true)), deps)).toMatchObject({ available: false, reason: { code: "unsupported" } });
    expect(compactAvailability(compactable(chat(false)), deps)).toEqual({ available: true });
  });

  it("is not made of a held chat by the gateway on its own, and is of an ordinary one that has grown past its budget", () => {
    const base = (session: Session) => ({
      config: { engines: { claude: { autoCompact: true, maxContextTokens: 1000 } } } as never, session: { ...compactable(session), contextTokens: 900_000, updatedAt: new Date(Date.now() - 3_600_000).toISOString() } as Session,
      engine: "claude", opencodeMode: undefined, prompt: "hello", compactionTurn: false, syncRequested: false, now: Date.now(),
    });
    expect(decideAutoCompaction(base(chat(true)))).toEqual({ compact: false, skip: "disabled" });
    expect(decideAutoCompaction(base(chat(false)))).not.toEqual({ compact: false, skip: "disabled" });
  });
});
