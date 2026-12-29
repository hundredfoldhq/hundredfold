import type { DatedResetKind } from "../shared/claude-dated-reset-store.js";
/**
 * Reading Claude Code's screen around `/limit-reset`. Pure, over a terminal viewport.
 *
 *     ────────────────────────────────
 *     ❯ /limit-reset
 *     ────────────────────────────────
 *       ❯ /limit-reset     Reset your 5-hour limit now and keep working; once a week, still counts toward your weekly limit
 *
 * Where Anthropic has switched on one-off resets for the login, the row reads differently and the command can ask
 * before it uses one:
 *
 *       Use a Fable reset?
 *       Refills your Fable and 5-hour limits now · …
 *       1 Fable reset left · use by Dec 30, 10:29am
 *       ❯ Yes, use my Fable reset
 *         No, keep it
 *       enter to confirm · esc to cancel
 *
 * Captured on Claude Code 2.1.358. Much of the wording comes from Anthropic's server, so everything here reads the
 * cautious way: an unfamiliar screen is one to leave alone, and no text on it is proof that a reset happened.
 */

export const LIMIT_RESET_COMMAND = "/limit-reset";

const RULE = /^\s*─{20,}\s*$/;
const PROMPT_LINE = /^❯/;
/** The footer every choice and confirmation screen carries. The idle and busy footers have none of these. */
const DIALOG_FOOTER = /\b(enter to (confirm|continue|select|submit|choose)|esc to (cancel|exit|go back|close|reject|dismiss|keep))\b/i;
/** A highlighted option. The composer is told apart by where it is; a slash command (the echo, a menu row) by its slash. */
const HIGHLIGHTED = /^\s*❯\s*(.*)$/;
const MENU_ROW = /^\s*(❯\s*)?\/\S/;
const BUSY = /esc to interrupt/i;

interface Composer {
  text: string;
  /** Viewport rows of the box: the top rule, the prompt line and the bottom rule. */
  top: number;
  bottom: number;
}

/** The input box: the last pair of rules with a single `❯` line between them. */
export function composerOf(viewport: readonly string[]): Composer | undefined {
  for (let bottom = viewport.length - 1; bottom >= 2; bottom -= 1) {
    const line = viewport[bottom - 1];
    if (!RULE.test(viewport[bottom]) || !PROMPT_LINE.test(line) || !RULE.test(viewport[bottom - 2])) continue;
    return { text: line.slice(1).trim(), top: bottom - 2, bottom };
  }
  return undefined;
}

/** Whether anything on screen offers a choice or asks for a confirmation. */
export function showsDialog(viewport: readonly string[]): boolean {
  const composer = composerOf(viewport);
  return viewport.some((line, row) => {
    if (DIALOG_FOOTER.test(line)) return true;
    if (composer && row > composer.top && row < composer.bottom) return false;
    const option = HIGHLIGHTED.exec(line)?.[1];
    return option !== undefined && !option.startsWith("/");
  });
}

/** The menu row's description, with the lines it wrapped onto, or undefined when the row is not exactly the command's. */
function menuDescription(rows: readonly string[]): string | undefined {
  const match = /^(\s*❯\s*\/limit-reset\s{2,})(\S.*)$/.exec(rows[0] ?? "");
  if (!match) return undefined;
  const column = match[1].length;
  const rest = rows.slice(1);
  const end = rest.findIndex((row) => row.length - row.trimStart().length < column);
  return [match[2], ...rest.slice(0, end < 0 ? rest.length : end)].map((part) => part.trim()).join(" ");
}

/** The whole of the row where one-off resets are switched on, compared without case or spacing. */
const ONE_OFF_ROW = "use an available limit reset and keep working";
const COMMAND_ROW = /^\s*(❯\s*)?\/limit-reset(\s|$)/;
const NO_COMMAND = /No commands match/i;

/**
 * What the menu under the typed command says:
 * - `weekly`: the weekly reset's row, which names both the 5-hour and the weekly limit;
 * - `one-off`: the row of a login that has one-off resets switched on;
 * - `unrecognised`: the command's row is there, not alone and highlighted, or in words not known here;
 * - `missing`: a menu without the command.
 * Undefined when the composer does not hold exactly the command, a dialog is up, or no menu has drawn.
 */
export type MenuRowKind = "weekly" | "one-off" | "unrecognised" | "missing";

export function menuRow(viewport: readonly string[]): MenuRowKind | undefined {
  const composer = composerOf(viewport);
  if (!composer || composer.text !== LIMIT_RESET_COMMAND || showsDialog(viewport)) return undefined;
  const rows = viewport.slice(composer.bottom + 1).filter((row) => row.trim() !== "");
  if (!rows.some((row) => COMMAND_ROW.test(row))) {
    return rows.some((row) => MENU_ROW.test(row) || NO_COMMAND.test(row)) ? "missing" : undefined;
  }
  return rows.filter((row) => MENU_ROW.test(row)).length === 1 ? rowKind(menuDescription(rows)) : "unrecognised";
}

