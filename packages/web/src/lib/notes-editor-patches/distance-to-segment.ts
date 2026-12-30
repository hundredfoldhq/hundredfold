export type Vector = [number, number];

/** Shortest distance from the point to the segment between from and to. */
export function distanceToSegment(point: Vector, from: Vector, to: Vector): number {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const px = point[0] - from[0];
  const py = point[1] - from[1];
  const squared = dx * dx + dy * dy;

  // Fraction of the way along to the nearest point, held within the two ends.
  const t = squared === 0 ? 0 : Math.min(1, Math.max(0, (px * dx + py * dy) / squared));
  return Math.hypot(px - t * dx, py - t * dy);
}
