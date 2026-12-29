import type { PressInput, PressTimings } from "../claude-limit-reset-press.js";

/** A stand-in for Claude Code's terminal: it draws screens in answer to keys, and logs every key it is sent. */

const RULE = "─".repeat(200);
const box = (text: string, ...below: string[]) => ["Claude Code", "", RULE, `❯\u00a0${text}`, RULE, ...below];
export const IDLE = box("", "  ? for shortcuts");
export const MENU = box("/limit-reset", "  ❯ /limit-reset                Reset your 5-hour limit now and keep working; once a week, still counts toward your weekly limit");
export const NO_MATCH = box("/limit-reset", "  No commands match \"/limit-reset\"");
export const ANSWER = ["❯ /limit-reset", "  ⎿  Session limit reset · your weekly limit still applies", "", RULE, "❯\u00a0", RULE];
export const DIALOG = ["Choose one", "❯ 1. Yes", "  2. No", "Enter to confirm · Esc to cancel"];

export const TEST_TIMINGS: PressTimings = {
  startMs: 400, settleMs: 30, menuMs: 120, retryMs: 10, tries: 4, answerMs: 600, stillMs: 40, overallMs: 4_000, pollMs: 5,
};

interface Screens {
  start?: string[];
  typed?: () => string[];
  entered?: string[];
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
    else if (keys === "\r") { screens.onEnter?.(); show(screens.entered ?? ANSWER); }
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