function rowKind(description: string | undefined): MenuRowKind {
  if (description === undefined) return "unrecognised";
  if (/5[- ]hour limit/i.test(description) && /weekly limit/i.test(description)) return "weekly";
  return description.toLowerCase().replace(/\s+/g, " ").trim() === ONE_OFF_ROW ? "one-off" : "unrecognised";
}

/** Whether Enter would run `/limit-reset` and nothing else, in one of the two wordings known. */
export function offersLimitReset(viewport: readonly string[]): boolean {
  const row = menuRow(viewport);
  return row === "weekly" || row === "one-off";
}

/** A one-off reset as the confirmation states it: its kind, and the instant it must be used by. */
export interface ResetOffer {
  kind: DatedResetKind;
  useBy: number;
}

export interface ResetConfirmation {
  offer: ResetOffer;
  /** Whether the highlighted option is the one that uses the reset. */
  yes: boolean;
}

/** Each kind's name in the title and the options, and in the count line. */
const KINDS: ReadonlyArray<{ kind: DatedResetKind; name: string; counted: string }> = [
  { kind: "five_hour", name: "5-hour", counted: "five-hour" },
  { kind: "weekly", name: "weekly", counted: "weekly" },
  { kind: "full", name: "full", counted: "full" },
  { kind: "fable", name: "Fable", counted: "Fable" },
];
const CONFIRM_FOOTER = /^\s*enter to confirm · esc to cancel\s*$/i;
const KEEP = /^\s*(❯\s*)?No, keep it\s*$/;
const ANY_TITLE = /^\s*Use a .+ reset\?\s*$/;

/** The one line that matches, or undefined when none or several do. */
function only(rows: readonly string[], pattern: RegExp): RegExpExecArray | undefined {
  const found = rows.map((row) => pattern.exec(row)).filter((match) => match !== null);
  return found.length === 1 ? found[0] : undefined;
}

/** The use-by instant of the one title and count line that name this kind. */
function statedUseBy(rows: readonly string[], { name, counted }: (typeof KINDS)[number], now: number): number | undefined {
  if (!only(rows, new RegExp(`^\\s*Use a ${name} reset\\?\\s*$`))) return undefined;
  const count = only(rows, new RegExp(`^\\s*\\d+ ${counted} resets? left · use by (.+?)\\s*$`));
  return count ? statedInstant(count[1], now, FURTHEST_USE_BY_MS) : undefined;
}

/** The two options above the footer: the kind the first names, and whether it alone is highlighted. */
function options(rows: readonly string[]): { name: string; yes: boolean } | undefined {
  const [first = "", second = "", footer = ""] = rows.slice(-3);
  const match = /^\s*(❯\s*)?Yes, use my (.+) reset\s*$/.exec(first);
  if (!match || !CONFIRM_FOOTER.test(footer) || !KEEP.test(second)) return undefined;
  return { name: match[2], yes: !!match[1] && !second.includes("❯") };
}

/** The confirmation whole: title, count line, both options and footer, all naming one kind of reset. */
export function resetConfirmation(viewport: readonly string[], now: number): ResetConfirmation | undefined {
  const rows = viewport.filter((row) => row.trim() !== "");
  const chosen = options(rows);
  const named = KINDS.find((entry) => entry.name === chosen?.name);
  if (!chosen || !named) return undefined;
  const useBy = statedUseBy(rows.slice(0, -3), named, now);
  return useBy === undefined ? undefined : { offer: { kind: named.kind, useBy }, yes: chosen.yes };
}

/** Whether the screen asks to use a reset at all, however little of it can be read. */
export function asksToUseAReset(viewport: readonly string[]): boolean {
  return viewport.some((row) => ANY_TITLE.test(row)) && viewport.some((row) => KEEP.test(row));
}

/**
 * Claude Code's own wording (2.1.358) for answers that say no reset was used. An answer that says one may still be going
 * through is not here, on purpose.
 */
const NOTHING_USED: readonly RegExp[] = [
  /nothing (was used|changed)|this one wasn.t used/i,
  /no reset to use|reset saved for when you reach a usage limit|may have lifted already|none of your resets refill/i,
  /can.t be used (right now|for this limit)|reset isn.t available right now|couldn.t check for a reset|with this login/i,
  /weekly reset used · available again/i,
];

/**
 * The weekly reset's own success line: Claude Code's wording (2.1.358), and the one Anthropic's server can put in its
 * place. Only as the whole first part of the answer: "A 5-hour limit reset isn't available right now" is a refusal.
 */
