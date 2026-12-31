/** What turned one sequence into another: the stretches that differ, everything between them being the same. */

export interface Hunk {
  a0: number
  a1: number
  b0: number
  b1: number
}

/** Past this many differences the whole middle is one replacement: still safe, since only what was read is removed. */
const MAX_EDITS = 2000

type Trace = Map<number, number>[]

/** Myers's search: how far along `a` each diagonal reaches after each number of edits. */
function search(a: readonly string[], b: readonly string[]): Trace | null {
  const trace: Trace = []
  let reach = new Map<number, number>([[1, 0]])
  for (let d = 0; d <= Math.min(a.length + b.length, MAX_EDITS); d++) {
    const next = new Map<number, number>()
    trace.push(next)
    for (let k = -d; k <= d; k += 2) {
      const x = step(reach, k, d)
      let end = x
      while (end < a.length && end - k < b.length && a[end] === b[end - k]) end++
      next.set(k, end)
      if (end >= a.length && end - k >= b.length) return trace
    }
    reach = next
  }
  return null
}

const comesDown = (reach: Map<number, number>, k: number, d: number): boolean =>
  k === -d || (k !== d && (reach.get(k - 1) ?? -1) < (reach.get(k + 1) ?? -1))

const step = (reach: Map<number, number>, k: number, d: number): number =>
  comesDown(reach, k, d) ? (reach.get(k + 1) ?? 0) : (reach.get(k - 1) ?? 0) + 1

/** The single edits of the shortest way, last first, as the positions each one consumes. */
function edits(trace: Trace, a: number, b: number): Hunk[] {
  const out: Hunk[] = []
  let [x, y] = [a, b]
  for (let d = trace.length - 1; d > 0; d--) {
    const reach = trace[d - 1]
    const down = comesDown(reach, x - y, d)
    const k = down ? x - y + 1 : x - y - 1
    const px = reach.get(k)!
    const py = px - k
    out.push(down ? { a0: px, a1: px, b0: py, b1: py + 1 } : { a0: px, a1: px + 1, b0: py, b1: py })
    ;[x, y] = [px, py]
  }
  return out
}

/** Joins hunks that touch. */
export function joined(hunks: Hunk[], near: (before: Hunk, after: Hunk) => boolean = () => false): Hunk[] {
  const out: Hunk[] = []
  for (const hunk of hunks) {
    const last = out.at(-1)
    if (last && ((last.a1 === hunk.a0 && last.b1 === hunk.b0) || near(last, hunk))) {
      last.a1 = hunk.a1
      last.b1 = hunk.b1
    } else out.push({ ...hunk })
  }
  return out
}

/** The stretch of each that is left when what they begin and end with alike is set aside. */
function differing(a: readonly string[], b: readonly string[]): { start: number; endA: number; endB: number } {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let [endA, endB] = [a.length, b.length]
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) [endA, endB] = [endA - 1, endB - 1]
  return { start, endA, endB }
}

export function diff(a: readonly string[], b: readonly string[]): Hunk[] {
  const { start, endA, endB } = differing(a, b)
  const [midA, midB] = [a.slice(start, endA), b.slice(start, endB)]
  if (!midA.length && !midB.length) return []
  const trace = midA.length && midB.length ? search(midA, midB) : null
  const whole = [{ a0: 0, a1: midA.length, b0: 0, b1: midB.length }]
  const found = trace ? edits(trace, midA.length, midB.length).reverse() : whole
  return joined(found.map((h) => ({ a0: h.a0 + start, a1: h.a1 + start, b0: h.b0 + start, b1: h.b1 + start })))
}

/** By the language's own rules, so that a script written without spaces is still cut into words. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" })
const tokensOf = (text: string): string[] => [...segmenter.segment(text)].map((found) => found.segment)

const offsets = (tokens: string[]): number[] => {
  const out = [0]
  for (const token of tokens) out.push(out.at(-1)! + token.length)
  return out
}

/** Takes off what both sides of a replacement begin and end with, never splitting a character in two. */
function narrowed(a: string, b: string, hunk: Hunk): Hunk {
  const [was, is] = [Array.from(a.slice(hunk.a0, hunk.a1)), Array.from(b.slice(hunk.b0, hunk.b1))]
  let head = 0
  while (head < was.length && head < is.length && was[head] === is[head]) head++
  let tail = 0
  while (tail < was.length - head && tail < is.length - head && was.at(-1 - tail) === is.at(-1 - tail)) tail++
  const units = (chars: string[]): number => chars.join("").length
  const lead = units(was.slice(0, head))
  const end = units(was.slice(was.length - tail))
  return { a0: hunk.a0 + lead, a1: hunk.a1 - end, b0: hunk.b0 + lead, b1: hunk.b1 - end }
}

/**
 * The stretches of two texts that differ, whole words at a time, in UTF-16 units. A change is never cut finer: what
 * somebody is typing but has not sent can then land beside a new word, and not inside it.
 */
export function textDiff(a: string, b: string): Hunk[] {
  const [left, right] = [tokensOf(a), tokensOf(b)]
  const [atA, atB] = [offsets(left), offsets(right)]
  // Words changed with only space between them are one change, or two writers' letters would interleave.
  const near = (before: Hunk, after: Hunk) => /^\s*$/.test(left.slice(before.a1, after.a0).join(""))
  return joined(diff(left, right), near).map((h) => ({ a0: atA[h.a0], a1: atA[h.a1], b0: atB[h.b0], b1: atB[h.b1] }))
}

/** For each unit of `a`, where it is in `b`, or -1. */
export function positions(a: string, b: string): number[] {
  const out = new Array<number>(a.length).fill(-1)
  let [x, y] = [0, 0]
  for (const hunk of [...textDiff(a, b).map((found) => narrowed(a, b, found)), { a0: a.length, a1: a.length, b0: b.length, b1: b.length }]) {
    while (x < hunk.a0) out[x++] = y++
    ;[x, y] = [hunk.a1, hunk.b1]
  }
  return out
}
