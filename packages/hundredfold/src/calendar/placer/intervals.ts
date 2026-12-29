/** Half-open `[start, end)` spans of epoch minutes. "Merged" means sorted and disjoint. */

export interface Span {
  start: number
  end: number
}

export function overlaps(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end
}

export function merge(spans: readonly Span[]): Span[] {
  const sorted = spans.filter((span) => span.end > span.start).sort((a, b) => a.start - b.start)
  const merged: Span[] = []
  for (const span of sorted) {
    const last = merged[merged.length - 1]
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end)
    else merged.push({ start: span.start, end: span.end })
  }
  return merged
}

/** Index of the first merged span ending after `min`. */
function firstAfter(spans: readonly Span[], min: number): number {
  let low = 0
  let high = spans.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (spans[middle].end <= min) low = middle + 1
    else high = middle
  }
  return low
}

/** Adds a span to a merged list in place, joining what it touches. */
export function insert(spans: Span[], span: Span): void {
  if (span.end <= span.start) return
  const from = firstAfter(spans, span.start - 1)
  let to = from
  let { start, end } = span
  while (to < spans.length && spans[to].start <= end) {
    start = Math.min(start, spans[to].start)
    end = Math.max(end, spans[to].end)
    to++
  }
  spans.splice(from, to - from, { start, end })
}

/** The parts of `span` inside merged `spans`. */
export function within(spans: readonly Span[], span: Span): Span[] {
  const found: Span[] = []
  for (let i = firstAfter(spans, span.start); i < spans.length && spans[i].start < span.end; i++) {
    found.push({ start: Math.max(spans[i].start, span.start), end: Math.min(spans[i].end, span.end) })
  }
  return found
}

// Plain loops: these run for every Todo in every pass, and `flatMap` costs several times as much.
export function subtract(spans: readonly Span[], cuts: readonly Span[]): Span[] {
  const rest: Span[] = []
  for (const span of spans) {
    let start = span.start
    for (let i = firstAfter(cuts, span.start); i < cuts.length && cuts[i].start < span.end; i++) {
      if (cuts[i].start > start) rest.push({ start, end: cuts[i].start })
      start = cuts[i].end
    }
    if (span.end > start) rest.push({ start, end: span.end })
  }
  return rest
}

export function intersect(spans: readonly Span[], others: readonly Span[]): Span[] {
  const found: Span[] = []
  for (const span of spans) {
    for (let i = firstAfter(others, span.start); i < others.length && others[i].start < span.end; i++) {
      found.push({ start: Math.max(others[i].start, span.start), end: Math.min(others[i].end, span.end) })
    }
  }
  return found
}

export function total(spans: readonly Span[]): number {
  return spans.reduce((sum, span) => sum + span.end - span.start, 0)
}

/** The parts of `span` outside merged `cuts`. */
export function without(span: Span, cuts: readonly Span[]): Span[] {
  return subtract([span], cuts)
}

/** True when merged `spans` cover the whole of `span`. */
export function covers(spans: readonly Span[], span: Span): boolean {
  return without(span, spans).length === 0
}
