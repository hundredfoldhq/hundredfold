import { readBounds } from "../model"
import { addDays } from "../time"

/* Which days each read of the Agenda covers. The first is `readBounds(today)`, which Day and Week read too, so they share it; the
 * others follow on from its last day, up to a page at a time, and stop about six months from today. */

/** The most days a page after the first covers, inside what one read may (`MAX_READ_DAYS`). */
export const PAGE_DAYS = 40

/** How far ahead the list goes: about six months. */
export const AGENDA_DAYS = 183

const first = (today: string) => readBounds(today)

/** The days page `index` reads, both included, or undefined past the last page. */
export function pageBounds(today: string, index: number): { from: string; to: string } | undefined {
  if (index === 0) return first(today)
  const from = addDays(first(today).to, 1 + (index - 1) * PAGE_DAYS)
  const end = addDays(today, AGENDA_DAYS)
  if (from > end) return undefined
  const to = addDays(from, PAGE_DAYS - 1)
  return { from, to: to > end ? end : to }
}

/** How many pages there are in all. */
export function pageCount(today: string): number {
  let count = 1
  while (pageBounds(today, count)) count += 1
  return count
}

/** The last day the pages read, and so the last the list may show. */
export const lastDayOf = (today: string): string => addDays(today, AGENDA_DAYS)

/** Where Next and Previous go from the day at the top of the list: seven days on, or back as far as today. Next says what it goes on from (`after`):
 *  days with nothing on them share a line, which may hold the day seven on as well, and Next has to leave it. */
export function agendaStep(top: string, by: 1 | -1, today: string): { anchor: string; after?: string } {
  const anchor = addDays(top, 7 * by)
  return by === 1 ? { anchor, after: top } : { anchor: anchor < today ? today : anchor }
}

/** How many pages hold `day`, so the list can be taken to it. */
export function pagesFor(today: string, day: string): number {
  const total = pageCount(today)
  for (let index = 0; index < total; index += 1) if (pageBounds(today, index)!.to >= day) return index + 1
  return total
}
