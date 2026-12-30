export type Point = readonly [x: number, y: number, ...rest: number[]];

/** Extent of one coordinate of a cubic Bezier curve over t in [0, 1]. */
function extent(p0: number, p1: number, p2: number, p3: number): [min: number, max: number] {
  // Work at unit size so nothing overflows or underflows. Dividing by a power of two is exact.
  const largest = Math.max(Math.abs(p0), Math.abs(p1), Math.abs(p2), Math.abs(p3));
  const scale = 2 ** Math.min(1023, Math.floor(Math.log2(largest))) || 1;
  const u0 = p0 / scale;
  const u1 = p1 / scale;
  const u2 = p2 / scale;
  const u3 = p3 / scale;

  // The derivative is 3 (a t^2 - 2 h t + c).
  const a = u3 - u2 - (u2 - u1) - (u2 - u1 - (u1 - u0));
  const h = u1 - u0 - (u2 - u1);
  const c = u1 - u0;
  // Taking the roots as q / a and c / q avoids cancellation and covers a = 0.
  // A missing root comes out as NaN or infinity, which the range test below rejects.
  const q = h + (h < 0 ? -1 : 1) * Math.sqrt(h * h - a * c);

  let min = Math.min(p0, p3);
  let max = Math.max(p0, p3);
  for (const t of [q / a, c / q]) {
    if (t > 0 && t < 1) {
      // de Casteljau evaluation
      const mix = (from: number, to: number) => from + (to - from) * t;
      const mid = mix(u1, u2);
      const value = scale * mix(mix(mix(u0, u1), mid), mix(mid, mix(u2, u3)));
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  return [min, max];
}

/** Exact axis-aligned bounding box of a cubic Bezier curve for t in [0, 1]. */
export function bezierBounds(
  curve: readonly [start: Point, control1: Point, control2: Point, end: Point],
): { x: number; y: number; w: number; h: number } {
  const [p0, p1, p2, p3] = curve;
  const [x, right] = extent(p0[0], p1[0], p2[0], p3[0]);
  const [y, bottom] = extent(p0[1], p1[1], p2[1], p3[1]);
  return { x, y, w: right - x, h: bottom - y };
}
