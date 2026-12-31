/**
 * Which block of what a writer sent is which block of what they read. Blocks that are the same are matched first,
 * then changed ones in their places, then ones that moved. What is left was taken out or put in.
 */
import { diff } from "./diff.js"

export interface Item {
  /** Two items with the same key say the same thing. */
  key: string
  /** Only items of one family can be one block that changed. */
  family: string
  kind: string
  /** How it is written: a heading's level or a list's marker. */
  style?: string
  words: string
  /** The words of the block above, which tells two blocks that say much the same apart. */
  under: string
}

export interface Alignment {
  /** For each new item that is an old one, which. */
  pairs: Map<number, number>
  /** New items that are an old one somewhere else. */
  moved: Set<number>
  /** New items taken for an old one of which they have next to no words: only because one of a kind went and one came. */
  rewritten: Set<number>
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" })

interface Words {
  /** In the order they stand, and how often each is there. */
  list: string[]
  bag: Map<string, number>
}

function wordsOf(text: string): Words {
  const list: string[] = []
  const bag = new Map<string, number>()
  for (const { segment, isWordLike } of segmenter.segment(text.toLowerCase())) {
    if (!isWordLike && !/\p{Extended_Pictographic}/u.test(segment)) continue
    list.push(segment)
    bag.set(segment, (bag.get(segment) ?? 0) + 1)
  }
  return { list, bag }
}

/** The most words the two have in the same order. */
function inTurn(a: string[], b: string[]): number {
  const row = new Array<number>(b.length + 1).fill(0)
  for (const word of a) {
    let above = 0
    for (let j = 1; j <= b.length; j++) {
      const was = row[j]
      row[j] = word === b[j - 1] ? above + 1 : Math.max(row[j], row[j - 1])
      above = was
    }
  }
  return row[b.length]
}

/** Blocks longer than this are weighed by which words they share alone. */
const MOST_COMPARED = 40_000

/**
 * How much of two lots of words is shared, from 0 to 1: half for which words, half for their order, so that a line
 * with a word changed beats one that has the same words the other way round.
 */
function likeness(a: Words, b: Words): number {
  const total = a.list.length + b.list.length
  if (!total) return 0
  let shared = 0
  for (const [word, count] of a.bag) shared += Math.min(count, b.bag.get(word) ?? 0)
  const which = (2 * shared) / total
  // Order can only lower it, and below this nothing is paired.
  if (which < 0.3 || a.list.length * b.list.length > MOST_COMPARED) return which
  return (which + (2 * inTurn(a.list, b.list)) / total) / 2
}

const END = (old: Item[], next: Item[]) => ({ a0: old.length, a1: old.length, b0: next.length, b1: next.length })

interface Side {
  index: number
  item: Item
  words: Words
}

const sides = (items: Item[]): Side[] => items.map((item, index) => ({ index, item, words: wordsOf(item.words) }))

/**
 * Past this many possible pairs, a note has been so largely rewritten that weighing them all would hold the gateway
 * up for seconds (500 loose blocks against 500). What is left is then matched in order, one of a kind to the next of that kind.
 */
const MOST_PAIRS = 250_000

function alikeInTurn(old: Side[], next: Side[]): [number, number][] {
  const waiting = new Map<string, number[]>()
  for (const side of old) waiting.set(side.item.kind, [...(waiting.get(side.item.kind) ?? []), side.index])
  const used = new Map<string, number>()
  return next.flatMap((side): [number, number][] => {
    const at = used.get(side.item.kind) ?? 0
    const found = waiting.get(side.item.kind)?.[at]
    if (found === undefined) return []
    used.set(side.item.kind, at + 1)
    return [[found, side.index]]
  })
}

/**
 * Pairs the loose blocks that are most alike first, wherever they are. `worth` says how good a pair is, or 0.
 */
function claim(old: Side[], next: Side[], pairs: Map<number, number>, worth: (was: Side, is: Side) => number): void {
  const taken = new Set(pairs.values())
  const left = old.filter((side) => !taken.has(side.index))
  const right = next.filter((side) => !pairs.has(side.index))
  if (left.length * right.length > MOST_PAIRS) return
  const candidates = right
    .flatMap((is) => left.map((was) => ({ was, is, score: worth(was, is) })))
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score || a.is.index - b.is.index || a.was.index - b.was.index)
  for (const { was, is } of candidates) {
    if (pairs.has(is.index) || taken.has(was.index)) continue
    pairs.set(is.index, was.index)
    taken.add(was.index)
  }
}

