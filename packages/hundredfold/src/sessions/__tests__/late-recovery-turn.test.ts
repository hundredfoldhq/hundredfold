import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineResult, EngineRunOpts } from "../../shared/types.js";
import type { TurnRun } from "../turn/types.js";

/**
 * An engine can hear the real answer to a turn it has given up on before that failure is written to the session: it is
 * still reading what the turn spent, over ssh for a remote session. The answer supersedes the failure all the same.
 */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-late-recovery-turn-"));
const reg = await import("../registry.js");
const { runEngineAttempt } = await import("../turn/engine-run.js");
const { settleAnsweredTurn } = await import("../turn/settle.js");

beforeEach(async () => {
  const db = (await import("../../shared/db.js")).initDb();
  db.exec("DELETE FROM message_events; DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
});

/** A turn that fails, with its answer arriving before the engine returns; `meanwhile` runs before the failure settles. */
async function failedTurn(meanwhile: (sessionId: string) => void = () => {}) {
  const session = reg.beginSessionAttempt(reg.createSession({ engine: "claude", source: "web", sourceRef: "web:late" }).id)!;
  const reply = vi.fn(async (_text: string) => {});
  const run = {
    input: { session, attemptToken: session.attemptToken!, prompt: "go", attachments: [], config: { engines: {} } },
    plan: {
      ok: true, engineName: "claude", carriedLeftBackgroundTaskIds: [], engineConfig: {}, promptToRun: "go", runtimeSource: "web",
      prepareContext: () => ({ systemPrompt: "", fingerprint: "fp", refresh: undefined }),
      engine: {
        run: async (opts: EngineRunOpts): Promise<EngineResult> => {
          opts.onLateRecovery!({ result: "the late answer", sessionId: "c1" });
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { sessionId: "c1", result: "", error: "API Error: 500", numTurns: 1 };
        },
      },
    },
    surface: { started: async () => {}, delta() {}, notice: async () => {}, reply, waiting: async () => {}, settled: async () => {} },
    heartbeat: { beat() {}, stop() {} },
    partialStream: { finish() {}, persist() {}, write() {} },
    turnStartedAt: Date.now(),
    terminalFields: () => ({}),
  } as unknown as TurnRun;
  const attempt = await runEngineAttempt({ ...run, model: undefined });
  meanwhile(session.id);
  await settleAnsweredTurn(run, attempt, undefined, { quietPreempted: false, streamedThrough: 0, superseded: false, enginePromptRead: true });
  expect(reply).not.toHaveBeenCalledWith(expect.stringContaining("the late answer"));
  await new Promise((resolve) => setTimeout(resolve, 400));
  return { session: reg.getSession(session.id)!, reply, messages: reg.getMessages(session.id).map((m) => m.content) };
}

describe("a late answer that beats the failure it supersedes", () => {
  it("is delivered once the failure has settled, and clears it", async () => {
    const { session, reply, messages } = await failedTurn();
    expect(session).toMatchObject({ status: "idle", lastError: null });
    expect(messages.at(-1)).toBe("the late answer");
    expect(reply).toHaveBeenLastCalledWith(expect.stringContaining("the late answer"));
    // Both rows the chat shows are replies, and the failure is a problem beside them.
    const { initDb } = await import("../../shared/db.js");
    expect(initDb().prepare("SELECT kind FROM message_events WHERE session_id = ? ORDER BY id").all(session.id)).toEqual([{ kind: "agentToOperator" }, { kind: "turnError" }, { kind: "agentToOperator" }]);
  });

  it("is dropped when a newer turn has taken the session", async () => {
    const { session, messages } = await failedTurn((id) => { reg.beginSessionAttempt(id); });
    expect(session.status).toBe("running");
    expect(messages).not.toContain("the late answer");
  });
});
