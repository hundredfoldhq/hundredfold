import { describe, expect, it } from "vitest";
import { pressDatedReset, pressLimitReset, type DatedPressInput } from "../claude-limit-reset-press.js";
import {
  asksToUseAReset, menuRow, offersLimitReset, resetConfirmation, resetInProgress, savedForALimitDay, showsDialog, type ResetOffer,
} from "../claude-limit-reset-screen.js";
import {
  answeredWith, CHECKING, confirmation, DIALOG, fakeCli, IDLE, MENU, NO_MATCH, ONE_OFF_MENU, RESETTING, TEST_TIMINGS, USED,
} from "./fake-limit-reset-cli.js";

/** Never the real CLI: the screens are copies, drawn by a stand-in terminal. */

const RULE = "─".repeat(200);
const menu = (row: string) => ["Claude Code", "", RULE, "❯\u00a0/limit-reset", RULE, row];
const row = (description: string) => menu(`  ❯ /limit-reset                ${description}`);
/** A minute on the clock a day from now: what the screen can state exactly. */
const USE_BY = new Date(Date.now() + 86_400_000).setSeconds(0, 0);
const enters = (log: string[]) => log.filter((entry) => entry === "\r").length;

describe("the menu row", () => {
  it.each<[string, string[], ReturnType<typeof menuRow>]>([
    ["the weekly reset's words", MENU, "weekly"],
    ["a login with one-off resets", ONE_OFF_MENU, "one-off"],
    ["those words in another case and spacing", row("use an  available LIMIT reset and keep working"), "one-off"],
    ["those words wrapped", [...row("Use an available limit reset"), "                                and keep working"], "one-off"],
    ["a word short of them", row("Use an available limit reset and keep going"), "unrecognised"],
    ["something added to them", row("Use an available limit reset and keep working now"), "unrecognised"],
    ["a row not highlighted", menu("    /limit-reset                Use an available limit reset and keep working"), "unrecognised"],
    ["the weekly words without the weekly limit", row("Reset your 5-hour limit now"), "unrecognised"],
    ["a second row", [...ONE_OFF_MENU, "    /limits                     Show your limits"], "unrecognised"],
    ["no such command", NO_MATCH, "missing"],
    ["only other commands", menu("  ❯ /limit-reset-all            Reset everything"), "missing"],
    ["no menu drawn yet", menu(""), undefined],
  ])("reads %s", (_name, screen, expected) => {
    expect(menuRow(screen)).toBe(expected);
    expect(offersLimitReset(screen)).toBe(expected === "weekly" || expected === "one-off");
  });
});

describe("the confirmation", () => {
  const now = Date.now();

  it.each<[string, ResetOffer["kind"]]>([["5-hour", "five_hour"], ["weekly", "weekly"], ["full", "full"], ["Fable", "fable"]])(
    "reads a %s reset, its use-by time and the highlighted Yes", (name, kind) => {
      expect(resetConfirmation(confirmation(name, USE_BY), now)).toEqual({ offer: { kind, useBy: USE_BY }, yes: true });
      expect(resetConfirmation(confirmation(name, USE_BY, "no"), now)).toEqual({ offer: { kind, useBy: USE_BY }, yes: false });
    });

  it("reads a date with no minutes and no year", () => {
    const at = new Date(Date.now() + 3 * 86_400_000).setHours(14, 0, 0, 0);
    const date = new Date(at);
    const screen = confirmation("full", USE_BY).map((line) => (line.includes("use by")
      ? `  1 full reset left · use by ${date.toLocaleString("en-US", { month: "short" })} ${date.getDate()}, 2pm` : line));
    expect(resetConfirmation(screen, now)?.offer.useBy).toBe(at);
  });

  const whole = confirmation("full", USE_BY);
  const without = (part: string) => whole.filter((line) => !line.includes(part));
  const changed = (part: string, line: string) => whole.map((each) => (each.includes(part) ? line : each));

  it.each<[string, string[]]>([
    ["without its footer", without("enter to confirm")],
    ["without the count line", without("reset left")],
    ["without the title", without("Use a full reset?")],
    ["with a count line of another kind", changed("reset left", "  1 weekly reset left · use by Dec 30, 10:29am")],
    ["with a title of another kind", changed("Use a full reset?", "  Use a weekly reset?")],
    ["with a kind not known here", confirmation("monthly", USE_BY)],
    ["with a date that cannot be read", changed("reset left", "  1 full reset left · use by next Tuesday")],
    ["with two count lines", [...whole.slice(0, -5), "  2 full resets left · use by Dec 31, 1pm", ...whole.slice(-5)]],
    ["with other options", changed("No, keep it", "    Not now")],
  ])("is not read %s", (_name, screen) => {
    expect(resetConfirmation(screen, now)).toBeUndefined();
  });

  it("is told from other questions even when it cannot be read whole", () => {
    expect([asksToUseAReset(confirmation("monthly", USE_BY)), asksToUseAReset(DIALOG)]).toEqual([true, false]);
  });

  it("is not the busy panel, which carries `esc to cancel` but asks nothing", () => {
    expect([resetInProgress(CHECKING), resetInProgress(RESETTING), showsDialog(CHECKING)]).toEqual([true, true, true]);
    expect([resetInProgress(whole), resetInProgress(IDLE), resetInProgress(["  ✽ Checking for a reset…"])]).toEqual([false, false, false]);
  });

  it("takes the day from the answer for a reset that needs a limit", () => {
    const day = new Date(savedForALimitDay("You have a reset saved for when you reach a usage limit · run /limit-reset when you do · 1 reset left · use by Dec 30", now)!);
    expect([day.getMonth(), day.getDate()]).toEqual([11, 30]);
    expect(savedForALimitDay("No reset to use · you're not at a usage limit right now", now)).toBeUndefined();
  });
});

