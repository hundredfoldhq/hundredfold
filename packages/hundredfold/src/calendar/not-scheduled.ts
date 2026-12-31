/**
 * Why a Todo has no time on the calendar, in words (plan call C62). One list serves the Todo's page and the agent tool, so
 * the two never say it differently. The placer's own reasons (`UnplacedWhy`) are a part of it.
 */

export type NotScheduledWhy =
  | "auto_off"
  | "calendar_off"
  | "sprint_not_started"
  | "needs_estimate"
  | "no_free_time"
  | "beyond_horizon"
  | "no_schedule"
  | "no_single_slot"
  | "waiting_for_order"
  | "waiting";

/** A reason, as the end of "Not scheduled: …". */
export const NOT_SCHEDULED_WORDS: Readonly<Record<NotScheduledWhy, string>> = {
  auto_off: "Auto-schedule is off",
  calendar_off: "the calendar is turned off",
  sprint_not_started: "its sprint hasn't started",
  needs_estimate: "it needs an estimate",
  no_free_time: "no free time before the plan ends",
  beyond_horizon: "not planned yet: it is due after the plan ends",
  no_schedule: "its schedule has no hours",
  no_single_slot: "no single slot is long enough",
  waiting: "it is being planned now",
  /** Said with the names of what it waits for where the reader is told them (planned.ts). */
  waiting_for_order: "waiting for another Todo",
};

/**
 * The reasons that are about the Todo and nothing else, which anyone who may read the Todo may be told. The rest say
 * something of the calendar's owner (their time, their settings) and go only to a reader of that calendar.
 */
export const OWN_REASONS: ReadonlySet<NotScheduledWhy> = new Set<NotScheduledWhy>(["auto_off", "sprint_not_started", "needs_estimate"]);

export const isNotScheduledWhy = (value: unknown): value is NotScheduledWhy =>
  typeof value === "string" && Object.hasOwn(NOT_SCHEDULED_WORDS, value);

/** The words of a reason the placer gave, or its name spelt out when this version does not know it. */
export function whyText(why: unknown): string {
  return isNotScheduledWhy(why) ? NOT_SCHEDULED_WORDS[why] : String(why).replace(/_/g, " ");
}
