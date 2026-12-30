/**
 * Which characters of a text that went are which of a text that came. One transaction can carry a whole run of
 * edits, so a copy need not be the same as what it was copied from: more may have been typed into it, some of it
 * erased, and several texts may have been run together or one cut into several.
 */

/** Positions in the old text and in the new one. */
export type Pair = [gone: number, come: number]

export type Align = (gone: string[], come: string[]) => Pair[]

/** How many differences are worked through before two texts are taken to be unrelated. */
const LIMIT = 1000

/** No entry holds this: they are all JSON, which escapes it. */
const BETWEEN = "\u0000"

const joined = (list: string[]): string => BETWEEN + list.join(BETWEEN) + BETWEEN

/** Where `part` stands unbroken in `whole`, nearest the end. */
function foundIn(part: string[], whole: string[]): number {
  const text = joined(whole)
  const at = text.lastIndexOf(joined(part))
  if (at < 0) return -1
  let index = 0
  for (let i = text.indexOf(BETWEEN); i < at; i = text.indexOf(BETWEEN, i + 1)) index++
  return index
}

/** All of one stands unbroken in the other. */
export const unbroken: Align = (gone, come) => {
  if (come.length <= gone.length) {
    const at = foundIn(come, gone)
    return at < 0 ? [] : come.map((_, i) => [at + i, i])
  }
  const at = foundIn(gone, come)
  return at < 0 ? [] : gone.map((_, i) => [i, at + i])
}

/**
 * Myers' difference. `reach` holds, for each diagonal, how far along it is possible to get; the step onto `at`
 * comes from whichever neighbour has got further.
 */
const takesNew = (reach: Int32Array, at: number, k: number, d: number): boolean =>
  k === -d || (k !== d && reach[at - 1] < reach[at + 1])

/** `reach` as it was before each number of differences, up to the one that gets to the end of both. */
function trace(a: string[], b: string[]): Int32Array[] | null {
  const max = Math.min(a.length + b.length, LIMIT)
  const reach = new Int32Array(2 * max + 3)
  const seen: Int32Array[] = []
  for (let d = 0; d <= max; d++) {
    seen.push(reach.slice())
    for (let k = -d; k <= d; k += 2) {
      const at = max + 1 + k
      let x = takesNew(reach, at, k, d) ? reach[at + 1] : reach[at - 1] + 1
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++
      reach[at] = x
      if (x >= a.length && x - k >= b.length) return seen
    }
  }
  return null
}

/** For the step that ends at `x`, `y`: where it left from, and where its run of matches starts. */
function stepTo(reach: Int32Array, d: number, x: number, y: number): { from: Pair; start: Pair } {
  if (!d) return { from: [0, 0], start: [0, 0] }
  const middle = (reach.length - 1) / 2
  const down = takesNew(reach, middle + x - y, x - y, d)
  const k = x - y + (down ? 1 : -1)
  const from: Pair = [reach[middle + k], reach[middle + k] - k]
  return { from, start: down ? [from[0], from[1] + 1] : [from[0] + 1, from[1]] }
}

/** A longest run of entries that both hold in order, or nothing if they differ too much. */
function common(a: string[], b: string[]): Pair[] {
  const seen = trace(a, b)
  if (!seen) return []
  const pairs: Pair[] = []
  let [x, y] = [a.length, b.length]
  for (let d = seen.length - 1; x > 0 || y > 0; d--) {
    const { from, start } = stepTo(seen[d], d, x, y)
    while (x > start[0] && y > start[1]) pairs.push([--x, --y])
    ;[x, y] = from
  }
  return pairs.reverse()
}

/** Edited on the way: at least half of the shorter one is still there, in order. */
export const edited: Align = (gone, come) => {
  const pairs = common(gone, come)
  return pairs.length * 2 >= Math.min(gone.length, come.length) ? pairs : []
}
