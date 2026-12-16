import { describe, expect, it } from "vitest";
import { awaitHandover, beginHandover, endHandover, toolsServed } from "../handover.js";

describe("handing a held session's engine its tools", () => {
  it("waits until the gateway's server says it answered the engine's list of tools", async () => {
    beginHandover("h1");
    const waiting = awaitHandover("h1", 2_000);
    expect(toolsServed("h1")).toBe(true);
    expect(await waiting).toBe(true);
    endHandover("h1");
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
