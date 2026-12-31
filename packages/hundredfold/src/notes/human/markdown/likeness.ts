/** How alike two lots of words are. */

/** Words as numbers, so that two texts are compared without reading a letter again. */
export interface Words {
  /** In the order they stand. */
  list: number[]
  /** The same, in order of number. */
  sorted: number[]
  /** For each word, which places it stands in, a bit for each: made when it is first asked for. */
  places?: Map<number, Uint32Array>
  /** What has been found out already: the same two are asked about at every step. */
  shared: Map<Words, number>
  weighed: Map<Words, number>
  /** Whether their order is weighed as well. */
  ordered: boolean
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "word" })

/** Reads texts into words. Only words read by the same reader can be compared. */
export function wordReader(): (text: string) => Words {
  const numbers = new Map<string, number>()
  return (text) => {
    const list: number[] = []
    for (const { segment, isWordLike } of segmenter.segment(text.toLowerCase())) {
      if (!isWordLike && !/\p{Extended_Pictographic}/u.test(segment)) continue
      const number = numbers.get(segment) ?? numbers.size
      numbers.set(segment, number)
      list.push(number)
    }
    return { list, sorted: [...list].sort((a, b) => a - b), shared: new Map(), weighed: new Map(), ordered: true }
  }
}

/** How many words the two have in common, each as often as both have it. */
function inCommon(a: number[], b: number[]): number {
  let [i, j, shared] = [0, 0, 0]
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      shared++
      i++
      j++
    } else if (a[i] < b[j]) i++
    else j++
  }
  return shared
}

function placesOf(words: Words): Map<number, Uint32Array> {
  if (words.places) return words.places
  const places = new Map<number, Uint32Array>()
  words.list.forEach((word, i) => {
    const bits = places.get(word) ?? new Uint32Array(Math.ceil(words.list.length / 32))
    bits[i >>> 5] |= 1 << (i & 31)
    places.set(word, bits)
  })
  words.places = places
  return places
}

/**
 * The most words the two have in the same order. A table of every word against every other, a row at a time, with 32
 * places of the row in one number: a bit is 0 where the count goes up (Hyyrö, 2004).
 */
function inTurn(a: Words, b: Words): number {
  const places = placesOf(a)
  const row = new Uint32Array(Math.ceil(a.list.length / 32)).fill(0xffffffff)
  for (const word of b.list) {
    const bits = places.get(word)
    if (!bits) continue
    let carry = 0
    for (let i = 0; i < row.length; i++) {
      const met = (row[i] & bits[i]) >>> 0
      const sum = row[i] + met + carry
      carry = sum > 0xffffffff ? 1 : 0
      row[i] = sum | (row[i] & ~bits[i])
    }
  }
  let count = 0
  for (let i = 0; i < a.list.length; i++) if (!((row[i >>> 5] >>> (i & 31)) & 1)) count++
  return count
}

/** Texts longer than this between them are weighed by which words they share alone. */
const MOST_COMPARED = 40_000

/** Past this many steps, in all, the order of words is left out: about half a second. */
const MOST_ORDERED = 20_000_000

/** Past this many steps not even the words they share are looked at: about half a second again. */
const MOST_SHARED = 100_000_000

const sum = (all: Words[], count: (words: Words) => number): number => all.reduce((total, words) => total + count(words), 0)

/** Leaves the order of words out where weighing it for every one of `a` against every one of `b` would take too long. */
export function limitOrder(a: Words[], b: Words[]): void {
  const steps = sum(b, ({ list }) => list.length) * sum(a, ({ list }) => Math.ceil(list.length / 32))
  if (steps > MOST_ORDERED) for (const words of a) words.ordered = false
}

/** Whether comparing every one of `a` with every one of `b` would take too long. */
export const tooLong = (a: Words[], b: Words[]): boolean =>
  b.length * sum(a, ({ list }) => list.length) + a.length * sum(b, ({ list }) => list.length) > MOST_SHARED

function sharedBy(a: Words, b: Words): number {
  const known = a.shared.get(b)
  if (known !== undefined) return known
  const total = a.list.length + b.list.length
  const which = total && (2 * inCommon(a.sorted, b.sorted)) / total
  a.shared.set(b, which)
  return which
}

/**
 * How much of two lots of words is shared, from 0 to 1: half for which words, half for their order, so that a line
 * with a word changed beats one that has the same words the other way round. Order takes the longest to weigh and can
 * only lower it, so two that share less than `least` are not weighed further: what comes back is then below `least` too.
 */
export function likeness(a: Words, b: Words, least: number): number {
  const which = sharedBy(a, b)
  if (!which || which < least || !a.ordered || a.list.length * b.list.length > MOST_COMPARED) return which
  const known = a.weighed.get(b)
  if (known !== undefined) return known
  const like = (which + (2 * inTurn(a, b)) / (a.list.length + b.list.length)) / 2
  a.weighed.set(b, like)
  return like
}
