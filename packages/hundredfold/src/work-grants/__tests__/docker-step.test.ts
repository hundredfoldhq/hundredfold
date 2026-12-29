import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { withDockerStep } from "../docker-step.js";
import type { CheckItem, CheckReport } from "../types.js";

const item = (ok: boolean): CheckItem => ({ id: "containers-limited", ok, detail: "as found", fix: ok ? null : { admin: true, commands: [], note: null } });
const report = (ok: boolean): CheckReport => ({ ok: true, backend: "enforced", cpus: 32, items: [item(ok)] });
const commands = (containerCpus: number | null) => withDockerStep(report(false), containerCpus).items[0]!.fix!.commands;

describe("the administrator's Docker step", () => {
  it("fills in the containers' limit, or their default share where there is none", () => {
    expect(commands(10)[0]).toMatch(/^sudo CEILING_CPUS=10 sh -eu <<'CEILING'\n/);
    expect(commands(null)[0]).toMatch(/^sudo CEILING_CPUS=6 /);
    expect(commands(0)[0]).toMatch(/^sudo CEILING_CPUS=6 /);
    expect(withDockerStep(report(false), 10).items[0]!.fix).toMatchObject({ admin: true, note: expect.stringContaining("10 CPUs") });
  });

  it("is safe to copy whole: the undo is all comments", () => {
    const [doStep, check, undo] = commands(4);
    expect(doStep).toContain("CPUQuota=${CEILING_CPUS}00%");
    expect(doStep).toMatch(/\nCEILING$/);
    expect(check).not.toContain("sudo");
    expect(undo!.split("\n").every((line) => line.startsWith("#"))).toBe(true);
    expect(undo).toContain("\n# systemctl disable $slice\n");
  });

  it.skipIf(process.platform === "win32")("parses as shell, the undo too once its comment marks are off", () => {
    const parse = (script: string) => execFileSync("sh", ["-n"], { input: script });
    const all = commands(4);
    parse(all.join("\n"));
    parse(all[2]!.split("\n").slice(1).map((line) => line.slice(2)).join("\n"));
  });

  it("offers nothing where containers are already limited", () => {
    expect(withDockerStep(report(true), 4).items[0]!.fix).toBeNull();
  });
});
