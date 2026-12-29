/* A small fuzzy matcher for the command list, in the manner of VS Code's: the
 * query's characters must appear in the text in order, and the match that reads
 * most like what was typed wins — characters that run together, and characters
 * that start a word, score above characters scattered through the middle of one.
 * It lives in the palette's lazy chunk, so it costs nothing until the palette
 * opens. */

export interface FuzzyMatch {
  score: number
  /** Indices into the text of the matched characters, ascending: what to highlight. */
  positions: number[]
}

const MATCH = 1
const CONSECUTIVE = 5
const WORD_START = 8
const TEXT_START = 6
const CASE_EXACT = 0.5
const GAP = 0.2

const SEPARATOR = /[\s:._/\\-]/

function startsWord(text: string, index: number): boolean {
  if (index === 0) return true
  const before = text[index - 1]
  if (SEPARATOR.test(before)) return true
  // camelCase and digit boundaries: "newChat" → "Chat" starts a word.
  const here = text[index]
  return before === before.toLowerCase() && here !== here.toLowerCase()
}

const NONE = Number.NEGATIVE_INFINITY

interface Row {
  /** score[j]: the top score with this word's character placed at text[j]. */
  score: number[]
  /** from[j]: where the previous character sat on that best path. */
  from: number[]
}

/** What placing a character at text[j] is worth by itself. */
function placed(word: string, text: string, i: number, j: number): number {
  let own = MATCH
  if (text[j] === word[i]) own += CASE_EXACT
  if (startsWord(text, j)) own += WORD_START
  if (j === 0) own += TEXT_START
  return own
}

/** The best way to arrive at text[j] from the previous character's row: right
 *  next to it (which pays the run bonus) or after a gap (which pays by length).
 *  `gapBest` is the best earlier placement with its gap penalty not yet taken. */
function arrive(prev: number[], j: number, gapBest: number, gapAt: number): { score: number; from: number } | null {
  let top = NONE
  let from = -1
  if (j >= 1 && prev[j - 1] > NONE) {
    top = prev[j - 1] + CONSECUTIVE
    from = j - 1
  }
  const gapped = gapBest - (j - 1) * GAP
  if (gapBest > NONE && gapped > top) {
    top = gapped
    from = gapAt
  }
  return from === -1 ? null : { score: top, from }
}

function fillRow(word: string, text: string, i: number, prev: number[] | null): Row {
  const lowerWord = word.toLowerCase()
  const lowerText = text.toLowerCase()
  const score = new Array<number>(text.length).fill(NONE)
  const from = new Array<number>(text.length).fill(-1)
  let gapBest = NONE
  let gapAt = -1
  for (let j = 0; j < text.length; j += 1) {
    // Every placement up to j-2 is open to a step that leaves a gap.
    if (prev && j >= 2 && prev[j - 2] > NONE && prev[j - 2] + (j - 2) * GAP > gapBest) {
      gapBest = prev[j - 2] + (j - 2) * GAP
      gapAt = j - 2
    }
    if (lowerText[j] !== lowerWord[i]) continue
    const own = placed(word, text, i, j)
    if (!prev) {
      score[j] = own - j * GAP
      continue
    }
    const step = arrive(prev, j, gapBest, gapAt)
    if (!step) continue
    score[j] = step.score + own
    from[j] = step.from
  }
  return { score, from }
}

/** One word of the query, as a subsequence of `text`: the best-scoring way to
 *  place it, or null when it does not fit. */
function matchWord(word: string, text: string): FuzzyMatch | null {
  if (word.length === 0) return { score: 0, positions: [] }
  if (word.length > text.length) return null
  const rows: Row[] = []
  for (let i = 0; i < word.length; i += 1) rows.push(fillRow(word, text, i, i === 0 ? null : rows[i - 1].score))
  const last = rows[rows.length - 1].score
  let end = -1
  let top = NONE
  last.forEach((value, j) => {
    if (value > top) { top = value; end = j }
  })
  if (end === -1) return null
  const positions: number[] = []
  for (let i = rows.length - 1, j = end; i >= 0; i -= 1) {
    positions.push(j)
    j = rows[i].from[j]
  }
  return { score: top, positions: positions.reverse() }
}

/** Match a query against a text. Whitespace splits the query into words that
 *  must each be found, in any order — so "chat new" still finds "New Chat",
 *  and a title and its category can be typed together. An empty query matches
 *  everything with no highlight. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const words = query.split(/\s+/).filter(Boolean)
  if (words.length === 0) return { score: 0, positions: [] }
  let score = 0
  const seen = new Set<number>()
  for (const word of words) {
    const found = matchWord(word, text)
    if (!found) return null
    score += found.score
    for (const position of found.positions) seen.add(position)
  }
  // A shorter text wins a tie: the query covers more of it.
  score -= text.length * 0.01
  return { score, positions: [...seen].sort((a, b) => a - b) }
}
