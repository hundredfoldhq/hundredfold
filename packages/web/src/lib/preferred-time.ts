/* A preferred time (plan call G10.5): a time of day the calendar aims a Todo's block at, and how far from it the block may start.
 * The gateway holds the flex in minutes, with 1440 for any time that day. */

export const ANY_TIME_FLEX = 1440
export const DEFAULT_FLEX = 60
/** What an any-time preference is stored with, as the gateway keeps a time of day beside every flex: it is never read or shown. */
export const ANY_TIME_CLOCK = "00:00"

/** Any time that day has no time of day: the clock a Todo holds with it is not one. */
export const isAnyTime = (minutes: number | null | undefined): boolean => minutes === ANY_TIME_FLEX

/** The four ways it may move, as the editors offer them. */
export const FLEX_CHOICES: ReadonlyArray<{ minutes: number; label: string; words: string }> = [
  { minutes: 30, label: "30 minutes", words: "give or take 30 minutes" },
  { minutes: 60, label: "1 hour", words: "give or take 1 hour" },
  { minutes: 120, label: "2 hours", words: "give or take 2 hours" },
  { minutes: ANY_TIME_FLEX, label: "Any time that day", words: "any time that day" },
]

/** "give or take 1 hour", or "any time that day". */
export const flexWords = (minutes: number | null | undefined): string =>
  (FLEX_CHOICES.find((choice) => choice.minutes === minutes) ?? FLEX_CHOICES[1]!).words

/** "around 12:30, give or take 1 hour": the whole of a Todo's preference; "any time that day" has no clock to name. */
export const preferredWords = (time: string, minutes: number | null | undefined): string =>
  (isAnyTime(minutes) ? flexWords(minutes) : `around ${time}, ${flexWords(minutes)}`)

/** The Todo's time as a row of the Schedule group reads it. */
export const preferredValue = (time: string | null | undefined, minutes: number | null | undefined): string => {
  if (!time) return "None"
  return isAnyTime(minutes) ? "Any time that day" : preferredWords(time, minutes)
}
