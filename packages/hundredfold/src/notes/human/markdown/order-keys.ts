/**
 * The keys that order a table's rows and columns, made as the editor makes them: a fractional key, "0" and 32 random
 * characters, which it takes off again by their number before it makes a key beside one. A key of any other shape
 * and length can stop it adding a row there. After `generateFractionalIndexingKeyBetween` in
 * `@blocksuite/affine-shared` (MIT, by toeverything).
 */
import { randomBytes } from "node:crypto"
import { generateKeyBetween } from "fractional-indexing"

const TAIL = 32
const CHARS = "123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

const tail = (): string => [...randomBytes(TAIL)].map((byte) => CHARS[byte % CHARS.length]).join("")

const stem = (key: string | null): string | null => (key !== null && key.length > TAIL + 1 ? key.slice(0, -TAIL - 1) : key)

/** The two keys to make one between: their stems, or the whole of them where one stem begins the other. */
function ends(low: string | null, high: string | null): [string | null, string | null] {
  const [a, b] = [stem(low), stem(high)]
  const crowded = a !== null && b !== null && (a.startsWith(b) || b.startsWith(a))
  return crowded ? [low, high] : [a, b]
}

/** A key that is in its place whatever tail it is given: one that begins the next key would leave that to chance. */
function between(low: string | null, high: string | null): string {
  const inside = (key: string): boolean =>
    (low === null || key > low) && (high === null || (key < high && !high.startsWith(key)))
  let key = generateKeyBetween(...ends(low, high))
  if (!inside(key)) key = generateKeyBetween(low, high)
  while (!inside(key)) key = generateKeyBetween(low, key)
  return key
}

/** A key after `low` and before `high`, either of which may be nothing. It never throws. */
export function keyBetween(low: string | null, high: string | null): string {
  // Two writers can have made the same key, and then there is nothing between them: go after the first.
  const next = low !== null && high !== null && high <= low ? null : high
  try {
    return `${between(low, next)}0${tail()}`
  } catch {
    // A key that is not one of these came from somewhere else. Following it keeps the save whole.
    return `${low ?? "a0"}V${tail()}`
  }
}
