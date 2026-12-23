import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { Engine, EngineResult, EngineRunOpts, HundredfoldConfig } from "../../shared/types.js";
import type { TurnSurface } from "../turn/types.js";

// Isolate the DB: HUNDREDFOLD_HOME must be set before importing the registry
// (SESSIONS_DB is resolved at module load).
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-interrupted-carry-"));
process.env.HUNDREDFOLD_HOME = tmp;
const reg = await import("../registry.js");
const { runTurn } = await import("../turn/runner.js");
const { supersedeRunningTurn } = await import("../turn/superseded.js");
const { lostConversationFailure } = await import("../../shared/process-start.js");
const { nameRemoteAttachments, withNotices } = await import("../../shared/remote-attachments.js");

const ENGINE = "claude";
const THREAD = "engine-thread-1";
/** The thread a fresh session's first turn mints on the engine. */
const MINTED_THREAD = "engine-thread-minted";

/** What the chat was told. */
const notices: string[] = [];
const silentSurface: TurnSurface = {
  started: async () => {},
  delta: () => {},
  notice: async (text) => { notices.push(text); },
  reply: async () => {},
  waiting: async () => {},
  settled: async () => {},
};

/** A file on disk under the test home, as an attachment or a connector download is. */
function fileAt(...segments: string[]): string {
  const file = path.join(tmp, ...segments);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "contents");
  return file;
}

/** What each engine invocation saw, and what it did before answering. */
interface EngineCall {
  prompt: string;
  resumeSessionId?: string;
  attachments?: string[];
}

type Behaviour = (opts: EngineRunOpts, call: number) => Promise<EngineResult>;

function recordingEngine(behaviour: Behaviour): { engine: Engine; calls: EngineCall[] } {
  const calls: EngineCall[] = [];
  const engine: Engine = {
    name: ENGINE,
    async run(opts) {
      calls.push({ prompt: opts.prompt, resumeSessionId: opts.resumeSessionId, attachments: opts.attachments });
      return behaviour(opts, calls.length);
    },
  };
  return { engine, calls };
}

const answered = (text: string): EngineResult => ({ sessionId: THREAD, result: text });
/** A turn the gateway killed: no answer, no session id echoed back. */
const killed = (): EngineResult => ({ sessionId: "", result: "", error: "Interrupted by a new message" });

function config(): HundredfoldConfig {
  return { gateway: {}, engines: { default: ENGINE }, sessions: {} } as unknown as HundredfoldConfig;
}

async function runOne(engine: Engine, sessionId: string, prompt: string, attachments: string[] = []): Promise<void> {
  const started = reg.beginSessionAttempt(sessionId)!;
  await runTurn({
    session: reg.getSession(sessionId)!,
    attemptToken: started.attemptToken!,
    prompt,
    attachments,
    config: config(),
    engines: new Map([[ENGINE, engine]]),
    gatewayBootId: "test-boot",
    connectorNames: [],
    channel: "web",
    user: "operator",
  }, silentSurface);
}

/** A session mid-conversation: it already has an engine thread to resume. */
function establishedSession(sourceRef: string): string {
  const created = reg.createSession({ engine: ENGINE, source: "web", sourceRef, model: "opus" });
  reg.recordEngineSessionId(created.id, ENGINE, THREAD, { model: "opus" });
  return created.id;
}

/** A brand-new session: its first turn is what mints the engine thread. */
function freshSession(sourceRef: string): string {
  return reg.createSession({ engine: ENGINE, source: "web", sourceRef, model: "opus" }).id;
}

