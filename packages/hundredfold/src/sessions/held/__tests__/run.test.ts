import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineResult } from "../../../shared/types.js";

const closeHeldChat = vi.fn();
vi.mock("../failure.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../failure.js")>()), closeHeldChat }));

const { runHeldTurn } = await import("../run.js");
const { CHAT_STOPPED, TRY_LATER } = await import("../failure.js");

const open = () => undefined;
const answered: EngineResult = { sessionId: "e1", result: "hello" };
const refused = (kind: "missing" | "loose"): EngineResult => ({ sessionId: "e1", result: "", error: "x", held: { kind, reason: "why", engine: "claude", version: "1.0.0" } });

describe("running a held session's turn", () => {
  beforeEach(() => closeHeldChat.mockClear());

  it("returns an answer as it came", async () => {
    const run = vi.fn().mockResolvedValue(answered);
    expect(await runHeldTurn("s1", run, open)).toBe(answered);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("tries a turn again once when only the gateway's tools had not arrived, and keeps the chat open", async () => {
    const run = vi.fn().mockResolvedValueOnce(refused("missing")).mockResolvedValueOnce(answered);
    expect(await runHeldTurn("s1", run, open)).toBe(answered);
    expect(run).toHaveBeenCalledTimes(2);
    expect(closeHeldChat).not.toHaveBeenCalled();
  });

  it("tells its person to try later after a second missing, and closes nothing", async () => {
    const run = vi.fn().mockResolvedValue(refused("missing"));
    const result = await runHeldTurn("s1", run, open);
    expect(run).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ result: "", error: TRY_LATER });
    expect(result.held).toBeUndefined();
    expect(closeHeldChat).not.toHaveBeenCalled();
  });

  it("does not try again when the chat is gone or stopped by then, and says why", async () => {
    const run = vi.fn().mockResolvedValue(refused("missing"));
    const result = await runHeldTurn("s1", run, () => "held: the session cannot be found");
    expect(run).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ result: "", error: "held: the session cannot be found" });
    expect(closeHeldChat).not.toHaveBeenCalled();
  });

  it("closes the chat on a loose finding, at once, without trying again", async () => {
    const run = vi.fn().mockResolvedValue(refused("loose"));
    const result = await runHeldTurn("s1", run, open);
    expect(run).toHaveBeenCalledTimes(1);
    expect(closeHeldChat).toHaveBeenCalledWith("s1", expect.objectContaining({ kind: "loose", engine: "claude" }));
    expect(result).toMatchObject({ result: "", error: CHAT_STOPPED });
  });

  it("closes the chat when the second attempt is loose", async () => {
    const run = vi.fn().mockResolvedValueOnce(refused("missing")).mockResolvedValueOnce(refused("loose"));
    await runHeldTurn("s1", run, open);
    expect(closeHeldChat).toHaveBeenCalledTimes(1);
  });
});
