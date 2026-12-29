import type { PressInput, PressTimings } from "../claude-limit-reset-press.js";

/** A stand-in for Claude Code's terminal: it draws screens in answer to keys, and logs every key it is sent. */

const RULE = "─".repeat(200);
const box = (text: string, ...below: string[]) => ["Claude Code", "", RULE, `❯\u00a0${text}`, RULE, ...below];
export const IDLE = box("", "  ? for shortcuts");
export const MENU = box("/limit-reset", "  ❯ /limit-reset                Reset your 5-hour limit now and keep working; once a week, still counts toward your weekly limit");
export const NO_MATCH = box("/limit-reset", "  No commands match \"/limit-reset\"");
export const ANSWER = ["❯ /limit-reset", "  ⎿  Session limit reset · your weekly limit still applies", "", RULE, "❯\u00a0", RULE];
export const DIALOG = ["Choose one", "❯ 1. Yes", "  2. No", "Enter to confirm · Esc to cancel"];

/* One-off resets, as Claude Code 2.1.358 drew them against a stand-in server. */

export const ONE_OFF_MENU = box("/limit-reset", "  ❯ /limit-reset                Use an available limit reset and keep working");
export const CHECKING = ["❯ /limit-reset", "  Limit reset", "  ✽ Checking for a reset…", "  esc to cancel"];
export const RESETTING = ["❯ /limit-reset", "  Limit reset", "  ✶ Resetting your limits…", "  This usually takes a few seconds."];

const COUNTED: Record<string, string> = { "5-hour": "five-hour" };

/** An instant as Claude Code states it, in this machine's time zone: `Dec 30, 2026, 10:29am`. */
export function stated(ms: number): string {
  const at = new Date(ms);
  const clock = `${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")}${at.getHours() < 12 ? "am" : "pm"}`;
  return `${at.toLocaleString("en-US", { month: "short" })} ${at.getDate()}, ${at.getFullYear()}, ${clock}`;
}

/** The confirmation; `name` is `5-hour`, `weekly`, `full` or `Fable`. `highlight`: which option is marked. */
export function confirmation(name: string, useBy: number, highlight: "yes" | "no" = "yes"): string[] {
  const mark = (option: "yes" | "no") => (highlight === option ? "❯ " : "  ");
  return [
    "❯ /limit-reset", "", RULE, `  Use a ${name} reset?`, "",
    "  You still have 20% of your weekly limit left — use it anyway?",
    "  Refills your limits now · your weekly reset day stays Jan 1, 2027, 12:28pm",
    `  1 ${COUNTED[name] ?? name} reset left · use by ${stated(useBy)}`, "",
    `  ${mark("yes")}Yes, use my ${name} reset`, `  ${mark("no")}No, keep it`, "", "  enter to confirm · esc to cancel",
  ];
}

export const answeredWith = (answer: string) => ["❯ /limit-reset", `  ⎿  ${answer}`, "", RULE, "❯\u00a0", RULE];
export const USED = answeredWith("Fable reset used · what Fable used is back in your weekly limit · no Fable resets left");

export const TEST_TIMINGS: PressTimings = {
  startMs: 400, settleMs: 30, menuMs: 120, retryMs: 10, tries: 4, answerMs: 600, stillMs: 40, overallMs: 4_000, claimMs: 0, pollMs: 5,
};

interface Screens {
  start?: string[];
  typed?: () => string[];
  entered?: string[];
  /** Shown on a second Enter, which only a one-off reset's confirmation is given. */
  confirmed?: string[];
  exitAtStart?: boolean;
  /** Called as Enter arrives. */
  onEnter?: () => void;
}

export function fakeCli(screens: Screens = {}) {
  const log: string[] = [];
  const args: string[] = [];
  let data: (chunk: string) => void = () => {};
  let exit: () => void = () => {};
  const show = (lines: string[]) => data(`\x1b[2J\x1b[H${lines.join("\r\n")}`);
  const onKeys = (keys: string) => {
    log.push(keys);
    if (keys === "/limit-reset") show((screens.typed ?? (() => MENU))());
    else if (keys === "\x15") show(IDLE);
    else if (keys === "\r") {
      screens.onEnter?.();
      show((log.filter((entry) => entry === "\r").length > 1 ? screens.confirmed : screens.entered) ?? ANSWER);
    }
  };
  const spawn = ((_command: string, argv: string[] | string) => {
    args.push(...(Array.isArray(argv) ? argv : [argv]));
    return {
      pid: 1,
      write: onKeys,
      kill: () => { log.push("kill"); },
      onData: (listener: (chunk: string) => void) => {
        data = listener;
        queueMicrotask(() => (screens.exitAtStart ? exit() : show(screens.start ?? IDLE)));
      },
      onExit: (listener: () => void) => { exit = listener; },
    };
  }) as unknown as NonNullable<PressInput["spawn"]>;
  return { spawn, log, args, show };
}
