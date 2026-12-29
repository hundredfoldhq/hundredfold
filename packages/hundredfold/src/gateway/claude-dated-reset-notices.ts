import { KIND_LABELS, useByText, type Hold } from "../shared/claude-dated-reset-rules.js";
import type { DatedReset } from "../shared/claude-dated-reset-store.js";
import type { DatedPressResult } from "../engines/claude-limit-reset-press.js";
import { CLAUDE_USAGE_SETTINGS_URL } from "./claude-dated-reset-reminders.js";

/** What the operator is told of a one-off reset that automatic use took, could not take, or cost. */

export const described = (reset: DatedReset): string => `${KIND_LABELS[reset.kind]} limit reset (use by ${useByText(Date.parse(reset.useBy))})`;

export type Notice = "used" | "uncertain" | "needs-person";

export const NOTICES: Record<Notice, (reset: string, account: string) => string> = {
  used: (reset, account) => `Used the ${reset} on the Claude account "${account}".`,
  uncertain: (reset, account) => `Tried to use the ${reset} on the Claude account "${account}" and could not confirm it. It may or may not have been used, and it will not be tried again. Check ${CLAUDE_USAGE_SETTINGS_URL}.`,
  "needs-person": (reset, account) => `The ${reset} on the Claude account "${account}" is due, and Claude Code did not offer it as expected. It was not used. Use it at ${CLAUDE_USAGE_SETTINGS_URL}.`,
};

/** A due reset that could not be asked about, with its use-by date not yet close. */
export const blockedNotice = (reset: string, account: string, why: string): string =>
  `The ${reset} on the Claude account "${account}" is due, and it could not be used: ${why}. It will be tried again; you can also use it at ${CLAUDE_USAGE_SETTINGS_URL}.`;

/** A reset in its last stretch that automatic use is not taking, so that there is still time to take it by hand. */
export const heldBackNotice = (reset: string, account: string, why: string): string =>
  `The ${reset} on the Claude account "${account}" has not been used automatically: ${why}. Use it at ${CLAUDE_USAGE_SETTINGS_URL} now.`;

export const HOLD_REASONS: Record<Hold, string> = {
  "usage-unknown": "its usage could not be read",
  "five-hour-full": "the 5-hour limit is too full to open Claude Code's command safely",
  "needs-limit": "Claude Code says it can only be used once a limit is reached",
};

export const NOT_AS_EXPECTED = "/limit-reset did not come up as expected";

export const TOO_SLOW = "Claude Code took too long, so the usage read before it could no longer be relied on";

export const WEEKLY_IN_DOUBT = "opening Claude Code's command may already have used this week's 5-hour limit reset, so it is not opened again in this 5-hour window";
export const WEEKLY_UNREADABLE = "the record of the weekly 5-hour reset could not be read";
export const WEEKLY_HOLDS: readonly string[] = [WEEKLY_IN_DOUBT, WEEKLY_UNREADABLE];

/** Why a run for a due reset left it held. A run that used it, or left it to a person, says so otherwise. */
export const RUN_REASONS: Partial<Record<DatedPressResult["kind"], string>> = {
  "not-offered": "Claude Code does not offer /limit-reset for one-off resets on this login",
  unrecognised: NOT_AS_EXPECTED,
  failed: NOT_AS_EXPECTED,
  answered: "Claude Code did not offer it",
  declined: "the usage or the login changed while Claude Code was starting",
  mismatch: "Claude Code offered something else",
};

export const weeklySpentNotice: Record<"used" | "uncertain", (account: string) => string> = {
  used: (account) => `Opening /limit-reset for a one-off reset on the Claude account "${account}" used this week's 5-hour limit reset instead. The usage still counts towards the weekly limit.`,
  uncertain: (account) => `Opening /limit-reset for a one-off reset on the Claude account "${account}" may have used this week's 5-hour limit reset: what Claude Code showed was not expected. The command will not be opened again in this 5-hour window. Check ${CLAUDE_USAGE_SETTINGS_URL}.`,
};

/** Kept with a reset's delivered reminders, so that this is told of once. */
export const BLOCKED_KEY = "blocked";
