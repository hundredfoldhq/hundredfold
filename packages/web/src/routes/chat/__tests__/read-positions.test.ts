import { describe, expect, it } from 'vitest'
import { createReadPositions } from '../read-positions'

/** A chat pane with a 500px transcript of 2000px, scrolled to `top`. */
function pane(sessionId: string) {
  const root = document.createElement('div')
  root.innerHTML = `<div data-chat-pane-session="${sessionId}"><div class="chat-messages-scroll"><div data-message-id="m1"></div></div></div>`
  const scroller = root.querySelector<HTMLElement>('.chat-messages-scroll')!
  const layout = { top: 0, height: 500 }
  Object.defineProperty(scroller, 'scrollHeight', { get: () => 2000 })
  Object.defineProperty(scroller, 'clientHeight', { get: () => layout.height })
  Object.defineProperty(scroller, 'scrollTop', { get: () => layout.top })
  scroller.querySelector('div')!.getBoundingClientRect = () => ({ top: 0, bottom: 10 }) as DOMRect
  return { root, layout }
}

describe('read positions', () => {
  it('keeps the place of a reader up in the history', () => {
    const { root, layout } = pane('a')
    const positions = createReadPositions(root)
    layout.top = 400
    positions.save('a')
    expect(positions.scrollTopFor('a')).toBe(400)
    expect(positions.anchorFor('a')?.key).toBe('m1')
  })

  it('keeps none for a reader at the bottom, and drops the one it had', () => {
    const { root, layout } = pane('a')
    const positions = createReadPositions(root)
    layout.top = 400
    positions.save('a')
    layout.top = 1500
    positions.save('a')
    expect(positions.scrollTopFor('a')).toBeUndefined()
    expect(positions.anchorFor('a')).toBeUndefined()
  })

  it('leaves what it had when the transcript is not on screen', () => {
    const { root, layout } = pane('a')
    const positions = createReadPositions(root)
    layout.top = 400
    positions.save('a')
    layout.height = 0
    positions.save('a')
    positions.save('another')
    expect(positions.scrollTopFor('a')).toBe(400)
  })
})
