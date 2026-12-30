import { afterEach, describe, expect, it, vi } from "vitest";

const logStartFailure = vi.fn();
vi.mock("../../shared/logger.js", () => ({ logStartFailure }));

const { recordStartSignals } = await import("../start-signals.js");

afterEach(() => vi.restoreAllMocks());

describe("recordStartSignals", () => {
  it("records the signal, then lets it end the process", () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const before = new Set(process.listeners("SIGTERM"));
    recordStartSignals();
    const [onSignal] = process.listeners("SIGTERM").filter((listener) => !before.has(listener));

    onSignal!("SIGTERM");

    expect(logStartFailure).toHaveBeenCalledWith(expect.stringContaining("SIGTERM"));
    expect(kill).toHaveBeenCalledWith(process.pid, "SIGTERM");
    expect(process.listeners("SIGTERM")).toHaveLength(before.size);
  });

  it("takes its handlers away once the start is over", () => {
    const counts = () => [process.listenerCount("SIGTERM"), process.listenerCount("SIGINT")];
    const before = counts();

    recordStartSignals()();

    expect(counts()).toEqual(before);
  });
});
