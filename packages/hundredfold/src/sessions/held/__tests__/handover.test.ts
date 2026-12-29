import { describe, expect, it } from "vitest";
import { awaitHandover, beginHandover, currentProcessToken, endHandover, hookIsFromCurrentProcess, toolsServed, HANDOVER_SETTLE_MS } from "../handover.js";

describe("handing a held session's engine its tools", () => {
  it("waits until the gateway's server says it answered the engine's list of tools", async () => {
    beginHandover("h1");
    const waiting = awaitHandover("h1", 2_000);
    expect(toolsServed("h1")).toBe(true);
    expect(await waiting).toBe(true);
    endHandover("h1");
  });

  it("lets the message go only once the engine has had time to take the tools in", async () => {
    beginHandover("h5");
    const waiting = awaitHandover("h5", 5_000);
    const served = Date.now();
    toolsServed("h5");
    expect(await awaitHandover("h5", 10)).toBe(false);
    expect(await waiting).toBe(true);
    expect(Date.now() - served).toBeGreaterThanOrEqual(HANDOVER_SETTLE_MS - 5);
    endHandover("h5");
  });

  it("gives up at its own limit when they do not come", async () => {
    beginHandover("h2");
    expect(await awaitHandover("h2", 30)).toBe(false);
    endHandover("h2");
  });

  it("does not count what an earlier process was handed", async () => {
    beginHandover("h3");
    toolsServed("h3");
    beginHandover("h3");
    expect(await awaitHandover("h3", 30)).toBe(false);
    endHandover("h3");
  });

  it("knows nothing of a session that has no process to hand them to", async () => {
    expect(toolsServed("nobody")).toBe(false);
    expect(await awaitHandover("nobody", 30)).toBe(false);
  });

  it("lets go of a wait when the turn is given up", async () => {
    beginHandover("h4");
    const waiting = awaitHandover("h4", 5_000);
    endHandover("h4");
    expect(await waiting).toBe(false);
  });
});

describe("which process of a held session is its current one", () => {
  it("is the one that began last, and a hook that says it is an earlier one's, or nobody's, is not its", () => {
    expect(currentProcessToken("t1")).toBeUndefined();
    expect(hookIsFromCurrentProcess("t1", undefined)).toBe(false);
    const first = beginHandover("t1");
    expect(currentProcessToken("t1")).toBe(first);
    expect(hookIsFromCurrentProcess("t1", first)).toBe(true);
    const second = beginHandover("t1");
    expect(second).not.toBe(first);
    expect(hookIsFromCurrentProcess("t1", first)).toBe(false);
    expect(hookIsFromCurrentProcess("t1", second)).toBe(true);
    expect(hookIsFromCurrentProcess("t1", undefined)).toBe(false);
    expect(hookIsFromCurrentProcess("t1", 7)).toBe(false);
    endHandover("t1");
    expect(hookIsFromCurrentProcess("t1", second)).toBe(false);
  });
});
