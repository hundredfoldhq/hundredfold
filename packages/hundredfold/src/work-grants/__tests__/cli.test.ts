import { describe, expect, it } from "vitest";
import { grantRunMistake } from "../../cli/grant-command.js";
import { parseDuration, runOptions } from "../cli.js";
import { waitLimitMs } from "../run.js";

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

describe("how grant run was typed", () => {
  const mistake = (...words: string[]) => grantRunMistake(["node", "hundredfold", ...words]);

  it("needs -- before the command, whose options would else be read as ours", () => {
    expect(mistake("grant", "run", "node", "--version")).toContain('"node"');
    expect(mistake("-i", "work", "grant", "run", "--cpus", "4", "docker", "exec", "-i", "web", "pytest")).toContain('"docker"');
    expect(mistake("grant", "run", "-i", "web", "pytest")).toContain('"-i"');
    expect(mistake("grant", "run")).toContain("after --");
    expect(mistake("grant", "run", "--auto")).toContain("after --");
  });

  it("does not take a -- of the command's own for it", () => {
    expect(mistake("grant", "run", "npm", "test", "--", "--watch=false")).toContain('"npm"');
    expect(mistake("grant", "run", "npm", "run", "test", "--time", "5", "--", "a.test.ts")).toContain('"npm"');
    expect(mistake("grant", "run", "npm", "--version", "--", "x")).toContain('"npm"');
  });

  it("is fine with --, one shell line, help, and other commands", () => {
    expect(mistake("grant", "run", "--cpus", "4", "--time=5m", "--auto", "--", "npm", "test", "--", "x")).toBeNull();
    expect(mistake("grant", "run", "--shell", "make test")).toBeNull();
    expect(mistake("grant", "run", "--auto", "--shell=make a=b")).toBeNull();
    expect(mistake("grant", "run", "--help")).toBeNull();
    expect(mistake("grant", "list")).toBeNull();
    expect(mistake("app", "grant", "run", "x")).toBeNull();
  });
});

describe("how long a request waits", () => {
  const limit = (asked: number | null, policyMinutes: number, longest?: string) =>
    waitLimitMs(asked, policyMinutes, { HUNDREDFOLD_GRANT_MAX_WAIT_MINUTES: longest }) / 60_000;

  it("is the smallest of what was asked, the policy's and the session's", () => {
    expect(limit(null, 25)).toBe(25);
    expect(limit(60_000, 25)).toBe(1);
    expect(limit(40 * 60_000, 25)).toBe(25);
    expect(limit(40 * 60_000, 25, "4")).toBe(4);
    expect(limit(60_000, 25, "4")).toBe(1);
    expect(limit(null, 2, "4")).toBe(2);
    expect(limit(null, 25, "0")).toBe(0);
  });

  it("passes over a session's limit that is not a number of minutes", () => {
    for (const longest of ["", " ", "soon", "-1"]) expect(limit(null, 25, longest)).toBe(25);
  });
});
