import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { dockerFix } from "../docker-step.js";

/** A script as it was tried on a real Docker, kept beside the record of that. */
const tried = (name: string) =>
  fs.readFileSync(new URL(`../../../../../specs/021-work-grants/research/docker-ceiling/${name}.sh`, import.meta.url), "utf8").replace(/\n+$/, "");

describe("the administrator's Docker step", () => {
  it("carries the tried scripts, the number aside", () => {
    // 2 is the number `do.sh` is written with.
    const [doStep, check, undo] = dockerFix(2).commands;
    expect(doStep).toBe(tried("do"));
    expect(check!.split("\n").slice(1).join("\n")).toBe(tried("check"));
    expect(undo!.split("\n").slice(1).map((line) => line.slice(2)).join("\n")).toBe(tried("undo"));
  });

  it("fills in the number of CPUs and nothing else", () => {
    const fix = dockerFix(10);
    expect(fix.commands[0]).toMatch(/^sudo CEILING_CPUS=10 sh -eu <<'CEILING'\n/);
    expect(fix.commands[0]).toContain("CPUQuota=${CEILING_CPUS}00%");
    expect(fix).toMatchObject({ admin: true, note: expect.stringContaining("10 CPUs") });
    expect(fix.note).toContain("may download the small alpine image and runs one short container to confirm the result");
  });

  it("is safe to copy whole: the undo is all comments", () => {
    const [doStep, check, undo] = dockerFix(4).commands;
    expect(doStep).toMatch(/\nCEILING$/);
    expect(check).not.toContain("sudo");
    expect(undo!.split("\n").every((line) => line.startsWith("#"))).toBe(true);
    expect(undo).toContain("\n# systemctl disable $slice ");
  });

  it.skipIf(process.platform === "win32")("parses as shell, the undo too once its comment marks are off", () => {
    const parse = (script: string) => execFileSync("sh", ["-n"], { input: script, stdio: ["pipe", "ignore", "pipe"] });
    const all = dockerFix(4).commands;
    parse(all.join("\n"));
    parse(all[2]!.split("\n").slice(1).map((line) => line.slice(2)).join("\n"));
  });
});
