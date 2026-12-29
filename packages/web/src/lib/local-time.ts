/* Times and days as the reader's browser writes them: "5:39 PM" and "Mar 9" in US English, "17:39" and "9 Mar" in British.
 * `locale` is for tests; without it the browser's own is used. */

/** The locale's own short time: asking for a numeric hour instead gives British English "9:05" for its "09:05". */
export function localTime(at: Date, locale?: string): string {
  return at.toLocaleTimeString(locale, { timeStyle: 'short' })
}

export function localDay(at: Date, locale?: string): string {
  return at.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
}