describe("a message interrupted before the engine read it still reaches the engine", () => {
  beforeEach(async () => {
    const db = (await import("../../shared/db.js")).initDb();
    db.exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions;");
    notices.length = 0;
  });

  it("carries the interrupted prompt into the next turn, on the same engine thread", async () => {
    const sessionId = establishedSession("web:back-to-back");
    // Turn 1 is killed by a newer user message before it emits anything — the
    // 200ms "Hey" then "Ho" the operator reported.
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("both received");
    });

    await runOne(engine, sessionId, "Hey");
    await runOne(engine, sessionId, "Ho");

    expect(calls).toHaveLength(2);
    const second = calls[1]!;
    expect(second.prompt).toContain("Hey");
    expect(second.prompt).toContain("Ho");
    expect(second.prompt.indexOf("Hey")).toBeLessThan(second.prompt.indexOf("Ho"));
    // The interrupt must not orphan the thread the conversation lives in.
    expect(second.resumeSessionId).toBe(THREAD);
  });

  it("carries the files of an interrupted message into the next turn's engine call", async () => {
    const sessionId = establishedSession("web:interrupted-files");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("ok");
    });

    const log = fileAt("uploads", "first", "app.log");
    const notes = fileAt("uploads", "second", "notes.md");
    await runOne(engine, sessionId, "Here is the log", [log]);
    await runOne(engine, sessionId, "Ho", [notes]);

    // The engine never read the first message, so its file goes out with the second turn, ahead of the second's own.
    expect(calls[1]!.prompt).toContain("Here is the log");
    expect(calls[1]!.attachments).toEqual([log, notes]);
    // An upload is not a temporary download: it stays.
    expect(fs.existsSync(log)).toBe(true);
  });

  it("carries the files of a message sent with no text", async () => {
    const sessionId = establishedSession("web:interrupted-files-only");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("ok");
    });

    const shot = fileAt("uploads", "only", "screenshot.png");
    await runOne(engine, sessionId, "", [shot]);
    await runOne(engine, sessionId, "Ho");

    expect(calls[1]!.attachments).toEqual([shot]);
  });

  it("stops sending the files once a turn has put them in front of the engine", async () => {
    const sessionId = establishedSession("web:carried-files-once");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("ok");
    });

    // A connector's download: the turn that carried it removes it, whichever transport runs that turn.
    const download = fileAt("tmp", "a.txt");
    await runOne(engine, sessionId, "Hey", [download]);
    await runOne(engine, sessionId, "Ho");
    await runOne(engine, sessionId, "And now something else");

    expect(calls[1]!.attachments).toEqual([download]);
    expect(calls[2]!.attachments ?? []).toEqual([]);
    expect(fs.existsSync(download)).toBe(false);
  });

  it("leaves out a held file that is gone, and tells the engine", async () => {
    const sessionId = establishedSession("web:carried-file-gone");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("ok");
    });

    const log = fileAt("uploads", "gone", "app.log");
    await runOne(engine, sessionId, "Here is the log", [log]);
    fs.rmSync(log);
    await runOne(engine, sessionId, "Ho");
    await runOne(engine, sessionId, "And now something else");

    expect(calls[1]!.attachments).toBeUndefined();
    expect(calls[1]!.prompt).toContain("Here is the log");
    expect(calls[1]!.prompt).toContain("no longer available: app.log.");
    expect(calls[2]!.prompt).not.toContain("no longer available");
    expect(notices).toEqual(["Not sent to the agent: attached to an earlier message and no longer available: app.log. The agent was told."]);
  });

  it("keeps a held download until neither the chat nor a copy of it is owed the file", async () => {
    const sessionId = establishedSession("web:held-then-duplicated");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("ok");
    });

    const download = fileAt("tmp", "report.pdf");
    await runOne(engine, sessionId, "Here is the report", [download]);
    const copy = reg.duplicateSession(sessionId).session.id;
    await runOne(engine, copy, "Ho from the copy");
    expect(fs.existsSync(download)).toBe(true);
    await runOne(engine, sessionId, "Ho");

    expect(calls.slice(1).map((call) => call.attachments)).toEqual([[download], [download]]);
    expect(notices).toEqual([]);
    expect(fs.existsSync(download)).toBe(false);
  });

  it("does not fail a turn over a held file the remote host cannot be given", async () => {
    const sessionId = establishedSession("web:carried-file-refused");
    const received: string[] = [];
    // As a remote engine does: the files are renamed for the host, which throws for one it cannot be given.
    const { engine, calls } = recordingEngine(async (opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      const named = nameRemoteAttachments(opts, "/remote/home", sessionId);
      received.push(named.opts.prompt);
      return withNotices(answered("ok"), named.notices);
    });

    // It exists, so it is sent; the read policy refuses to copy a file of this name.
    await runOne(engine, sessionId, "Here is the token", [fileAt("tmp", "token.txt")]);
    await runOne(engine, sessionId, "Ho");
    expect(reg.getSession(sessionId)).toMatchObject({ status: "idle", lastError: null });
    await runOne(engine, sessionId, "And now something else");

    expect(calls).toHaveLength(3);
    expect(received[0]).toContain("Here is the token");
    expect(received[0]).toContain('Not readable here: "token.txt"');
    expect(received[1]).toBe("And now something else");
    expect(notices).toEqual([expect.stringContaining('Could not deliver to the remote host: "token.txt"')]);
  });

  it("still fails a turn over a file of its own the remote host cannot be given", async () => {
    const sessionId = establishedSession("web:own-file-refused");
    const { engine } = recordingEngine(async (opts) => {
      nameRemoteAttachments(opts, "/remote/home", sessionId);
      return answered("ok");
    });

    await runOne(engine, sessionId, "Here is the token", [fileAt("tmp", "token.txt")]);

    expect(reg.getSession(sessionId)).toMatchObject({ status: "error", lastError: expect.stringContaining('cannot give "token.txt"') });
  });

  it("keeps the files, and the note on one that is gone, when the conversation has to start afresh", async () => {
    const sessionId = establishedSession("web:carried-files-afresh");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      if (call === 2) return { sessionId: "", result: "", error: lostConversationFailure(ENGINE, THREAD) };
      return answered("ok");
    });

    const gone = fileAt("uploads", "afresh", "app.log");
    const kept = fileAt("uploads", "afresh", "notes.md");
    await runOne(engine, sessionId, "Here are the files", [gone, kept]);
    fs.rmSync(gone);
    await runOne(engine, sessionId, "Ho");

    expect(calls).toHaveLength(3);
    expect(calls[2]!.resumeSessionId).toBeUndefined();
    expect(calls[2]!.attachments).toEqual([kept]);
    expect(calls[2]!.prompt).toContain("no longer available: app.log.");
    expect(notices.filter((text) => text.includes("app.log"))).toHaveLength(1);
  });

  it("stops carrying it once a turn has put it in front of the engine", async () => {
    const sessionId = establishedSession("web:carried-once");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call === 1) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("ok");
    });

    await runOne(engine, sessionId, "Hey");
    await runOne(engine, sessionId, "Ho");
    await runOne(engine, sessionId, "And now something else");

    expect(calls[2]!.prompt).toBe("And now something else");
  });

  it("carries every message a burst interrupted, oldest first", async () => {
    const sessionId = establishedSession("web:burst");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      if (call <= 2) {
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("ok");
    });

    await runOne(engine, sessionId, "one");
    await runOne(engine, sessionId, "two");
    await runOne(engine, sessionId, "three");

    const last = calls[2]!.prompt;
    expect(last.indexOf("one")).toBeGreaterThanOrEqual(0);
    expect(last.indexOf("one")).toBeLessThan(last.indexOf("two"));
    expect(last.indexOf("two")).toBeLessThan(last.indexOf("three"));
  });

  it("leaves the prompt alone when the engine had already read it", async () => {
    const sessionId = establishedSession("web:already-read");
    const { engine, calls } = recordingEngine(async (opts, call) => {
      if (call === 1) {
        // The engine answered its way into the transcript before the kill, so
        // resuming the thread already shows this message.
        opts.onStream?.({ type: "text", content: "counting: 1" });
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return killed();
      }
      return answered("ok");
    });

    await runOne(engine, sessionId, "Hey");
    await runOne(engine, sessionId, "Ho");

    expect(calls[1]!.prompt).toBe("Ho");
  });

  it("keeps the thread a newer message orphaned, so the next turn resumes it", async () => {
    const sessionId = freshSession("web:fresh-minted-thread");
    // The engine minted a thread and answered into it before the kill, so the
    // interrupted message is recorded there and nowhere else.
    const { engine, calls } = recordingEngine(async (opts, call) => {
      if (call === 1) {
        opts.onStream?.({ type: "text", content: "working on it" });
        supersedeRunningTurn(reg.getSession(sessionId)!);
        return { sessionId: MINTED_THREAD, result: "", error: "Interrupted by a new message" };
      }
      return answered("ok");
    });

    await runOne(engine, sessionId, "Hey");
    await runOne(engine, sessionId, "Ho");

    expect(calls[1]!.resumeSessionId).toBe(MINTED_THREAD);
    // That thread already holds "Hey" — carrying it too would say it twice.
    expect(calls[1]!.prompt).toBe("Ho");
  });

  it("does not replay a turn the operator stopped", async () => {
    const sessionId = establishedSession("web:stopped");
    const { engine, calls } = recordingEngine(async (_opts, call) => {
      // A stop, not a newer message: nothing supersedes the turn, and the
      // operator does not want it asked again.
      if (call === 1) return killed();
      return answered("ok");
    });

    await runOne(engine, sessionId, "Hey");
    await runOne(engine, sessionId, "Ho");

    expect(calls[1]!.prompt).toBe("Ho");
  });
});
