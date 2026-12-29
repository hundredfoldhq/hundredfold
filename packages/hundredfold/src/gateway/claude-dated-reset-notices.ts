import { KIND_LABELS, useByText, type Hold } from "../shared/claude-dated-reset-rules.js";
import type { DatedReset } from "../shared/claude-dated-reset-store.js";
import type { DatedPressResult } from "../engines/claude-limit-reset-press.js";
import { CLAUDE_USAGE_SETTINGS_URL } from "./claude-dated-reset-reminders.js";

/** What the operator is told of a one-off reset that automatic use took, could not take, or cost. */

export const described = (reset: DatedReset): string => `${KIND_LABELS[reset.kind]} limit reset (use by ${useByText(Date.parse(reset.useBy))})`;

export type Notice = "used" | "uncertain" | "needs-person" | "blocked";

export const NOTICES: Record<Notice, (reset: string, account: string) => string> = {
  used: (reset, account) => `Used the ${reset} on the Claude account "${account}".`,
  uncertain: (reset, account) => `Tried to use the ${reset} on the Claude account "${account}" and could not confirm it. It may or may not have been used, and it will not be tried again. Check ${CLAUDE_USAGE_SETTINGS_URL}.`,
  "needs-person": (reset, account) => `The ${reset} on the Claude account "${account}" is due, and Claude Code did not offer it as expected. It was not used. Use it at ${CLAUDE_USAGE_SETTINGS_URL}.`,
  blocked: (reset, account) => `The ${reset} on the Claude account "${account}" is due, and it could not be used: /limit-reset did not come up as expected. It will be tried again; you can also use it at ${CLAUDE_USAGE_SETTINGS_URL}.`,
};

/** A reset in its last stretch that automatic use is not taking, so that there is still time to take it by hand. */
export const heldBackNotice = (reset: string, account: string, why: string): string =>
  `The ${reset} on the Claude account "${account}" has not been used automatically: ${why}. Use it at ${CLAUDE_USAGE_SETTINGS_URL} now.`;

export const HOLD_REASONS: Record<Hold, string> = {
  "usage-unknown": "its usage could not be read",
  "five-hour-full": "the 5-hour limit is too full to open Claude Code's command safely",
  "needs-limit": "Claude Code says it can only be used once a limit is reached",
};

const NOT_AS_EXPECTED = "/limit-reset did not come up as expected";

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
  uncertain: (account) => `Opening /limit-reset for a one-off reset on the Claude account "${account}" may have used this week's 5-hour limit reset: what Claude Code showed was not expected. It will not be tried again in this 5-hour window. Check ${CLAUDE_USAGE_SETTINGS_URL}.`,
};

/** Kept with a reset's delivered reminders, so that each of these is told of once. */
export const BLOCKED_KEY = "blocked";
export const HELD_BACK_KEY = "held-back";