const underSame = (was: Side, is: Side): number => (was.item.under === is.item.under ? 0.01 : 0)

/** Words can be shared by chance: of two of one kind, the one written the same way is likelier. */
const writtenSame = (was: Side, is: Side): number => (was.item.style === is.item.style ? 0.25 : 0)

/** Surely the same block: nothing in it changed, or hardly anything. */
function surely(was: Side, is: Side): number {
  if (was.item.kind !== is.item.kind) return 0
  if (was.item.key === is.item.key) return was.item.words === "" ? 0 : 2
  const like = likeness(was.words, is.words)
  return like >= 0.8 ? like : 0
}

/**
 * Much of its words is enough, wherever it has gone: calling it the same block keeps its id and whatever is being
 * typed in it. One of the same kind is believed before one that would have to be made again.
 */
function probably(was: Side, is: Side, inPlace: boolean): number {
  if (was.item.family !== is.item.family) return 0
  // A divider or an empty line, moved.
  if (was.item.key === is.item.key && was.item.words === "") return 0.01
  const same = was.item.kind === is.item.kind
  const like = likeness(was.words, is.words)
  // Of two that say as much, the one that still has a neighbour of the old one's.
  if (like < (same ? 0.4 : 0.6)) return 0
  return like + (same ? 1 + writtenSame(was, is) : 0) + underSame(was, is) + (inPlace ? 0.02 : 0)
}

/** How good it is to call these two one block that was changed. */
function score(was: Side, is: Side, inPlace: number): number {
  if (was.item.family !== is.item.family) return 0
  const same = was.item.kind === is.item.kind
  const like = likeness(was.words, is.words)
  // A change of kind makes a new block in the editor, so one of the same kind is believed first.
  if (like >= (same ? 0.3 : 0.6)) {
    return like * like * (same ? 2 : 1) + (same ? 0.5 + writtenSame(was, is) : 0) + underSame(was, is)
  }
  if (!same) return 0
  // Rewritten from end to end. One block of a kind gone and one come is that block, so that what is being typed in it
  // stays; with more than one to choose from, the one that stood there, then the one nearer in length.
  const [a, b] = [was.item.words.length, is.item.words.length]
  return 0.05 + 0.02 * inPlace + (0.01 * Math.min(a, b)) / Math.max(a, b, 1)
}

/** Whether the two have words and next to none in common. */
const unlike = (was: Side, is: Side): boolean =>
  was.item.key !== is.item.key && was.item.words !== "" && is.item.words !== "" && likeness(was.words, is.words) < 0.3

/** For each place in a list, the nearest one before it that has a partner, as that partner, or -1. */
function neighbours(length: number, partner: (index: number) => number | undefined, step: 1 | -1): number[] {
  const out = new Array<number>(length)
  let last = -1
  for (let n = 0; n < length; n++) {
    const index = step === 1 ? n : length - 1 - n
    out[index] = last
    last = partner(index) ?? last
  }
  return out
}

/**
 * How far two loose blocks stand in the same place: 0, or 1 where they follow the same block, or come before it,
 * whatever else has moved, and 2 where they are as far from it too.
 */
function places(old: number, next: number, pairs: Map<number, number>): (was: Side, is: Side) => number {
  const back = new Map([...pairs].map(([is, was]) => [was, is]))
  const sides = ([1, -1] as const).map((step) => ({
    ends: step === 1 ? [-1, -1] : [old, next],
    old: neighbours(old, (i) => (back.has(i) ? i : undefined), step),
    next: neighbours(next, (j) => pairs.get(j), step),
  }))
  return (was, is) =>
    Math.max(
      0,
      ...sides.map((side) => {
        const beside = side.old[was.index]
        if (beside !== side.next[is.index]) return 0
        const [a, b] = beside < 0 ? side.ends : [beside, back.get(beside)!]
        return was.index - a === is.index - b ? 2 : 1
      }),
    )
}

/**
 * Of several blocks that say the same, any may be taken for any. Where one was rewritten, those kept are chosen so
 * that the one left over is the one that stood where the new words are.
 */
