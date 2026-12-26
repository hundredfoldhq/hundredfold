import { describe, expect, it } from "vitest";
import { limitResetAnswer, offersLimitReset, showsDialog, statedNextAvailable } from "../claude-limit-reset-screen.js";

/** Screens as Claude Code 2.1.358 draws them. */
const RULE = "─".repeat(200);
const HEADER = [" ▐▛███▛█   Claude Code v2.1.358", "▝▜██████▀  Opus · Claude Max", ""];
const ROW = "  ❯ /limit-reset                Reset your 5-hour limit now and keep working; once a week, still counts toward your weekly limit";
const box = (text: string, ...below: string[]) => [...HEADER, RULE, `❯\u00a0${text}`, RULE, ...below];
const answered = (answer: string) => [...HEADER, "❯ /limit-reset ", `  ⎿  ${answer}`, "", RULE, "❯\u00a0", RULE, "  ⏵⏵ auto mode on (shift+tab to cycle)"];
const TRUST = ["Do you trust the files in this folder?", "", "❯ 1. Yes, proceed", "  2. No, exit", "", "Enter to confirm · Esc to cancel"];

describe("offersLimitReset", () => {
  it("is the composer holding the command over its one menu row", () => {
    expect(offersLimitReset(box("/limit-reset", ROW))).toBe(true);
    expect(offersLimitReset(box("/limit-reset", "  ❯ /limit-reset      Reset your 5-hour limit now and keep working;", "                      once a week, still counts toward your weekly limit"))).toBe(true);
  });

  it.each<[string, string[]]>([
    ["no such command", box("/limit-reset", "  No commands match \"/limit-reset\"")],
    ["nothing under the composer", box("/limit-reset")],
    ["a composer holding more than the command", box("/limit-reset now", ROW)],
    ["a composer holding it twice", box("/limit-reset/limit-reset", ROW)],
    ["another command", box("/limit-reset", "  ❯ /limit-reset-all            Reset your 5-hour limit and weekly limit")],
    ["a second row", box("/limit-reset", ROW, "    /limits                     Show your weekly limit")],
    ["the row not highlighted", box("/limit-reset", ROW.replace("❯", " "))],
    ["a description without the weekly limit", box("/limit-reset", "  ❯ /limit-reset                Reset your 5-hour limit now")],
    ["a description without the 5-hour limit", box("/limit-reset", "  ❯ /limit-reset                Reset your weekly limit now")],
    ["no composer at all", [ROW]],
    ["a choice under it", box("/limit-reset", ROW, "  Enter to confirm · Esc to cancel")],
  ])("is not %s", (_name, screen) => {
    expect(offersLimitReset(screen)).toBe(false);
  });
});

describe("showsDialog", () => {
  it("sees a choice or a confirmation", () => {
    expect(showsDialog(TRUST)).toBe(true);
    expect(showsDialog(["This session belongs to another account", "❯ Exit Claude Code", "  Change login"])).toBe(true);
    expect(showsDialog(["What do you want to do?", "  Stop and wait", "Esc to cancel"])).toBe(true);
  });

  it("does not take the input box, the menu or the command's echo for one", () => {
    expect(showsDialog(box("Try \"fix the tests\""))).toBe(false);
    expect(showsDialog(box("/limit-reset", ROW))).toBe(false);
    expect(showsDialog(answered("A 5-hour limit reset isn't available right now."))).toBe(false);
    expect(showsDialog(box("", "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt"))).toBe(false);
  });
});

describe("limitResetAnswer", () => {
  it("is what stands under the command once nothing runs", () => {
    expect(limitResetAnswer(answered("Weekly reset used · available again Dec 30, 4:52pm"))).toBe("Weekly reset used · available again Dec 30, 4:52pm");
  });

  it("is nothing while the command is still running or has printed nothing", () => {
    expect(limitResetAnswer([...answered("…"), "  esc to interrupt"])).toBeUndefined();
    expect(limitResetAnswer(box(""))).toBeUndefined();
    expect(limitResetAnswer([...HEADER, "❯ /limit-reset", "✶ Working…", RULE, "❯", RULE])).toBeUndefined();
  });
});

describe("statedNextAvailable", () => {
  const now = new Date(2026, 11, 26, 12, 0).getTime();

  it("reads the date with a year, and without one, in this machine's zone", () => {
    expect(statedNextAvailable("Session limit reset · next reset available Jan 2, 2027, 12:52pm · your weekly limit still applies", now))
      .toBe(new Date(2027, 0, 2, 12, 52).getTime());
    expect(statedNextAvailable("Weekly reset used · available again Dec 30, 4pm", now)).toBe(new Date(2026, 11, 30, 16, 0).getTime());
    expect(statedNextAvailable("available again Jan 1, 12:05am", now)).toBe(new Date(2027, 0, 1, 0, 5).getTime());
  });

  it("reads nothing into other wording, a past date or one over a week off", () => {
    for (const answer of ["Couldn't reset your session limit right now", "available again soon", "available again Dec 20, 4pm", "available again Feb 1, 4pm", "available again Dec 30, 14pm"]) {
      expect(statedNextAvailable(answer, now)).toBeUndefined();
    }
  });
});