function weekly(cli: ReturnType<typeof fakeCli>) {
  return pressLimitReset({ bin: "claude", cwd: ".", env: {}, commit: () => { cli.log.push("commit"); return true; }, timings: TEST_TIMINGS, spawn: cli.spawn });
}

describe("the weekly press on a login with one-off resets", () => {
  it("enters the second wording once, after the record", async () => {
    const cli = fakeCli({ typed: () => ONE_OFF_MENU });
    await expect(weekly(cli)).resolves.toMatchObject({ kind: "entered", entered: true });
    expect(cli.log).toEqual(["/limit-reset", "commit", "\r", "kill"]);
  });

  it("waits out the busy panel rather than cancelling it", async () => {
    const answer = answeredWith("Session limit reset · your weekly limit still applies");
    const cli = fakeCli({ typed: () => ONE_OFF_MENU, entered: CHECKING, onEnter: () => { setTimeout(() => cli.show(answer), 100); } });
    await expect(weekly(cli)).resolves.toMatchObject({ kind: "entered", answer: expect.stringContaining("Session limit reset") });
    expect(cli.log).not.toContain("\x1b");
  });

  it("leaves a one-off reset's confirmation with Esc, and says what was offered", async () => {
    const cli = fakeCli({ typed: () => ONE_OFF_MENU, entered: confirmation("Fable", USE_BY) });
    await expect(weekly(cli)).resolves.toEqual({ kind: "one-off", entered: true, offer: { kind: "fable", useBy: USE_BY } });
    expect(cli.log).toEqual(["/limit-reset", "commit", "\r", "\x1b", "kill"]);
  });

  it("still says a one-off reset was offered when its confirmation cannot be read whole", async () => {
    const cli = fakeCli({ typed: () => ONE_OFF_MENU, entered: confirmation("monthly", USE_BY) });
    await expect(weekly(cli)).resolves.toEqual({ kind: "one-off", entered: true });
    expect([enters(cli.log), cli.log.includes("\x1b")]).toEqual([1, true]);
  });

  it("says the wording was not recognised, not that the command is missing", async () => {
    const cli = fakeCli({ typed: () => row("Spend a reset and carry on") });
    await expect(weekly(cli)).resolves.toEqual({ kind: "unrecognised", entered: false });
    expect([enters(cli.log), cli.log.includes("commit")]).toEqual([0, false]);
  });

  it("fails rather than saying not offered when no menu draws", async () => {
    const cli = fakeCli({ typed: () => menu("") });
    await expect(weekly(cli)).resolves.toEqual({ kind: "failed", entered: false });
    expect(enters(cli.log)).toBe(0);
  });
});

describe("a claim that starts late in the run", () => {
  const late = { ...TEST_TIMINGS, answerMs: 900, overallMs: 900, claimMs: 900 };
  /** How long the CLI is left running after the key that can spend a reset, when its answer never comes. */
  async function leftRunning(press: (spawn: ReturnType<typeof fakeCli>["spawn"]) => Promise<unknown>, cli: ReturnType<typeof fakeCli>, spentAt: () => number) {
    await press(cli.spawn);
    return Date.now() - spentAt();
  }

  it("is not cut off by the run's own limit, after Yes", async () => {
    let entered = 0;
    let at = 0;
    const cli = fakeCli({
      ...fable, entered: CHECKING, confirmed: RESETTING,
      onEnter: () => { if (++entered === 1) setTimeout(() => cli.show(fable.entered), 700); else at = Date.now(); },
    });
    const kept = await leftRunning((spawn) => dated(cli, { spawn, timings: late, confirm: wanting(cli) }), cli, () => at);
    expect([enters(cli.log), kept >= 700]).toEqual([2, true]);
  });

  it("is not cut off by the run's own limit, after the weekly reset's Enter", async () => {
    let at = 0;
    const cli = fakeCli({ typed: () => MENU, entered: RESETTING, onEnter: () => { at = Date.now(); } });
    const commit = () => { const until = Date.now() + 700; while (Date.now() < until) { /* a slow disk */ } return true; };
    const kept = await leftRunning((spawn) => pressLimitReset({ bin: "claude", cwd: ".", env: {}, commit, timings: late, spawn }), cli, () => at);
    expect([enters(cli.log), kept >= 700]).toEqual([1, true]);
  });
});

