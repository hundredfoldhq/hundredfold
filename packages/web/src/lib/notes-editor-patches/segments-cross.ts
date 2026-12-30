export type Point = { x: number; y: number };

/**
 * True when segments a-b and c-d cross at a single point strictly inside both.
 * Parallel or zero-length segments and end-point contact give false.
 */
export function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  // Which side of the line p-q the point r is on: -1, 1, or 0 when on it.
  const side = (p: Point, q: Point, r: Point): number =>
    Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));

  // Each segment must have its ends strictly on opposite sides of the other.
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}
