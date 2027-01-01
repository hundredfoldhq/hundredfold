/** How many code units two strings share from the start, or from the end, of at most `limit`. */
function shared(a: string, b: string, limit: number, from: 'start' | 'end'): number {
  const at = (text: string, k: number) => text[from === 'start' ? k : text.length - 1 - k]
  let count = 0
  while (count < limit && at(a, count) === at(b, count)) count++
  return count
}

/** Whether a cut at `at` would part the two halves of one character, as an emoji has. */
const parts = (text: string, at: number): boolean => {
  const before = text.charCodeAt(at - 1)
  const after = text.charCodeAt(at)
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff
}

/** The one stretch to replace to make `now` into `next`, never parting a character of either. */
export function textChange(now: string, next: string): { at: number; remove: number; insert: string } {
  const most = Math.min(now.length, next.length)
  let start = shared(now, next, most, 'start')
  if (parts(now, start) || parts(next, start)) start--
  let end = shared(now, next, most - start, 'end')
  if (parts(now, now.length - end) || parts(next, next.length - end)) end--
  return { at: start, remove: now.length - start - end, insert: next.slice(start, next.length - end) }
}
