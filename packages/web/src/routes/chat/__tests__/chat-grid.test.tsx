import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { ChatGrid } from '../chat-grid'

const rect = (left: number, top: number, width = 100, height = 100): DOMRect => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
  x: left,
  y: top,
  toJSON: () => ({}),
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.documentElement.style.removeProperty('--duration-slow')
  document.documentElement.style.removeProperty('--ease-snappy')
  delete (HTMLElement.prototype as Partial<HTMLElement>).animate
})

interface RecordedAnimation {
  target: HTMLElement
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions
  animation: Animation
  finish: () => void
}

function stubAnimations(): RecordedAnimation[] {
  const records: RecordedAnimation[] = []
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value(this: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) {
      let finish = () => {}
      const finished = new Promise<void>((resolve) => { finish = resolve })
      const animation = {
        cancel: vi.fn(),
        currentTime: 0,
        finished,
        pause: vi.fn(),
      } as unknown as Animation
      records.push({ target: this, keyframes: Array.from(frames), options, animation, finish })
      return animation
    },
  })
  return records
}

function installMotionTokens(): void {
  document.documentElement.style.setProperty('--duration-slow', '260ms')
  document.documentElement.style.setProperty('--ease-snappy', 'cubic-bezier(0.2,0,0,1)')
}

describe('live chat grid', () => {
  it('mounts four stable panes and focuses one without legacy floating controls', () => {
    const onFocus = vi.fn()
    const { rerender } = render(
      <ChatGrid
        sessionIds={['a', 'b', 'c', 'd']}
        focusedId="c"
        width={1440}
        height={900}
        onFocus={onFocus}
        renderPane={(id, active) => <output data-testid={`content-${id}`} data-active={String(active)} />}
      />,
    )

    const streamingNode = screen.getByTestId('pane-c')
    expect(screen.getAllByTestId(/^pane-/)).toHaveLength(4)
    expect(screen.getByTestId('content-c').getAttribute('data-active')).toBe('true')
    expect(document.querySelectorAll('[data-chat-grid-pane][aria-current="true"]')).toHaveLength(1)
    expect(screen.getByTestId('pane-c').getAttribute('aria-current')).toBe('true')
    expect(screen.getByTestId('pane-c').className).toContain('shadow-[var(--shadow-card)]')
    expect(screen.getByTestId('pane-b').className).toContain('shadow-none')
    expect(screen.getByTestId('chat-grid').getAttribute('data-columns')).toBe('2')
    expect(document.querySelector('[class*="top-[58px]"]')).toBeNull()

    fireEvent.click(screen.getByTestId('pane-b'))
    expect(onFocus).toHaveBeenCalledWith('b')

    rerender(
      <ChatGrid
        sessionIds={['a', 'c', 'd']}
        focusedId="c"
        width={1440}
        height={900}
        onFocus={onFocus}
        renderPane={(id, active) => <output data-testid={`content-${id}`} data-active={String(active)} />}
      />,
    )
    expect(screen.getByTestId('pane-c')).toBe(streamingNode)
  })

  it('renders one pane without grid chrome', () => {
    render(
      <ChatGrid
        sessionIds={['only']}
        focusedId="only"
        width={1440}
        height={900}
        onFocus={vi.fn()}
        renderPane={() => <output>Only pane</output>}
      />,
    )

    expect(screen.getByTestId('chat-grid').getAttribute('data-single-pane')).toBe('true')
    expect(screen.queryByTestId('chat-pane-title-bar')).toBeNull()
  })

  // MAR-734: a close, an add, a reorder and a drop move the panes in the same frame; nothing slides or fades.
  const quietGrid = (ids: string[]) => (
    <ChatGrid sessionIds={ids} focusedId="a" width={1440} height={900} onFocus={vi.fn()} renderPane={(id) => <output data-testid={`content-${id}`}>{id}</output>} />
  )
  function setUpMovingPanes(order: () => string[]) {
    const animations = stubAnimations()
    installMotionTokens()
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.getAttribute('data-testid')?.replace('pane-', '') ?? ''
      return rect(order().indexOf(id) * 100, 0)
    })
    return animations
  }
  const expectNoMotion = (animations: unknown[]) => {
    expect(animations).toHaveLength(0)
    expect(screen.getByTestId('chat-grid').dataset.chatGridMotion).toBeUndefined()
    for (const pane of document.querySelectorAll<HTMLElement>('[data-chat-grid-pane]')) {
      expect(pane.dataset.gridMotion).toBe('idle')
      expect(pane.style.willChange).toBe('')
    }
  }

  it('moves the remaining panes at once when one closes, and keeps their nodes', () => {
    let order = ['a', 'b', 'c', 'd']
    const animations = setUpMovingPanes(() => order)
    const { rerender } = render(quietGrid(order))
    const streamingPane = screen.getByTestId('pane-c')

    order = ['a', 'c', 'd']
    rerender(quietGrid(order))

    expect(screen.getByTestId('pane-c')).toBe(streamingPane)
    expectNoMotion(animations)
  })

  it('adds a pane without moving the others through an animation', () => {
    let order = ['a']
    const animations = setUpMovingPanes(() => order)
    const { rerender } = render(quietGrid(order))
    const original = screen.getByTestId('pane-a')

    order = ['b', 'a']
    rerender(quietGrid(['a', 'b']))

    expect(screen.getByTestId('pane-a')).toBe(original)
    expectNoMotion(animations)
  })

  it('reorders without replacing any pane or animating one', () => {
    let order = ['a', 'b', 'c']
    const animations = setUpMovingPanes(() => order)
    const { rerender } = render(quietGrid(order))
    const nodes = new Map(['a', 'b', 'c'].map((id) => [id, screen.getByTestId(`pane-${id}`)]))

    order = ['c', 'a', 'b']
    rerender(quietGrid(order))

    for (const [id, node] of nodes) expect(screen.getByTestId(`pane-${id}`)).toBe(node)
    expectNoMotion(animations)
  })
  it('marks a pane still when it mounts beside others, for its whole life: a lone pane keeps the open fade', () => {
    const { rerender } = render(quietGrid(['a']))
    expect(screen.getByTestId('pane-a').hasAttribute('data-pane-still')).toBe(false)

    rerender(quietGrid(['a', 'b']))
    expect(screen.getByTestId('pane-a').hasAttribute('data-pane-still')).toBe(false)
    expect(screen.getByTestId('pane-b').hasAttribute('data-pane-still')).toBe(true)

    // The close leaves `b` alone: read from the pane count, the mark would go and the fade would play on it.
    rerender(quietGrid(['b']))
    expect(screen.getByTestId('pane-b').hasAttribute('data-pane-still')).toBe(true)
  })
})
