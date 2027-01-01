export type Options = {
  stroke?: string;
  strokeWidth?: number;
  strokeLineDash?: number[];
  strokeLineDashOffset?: number;
  fill?: string;
  [other: string]: unknown;
};

function lineThrough(points: [number, number][]): Path2D {
  const shape = new Path2D();
  points.forEach(([x, y], index) => {
    if (index === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  return shape;
}

/** Draws clean, exact shapes on a 2D canvas, leaving the context state as it was. */
export class RoughCanvas {
  private readonly context: CanvasRenderingContext2D;

  constructor(canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');
    if (!context) throw new Error('2D canvas context is not available');
    this.context = context;
  }

  path(d: string, options?: Options): void {
    this.draw(new Path2D(d), options);
  }

  linearPath(points: [number, number][], options?: Options): void {
    this.draw(lineThrough(points), { ...options, fill: undefined });
  }

  polygon(points: [number, number][], options?: Options): void {
    const shape = lineThrough(points);
    shape.closePath();
    this.draw(shape, options);
  }

  ellipse(cx: number, cy: number, width: number, height: number, options?: Options): void {
    const shape = new Path2D();
    shape.ellipse(cx, cy, Math.abs(width) / 2, Math.abs(height) / 2, 0, 0, Math.PI * 2);
    shape.closePath();
    this.draw(shape, options);
  }

  // Only the round end of a hand-drawn connector calls this, asking for its radius and two more, which leaves the
  // line showing through. It is drawn the size the plain style draws the same end.
  circle(cx: number, cy: number, diameter: number, options?: Options): void {
    const plain = (diameter - 2) * 2;
    this.ellipse(cx, cy, plain, plain, options);
  }

  rectangle(x: number, y: number, width: number, height: number, options?: Options): void {
    const shape = new Path2D();
    shape.rect(x, y, width, height);
    this.draw(shape, options);
  }

  // Path2D keeps the context's own current path untouched.
  private draw(shape: Path2D, options: Options = {}): void {
    const { fill, stroke = '#000', strokeWidth = 1 } = options;
    const context = this.context;
    context.save();
    if (fill && fill !== 'none') {
      context.fillStyle = fill;
      context.fill(shape);
    }
    if (stroke !== 'none' && strokeWidth > 0) {
      context.strokeStyle = stroke;
      context.lineWidth = strokeWidth;
      context.setLineDash(options.strokeLineDash ?? []);
      context.lineDashOffset = options.strokeLineDashOffset ?? 0;
      context.lineCap = 'round';
      context.lineJoin = 'round';
      context.stroke(shape);
    }
    context.restore();
  }
}
