import { describe, expect, it } from "vitest";
import { LIMIT_RESET_CLI_ARGS, pressLimitReset, type PressInput } from "../claude-limit-reset-press.js";
import { DIALOG, fakeCli, IDLE, MENU, NO_MATCH, TEST_TIMINGS } from "./fake-limit-reset-cli.js";

function run(cli: ReturnType<typeof fakeCli>, over: Partial<PressInput> = {}) {
  return pressLimitReset({ bin: "claude", cwd: ".", env: {}, commit: () => { cli.log.push("commit"); return true; }, timings: TEST_TIMINGS, spawn: cli.spawn, ...over });
}

const enters = (log: string[]) => log.filter((entry) => entry === "\r").length;

describe("pressLimitReset", () => {
  it("records the attempt, then presses Enter once, and kills the CLI", async () => {
    const cli = fakeCli();
    await expect(run(cli)).resolves.toEqual({ kind: "entered", entered: true, answer: expect.stringContaining("Session limit reset") });
    expect(cli.log).toEqual(["/limit-reset", "commit", "\r", "kill"]);
    expect(cli.args).toEqual([...LIMIT_RESET_CLI_ARGS]);
    expect(cli.args).toContain("--safe-mode");
  });

  it("types again while the menu is still filling", async () => {
    let tries = 0;
    const cli = fakeCli({ typed: () => (++tries < 3 ? NO_MATCH : MENU) });
    await expect(run(cli)).resolves.toMatchObject({ kind: "entered" });
    expect([enters(cli.log), tries]).toEqual([1, 3]);
  });

  it("clears and leaves it when the command is not offered", async () => {
    const cli = fakeCli({ typed: () => NO_MATCH });
    await expect(run(cli)).resolves.toEqual({ kind: "not-offered", entered: false });
    expect([enters(cli.log), cli.log.includes("commit"), cli.log.at(-2), cli.log.at(-1)]).toEqual([0, false, "\x15", "kill"]);
  });

  it("does not press when the attempt cannot be recorded", async () => {
    const cli = fakeCli();
    await expect(run(cli, { commit: () => false })).resolves.toEqual({ kind: "declined", entered: false });
    expect(enters(cli.log)).toBe(0);
  });

  it("does not press when the screen changes while the attempt is recorded", async () => {
    const cli = fakeCli();
    await expect(run(cli, { commit: () => { cli.show(NO_MATCH); return true; } })).resolves.toEqual({ kind: "not-offered", entered: false });
    expect(enters(cli.log)).toBe(0);
  });

  it("does not press on a dialog the CLI draws while the attempt is recorded, though nothing has read it yet", async () => {
    const cli = fakeCli();
    // As terminal output does, the dialog arrives through the event loop, which the record does not give a turn.
    await expect(run(cli, { commit: () => { setTimeout(() => cli.show(DIALOG), 0); return true; } })).resolves.toEqual({ kind: "needs-person", entered: false });
    expect([enters(cli.log), cli.log.includes("\x1b")]).toEqual([0, true]);
  });

  it("hands a Windows .cmd shim its command line whole, so it is not quoted twice", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "win32" });
    try {
      const cli = fakeCli();
      await run(cli, { bin: "claude.cmd" });
      expect(cli.args).toEqual([expect.stringMatching(/^\/d \/s \/c ""claude\.cmd" "--safe-mode" /)]);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it.each<[string, Parameters<typeof fakeCli>[0]]>([
    ["at start", { start: DIALOG }],
    ["while typing", { typed: () => DIALOG }],
  ])("answers a dialog %s with Esc only", async (_name, screens) => {
    const cli = fakeCli(screens);
    await expect(run(cli)).resolves.toEqual({ kind: "needs-person", entered: false });
    expect([enters(cli.log), cli.log.includes("\x1b"), cli.log.at(-1)]).toEqual([0, true, "kill"]);
  });

  it("answers a dialog that comes up after Enter with Esc, and presses nothing more", async () => {
    const cli = fakeCli({ entered: DIALOG });
    await expect(run(cli)).resolves.toEqual({ kind: "needs-person", entered: true });
    expect(cli.log).toEqual(["/limit-reset", "commit", "\r", "\x1b", "kill"]);
  });

  it("reports an answerless Enter as entered", async () => {
    const cli = fakeCli({ entered: IDLE });
    await expect(run(cli)).resolves.toEqual({ kind: "entered", entered: true });
    expect(enters(cli.log)).toBe(1);
  });

  it("fails, sending nothing, when the CLI never shows its input box or goes away", async () => {
    for (const cli of [fakeCli({ start: ["starting"] }), fakeCli({ exitAtStart: true })]) {
      await expect(run(cli)).resolves.toEqual({ kind: "failed", entered: false });
      expect(cli.log.filter((entry) => entry !== "kill")).toEqual([]);
    }
  });

  it("fails when the CLI cannot be started", async () => {
    const spawn = (() => { throw new Error("no such file"); }) as unknown as PressInput["spawn"];
    await expect(run(fakeCli(), { spawn })).resolves.toEqual({ kind: "failed", entered: false });
  });

  it("is over, and the CLI killed, within the overall time", async () => {
    const cli = fakeCli({ entered: ["❯ /limit-reset", "  esc to interrupt"] });
    const started = Date.now();
    await run(cli, { timings: { ...TEST_TIMINGS, answerMs: 60_000, overallMs: 600 } });
    expect([Date.now() - started < 5_000, cli.log.at(-1), enters(cli.log)]).toEqual([true, "kill", 1]);
  });
});