function leaveInPlace(old: Side[], pairs: Map<number, number>): void {
  const partner = new Map([...pairs].map(([is, was]) => [was, is]))
  const same = (i: number, k: number): boolean => old[i].item.key === old[k].item.key
  /** Whether something new with no partner stands before `j`, past any others that say the same. */
  const roomBefore = (j: number, i: number): boolean => {
    let k = j - 1
    while (k >= 0 && pairs.has(k) && same(pairs.get(k)!, i)) k--
    return k >= 0 && !pairs.has(k)
  }
  // From the end, so that one taken for a later block makes room for the one before.
  for (let i = old.length - 2; i >= 0; i--) {
    const j = partner.get(i)
    if (j === undefined || partner.has(i + 1) || !same(i, i + 1) || (i > 0 && !partner.has(i - 1))) continue
    if (!roomBefore(j, i)) continue
    pairs.set(j, i + 1)
    partner.delete(i)
    partner.set(i + 1, j)
  }
}

/** The pairs that keep their order and score the most between them. */
function inOrder(old: Side[], next: Side[], inPlace: (was: Side, is: Side) => number): [number, number][] {
  const [n, m] = [old.length, next.length]
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1))
  const scores = old.map((was) => next.map((is) => score(was, is, inPlace(was, is))))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const pair = scores[i][j] ? scores[i][j] + best[i + 1][j + 1] : 0
      best[i][j] = Math.max(pair, best[i + 1][j], best[i][j + 1])
    }
  }
  const out: [number, number][] = []
  let [i, j] = [0, 0]
  while (i < n && j < m) {
    if (scores[i][j] && best[i][j] === scores[i][j] + best[i + 1][j + 1]) out.push([old[i++].index, next[j++].index])
    else if (best[i][j] === best[i + 1][j]) i++
    else j++
  }
  return out
}

/** The pairs that are out of order: all but the longest run of them that is in order. */
function outOfOrder(pairs: Map<number, number>): Set<number> {
  const news = [...pairs.keys()].sort((a, b) => a - b)
  /** For each length, the run of that length that ends lowest, as its last link. */
  const ends: { at: number; before: unknown }[] = []
  for (const at of news) {
    const old = pairs.get(at)!
    let [low, high] = [0, ends.length]
    while (low < high) {
      const middle = (low + high) >> 1
      if (pairs.get(ends[middle].at)! < old) low = middle + 1
      else high = middle
    }
    ends[low] = { at, before: ends[low - 1] }
  }
  const moved = new Set(news)
  for (let link = ends.at(-1); link; link = link.before as typeof link) moved.delete(link.at)
  return moved
}

/** What has moved, where a block rewritten from end to end is never why one that says what it said counts as moved. */
function movedOf(pairs: Map<number, number>, rewritten: Set<number>, length: number): Set<number> {
  const moved = outOfOrder(new Map([...pairs].filter(([j]) => !rewritten.has(j))))
  const stays = (j: number): number | undefined => (rewritten.has(j) || moved.has(j) ? undefined : pairs.get(j))
  const after = neighbours(length, stays, -1)
  let last = -1
  for (let j = 0; j < length; j++) {
    const old = pairs.get(j)
    if (old === undefined || moved.has(j)) continue
    if (rewritten.has(j) && (old < last || (after[j] >= 0 && old > after[j]))) moved.add(j)
    else last = old
  }
  return moved
}

export function align(old: Item[], next: Item[]): Alignment {
  const [was, is] = [sides(old), sides(next)]
  const pairs = new Map<number, number>()
  // First what is just as it was, in order; then what is surely or probably the same block, wherever it has gone.
  let [a, b] = [0, 0]
  for (const hunk of [...diff(old.map((item) => item.key), next.map((item) => item.key)), END(old, next)]) {
    while (a < hunk.a0) pairs.set(b++, a++)
    ;[a, b] = [hunk.a1, hunk.b1]
  }
  claim(was, is, pairs, surely)
  // Neighbours that have moved away say nothing about where a block stands.
  const standing = (): ((was: Side, is: Side) => number) => {
    const gone = outOfOrder(pairs)
    return places(old.length, next.length, new Map([...pairs].filter(([j]) => !gone.has(j))))
  }
  const sure = standing()
  claim(was, is, pairs, (a, b) => probably(a, b, sure(a, b) > 0))
  leaveInPlace(was, pairs)
  const taken = new Set(pairs.values())
  const left = was.filter((side) => !taken.has(side.index))
  const right = is.filter((side) => !pairs.has(side.index))
  const found = left.length * right.length > MOST_PAIRS ? alikeInTurn(left, right) : inOrder(left, right, standing())
  for (const [i, j] of found) pairs.set(j, i)
  const rewritten = new Set([...pairs].flatMap(([j, i]) => (unlike(was[i], is[j]) ? [j] : [])))
  return { pairs, moved: movedOf(pairs, rewritten, next.length), rewritten }
}
