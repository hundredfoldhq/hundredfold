import { describe, expect, it, vi } from "vitest";
import { runTimed, timedEngine } from "../run-timed.js";
import type { EngineResult, EngineRunOpts } from "../../shared/types.js";

describe("runTimed", () => {
  const opts = { prompt: "p", cwd: "/tmp" } as EngineRunOpts;

  it("puts how long run() took on its result, and leaves the rest of it alone", async () => {
    vi.useFakeTimers();
    try {
      const engine = {
        run: vi.fn(async (): Promise<EngineResult> => {
          await new Promise((resolve) => setTimeout(resolve, 1_500));
          return { sessionId: "s", result: "done", cost: 0.5, durationMs: 7 };
        }),
      };
      const pending = runTimed(engine, opts);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(await pending).toEqual({ sessionId: "s", result: "done", cost: 0.5, durationMs: 7, runMs: 1_500 });
      expect(engine.run).toHaveBeenCalledWith(opts);
    } finally {
      vi.useRealTimers();
    }
  });

  it("takes the tags for the speech provider off what is streamed and off the result", async () => {
    const shown: string[] = [];
    const engine = {
      run: async ({ onStream }: EngineRunOpts): Promise<EngineResult> => {
        for (const content of ["Well. [to", "ne:happy] It works. ["]) onStream?.({ type: "text", content });
        return { sessionId: "s", result: "Well. [tone:happy] It works. [" };
      },
    };
    const { result } = await runTimed(engine, { ...opts, onStream: ({ type, content }) => shown.push(`${type}:${content}`) });
    expect(result).toBe("Well. It works. [");
    expect(shown).toEqual(["text:Well. ", "tone:happy", "text:It works. ", "text:["]);
  });

  it("lets go of text held back as a possible tag when the run throws", async () => {
    const shown: string[] = [];
    const engine = { run: async ({ onStream }: EngineRunOpts): Promise<EngineResult> => { onStream?.({ type: "text", content: "See [t" }); throw new Error("gone"); } };
    await expect(runTimed(engine, { ...opts, onStream: ({ content }) => shown.push(content) })).rejects.toThrow("gone");
    expect(shown.join("")).toBe("See [t");
  });

  it("times only the call: time spent before it is not in it", async () => {
    vi.useFakeTimers();
    try {
      // A turn that waited in a queue or for a limit to lift, then ran for 20ms.
      await vi.advanceTimersByTimeAsync(60_000);
      const engine = { run: async (): Promise<EngineResult> => { await new Promise((r) => setTimeout(r, 20)); return { sessionId: "", result: "" }; } };
      const pending = runTimed(engine, opts);
      await vi.advanceTimersByTimeAsync(20);
      expect((await pending).runMs).toBe(20);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a run that throws throw, with no result to time", async () => {
    await expect(runTimed({ run: async () => { throw new Error("no binary"); } }, opts)).rejects.toThrow("no binary");
  });

  it("times a call made through timedEngine the same way", async () => {
    const engine = timedEngine({ run: async (): Promise<EngineResult> => ({ sessionId: "s", result: "r" }) });
    expect((await engine.run(opts)).runMs).toBeGreaterThanOrEqual(0);
  });
});
