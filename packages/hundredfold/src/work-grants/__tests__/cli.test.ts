import { describe, expect, it } from "vitest";
import { parseDuration, runOptions } from "../cli.js";

describe("grant run's flags", () => {
  it("reads durations, a bare number being minutes", () => {
    expect([parseDuration("90m", "--time"), parseDuration("2h", "--time"), parseDuration("30s", "--time"), parseDuration("25", "--wait")])
      .toEqual([5_400_000, 7_200_000, 30_000, 1_500_000]);
    for (const text of ["", "1d", "-5m", "m"]) expect(() => parseDuration(text, "--wait")).toThrow("--wait");
  });

  it("takes a command or one shell line, never both or neither", () => {
    expect(runOptions(["make", "test"], { cpus: "4", auto: true })).toEqual({
      words: ["make", "test"], shell: null, auto: true, cpus: 4, runMs: null, waitMs: null,
    });
    expect(runOptions([], { shell: "a && b" })).toMatchObject({ shell: "a && b", words: [] });
    expect(() => runOptions([], {})).toThrow("--shell");
    expect(() => runOptions(["a"], { shell: "b" })).toThrow("--shell");
    for (const cpus of ["0", "1.5", "all"]) expect(() => runOptions(["a"], { cpus })).toThrow("--cpus");
  });
});
