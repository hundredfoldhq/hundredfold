import { afterEach, describe, expect, it } from 'vitest'
import { neighbourPaneKey } from '../pane-measure'

/** Draws panes as the grid does: each one absolutely placed by its inline frame, hidden when folded. */
function draw(frames: Record<string, [left: number, top: number, width: number, height: number]>, hidden: string[] = []) {
  document.body.innerHTML = '<div data-testid="chat-grid"></div>'
  const grid = document.querySelector('[data-testid="chat-grid"]')!
  for (const [key, [left, top, width, height]] of Object.entries(frames)) {
    const pane = document.createElement('section')
    pane.dataset.chatGridPane = key
    pane.style.cssText = `left: ${left}px; top: ${top}px; width: ${width}px; height: ${height}px;`
    pane.hidden = hidden.includes(key)
    grid.append(pane)
  }
}

afterEach(() => { document.body.innerHTML = '' })

describe('neighbourPaneKey', () => {
  it('finds the pane beside, and nothing past the edge', () => {
    draw({ a: [0, 0, 400, 800], b: [400, 0, 400, 800], c: [800, 0, 400, 800] })
    expect(neighbourPaneKey('a', 1)).toBe('b')
    expect(neighbourPaneKey('b', 1)).toBe('c')
    expect(neighbourPaneKey('b', -1)).toBe('a')
    expect(neighbourPaneKey('a', -1)).toBeNull()
    expect(neighbourPaneKey('c', 1)).toBeNull()
  })

  it('takes the neighbour sharing the most height, the way a stacked column is crossed', () => {
    draw({ a: [0, 0, 600, 800], top: [600, 0, 600, 250], bottom: [600, 250, 600, 550] })
    expect(neighbourPaneKey('a', 1)).toBe('bottom')
    expect(neighbourPaneKey('top', -1)).toBe('a')
    expect(neighbourPaneKey('bottom', -1)).toBe('a')
  })

  it('does not step sideways within a column, and skips panes the window has folded away', () => {
    draw({ a: [0, 0, 600, 400], b: [0, 400, 600, 400], c: [600, 0, 600, 800] })
    expect(neighbourPaneKey('a', 1)).toBe('c')
    expect(neighbourPaneKey('b', -1)).toBeNull()
    draw({ a: [0, 0, 400, 800], b: [400, 0, 400, 800], c: [800, 0, 400, 800] }, ['b'])
    expect(neighbourPaneKey('a', 1)).toBe('c')
  })

  it('is null for a pane that is not drawn, and for a lone pane, which fills the grid with no frame of its own', () => {
    draw({ a: [0, 0, 400, 800] })
    expect(neighbourPaneKey('gone', 1)).toBeNull()
    expect(neighbourPaneKey('a', 1)).toBeNull()
    document.querySelector<HTMLElement>('[data-chat-grid-pane]')!.style.cssText = 'inset: 0px;'
    expect(neighbourPaneKey('a', 1)).toBeNull()
  })
})
