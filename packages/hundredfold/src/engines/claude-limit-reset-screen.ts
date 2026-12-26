/**
 * Reading Claude Code's screen around `/limit-reset`. Pure, over a terminal viewport.
 *
 *     ────────────────────────────────
 *     ❯ /limit-reset
 *     ────────────────────────────────
 *       ❯ /limit-reset     Reset your 5-hour limit now and keep working; once a week, still counts toward your weekly limit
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

/**
 * Whether Enter would run `/limit-reset` and nothing else: the composer holds exactly the command, the menu under it
 * has that one row, highlighted, and the row names both the 5-hour and the weekly limit.
 */
export function offersLimitReset(viewport: readonly string[]): boolean {
  const composer = composerOf(viewport);
  if (!composer || composer.text !== LIMIT_RESET_COMMAND || showsDialog(viewport)) return false;
  const rows = viewport.slice(composer.bottom + 1).filter((row) => row.trim() !== "");
  if (rows.filter((row) => MENU_ROW.test(row)).length !== 1) return false;
  const description = menuDescription(rows);
  return description !== undefined && /5[- ]hour limit/i.test(description) && /weekly limit/i.test(description);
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

const STATED_DATE = /(?:next reset available|available again)\s+([a-z]{3,9})\s+(\d{1,2}),?\s+(?:(\d{4}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** A weekly reset comes back within a week; a date past this was misread. */
const FURTHEST_MS = 8 * 86_400_000;

/** `next reset available Jan 2, 2027, 12:51pm` (or `available again Dec 30, 4:52pm`), in this machine's time zone. */
export function statedNextAvailable(answer: string, now: number): number | undefined {
  const match = STATED_DATE.exec(answer);
  if (!match) return undefined;
  const [, monthName, day, year, hour, minute = "0", half] = match;
  const month = MONTHS.indexOf(monthName.slice(0, 3).toLowerCase());
  if (month < 0 || Number(hour) < 1 || Number(hour) > 12) return undefined;
  const hour24 = (Number(hour) % 12) + (half.toLowerCase() === "pm" ? 12 : 0);
  const thisYear = new Date(now).getFullYear();
  const years = year ? [Number(year)] : [thisYear, thisYear + 1];
  return years
    .map((y) => new Date(y, month, Number(day), hour24, Number(minute)).getTime())
    .find((at) => at > now && at - now <= FURTHEST_MS);
}
