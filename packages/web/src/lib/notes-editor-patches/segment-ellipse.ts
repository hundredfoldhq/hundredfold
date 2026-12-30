export type Vector = [number, number];

// Rounding allowance, as a fraction of the ellipse's size.
const TOLERANCE = 1e-10;

/**
 * Points where the segment a-b meets the outline of an ellipse turned by
 * `rotation` radians (+x towards +y). The one farthest from a comes first;
 * a tangent gives a single point.
 */
export function segmentEllipsePoints(
  a: Vector,
  b: Vector,
  { centre, rx, ry, rotation }: { centre: Vector; rx: number; ry: number; rotation: number },
): Vector[] {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  // Map into the frame where the ellipse is the unit circle at the origin.
  const toUnit = ([x, y]: Vector): Vector => {
    const dx = x - centre[0];
    const dy = y - centre[1];
    return [(dx * cos + dy * sin) / rx, (dy * cos - dx * sin) / ry];
  };
  const [px, py] = toUnit(a);
  const [qx, qy] = toUnit(b);

  const length = Math.hypot(qx - px, qy - py);
  if (length === 0) {
    return Math.abs(px * px + py * py - 1) <= TOLERANCE ? [[...a]] : [];
  }
  const ux = (qx - px) / length;
  const uy = (qy - py) / length;

  // Distance along the line to its closest approach, and how far off centre that is.
  const nearest = -(px * ux + py * uy);
  const offset = px * uy - py * ux;
  const gap = 1 - offset * offset;
  if (!(gap >= -TOLERANCE)) return [];
  const half = gap > TOLERANCE ? Math.sqrt(gap) : 0;

  return (half ? [nearest + half, nearest - half] : [nearest])
    .filter((along) => along >= -TOLERANCE && along <= length + TOLERANCE)
    .map((along): Vector => {
      const t = Math.min(1, Math.max(0, along / length));
      return [a[0] * (1 - t) + b[0] * t, a[1] * (1 - t) + b[1] * t];
    });
}