type Confirm = NonNullable<DatedPressInput["confirm"]>;
type Screens = NonNullable<Parameters<typeof fakeCli>[0]>;

function dated(cli: ReturnType<typeof fakeCli>, over: Partial<DatedPressInput> = {}) {
  return pressDatedReset({ bin: "claude", cwd: ".", env: {}, mayOpen: () => true, timings: TEST_TIMINGS, spawn: cli.spawn, ...over });
}

const wanting = (cli: ReturnType<typeof fakeCli>, over: Partial<Confirm> = {}): Confirm => ({
  accepts: () => true,
  commit: () => { cli.log.push("commit"); return true; },
  ...over,
});

const fable = { typed: () => ONE_OFF_MENU, entered: confirmation("Fable", USE_BY), confirmed: USED };
const offer = { kind: "fable", useBy: USE_BY };

describe("pressDatedReset", () => {
  it("opens the command, records the attempt, and says Yes exactly once", async () => {
    const cli = fakeCli(fable);
    await expect(dated(cli, { confirm: wanting(cli) })).resolves.toEqual({ kind: "entered", entered: true, offer });
    expect(cli.log).toEqual(["/limit-reset", "\r", "commit", "\r", "kill"]);
  });

  it("only reads what is offered when nothing is due, and leaves with Esc", async () => {
    const cli = fakeCli(fable);
    await expect(dated(cli)).resolves.toEqual({ kind: "offered", entered: false, offer });
    expect(cli.log).toEqual(["/limit-reset", "\r", "\x1b", "kill"]);
  });

  it("leaves a reset that is not the one wanted with Esc", async () => {
    const cli = fakeCli(fable);
    await expect(dated(cli, { confirm: wanting(cli, { accepts: () => false }) })).resolves.toEqual({ kind: "mismatch", entered: false, offer });
    expect(cli.log).toEqual(["/limit-reset", "\r", "\x1b", "kill"]);
  });

  it("does not answer when the attempt cannot be recorded", async () => {
    const cli = fakeCli(fable);
    await expect(dated(cli, { confirm: wanting(cli, { commit: () => false }) })).resolves.toEqual({ kind: "declined", entered: false });
    expect([enters(cli.log), cli.log.includes("\x1b")]).toEqual([1, true]);
  });

  it.each<[string, string[]]>([
    ["another kind", confirmation("weekly", USE_BY)],
    ["another date", confirmation("Fable", USE_BY + 86_400_000)],
    ["No highlighted", confirmation("Fable", USE_BY, "no")],
    ["another question", DIALOG],
  ])("does not say Yes when the screen shows %s after the record", async (_name, screen) => {
    const cli = fakeCli(fable);
    const commit = () => { setTimeout(() => cli.show(screen), 0); return true; };
    await expect(dated(cli, { confirm: wanting(cli, { commit }) })).resolves.toEqual({ kind: "needs-person", entered: false });
    expect([enters(cli.log), cli.log.includes("\x1b")]).toEqual([1, true]);
  });

  it.each<[string, string[]]>([
    ["No highlighted", confirmation("Fable", USE_BY, "no")],
    ["a confirmation it cannot read", confirmation("monthly", USE_BY)],
    ["another question", DIALOG],
  ])("answers %s with Esc and asks for a person", async (name, screen) => {
    const cli = fakeCli({ typed: () => ONE_OFF_MENU, entered: screen });
    // Only a question about using a reset is known to have used nothing.
    const weekly = name === "another question" ? { weekly: "uncertain" } : {};
    await expect(dated(cli, { confirm: wanting(cli) })).resolves.toEqual({ kind: "needs-person", entered: false, ...weekly });
    expect([enters(cli.log), cli.log.includes("commit"), cli.log.includes("\x1b")]).toEqual([1, false, true]);
  });

  it("does not open the command once the 5-hour window may no longer be open", async () => {
    const cli = fakeCli(fable);
    await expect(dated(cli, { mayOpen: () => false, confirm: wanting(cli) })).resolves.toEqual({ kind: "declined", entered: false });
    expect(enters(cli.log)).toBe(0);
  });

  it("does not say Yes once the 5-hour window may no longer be open", async () => {
    const cli = fakeCli(fable);
    let open = true;
    const confirm = wanting(cli, { commit: () => { open = false; return true; } });
    await expect(dated(cli, { mayOpen: () => open, confirm })).resolves.toEqual({ kind: "declined", entered: false });
    expect([enters(cli.log), cli.log.includes("\x1b")]).toEqual([1, true]);
  });

  it("never enters the weekly wording: there the command is not offering one-off resets", async () => {
    const cli = fakeCli({ typed: () => MENU });
    await expect(dated(cli)).resolves.toEqual({ kind: "not-offered", entered: false });
    expect(enters(cli.log)).toBe(0);
  });

  it.each<[string, "used" | "uncertain" | undefined]>([
    ["Session limit reset · next reset available Jan 5 · your weekly limit still applies", "used"],
    ["5-hour limit reset · next reset available Jan 5, 2027, 5:48pm · your weekly limit still applies", "used"],
    ["5-hour limit reset · your weekly limit still applies", "used"],
    ["A 5-hour limit reset isn't available right now.", undefined],
    ["5-hour limit reset isn't available right now", undefined],
    ["Your session limit resets at 5pm · nothing was used", undefined],
    ["Your 5-hour limit is already being reset · one moment", "uncertain"],
    ["Your earlier reset may still be going through · checking your limits now", "uncertain"],
    ["This reset isn't available any more · your earlier try may have gone through · checking your limits now", "uncertain"],
    ["All done, carry on", "uncertain"],
    ["No reset to use", undefined],
    ["You have a reset saved for when you reach a usage limit · run /limit-reset when you do", undefined],
    ["This limit may have lifted already · checking your limits now · run /limit-reset again in a moment to use your reset anyway", undefined],
    ["A different reset is on offer now · nothing was used · run /limit-reset again to use one", undefined],
    ["Your reset only works at a usage limit, and you're not at one now · nothing was used", undefined],
    ["Another reset was just started on your account · this one wasn't used · try again in a minute", undefined],
    ["Your Fable reset can't be used right now", undefined],
    ["Couldn't check for a reset right now · try again in a moment", undefined],
    ["Weekly reset used · available again Jan 5", undefined],
  ])("reads `%s` as the weekly reset %s", async (answer, weekly) => {
    const cli = fakeCli({ typed: () => ONE_OFF_MENU, entered: answeredWith(answer) });
    const result = await dated(cli, { confirm: wanting(cli) });
    expect([result.kind, "weekly" in result ? result.weekly : undefined, enters(cli.log)]).toEqual(["answered", weekly, 1]);
  });

  it.each<[string, Screens]>([
    ["the CLI goes on working", { entered: RESETTING }],
    ["the terminal breaks", { onEnter: () => { throw new Error("broken pipe"); } }],
  ])("cannot say nothing was used when %s after the command is entered", async (_name, screens) => {
    const cli = fakeCli({ typed: () => ONE_OFF_MENU, ...screens });
    await expect(dated(cli, { confirm: wanting(cli) })).resolves.toMatchObject({ entered: false, weekly: "uncertain" });
    expect(cli.log.at(-1)).toBe("kill");
  });

  it("reports what the command printed instead of asking", async () => {
    const cli = fakeCli({ typed: () => ONE_OFF_MENU, entered: answeredWith("No reset to use · you're not at a usage limit right now") });
    await expect(dated(cli, { confirm: wanting(cli) })).resolves.toEqual({ kind: "answered", entered: false, answer: expect.stringContaining("No reset to use") });
    expect(cli.log).toEqual(["/limit-reset", "\r", "kill"]);
  });

  it("reads the screen again, caught up, before the Enter that opens the command", async () => {
    const cli = fakeCli(fable);
    const mayOpen = () => { setTimeout(() => cli.show(DIALOG), 1); return true; };
    await expect(dated(cli, { mayOpen, confirm: wanting(cli) })).resolves.toEqual({ kind: "needs-person", entered: false });
    expect(enters(cli.log)).toBe(0);
  });

  it("fails, rather than saying not offered, when the menu is gone by the second look", async () => {
    const cli = fakeCli(fable);
    const mayOpen = () => { cli.show(menu("")); return true; };
    await expect(dated(cli, { mayOpen })).resolves.toEqual({ kind: "failed", entered: false });
    expect(enters(cli.log)).toBe(0);
  });

  it("counts a Yes with no readable answer as entered, and sends no third Enter", async () => {
    const cli = fakeCli({ ...fable, confirmed: RESETTING });
    await expect(dated(cli, { confirm: wanting(cli) })).resolves.toMatchObject({ kind: "entered", entered: true });
    expect(enters(cli.log)).toBe(2);
  });
});