const WEEKLY_USED = /^(5-hour|session) limit reset\s*(·|$)/i;

/**
 * What an answer printed where a question was expected says of the weekly reset, which the command can spend without
 * asking: nothing (undefined), that it was used, or neither.
 */
export function weeklySpentBy(answer: string): "used" | "uncertain" | undefined {
  if (WEEKLY_USED.test(answer)) return "used";
  return NOTHING_USED.some((pattern) => pattern.test(answer)) ? undefined : "uncertain";
}

const WORKING = /^\s*\S+\s+(Checking for a reset|Resetting your limits)…\s*$/;

/** The command's own panel while it is busy. It carries `esc to cancel` but asks nothing. */
export function resetInProgress(viewport: readonly string[]): boolean {
  const at = viewport.findIndex((row) => WORKING.test(row));
  if (at < 0 || viewport.slice(at).some((row) => /^\s*❯/.test(row))) return false;
  return viewport.slice(0, at).some((row) => row.trim() === "Limit reset");
}

/** What the command printed under its echo, once nothing is running any more; undefined until then. */
export function limitResetAnswer(viewport: readonly string[]): string | undefined {
  const composer = composerOf(viewport);
  if (!composer || viewport.some((line) => BUSY.test(line))) return undefined;
  const above = viewport.slice(0, composer.top);
  const echo = above.map((line) => line.trim().replace(/\s+/g, " ")).lastIndexOf(`❯ ${LIMIT_RESET_COMMAND}`);
  if (echo < 0 || !above[echo + 1]?.trim().startsWith("⎿")) return undefined;
  const after = above.slice(echo + 1);
  const end = after.findIndex((line) => line.trim() === "");
  return after.slice(0, end < 0 ? after.length : end).map((line) => line.replace("⎿", "").trim()).join(" ");
}

const DATE = String.raw`([a-z]{3,9})\s+(\d{1,2}),?\s+(?:(\d{4}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)`;
const STATED_DATE = new RegExp(String.raw`(?:next reset available|available again)\s+` + DATE, "i");
const WHOLE_DATE = new RegExp(`^${DATE}$`, "i");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A weekly reset comes back within a week; a date past this was misread. */
const FURTHEST_MS = 8 * 86_400_000;

/** A one-off reset's use-by date further off than this was misread. */
const FURTHEST_USE_BY_MS = 400 * 86_400_000;

function monthIndex(name: string): number {
  return MONTHS.indexOf(name.slice(0, 3).toLowerCase());
}

/** The date's next occurrence after `now`, in this machine's time zone, when it is no further off than `furthest`. */
function upcoming(year: string | undefined, now: number, furthest: number, at: (year: number) => number): number | undefined {
  const thisYear = new Date(now).getFullYear();
  const years = year ? [Number(year)] : [thisYear, thisYear + 1];
  return years.map(at).find((instant) => instant > now && instant - now <= furthest);
}

function instantOf(match: RegExpExecArray, now: number, furthest: number): number | undefined {
  const [, monthName, day, year, hour, minute = "0", half] = match;
  const month = monthIndex(monthName);
  if (month < 0 || Number(hour) < 1 || Number(hour) > 12) return undefined;
  const hour24 = (Number(hour) % 12) + (half.toLowerCase() === "pm" ? 12 : 0);
  return upcoming(year, now, furthest, (y) => new Date(y, month, Number(day), hour24, Number(minute)).getTime());
}

/** `Dec 30, 10:29am`, with a year when it is not this one. */
function statedInstant(text: string, now: number, furthest: number): number | undefined {
  const match = WHOLE_DATE.exec(text);
  return match ? instantOf(match, now, furthest) : undefined;
}

/** `next reset available Jan 2, 2027, 12:51pm` (or `available again Dec 30, 4:52pm`), in this machine's time zone. */
export function statedNextAvailable(answer: string, now: number): number | undefined {
  const match = STATED_DATE.exec(answer);
  return match ? instantOf(match, now, FURTHEST_MS) : undefined;
}

const SAVED_FOR_A_LIMIT = /saved for when you reach a (?:usage )?limit\b.*\buse by ([a-z]{3,9})\s+(\d{1,2})(?:,?\s+(\d{4}))?/i;

/**
 * For `You have a reset saved for when you reach a usage limit · … · use by Dec 30`: an instant on that day. The
 * answer names no kind and no time.
 */
export function savedForALimitDay(answer: string, now: number): number | undefined {
  const match = SAVED_FOR_A_LIMIT.exec(answer);
  const month = match ? monthIndex(match[1]) : -1;
  // To the end of the day, so that today's date is not taken for next year's.
  return match && month >= 0
    ? upcoming(match[3], now, FURTHEST_USE_BY_MS, (year) => new Date(year, month, Number(match[2]), 23, 59).getTime())
    : undefined;
}
