import { describe, expect, it, vi } from 'vitest'
import { RoughCanvas } from './clean-canvas'

class Path {
  moveTo() {}
  lineTo() {}
  closePath() {}
  ellipse() {}
  rect() {}
}
vi.stubGlobal('Path2D', Path)

function canvas() {
  const drawn: string[] = []
  const state: Record<string, unknown> = {}
  const context = new Proxy(state, {
    get: (target, name: string) =>
      name in target ? target[name] : (...values: unknown[]) => void drawn.push(name === 'fill' || name === 'stroke' ? `${name}:${String(state[`${name}Style`])}` : `${name}:${String(values[0] ?? '')}`),
  })
  return { drawn, element: { getContext: () => context } as never }
}

describe('the clean canvas', () => {
  it('fills, then draws the outline with its dash, and puts the context back', () => {
    const { drawn, element } = canvas()
    new RoughCanvas(element).rectangle(0, 0, 10, 10, { fill: 'red', stroke: 'blue', strokeLineDash: [12, 12], roughness: 2 })
    expect(drawn).toEqual(['save:', 'fill:red', 'setLineDash:12,12', 'stroke:blue', 'restore:'])
  })

  it('draws no outline for none, and never fills an open line', () => {
    const { drawn, element } = canvas()
    const clean = new RoughCanvas(element)
    clean.ellipse(0, 0, 10, 10, { fill: 'red', stroke: 'none' })
    clean.linearPath([[0, 0], [1, 1]], { fill: 'red' })
    expect(drawn.filter((call) => call.startsWith('fill') || call.startsWith('stroke'))).toEqual(['fill:red', 'stroke:#000'])
  })

  it('draws the round end of a connector as large as the plain style does', () => {
    const ellipse = vi.spyOn(Path.prototype, 'ellipse')
    new RoughCanvas(canvas().element).circle(0, 0, 12)
    expect(ellipse).toHaveBeenCalledWith(0, 0, 10, 10, 0, 0, Math.PI * 2)
  })
})
