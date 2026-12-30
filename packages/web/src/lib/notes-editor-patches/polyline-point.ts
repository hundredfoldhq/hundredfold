export type Point = [number, number];

function totalLength(points: Point[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  }
  return total;
}

// The point `distance` along a non-empty line, held within its two ends.
function walk(points: Point[], distance: number): Point {
  let [x, y] = points[0];
  if (distance <= 0) return [x, y];
  let left = distance;
  for (const [nextX, nextY] of points.slice(1)) {
    const step = Math.hypot(nextX - x, nextY - y);
    if (step > 0 && left <= step) {
      const t = left / step;
      return [x * (1 - t) + nextX * t, y * (1 - t) + nextY * t];
    }
    left -= step;
    [x, y] = [nextX, nextY];
  }
  return [x, y];
}

/** The point a fraction of the way along the line through `points`. */
export function pointAt(points: Point[], ratio: number): Point | null {
  if (points.length === 0) return null;
  if (ratio >= 1) {
    const [x, y] = points[points.length - 1];
    return [x, y];
  }
  return walk(points, ratio <= 0 ? 0 : ratio * totalLength(points));
}

/** The point `length` along from the start, or back from the end if negative. */
export function pointAtLength(points: Point[], length: number): Point | null {
  if (points.length === 0) return null;
  return walk(points, length < 0 ? totalLength(points) + length : length);
}
